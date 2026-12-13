# Athena Task Monitor

Athena Task Monitor is a browser bookmarklet that adds a floating task timer and alert panel to the Google Athena interface.

## Features

- Tracks active task time and task lease time.
- Displays the queue, item ID, start time, and last submission time.
- Records daily completed-task counts and average task duration.
- Copies the current item ID with one click.
- Plays alerts for AHT, lease warnings, and reservation expiration.
- Can automatically extend a reservation when enabled.
- Resumes task state across page reloads and keeps the panel position.
- Optionally submits task metrics to a configured Google Apps Script.

## Requirements

- A modern desktop browser.
- Access to `https://google-admin.corp.google.com/athena`.
- A configured Google Apps Script endpoint for sheet synchronization.

The bookmarklet intentionally exits unless the current host and Athena path match.

## Installation

1. Open `athena.js` and copy its complete contents.
2. Create a new bookmark in your browser.
3. Set the bookmark URL to the copied script.
4. Open an Athena task page and run the bookmark.

If the script has been updated locally, copy the new contents again so the bookmark uses the latest version.

## Usage

After loading the script, the floating monitor appears in the lower-right area of the Athena page.

- Drag the header to move the panel.
- Use `−` to minimize or `+` to restore it.
- Click the item ID to copy it to the clipboard.
- Use the alarm controls to mute or stop active alarms.
- Use the displayed **Fresh** control to reset the current task tracking state when needed.

The monitor separates active task time from lease time and pauses while the task is no longer visible on the page.

## Google Sheets synchronization

When a task is submitted, the bookmarklet sends the following fields to the configured Apps Script endpoint:

- `sheetName`
- `date`
- `itemId`
- `revisionId`
- `timeStarted`
- `timeSubmitted`
- `totalTime`
- `reviewer`
- `queue`

To use another endpoint or sheet, update `API_URL` and `sheetName` near the top of [`athena.js`](/workspaces/athena-tester/athena.js).

The script stores preferences and task records in browser storage. Submitted task IDs are stored in session storage, while daily task statistics are kept in local storage.
