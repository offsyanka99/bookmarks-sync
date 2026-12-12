/**
 * Shared UI copy for popup + options.
 */

export const BROWSER_LABELS = {
  brave: 'Brave',
  chrome: 'Chrome',
  firefox: 'Firefox',
  edge: 'Edge',
  chromium: 'Chromium',
  safari: 'Safari',
};

export function browserLabel(browser) {
  return BROWSER_LABELS[browser] || browser || 'Browser';
}

/** Footer line: "Firefox · self-hosted · v0.9.0" */
export function footerLine({ browser, version }) {
  return `${browserLabel(browser)} · self-hosted · v${version || '—'}`;
}

export const FAILSAFE_TITLE = 'Sync refused';
export const FAILSAFE_LEAD =
  'This run would delete a large share of bookmarks. Details below.';
export const FAILSAFE_HINT =
  'Override for this run only, or cancel and use Download / Upload deliberately.';
export const FAILSAFE_CANCEL = 'Cancel';
export const FAILSAFE_OVERRIDE = 'Override & sync';
export const FAILSAFE_OVERRIDING = 'Syncing…';

export const BTN_SYNC = 'Sync now';
export const BTN_SYNCING = 'Syncing…';
export const BTN_TEST = 'Test connection';
export const BTN_SHOW_KEY = 'Show key';
export const BTN_HIDE_KEY = 'Hide key';

export const DIAG_TITLE = 'Diagnostics';
export const DIAG_ENABLE = 'Enable debug logging';
export const DIAG_NOTE =
  'Logs stay on this device and are not sent automatically. They omit API keys, bookmark URLs, and bookmark titles. Errors are kept even when this is off. Copy and Download export the full log.';
export const DIAG_LEVEL = 'Level';
export const DIAG_REFRESH = 'Refresh';
export const DIAG_COPY = 'Copy';
export const DIAG_DOWNLOAD = 'Download';
export const DIAG_CLEAR = 'Clear';
export const DIAG_EMPTY = 'No log entries.';
export const DIAG_CLEAR_CONFIRM = 'Clear diagnostic logs on this device?';
export const DIAG_COPIED = 'Copied the full log.';
export const DIAG_DOWNLOADED = 'Downloaded the full log.';
export const DIAG_CLEARED = 'Logs cleared.';
export const DIAG_COPY_FAILED = 'Could not copy the log.';
export const DIAG_SAVE_FAILED = 'Could not save debug logging.';
export const DIAG_LEVELS = [
  { value: 'all', label: 'All levels' },
  { value: 'debug', label: 'Debug and above' },
  { value: 'info', label: 'Info and above' },
  { value: 'warn', label: 'Warnings and above' },
  { value: 'error', label: 'Errors only' },
];
