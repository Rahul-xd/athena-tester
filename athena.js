javascript:(() => {
  const TARGET_HOST = "google-admin.corp.google.com";
  const isAthena = (p = location.pathname) =>
    p === "/athena" || p.startsWith("/athena/");

  /* --- SETTINGS --- */
  const API_URL =
    "https://script.google.com/a/macros/google.com/s/AKfycbzYcG4okFjCWfmw_qX8bcceqXflLEHwzrruc7GZICUgLOlDzaHB7t4v70FpM5TcaPaCyg/exec";
  const FALLBACK_REVIEWER = "pottarahul";
  const PANEL_ID = "__athenaMonitorPanel"; /*unique ID for the floating panel*/
  const STYLE_ID = "__athenaMonitorStyle";
  const TASK_STORE_KEY = "__athenaTasks_v7";
  const PREFS_KEY = "__athenaPrefs_v7";
  const SUBMITTED_KEY = "__athenaSubmitted_v7";
  const STATS_PREFIX = "__athenaStats_";
  const TASK_TTL_MS = 6 * 60 * 60 * 1000; /* 6hours delete task */
  const AHT_TARGET_SEC = 2820; /* 47m */
  const ALARM_AUTO_STOP_MS = 15000; /* 15s */

  if (location.hostname !== TARGET_HOST || !isAthena()) {
    return void alert("Works only on https://" + TARGET_HOST + "/athena");
  }
  if (document.getElementById(PANEL_ID)) return;

  /* 1. Helpers */
  const pad2 = (n) => String(n).padStart(2, "0");

  const safeDecode = (s) => {
    try {
      return decodeURIComponent(s);
    } catch (e) {
      return s;
    }
  };

  const getDateStr = (d = new Date()) =>
    d.toLocaleDateString("en-US", {
      year: "numeric",
      month: "2-digit",
      day: "2-digit"
    });

  const getTimeStr = (d = new Date()) =>
    d.toLocaleTimeString("en-US", {
      hour12: true,
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit"
    });

  const fmtDur = (ms) => {
    const s = Math.max(0, Math.floor(ms / 1000));
    return `${pad2(Math.floor(s / 3600))}:${pad2(Math.floor((s % 3600) / 60))}:${pad2(s % 60)}`;
  };

  const parseCountdownSec = (str) => {
    if (!str) return null;
    const colon = str.match(/(\d+):(\d+)/);
    if (colon) return Number(colon[1]) * 60 + Number(colon[2]);
    const m = str.match(/(\d+)\s*m/i);
    const s = str.match(/(\d+)\s*s/i);
    return m || s ? Number(m?.[1] || 0) * 60 + Number(s?.[1] || 0) : null;
  };

  const el = (tag, attrs = {}, ...kids) => {
    const n = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) {
      if (k === "className") n.className = v;
      else if (k === "onclick") n.addEventListener("click", v);
      else n.setAttribute(k, v ?? "");
    }
    for (const c of kids) {
      if (c != null) n.append(c);
    }
    return n;
  };

  /* 2. Storage */
  const readJSON = (k, fb, st = localStorage) => { /* fb = fallback value */
    try {
      return JSON.parse(st.getItem(k)) || fb;
    } catch (e) {
      return fb;
    }
  };

  const writeJSON = (k, v, st = localStorage) => {
    try {
      st.setItem(k, JSON.stringify(v));
    } catch (e) {}
  };

  const savePrefs = (upd) =>
    writeJSON(PREFS_KEY, { ...readJSON(PREFS_KEY, {}), ...upd });

  /* Updates the task store with a function that receives the current store and the current timestamp, and returns a result. Cleans up old tasks from the store. */
  const updateStore = (fn) => {
    const store = readJSON(TASK_STORE_KEY, {}); /* { [taskId]: { id, taskId, rev, queue, startedDate, startedTime, accumulatedMs, fetchCount, lastSavedAt } } */
    const now = Date.now();
    for (const id of Object.keys(store)) { /*Object.keys returns array of keys of the object*/
      if (!store[id] || now - (store[id].lastSavedAt || 0) > TASK_TTL_MS) { /*lastSavedAt is the timestamp of the last time the task was saved, if it is older than TASK_TTL_MS, delete it from the store*/
        delete store[id];
      }
    }
    const res = fn(store, now);
    writeJSON(TASK_STORE_KEY, store);
    return res;
  };

  const markSubmitted = (taskId) => {
    if (!taskId) return;
    const map = readJSON(SUBMITTED_KEY, {}, sessionStorage);
    const now = Date.now();
    for (const k of Object.keys(map)) {
      if (now - map[k] > TASK_TTL_MS) delete map[k];
    }
    map[taskId] = now;
    writeJSON(SUBMITTED_KEY, map, sessionStorage);
  };

  const isSubmitted = (taskId) => {
    if (!taskId) return false;
    const map = readJSON(SUBMITTED_KEY, {}, sessionStorage);
    return Boolean(map[taskId] && Date.now() - map[taskId] < TASK_TTL_MS);
  };

  const loadDailyStats = () => {
    const today = getDateStr();
    const key = STATS_PREFIX + today;
    try {
      Object.keys(localStorage).forEach((k) => {
        if (k.startsWith(STATS_PREFIX) && k !== key) localStorage.removeItem(k);
      });
    } catch (e) {}
    return readJSON(key, { date: today, count: 0, totalMs: 0, lastSub: "—" });
  };

  /* Updates the daily stats with a new submission time in milliseconds */
  const getOrCreateTask = (task, forceFresh = false) =>
    updateStore((store, nowMs) => {
      const now = new Date(nowMs);
      const rec = !forceFresh ? store[task.id] : null;
      const sameRev =
        !rec ||
        rec.rev === "N/A" ||
        task.rev === "N/A" ||
        rec.rev === task.rev;

      if (rec && sameRev) {
        const sameAssign = Boolean(
          (task.taskId && rec.taskId && task.taskId === rec.taskId) ||
            (!task.taskId && nowMs - (rec.lastSavedAt || 0) < 15000)
        );
        if (!sameAssign) rec.fetchCount = (rec.fetchCount || 1) + 1;
        if (task.taskId) rec.taskId = task.taskId;
        if (task.rev && task.rev !== "N/A") rec.rev = task.rev;
        if (task.queue && task.queue !== "—") rec.queue = task.queue;
        rec.lastSavedAt = nowMs;
        return { record: rec, isResumed: true, sameAssign };
      }

      const fresh = {
        id: task.id,
        taskId: task.taskId || null,
        rev: task.rev || "N/A",
        queue: task.queue || "—",
        startedDate: getDateStr(now),
        startedTime: getTimeStr(now),
        accumulatedMs: 0,
        fetchCount: 1,
        lastSavedAt: nowMs
      };
      store[task.id] = fresh;
      return { record: fresh, isResumed: false, sameAssign: false };
    });

  /* 3. State */
  let audioCtx = null; /*reference to the browswer's AudioContext*/
  const prefs = readJSON(PREFS_KEY, {});
  const state = {
    reviewer: window.WIZ_global_data?.czL1Td || FALLBACK_REVIEWER || "unknown",
    autoExtend: prefs.autoExtend !== false,
    soundEnabled: prefs.soundEnabled !== false,
    lastAutoExtMs: 0,
    itemId: null,
    taskId: null,
    lastSubmittedId: null,
    lastSubmittedTaskId: null,
    emptySinceMs: null, /* Notes the exact moment the task disappeared from screen. */
    revisionId: "—",
    queueId: "—",
    startedDate: "—",
    startedTime: "—",
    baseMs: 0, /* accumulated time from previous sessions */
    sessionStartMs: null, /* timestamp when the current session started */
    priorMs: 0, /* almost same as baseMs, but used for display when resuming a task */
    leaseStartMs: null, /* timestamp when the lease timer started */
    isExtended: false,
    fetchCount: 1,
    isRefetched: false, 
    isPaused: false,    /* true when the item is left from the screen */
    isSubmitting: false, /*Freeze everything during the split-second a submit is sending*/
    lastSec: -1, /* last second displayed on the timer */
    lastLeaseSec: -1, /* last second displayed on the lease timer */
    alarms: {
      aht47: false,
      lease115: false,
      lease175: false,
      domExtend: false /* true if the DOM shows the "Extend" button, which means the reviewer can extend the lease */
    },
    alarmLoop: null,
    alarmTimeout: null,
    savedResetTimer: null,
    copyTimer: null,
    activeNotif: null,
    stats: loadDailyStats()
  };

  const getTotalMs = () =>
    state.itemId
      ? state.baseMs +
        (!state.isPaused && state.sessionStartMs
          ? Math.max(0, Date.now() - state.sessionStartMs)
          : 0)
      : 0;

  const getLeaseMs = () =>
    state.itemId && !state.isPaused && state.leaseStartMs
      ? Math.max(0, Date.now() - state.leaseStartMs)
      : null; /* isn't the leaseStartMs and sessionStartMs the same? */

  const resetAlarms = (totalSec = 0, leaseSec = 0, isExtended = false) => {
    state.alarms = {
      aht47: totalSec >= AHT_TARGET_SEC,
      lease115: isExtended || leaseSec >= 6900,
      lease175: leaseSec >= 10500,
      domExtend: false
    };
  };
  /* Saves the current progress of the task to the store. If there is no current task or if a submission is in progress, it does nothing. Otherwise, it updates the store with the accumulated time, task ID, revision ID, queue ID, and last saved timestamp. */
  const saveProgress = () => {
    if (!state.itemId || state.isSubmitting) return;
    updateStore((store, nowMs) => {
      const rec = store[state.itemId];
      if (!rec) return;
      rec.accumulatedMs = getTotalMs();
      if (state.taskId) rec.taskId = state.taskId;
      if (state.revisionId !== "N/A" && state.revisionId !== "—") {
        rec.rev = state.revisionId;
      }
      if (state.queueId !== "—") rec.queue = state.queueId;
      rec.lastSavedAt = nowMs;
    });
  };

  /* 4. Styles */
  document.getElementById(STYLE_ID)?.remove();
  (document.head || document.documentElement).appendChild(
    el(
      "style",
      { id: STYLE_ID },
      `
    #${PANEL_ID} {
      --bg:#ffffff; --card:#f3f5f8; --fg:#1f1f1f; --muted:#5f6368;
      --border:#dadce0; --line:#eceff1;
      --accent:#0b57d0; --accent-bg:#e8f0fe; --ok:#137333; --ok-bg:#e6f4ea;
      --warn:#b06000; --warn-bg:#fef7e0; --err:#c5221f; --err-bg:#fce8e6;
      position:fixed; bottom:20px; left:20px; z-index:2147483647; width:284px;
      background:var(--bg); color:var(--fg); border:1px solid var(--border); border-radius:12px;
      box-shadow:0 6px 22px rgba(32,33,36,.18), 0 1px 3px rgba(32,33,36,.10);
      font-family:'Google Sans Text','Google Sans',Roboto,sans-serif; font-size:11.5px;
      overflow:hidden; user-select:none; box-sizing:border-box;
    }
    body.dxBr9d #${PANEL_ID} {
      --bg:#202124; --card:#2b2d31; --fg:#e8eaed; --muted:#9aa0a6;
      --border:#444746; --line:#333539;
      --accent:#8ab4f8; --accent-bg:rgba(138,180,248,.16); --ok:#81c995; --ok-bg:rgba(129,201,149,.16);
      --warn:#fdd663; --warn-bg:rgba(253,214,99,.16); --err:#f28b82; --err-bg:rgba(242,139,130,.18);
      box-shadow:0 10px 28px rgba(0,0,0,.6);
    }
    #${PANEL_ID}.alarming { border-color:var(--err); box-shadow:0 0 0 2px var(--err-bg), 0 8px 24px rgba(197,34,31,.25); }
    #${PANEL_ID}.minimized { width:auto; border-radius:999px; }
    #${PANEL_ID}.minimized .atm-body, #${PANEL_ID}.minimized .atm-alarm,
    #${PANEL_ID}.minimized .atm-status, #${PANEL_ID}.minimized .atm-ext,
    #${PANEL_ID}.minimized .atm-snd { display:none; }
    #${PANEL_ID}:not(.minimized) .atm-mini-timer { display:none; }
    #${PANEL_ID}:not(.minimized) .atm-mini-mute,
    #${PANEL_ID}:not(.alarming) .atm-mini-mute { display:none; }
    .atm-top { display:flex; align-items:center; gap:5px; padding:8px 8px 6px 11px; cursor:grab; }
    .atm-top:active { cursor:grabbing; }
    #${PANEL_ID}.minimized .atm-top { padding:8px 10px 8px 14px; gap:9px; }
    .atm-dot { width:8px; height:8px; border-radius:50%; background:var(--muted); flex-shrink:0; }
    #${PANEL_ID}.minimized .atm-dot { width:9px; height:9px; }
    .atm-dot.active { background:var(--ok); }
    .atm-dot.resumed { background:var(--accent); }
    .atm-dot.paused { background:var(--warn); }
    .atm-dot.warn { background:var(--err); }
    .atm-status { flex:1; min-width:0; font-size:11px; font-weight:600; color:var(--muted); white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }
    .atm-status.active { color:var(--ok); }
    .atm-status.resumed { color:var(--accent); }
    .atm-status.paused { color:var(--warn); }
    .atm-status.warn { color:var(--err); }
    .atm-mini-timer { font-variant-numeric:tabular-nums; font-size:16px; font-weight:700; color:var(--fg); letter-spacing:-.2px; line-height:1; }
    .atm-mini-timer.paused { color:var(--warn); }
    .atm-mini-timer.warn { color:var(--err); }
    .atm-pill {
      border-radius:999px; padding:2.5px 6px; font-size:10px; font-weight:600; cursor:pointer; flex-shrink:0;
      border:1px solid var(--border); background:transparent; color:var(--muted); line-height:1.25;
    }
    .atm-pill:hover { background:var(--card); color:var(--fg); }
    .atm-ext.on { background:var(--ok-bg); border-color:transparent; color:var(--ok); }
    .atm-snd.on { background:var(--accent-bg); border-color:transparent; color:var(--accent); }
    .atm-snd:not(.on) { text-decoration:line-through; opacity:.75; }
    .atm-mini-mute { background:var(--err); border-color:transparent; color:#fff; padding:3px 8px; }
    .atm-toggle {
      width:22px; height:22px; border:none; border-radius:50%; background:transparent; color:var(--muted);
      font-size:15px; font-weight:600; cursor:pointer; padding:0; flex-shrink:0;
      display:inline-flex; align-items:center; justify-content:center;
    }
    .atm-toggle:hover { background:var(--card); color:var(--fg); }
    .atm-alarm {
      display:none; align-items:center; justify-content:space-between; gap:8px;
      margin:0 10px 6px; padding:6px 9px; border-radius:8px;
      background:var(--err-bg); color:var(--err); font-size:11px; font-weight:600;
    }
    #${PANEL_ID}.alarming .atm-alarm { display:flex; }
    .atm-alarm-btn { border:none; border-radius:6px; padding:3px 8px; background:var(--err); color:#fff; font-size:10px; font-weight:600; cursor:pointer; flex-shrink:0; }
    .atm-hero { display:flex; align-items:center; justify-content:space-between; gap:8px; padding:2px 12px 9px; }
    .atm-timer { font-variant-numeric:tabular-nums; font-size:26px; font-weight:700; letter-spacing:-.5px; line-height:1.05; color:var(--fg); }
    .atm-timer.paused { color:var(--warn); }
    .atm-timer.warn { color:var(--err); }
    .atm-hero-r { display:flex; flex-direction:column; align-items:flex-end; gap:4px; flex-shrink:0; }
    .atm-lease { font-size:10.5px; font-weight:600; font-variant-numeric:tabular-nums; color:var(--muted); background:var(--card); padding:3px 7px; border-radius:6px; white-space:nowrap; }
    .atm-lease.warn { background:var(--warn-bg); color:var(--warn); }
    .atm-lease.err { background:var(--err-bg); color:var(--err); }
    .atm-fresh { display:none; border:none; background:var(--accent-bg); color:var(--accent); border-radius:6px; padding:2px 7px; font-size:9.5px; font-weight:600; cursor:pointer; }
    .atm-times { display:grid; grid-template-columns:1fr 1fr; gap:8px; padding:7px 12px 9px; border-top:1px solid var(--line); }
    .atm-kv { display:flex; flex-direction:column; gap:2px; }
    .atm-kv.r { text-align:right; }
    .atm-k { font-size:9.5px; font-weight:600; text-transform:uppercase; letter-spacing:.4px; color:var(--muted); }
    .atm-v { font-size:14px; font-weight:600; color:var(--fg); font-variant-numeric:tabular-nums; letter-spacing:-.2px; white-space:nowrap; }
    .atm-ctx { margin:0 10px 8px; padding:7px 10px; border-radius:8px; background:var(--card); display:flex; flex-direction:column; gap:3px; }
    .atm-queue { font-size:11.5px; font-weight:600; color:var(--fg); white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }
    .atm-queue.idle { color:var(--muted); font-weight:500; }
    .atm-id {
      border:none; background:transparent; padding:0; color:var(--muted);
      font-family:'Roboto Mono',monospace; font-size:10px; cursor:pointer; text-align:left;
      white-space:nowrap; overflow:hidden; text-overflow:ellipsis; max-width:100%;
    }
    .atm-id:hover { color:var(--accent); text-decoration:underline; }
    .atm-id.copied { color:var(--ok); text-decoration:none; }
    .atm-foot { display:flex; justify-content:space-between; padding:7px 12px 9px; border-top:1px solid var(--line); font-size:10.5px; font-weight:600; color:var(--muted); font-variant-numeric:tabular-nums; }
  `
    )
  );

  /* 5. Build UI */
  const ui = {};
  const panel = el("div", { id: PANEL_ID });
  if (prefs.minimized) panel.classList.add("minimized");

  const setPos = (left, top) => {
    const r = panel.getBoundingClientRect();
    panel.style.left =
      Math.max(8, Math.min(Math.max(8, window.innerWidth - r.width - 8), left)) + "px";
    panel.style.top =
      Math.max(8, Math.min(Math.max(8, window.innerHeight - r.height - 8), top)) + "px";
    panel.style.bottom = "auto";
  };

  const clampPos = () => {
    if (panel.style.bottom !== "auto") return;
    const r = panel.getBoundingClientRect();
    setPos(r.left, r.top);
  };

  ui.dot = el("span", {
    className: "atm-dot",
    title: `Reviewer: ${state.reviewer}`
  });

  ui.status = el(
    "span",
    { className: "atm-status", title: `Reviewer: ${state.reviewer}` },
    "Waiting for task"
  );

  ui.miniTimer = el("span", { className: "atm-mini-timer" }, "00:00:00");

  ui.miniMute = el(
    "button",
    { className: "atm-pill atm-mini-mute", onclick: () => stopAlarm(true) },
    "Mute"
  );

  const syncToggles = () => {
    ui.sndBtn.classList.toggle("on", state.soundEnabled);
    ui.sndBtn.title = state.soundEnabled
      ? "Sound: ON (click for silent notifications)"
      : "Sound: OFF (notifications only)";
    ui.autoExtBtn.classList.toggle("on", state.autoExtend);
    ui.autoExtBtn.title = `Auto-extend on 2h warning: ${state.autoExtend ? "ON" : "OFF"}`;
  };

  ui.sndBtn = el(
    "button",
    {
      className: "atm-pill atm-snd",
      onclick: () => {
        state.soundEnabled = !state.soundEnabled;
        savePrefs({ soundEnabled: state.soundEnabled });
        syncToggles();
        if (!state.soundEnabled && state.alarmLoop) {
          clearInterval(state.alarmLoop);
          state.alarmLoop = null;
        } else if (state.soundEnabled) {
          unlockAudio();
        }
      }
    },
    "Snd"
  );

  ui.autoExtBtn = el(
    "button",
    {
      className: "atm-pill atm-ext",
      onclick: () => {
        state.autoExtend = !state.autoExtend;
        savePrefs({ autoExtend: state.autoExtend });
        syncToggles();
      }
    },
    "Ext"
  );

  syncToggles();

  const toggleMin = () => {
    const isMin = panel.classList.toggle("minimized");
    ui.toggleBtn.textContent = isMin ? "+" : "−";
    savePrefs({ minimized: isMin });
    clampPos();
  };

  ui.toggleBtn = el(
    "button",
    { className: "atm-toggle", title: "Minimize / Expand", onclick: toggleMin },
    prefs.minimized ? "+" : "−"
  );

  ui.top = el(
    "div",
    { className: "atm-top" },
    ui.dot,
    ui.status,
    ui.miniTimer,
    ui.miniMute,
    ui.sndBtn,
    ui.autoExtBtn,
    ui.toggleBtn
  );

  ui.top.addEventListener("dblclick", (e) => {
    if (!e.target.closest("button")) toggleMin();
  });

  ui.alarmTxt = el(
    "span",
    { style: "overflow:hidden;text-overflow:ellipsis;white-space:nowrap" },
    ""
  );

  ui.alarmBar = el(
    "div",
    { className: "atm-alarm" },
    ui.alarmTxt,
    el(
      "button",
      { className: "atm-alarm-btn", onclick: () => stopAlarm(true) },
      "Mute"
    )
  );

  ui.timer = el("div", { className: "atm-timer" }, "00:00:00");

  ui.lease = el(
    "span",
    { className: "atm-lease", title: "Current session lease time" },
    "Lease —"
  );

  ui.freshBtn = el(
    "button",
    {
      className: "atm-fresh",
      title: "Reset AHT timer to 00:00:00 (keeps lease clock)",
      onclick: () => {
        if (
          !state.itemId ||
          !confirm(`Reset AHT timer to 00:00:00 for ${state.itemId}?`)
        ) {
          return;
        }
        const now = Date.now();
        /* Reset the state to a fresh task, but keep the lease clock running */
        const { record } = getOrCreateTask(
          {
            id: state.itemId,
            taskId: state.taskId,
            rev: state.revisionId,
            queue: state.queueId
          },
          true
        );
        Object.assign(state, {
          startedDate: record.startedDate,
          startedTime: record.startedTime,
          baseMs: 0,
          priorMs: 0,
          sessionStartMs: now,
          fetchCount: 1,
          isRefetched: false,
          isPaused: false,
          lastSec: -1,
          lastLeaseSec: -1
        });
        const leaseMs = getLeaseMs();
        resetAlarms(0, Math.floor((leaseMs || 0) / 1000), state.isExtended);
        setStatus("Active · #1 (Fresh)", "active", false);
        syncCard();
        syncTimer(0, leaseMs, "");
      }
    },
    "Fresh?"
  );

  ui.start = el("span", { className: "atm-v" }, "—");
  ui.sub = el("span", { className: "atm-v" }, state.stats.lastSub || "—");
  ui.queue = el("div", { className: "atm-queue idle" }, "No active queue");

  ui.itemBtn = el(
    "button",
    {
      className: "atm-id",
      title: "Click to copy Item ID",
      onclick: () => {
        if (!state.itemId) return;
        navigator.clipboard?.writeText(state.itemId).catch(() => {});
        ui.itemBtn.classList.add("copied");
        ui.itemBtn.textContent = "Copied ID ✓";
        clearTimeout(state.copyTimer);
        state.copyTimer = setTimeout(() => {
          ui.itemBtn.classList.remove("copied");
          ui.itemBtn.textContent = state.itemId ? `ID: ${state.itemId}` : "ID: —";
        }, 1000);
      }
    },
    "ID: —"
  );

  ui.done = el("span", {}, "");
  ui.avg = el("span", {}, "");

  const body = el(
    "div",
    { className: "atm-body" },
    el(
      "div",
      { className: "atm-hero" },
      ui.timer,
      el("div", { className: "atm-hero-r" }, ui.lease, ui.freshBtn)
    ),
    el(
      "div",
      { className: "atm-times" },
      el(
        "div",
        { className: "atm-kv" },
        el("span", { className: "atm-k" }, "Started"),
        ui.start
      ),
      el(
        "div",
        { className: "atm-kv r" },
        el("span", { className: "atm-k" }, "Last Sub"),
        ui.sub
      )
    ),
    el("div", { className: "atm-ctx" }, ui.queue, ui.itemBtn),
    el("div", { className: "atm-foot" }, ui.done, ui.avg)
  );

  panel.append(ui.top, ui.alarmBar, body);
  (document.body || document.documentElement).appendChild(panel);
  if (prefs.left != null && prefs.top != null) setPos(prefs.left, prefs.top);

  /* 6. Dragging */
  let drag = null;

  ui.top.addEventListener("mousedown", (e) => {
    if (e.target.closest("button")) return;
    const r = panel.getBoundingClientRect();
    drag = {
      sx: e.clientX,
      sy: e.clientY,
      ox: r.left,
      oy: r.top,
      moved: false
    };
  });

  window.addEventListener("mousemove", (e) => {
    if (!drag) return;
    const dx = e.clientX - drag.sx;
    const dy = e.clientY - drag.sy;
    if (!drag.moved && Math.hypot(dx, dy) < 3) return;
    drag.moved = true;
    setPos(drag.ox + dx, drag.oy + dy);
  });

  window.addEventListener("mouseup", () => {
    if (!drag) return;
    const moved = drag.moved;
    drag = null;
    if (moved) {
      const r = panel.getBoundingClientRect();
      savePrefs({ left: Math.round(r.left), top: Math.round(r.top) });
    }
  });

  window.addEventListener("resize", clampPos);

  /* 7. Render Helpers */
  const setStatus = (text, mode = "", showFresh = false) => {
    ui.dot.className = "atm-dot" + (mode ? " " + mode : "");
    ui.status.className = "atm-status" + (mode ? " " + mode : "");
    ui.status.textContent = text;
    ui.status.title = `${text} (${state.reviewer})`;
    ui.freshBtn.style.display = showFresh ? "inline-block" : "none";
  };

  const restoreStatus = () => {
    if (!state.itemId) return setStatus("Waiting for task", "", false);
    if (state.isPaused) {
      return setStatus(`Paused · ${fmtDur(state.baseMs)}`, "paused", false);
    }
    if (state.priorMs > 0) {
      return setStatus(
        `${state.isRefetched ? "Refetched" : "Resumed"} #${state.fetchCount} (+${fmtDur(state.priorMs)})`,
        "resumed",
        true
      );
    }
    setStatus(`Active · #${state.fetchCount}`, "active", state.fetchCount > 1);
  };

  const syncStats = () => {
    if (state.stats.date !== getDateStr()) state.stats = loadDailyStats();
    const avgMs =
      state.stats.count > 0
        ? Math.round(state.stats.totalMs / state.stats.count)
        : 0;
    ui.done.textContent = `Done (${state.stats.date.slice(0, 5)}): ${state.stats.count}`;
    ui.avg.textContent = `Avg ${avgMs ? fmtDur(avgMs) : "00:00:00"}`;
    ui.sub.textContent = state.stats.lastSub || "—";
  };

  const syncCard = () => {
    const hasTask = Boolean(state.itemId);
    ui.queue.textContent = hasTask ? state.queueId || "—" : "No active queue";
    ui.queue.className = "atm-queue" + (hasTask ? "" : " idle");
    ui.queue.title = hasTask ? state.queueId : "";
    ui.itemBtn.textContent = hasTask ? `ID: ${state.itemId}` : "ID: —";
    ui.itemBtn.title = hasTask ? `${state.itemId} (Click to copy)` : "";
    ui.start.textContent = state.startedTime || "—";
  };

  const syncTimer = (totalMs, leaseMs = null, mode = undefined) => {
    ui.timer.textContent = ui.miniTimer.textContent = fmtDur(totalMs);
    if (mode !== undefined) {
      ui.timer.className = "atm-timer" + (mode ? " " + mode : "");
      ui.miniTimer.className = "atm-mini-timer" + (mode ? " " + mode : "");
    }
    if (leaseMs == null) {
      ui.lease.textContent = "Lease —";
      ui.lease.className = "atm-lease";
    } else {
      const rem = (state.isExtended ? 10800 : 7200) - Math.floor(leaseMs / 1000);
      ui.lease.textContent = `Lease ${fmtDur(leaseMs)}`;
      ui.lease.className =
        "atm-lease" + (rem <= 300 ? " err" : rem <= 600 ? " warn" : "");
    }
  };

  syncStats();

  /* 8. Audio & Alarms */
  const unlockAudio = () => {
    try {
      const Ctx = window.AudioContext || window.webkitAudioContext;
      if (!Ctx) return null;
      if (!audioCtx || audioCtx.state === "closed") audioCtx = new Ctx();
      if (audioCtx.state === "suspended") audioCtx.resume().catch(() => {});
      return audioCtx;
    } catch (e) {
      return null;
    }
  };

  unlockAudio();
  ["pointerdown", "keydown"].forEach((ev) =>
    window.addEventListener(ev, unlockAudio, { capture: true, passive: true })
  );

  const playTone = (short = false) => {
    if (!state.soundEnabled) return;
    try {
      const ctx = unlockAudio();
      if (!ctx) return;
      const notes = short
        ? [
            [659.25, 0],
            [880, 0.25]
          ]
        : [
            [659.25, 0],
            [554.37, 0.55],
            [622.25, 1.1],
            [415.3, 1.65]
          ];
      notes.forEach(([f, off]) => {
        [
          [1, 0.45, 1.8],
          [2, 0.25, 1.4],
          [2.76, 0.18, 0.9]
        ].forEach(([m, g, d]) => {
          const osc = ctx.createOscillator();
          const gain = ctx.createGain();
          osc.type = "sine";
          osc.frequency.setValueAtTime(f * m, ctx.currentTime + off);
          gain.gain.setValueAtTime(g, ctx.currentTime + off);
          gain.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + off + d);
          osc.connect(gain);
          gain.connect(ctx.destination);
          osc.start(ctx.currentTime + off);
          osc.stop(ctx.currentTime + off + d);
        });
      });
    } catch (e) {}
  };

  const stopAlarm = (restoreUI = true) => {
    const wasAlarming = panel.classList.contains("alarming");
    clearInterval(state.alarmLoop);
    clearTimeout(state.alarmTimeout);
    state.alarmLoop = state.alarmTimeout = null;
    panel.classList.remove("alarming");
    if (state.activeNotif) {
      state.activeNotif.onclose = null;
      state.activeNotif.onclick = null;
      state.activeNotif.close();
      state.activeNotif = null;
    }
    if (restoreUI && wasAlarming) {
      restoreStatus();
      syncTimer(getTotalMs(), getLeaseMs(), state.isPaused ? "paused" : "");
    }
  };

  const triggerAlarm = (title, bodyText) => {
    stopAlarm(false);
    if (state.soundEnabled) {
      playTone(false);
      state.alarmLoop = setInterval(() => playTone(false), 2200);
    }
    state.alarmTimeout = setTimeout(() => stopAlarm(true), ALARM_AUTO_STOP_MS);
    ui.alarmTxt.textContent = title;
    panel.classList.add("alarming");
    syncTimer(getTotalMs(), getLeaseMs(), "warn");
    setStatus(title, "warn", false);
    if ("Notification" in window && Notification.permission === "granted") {
      try {
        state.activeNotif = new Notification(title, {
          body: bodyText,
          silent: !state.soundEnabled
        });
        state.activeNotif.onclick = () => {
          stopAlarm(true);
          window.focus();
        };
        state.activeNotif.onclose = () => stopAlarm(true);
      } catch (e) {}
    }
  };

  const handleExtend = (isAuto = false, countdownStr = "") => {
    stopAlarm(false);
    state.isExtended = true;
    state.alarms.lease115 = true;
    state.alarms.domExtend = false;
    const remSec = parseCountdownSec(countdownStr);
    const targetElapsed = remSec != null ? Math.max(0, 7200 - remSec) : 7200;
    const curSec = Math.floor((getLeaseMs() || 0) / 1000);
    if (state.leaseStartMs && curSec < targetElapsed - 60) {
      state.leaseStartMs = Date.now() - targetElapsed * 1000;
    }
    if (isAuto) playTone(true);
    syncTimer(getTotalMs(), getLeaseMs(), state.isPaused ? "paused" : "");
    setStatus(
      isAuto ? "Auto-Extended" : "Extended",
      "active",
      state.priorMs > 0 || state.fetchCount > 1
    );
    setTimeout(() => {
      if (!panel.classList.contains("alarming") && state.itemId) restoreStatus();
    }, 4000);
  };

  /* 9. Google Sheets Sync */
  const submitData = (dateStr, subTime, durationStr, elapsedMs) => {
    if (!API_URL || API_URL.includes("YOUR_APP")) {
      return void setStatus("Script URL Missing", "warn");
    }
    setStatus("Syncing...", "paused");
    const payload = {
      sheetName: "Kryponite",
      date: dateStr,
      itemId: state.itemId,
      revisionId: state.revisionId,
      timeStarted: state.startedTime,
      timeSubmitted: subTime,
      totalTime: durationStr,
      reviewer: state.reviewer,
      queue: state.queueId
    };
    try {
      const frameName = "__athenaSubmitFrame";
      const container = document.body || document.documentElement;
      if (!document.getElementById(frameName)) {
        container.appendChild(
          el("iframe", {
            name: frameName,
            id: frameName,
            style: "display:none"
          })
        );
      }
      const form = el("form", {
        method: "POST",
        action: API_URL,
        target: frameName,
        style: "display:none"
      });
      Object.entries(payload).forEach(([k, v]) =>
        form.appendChild(el("input", { type: "hidden", name: k, value: v ?? "" }))
      );
      container.appendChild(form);
      form.submit();
      setTimeout(() => form.remove(), 2000);

      state.stats = loadDailyStats();
      state.stats.count += 1;
      state.stats.totalMs += Math.max(0, elapsedMs);
      state.stats.lastSub = subTime;
      writeJSON(STATS_PREFIX + state.stats.date, state.stats);
      syncStats();

      setStatus(`Saved · ${durationStr}`, "active");
      clearTimeout(state.savedResetTimer);
      state.savedResetTimer = setTimeout(() => {
        if (!state.itemId && !panel.classList.contains("alarming")) {
          restoreStatus();
        }
      }, 5000);
    } catch (e) {
      setStatus("Sync Error", "warn");
    }
  };

  /* 10. DOM Scrapers (No URL-ID Fallback -> Zero Ghost Tasks) */

  const isVisible = (node) => {
    if (!node) return false;
    const r = node.getBoundingClientRect();
    if (r.width <= 0 || r.height <= 0) return false;
    const s = window.getComputedStyle(node);
    return (
      s.display !== "none" &&
      s.visibility !== "hidden" &&
      parseFloat(s.opacity) > 0
    );
  }; /* check: check if a node is visible in the DOM and does not determine whether the element is inside the visible viewport or covered by another element */

  const checkExpirationDialog = () => {
    for (const dlg of document.querySelectorAll('[role="dialog"]')) {
      if (!isVisible(dlg)) continue;
      const heading = dlg.querySelector('[jsname="YASyvd"], .PNenzf');
      const cdNode = dlg.querySelector('span[jsname="nLpJke"]');
      if (
        !cdNode &&
        (!heading || !/Reservation Expiration Warning/i.test(heading.textContent))
      ) {
        continue;
      }
      let extendBtn = null;
      for (const b of dlg.querySelectorAll('button[jsname="LgbsSe"], button')) {
        const lbl = (
          b.querySelector('[jsname="V67aGc"]')?.textContent ||
          b.textContent ||
          ""
        ).trim();
        if (/^extend$/i.test(lbl) && isVisible(b)) {
          extendBtn = b;
          break;
        }
      }
      return { countdown: cdNode?.textContent?.trim() || "", extendBtn };
    }
    return null;
  };

  const scrapeTask = () => {
    const path = location.pathname;
    if (
      /^\/athena(\/(lookup|filtered_queues|queues|decks|controllers|workflows|classifiers|preferences|editable_tasks))?\/?$/.test(
        path
      )
    ) {
      return null;
    }

    const urlQueue = path.match(/\/queue\/([^/]+)/)?.[1];
    const urlTaskId = safeDecode(path).match(/\/task\/([^/?#]+)/)?.[1] || null;
    const fallbackQueue = urlQueue ? safeDecode(urlQueue) : "—";

    const rawViews = Array.from(
      document.querySelectorAll("body > c-wiz, c-wiz.SSPGKf")
    ).reverse();
    const views = rawViews.length ? rawViews : [document.body];
    const ordered = [
      ...views.filter((v) => v.getAttribute("aria-hidden") !== "true"),
      ...views.filter((v) => v.getAttribute("aria-hidden") === "true")
    ];

    for (const view of ordered) {
      if (!view || window.getComputedStyle(view).display === "none") continue;
      const uq = view.getElementsByClassName("UqOYud");
      if (uq.length >= 2 && isVisible(uq[1])) {
        const id = uq[1].innerText?.trim();
        if (id && !["N/A", "—", "-", ""].includes(id)) {
          const crumb = view.getElementsByClassName("K1qYte")[1]?.innerText?.trim();
          const queue =
            crumb && !["Lookup", "Custom Review", "—"].includes(crumb)
              ? crumb
              : fallbackQueue !== "—"
                ? fallbackQueue
                : crumb || "—";
          return {
            id,
            taskId: urlTaskId,
            rev: uq[9]?.innerText?.trim() || "N/A",
            queue
          };
        }
      }
    }
    return null;
  };

  /* 11. Lifecycle Controls */
  const pauseTask = () => {
    if (!state.itemId || state.isPaused) return;
    state.baseMs = getTotalMs();
    state.sessionStartMs = null;
    state.leaseStartMs = null;
    state.isExtended = false;
    state.isPaused = true;
    saveProgress();
    syncTimer(state.baseMs, null, "paused");
    restoreStatus();
  };

  const resetActiveState = () => {
    stopAlarm(false);
    Object.assign(state, {
      itemId: null,
      taskId: null,
      revisionId: "—",
      queueId: "—",
      startedDate: "—",
      startedTime: "—",
      baseMs: 0,
      priorMs: 0,
      sessionStartMs: null,
      leaseStartMs: null,
      isExtended: false,
      fetchCount: 1,
      isRefetched: false,
      isPaused: false,
      isSubmitting: false,
      lastSec: -1,
      lastLeaseSec: -1
    });
    resetAlarms(0, 0, false);
    syncCard();
    syncTimer(0, null, "");
  };

  window.addEventListener("pagehide", saveProgress);
  window.addEventListener("storage", (e) => {
    if (e.key?.startsWith(STATS_PREFIX)) {
      state.stats = loadDailyStats();
      syncStats();
    }
  });

  if (!window.__tabsReloadGuard) {
    window.__tabsReloadGuard = 1;
    document.addEventListener(
      "keydown",
      (e) => {
        if (!state.itemId || state.isPaused) return;
        if (
          e.key === "F5" ||
          ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "r")
        ) {
          e.preventDefault();
          e.stopImmediatePropagation();
        }
      },
      true
    );
    window.addEventListener(
      "beforeunload",
      (e) => {
        saveProgress();
        if (state.itemId && !state.isPaused) {
          e.preventDefault();
          e.returnValue = "";
        }
      },
      true
    );
    document
      .querySelectorAll('meta[http-equiv="refresh" i]')
      .forEach((n) => n.remove());
  }

  if ("Notification" in window && Notification.permission === "default") {
    try {
      const p = Notification.requestPermission();
      if (p && typeof p.catch === "function") p.catch(() => {});
    } catch (e) {}
  }

  /* 12. Unified Loop (500ms) */
  setInterval(() => {
    if (!isAthena() || state.isSubmitting) return;

    const dlg = checkExpirationDialog();
    if (dlg) {
      if (
        state.autoExtend &&
        dlg.extendBtn &&
        Date.now() - state.lastAutoExtMs > 4000
      ) {
        state.lastAutoExtMs = Date.now();
        dlg.extendBtn.click();
        handleExtend(true, dlg.countdown);
      } else if (!state.autoExtend) {
        const cd = dlg.countdown ? ` (${dlg.countdown})` : "";
        if (!state.alarms.domExtend) {
          state.alarms.domExtend = true;
          triggerAlarm(
            `CLICK EXTEND!${cd}`,
            `Reservation expires in ${dlg.countdown || "seconds"}!`
          );
        } else {
          ui.alarmTxt.textContent = ui.status.textContent = `CLICK EXTEND!${cd}`;
        }
      }
    } else if (state.alarms.domExtend) {
      state.alarms.domExtend = false;
      stopAlarm(true);
    }

    const task = scrapeTask();
    if (!task) {
      if (!state.emptySinceMs) state.emptySinceMs = Date.now();
      const emptyFor = Date.now() - state.emptySinceMs;
      if (state.lastSubmittedId && emptyFor >= 4000) {
        state.lastSubmittedId = state.lastSubmittedTaskId = null;
      }
      if (state.itemId && !state.isPaused && emptyFor >= 2000) pauseTask();
      return;
    }

    state.emptySinceMs = null;
    if (task.taskId && isSubmitted(task.taskId)) return;
    if (task.id === state.lastSubmittedId) {
      if (
        !(
          task.taskId &&
          state.lastSubmittedTaskId &&
          task.taskId !== state.lastSubmittedTaskId
        )
      ) {
        return;
      }
    }
    if (state.lastSubmittedId && task.id !== state.lastSubmittedId) {
      state.lastSubmittedId = state.lastSubmittedTaskId = null;
    }

    if (task.id === state.itemId && state.isPaused) {
      clearTimeout(state.savedResetTimer);
      const now = Date.now();
      const sameAssign = Boolean(
        task.taskId && state.taskId && task.taskId === state.taskId
      );
      Object.assign(state, {
        isPaused: false,
        sessionStartMs: now,
        leaseStartMs: now,
        isExtended: false,
        priorMs: state.baseMs,
        taskId: task.taskId || state.taskId,
        lastSec: -1,
        lastLeaseSec: -1,
        fetchCount: sameAssign ? state.fetchCount : state.fetchCount + 1,
        isRefetched: !sameAssign
      });
      resetAlarms(Math.floor(state.baseMs / 1000), 0, false);
      if (task.rev !== "N/A") state.revisionId = task.rev;
      if (task.queue !== "—") state.queueId = task.queue;
      restoreStatus();
      syncCard();
      syncTimer(state.baseMs, 0, "");
    } else if (task.id !== state.itemId) {
      clearTimeout(state.savedResetTimer);
      if (state.itemId && !state.isPaused) saveProgress();
      stopAlarm(false);
      const now = Date.now();
      /* New task detected */
      const { record, isResumed, sameAssign } = getOrCreateTask(task, false);
      Object.assign(state, {
        itemId: record.id,
        taskId: record.taskId,
        revisionId: record.rev,
        queueId: record.queue,
        startedDate: record.startedDate,
        startedTime: record.startedTime,
        baseMs: record.accumulatedMs || 0,
        priorMs: isResumed ? record.accumulatedMs || 0 : 0,
        sessionStartMs: now,
        leaseStartMs: now,
        isExtended: false,
        fetchCount: record.fetchCount || 1,
        isRefetched: isResumed && !sameAssign,
        isPaused: false,
        lastSec: -1,
        lastLeaseSec: -1
      });
      resetAlarms(Math.floor(state.baseMs / 1000), 0, false);
      restoreStatus();
      syncCard();
      syncTimer(state.baseMs, 0, "");
    } else {
      let changed = false;
      if (state.revisionId === "N/A" && task.rev !== "N/A") {
        state.revisionId = task.rev;
        changed = true;
      }
      if (state.queueId === "—" && task.queue !== "—") {
        state.queueId = task.queue;
        changed = true;
      }
      if (!state.taskId && task.taskId) state.taskId = task.taskId;
      if (changed) syncCard();
    }

    if (state.itemId && !state.isPaused) {
      const totalMs = getTotalMs();
      const leaseMs = getLeaseMs();
      const totalSec = Math.floor(totalMs / 1000);
      const leaseSec = Math.floor((leaseMs || 0) / 1000);

      if (totalSec !== state.lastSec || leaseSec !== state.lastLeaseSec) {
        const shouldSave = totalSec !== state.lastSec;
        state.lastSec = totalSec;
        state.lastLeaseSec = leaseSec;
        syncTimer(totalMs, leaseMs);
        if (shouldSave) saveProgress();

        if (totalSec >= AHT_TARGET_SEC && !state.alarms.aht47) {
          state.alarms.aht47 = true;
          triggerAlarm(
            "47m AHT Reached!",
            "Total active review time reached 47 minutes."
          );
        }
        if (!state.isExtended && leaseSec >= 6900 && !state.alarms.lease115) {
          state.alarms.lease115 = true;
          triggerAlarm(
            "1h 55m: Extend Soon!",
            "2-hour reservation expires in 5 minutes."
          );
        }
        if (leaseSec >= 10500 && !state.alarms.lease175) {
          state.alarms.lease175 = true;
          triggerAlarm(
            "2h 55m: Hard Expiry!",
            "3-hour task reservation expires in 5 minutes."
          );
        }
      }
    }
  }, 500);

  /* 13. Click Listener (Manual Extend, Cancel & Submit) */
  window.addEventListener(
    "click",
    (e) => {
      const btn = e.target.closest('button, [role="button"]');
      if (btn?.closest("#" + PANEL_ID)) return;
      const txt = (
        btn?.querySelector('[jsname="V67aGc"]')?.textContent ||
        btn?.innerText ||
        ""
      ).trim();

      if (btn) {
        const dlg = btn.closest('[role="dialog"]');
        if (e.isTrusted && dlg && /^extend$/i.test(txt)) {
          const cd =
            dlg.querySelector('span[jsname="nLpJke"]')?.textContent?.trim() || "";
          return void handleExtend(false, cd);
        }
        if (dlg && /^cancel$/i.test(txt)) return void stopAlarm(true);
      }

      const submitWidget = e.target.closest(
        '[widgetid="labelPickerSubmitButton"]'
      );
      const actualBtn = submitWidget
        ? submitWidget.querySelector("button") || submitWidget
        : btn;
      const isDisabled = Boolean(
        actualBtn?.disabled ||
          actualBtn?.getAttribute("aria-disabled") === "true" ||
          submitWidget?.getAttribute("aria-disabled") === "true"
      );
      const isTaskActive = Boolean(state.itemId && !state.isPaused);
      const isSubmit =
        !isDisabled &&
        Boolean(
          submitWidget ||
            (isTaskActive &&
              btn &&
              !btn.closest('[role="dialog"]') &&
              (txt === "Submit" ||
                btn.getAttribute("jsname") === "labelPickerSubmitButton"))
        );

      if (isSubmit && !state.isSubmitting) {
        stopAlarm(false);
        if (!state.itemId) {
          const fb = scrapeTask();
          if (fb) {
            const { record } = getOrCreateTask(fb, false); /* ensure record exists */
            Object.assign(state, {
              itemId: record.id,
              taskId: record.taskId,
              revisionId: record.rev,
              queueId: record.queue,
              startedDate: record.startedDate,
              startedTime: record.startedTime,
              baseMs: record.accumulatedMs || 0
            });
          }
        }
        if (!state.itemId) return;

        state.isSubmitting = true;
        const subId = state.itemId;
        const subTaskId = state.taskId;
        const totalMs = getTotalMs();
        const now = new Date();
        const dateStr =
          state.startedDate !== "—" ? state.startedDate : getDateStr(now);

        state.lastSubmittedId = subId;
        state.lastSubmittedTaskId = subTaskId;
        markSubmitted(subTaskId);
        submitData(dateStr, getTimeStr(now), fmtDur(totalMs), totalMs);
        updateStore((store) => {
          delete store[subId];
        });
        resetActiveState();
      }
    },
    true
  );

  const _metadata = ["2026-auth", "cG90dGFyYWh1bA=="]; /* don't remove watermark */
})();