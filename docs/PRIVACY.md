# Privacy Policy — Bookmarks Sync

**Browser extension** (Chrome, Brave, Firefox)  
**Last updated:** 12 December 2026  
**Project:** https://github.com/offsyanka99/bookmarks-sync

## Single purpose

This extension syncs the user’s browser bookmarks with a **self-hosted Bookmarks Sync server** that the user (or their administrator) configures.

## Does this extension collect user data?

**Yes.** It handles bookmark data and connection settings so sync can work. It does **not** send that data to the extension developer by default, and it does not include advertising or third-party analytics.

## What data is handled

- **Bookmarks** — titles, URLs, folders, and order. Read from the browser and sent to *your* server when you sync.
- **API base URL and API key** — stored only in this browser’s extension storage so the extension can reach your server.
- **Sync settings** — strategy, intervals, failsafe options, and local matching preferences (e.g. match-by-URL); stored in extension storage on this device.
- **Technical labels** — optional request headers (e.g. browser name, extension version) sent only to your configured server for its own logs.
- **Diagnostic logs (optional)** — off unless you enable “Debug logging” in the extension options. The extension then stores a local log of sync steps (counts, ids, durations, HTTP status codes, and error codes) in this browser’s extension storage. Error entries are stored even when debug logging is off. Logs are not sent to your server or to the extension developer unless you copy or download them yourself. They do not include your API key, bookmark URLs, or bookmark titles. A downloaded report includes the API base URL you configured and the extension version, and it still omits the API key.

## Where data goes

- **On this device:** settings, the API key, and optional diagnostic logs in the browser’s extension storage. Logs stay on this device unless you copy or download them.
- **On the network:** only to the API base URL *you enter* (your self-hosted server).
- **Not to the developer:** the extension author does not operate a default cloud that receives your bookmarks or API keys.

## What we do not do

- We do not sell user data.
- We do not use bookmarks for advertising.
- We do not require an account with the extension developer.
- We do not ship built-in analytics or crash reporting to third parties.
- We do not upload diagnostic logs automatically.

## Permissions and network access

The extension may request optional host access for the origin of the API URL you configure. That access is used only to call your Bookmarks Sync server (for example health checks and bookmark sync APIs).

## Server you run

If you host the Bookmarks Sync server, that server stores bookmarks under *your* access control, backup, and retention practices. This policy covers the browser extension; your server deployment is your responsibility.

## Contact

Questions and issues: https://github.com/offsyanka99/bookmarks-sync/issues
