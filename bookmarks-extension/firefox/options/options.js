import { getSettings, saveSettings, saveMeta, clearSyncState } from '../lib/storage.js';
import { clearLogs, exportLogs, getLogs, initDebugLog, log, setLoggingEnabled } from '../lib/debugLog.js';
import { reconcileAccount } from '../lib/sync.js';
import {
  requestHostPermission,
  apiOriginPattern,
  hostPermissionPatterns,
  hasHostPermission,
  probeHealth,
  getInfo,
  listBookmarks,
  ApiError,
} from '../lib/api.js';
import { normalizeTimeFormat } from '../lib/formatDateTime.js';
import { getClientInfo } from '../lib/clientInfo.js';
import {
  browserLabel,
  BTN_SHOW_KEY,
  BTN_HIDE_KEY,
  DIAG_TITLE,
  DIAG_ENABLE,
  DIAG_NOTE,
  DIAG_LEVEL,
  DIAG_REFRESH,
  DIAG_COPY,
  DIAG_DOWNLOAD,
  DIAG_CLEAR,
  DIAG_EMPTY,
  DIAG_CLEAR_CONFIRM,
  DIAG_COPIED,
  DIAG_DOWNLOADED,
  DIAG_CLEARED,
  DIAG_COPY_FAILED,
  DIAG_SAVE_FAILED,
  DIAG_LEVELS,
} from '../lib/uiStrings.js';

const LEVEL_RANK = { debug: 10, info: 20, warn: 30, error: 40 };
const debugLoggingInput = document.getElementById('debugLogging');
const logLevel = document.getElementById('log-level');
const logView = document.getElementById('log-view');
const logMeta = document.getElementById('log-meta');
const logMsg = document.getElementById('log-msg');
let cachedLogs = [];

const form = document.getElementById('form');
const msg = document.getElementById('msg');
const testResult = document.getElementById('test-result');
const btnToggleKey = document.getElementById('btn-toggle-key');
const btnTest = document.getElementById('btn-test');
const apiKeyInput = document.getElementById('apiKey');
const timeBasedSync = document.getElementById('timeBasedSync');
const intervalField = document.getElementById('interval-field');

function showMsg(text, kind) {
  msg.hidden = !text;
  msg.textContent = text || '';
  msg.classList.remove('ok', 'error');
  if (kind) msg.classList.add(kind);
}

/** Connection probe result sits under Test connection (always in view). */
function showTestResult(text, kind) {
  if (!testResult) {
    showMsg(text, kind);
    return;
  }
  testResult.hidden = !text;
  testResult.textContent = text || '';
  testResult.classList.remove('ok', 'error');
  if (kind) testResult.classList.add(kind);
  if (text && testResult.scrollIntoView) {
    try {
      testResult.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    } catch {
      // ignore
    }
  }
}

function updateIntervalVisibility() {
  intervalField.hidden = !timeBasedSync.checked;
}

function selectedStrategy() {
  const el = form.querySelector('input[name="strategy"]:checked');
  return el?.value || 'merge';
}

function readServerFields() {
  const apiBaseUrl = form.apiBaseUrl.value.trim();
  const apiKey = form.apiKey.value.trim();
  // Validate URL synchronously (before any await — keeps user gesture on Firefox)
  apiOriginPattern(apiBaseUrl);
  return { apiBaseUrl, apiKey };
}

/**
 * Request host access as the first async call in a click/submit handler.
 * Required on Firefox; Chrome/Brave also accept this pattern.
 */
async function grantHostFromUserGesture(apiBaseUrl) {
  try {
    const granted = await requestHostPermission(apiBaseUrl);
    // Firefox: request may resolve true/false; also re-check contains
    const ok = granted || (await hasHostPermission(apiBaseUrl));
    if (!ok) {
      throw new ApiError(
        'Host permission denied. When Firefox prompts, choose Allow so the extension can reach your API.'
      );
    }
    return true;
  } catch (err) {
    if (err instanceof ApiError) throw err;
    throw new ApiError(
      err?.message ||
        'Could not request host permission. Use Save or Test connection (a real button click) so Firefox can show the prompt.'
    );
  }
}

/**
 * Run connection tests in the Options page (same place the permission was just granted).
 * Avoids Firefox cases where background fetch fails even after a grant.
 */
async function runConnectionTestInPage(apiBaseUrl, apiKey) {
  const patterns = hostPermissionPatterns(apiBaseUrl);
  const permitted = await hasHostPermission(apiBaseUrl);

  const health = await probeHealth(apiBaseUrl);
  const info = await getInfo({ apiBaseUrl, apiKey: '' });
  const timeFormat = normalizeTimeFormat(info?.timeFormat);
  await saveMeta({ serverTimeFormat: timeFormat });

  let authLine = 'Auth: skipped (no API key)';
  let bookmarkCount = null;
  if (apiKey) {
    const list = await listBookmarks({ apiBaseUrl, apiKey });
    await reconcileAccount({ apiBaseUrl, apiKey });
    bookmarkCount = list?.count ?? list?.bookmarks?.length ?? 0;
    authLine = `Auth: ok · ${bookmarkCount} bookmarks on server`;
  }
  log.info('options', 'test connection', {
    ok: true,
    health: health?.status || 'ok',
    auth: Boolean(apiKey),
    bookmarkCount,
    host: permitted ? 'granted' : 'uncertain',
  });

  return [
    `Health: ${health?.status || 'ok'}`,
    `Service: ${info?.name || '?'} ${info?.version || ''} (${info?.status || ''})`,
    `Time format: ${timeFormat}`,
    authLine,
    `Host access: ${permitted ? 'granted' : 'uncertain'}`,
    `Patterns: ${patterns.slice(0, 3).join(', ')}${patterns.length > 3 ? '…' : ''}`,
  ].join('\n');
}

function showLogMsg(text, kind) {
  if (!logMsg) return;
  logMsg.hidden = !text;
  logMsg.textContent = text || '';
  logMsg.classList.remove('ok', 'error');
  if (kind) logMsg.classList.add(kind);
}

function applyDiagnosticsStrings() {
  const title = document.getElementById('diagnostics-title');
  const enable = document.getElementById('diagnostics-enable');
  const note = document.getElementById('diagnostics-note');
  const filter = document.getElementById('diagnostics-filter');
  if (title) title.textContent = DIAG_TITLE;
  if (enable) enable.textContent = DIAG_ENABLE;
  if (note) note.textContent = DIAG_NOTE;
  if (filter) {
    const text = [...filter.childNodes].find(
      (node) => node.nodeType === Node.TEXT_NODE && node.textContent.trim()
    );
    if (text) text.textContent = `${DIAG_LEVEL}\n`;
  }
  const refresh = document.getElementById('btn-log-refresh');
  const copy = document.getElementById('btn-log-copy');
  const download = document.getElementById('btn-log-download');
  const clear = document.getElementById('btn-log-clear');
  if (refresh) refresh.textContent = DIAG_REFRESH;
  if (copy) copy.textContent = DIAG_COPY;
  if (download) download.textContent = DIAG_DOWNLOAD;
  if (clear) clear.textContent = DIAG_CLEAR;
  if (logLevel) {
    const current = logLevel.value;
    logLevel.replaceChildren();
    for (const item of DIAG_LEVELS) {
      const option = document.createElement('option');
      option.value = item.value;
      option.textContent = item.label;
      logLevel.append(option);
    }
    logLevel.value = current || 'all';
  }
}

function changedSettingKeys(previous, saved) {
  const keys = new Set([...Object.keys(previous || {}), ...Object.keys(saved || {})]);
  const changed = [];
  for (const key of keys) {
    if (!Object.is(previous?.[key], saved?.[key])) changed.push(key);
  }
  changed.sort();
  return changed;
}

function formatLogEntry(entry) {
  const time = Number.isFinite(entry?.t) ? new Date(entry.t).toISOString() : '';
  const lvl = String(entry?.lvl || '').toUpperCase().padEnd(5, ' ');
  const scope = entry?.scope || '';
  const run = entry?.runId ? ` #${entry.runId}` : '';
  const msg = entry?.msg || '';
  let data = '';
  if (entry?.data !== undefined) {
    try {
      data = ` ${JSON.stringify(entry.data)}`;
    } catch {
      data = '';
    }
  }
  return `${time} ${lvl} ${scope}${run} ${msg}${data}`;
}

function renderLogs() {
  if (!logView) return;
  const min = logLevel?.value || 'all';
  const rank = LEVEL_RANK[min] || 0;
  const filtered = min === 'all'
    ? cachedLogs
    : cachedLogs.filter((entry) => (LEVEL_RANK[entry?.lvl] || 0) >= rank);
  const view = filtered.slice(-200).reverse();
  if (view.length === 0) {
    logView.textContent = DIAG_EMPTY;
  } else {
    logView.textContent = view.map(formatLogEntry).join('\n');
  }
  if (logMeta) {
    logMeta.textContent = `Showing ${view.length} of ${filtered.length}, newest first.`;
  }
}

async function refreshLogView() {
  cachedLogs = await getLogs();
  if (!Array.isArray(cachedLogs)) cachedLogs = [];
  renderLogs();
}

async function exportText() {
  const payload = await exportLogs();
  return JSON.stringify(payload, null, 2);
}

function fillFooter() {
  const info = getClientInfo();
  const browserEl = document.getElementById('footer-browser');
  const versionEl = document.getElementById('footer-version');
  if (browserEl) browserEl.textContent = browserLabel(info.browser);
  if (versionEl) versionEl.textContent = info.version;
}

async function load() {
  await initDebugLog();
  applyDiagnosticsStrings();
  const s = await getSettings();
  form.apiBaseUrl.value = s.apiBaseUrl || '';
  form.apiKey.value = s.apiKey || '';
  form.syncOnChange.checked = Boolean(s.syncOnChange);
  form.syncOnStartup.checked = Boolean(s.syncOnStartup);
  form.timeBasedSync.checked = Boolean(s.timeBasedSync);
  form.syncIntervalMinutes.value = String(s.syncIntervalMinutes || 15);
  form.syncRoot.value = s.syncRoot || 'other';
  form.removeLocalMissing.checked = s.removeLocalMissing !== false;
  form.matchByUrl.checked = s.matchByUrl !== false;
  form.destructiveFailsafe.checked = s.destructiveFailsafe !== false;
  form.destructiveFailsafePercent.value = String(s.destructiveFailsafePercent || 50);
  if (debugLoggingInput) debugLoggingInput.checked = s.debugLogging === true;
  setLoggingEnabled(s.debugLogging === true);

  const strategy = s.strategy || 'merge';
  const radio = form.querySelector(`input[name="strategy"][value="${strategy}"]`);
  if (radio) radio.checked = true;

  updateIntervalVisibility();
  updateFailsafeVisibility();
  fillFooter();
  try {
    await refreshLogView();
  } catch {
    if (logView) logView.textContent = DIAG_EMPTY;
  }
}

function updateFailsafeVisibility() {
  const field = document.getElementById('failsafe-pct-field');
  if (field) field.hidden = !form.destructiveFailsafe.checked;
}

timeBasedSync.addEventListener('change', updateIntervalVisibility);
form.destructiveFailsafe.addEventListener('change', updateFailsafeVisibility);

form.addEventListener('submit', async (e) => {
  e.preventDefault();
  showMsg('');
  showTestResult('');

  let apiBaseUrl;
  let apiKey;
  try {
    ({ apiBaseUrl, apiKey } = readServerFields());
  } catch (err) {
    showMsg(err?.message || 'API base URL is not a valid URL.', 'error');
    return;
  }

  let interval = Number(form.syncIntervalMinutes.value);
  if (!Number.isFinite(interval) || interval < 1) interval = 15;

  try {
    // Must be the first await — Firefox user-gesture requirement
    await grantHostFromUserGesture(apiBaseUrl);

    let failsafePct = Number(form.destructiveFailsafePercent.value);
    if (!Number.isFinite(failsafePct) || failsafePct < 1) failsafePct = 50;
    if (failsafePct > 100) failsafePct = 100;

    const previous = await getSettings();
    const saved = await saveSettings({
      apiBaseUrl,
      apiKey,
      syncOnChange: form.syncOnChange.checked,
      syncOnStartup: form.syncOnStartup.checked,
      timeBasedSync: form.timeBasedSync.checked,
      syncIntervalMinutes: interval,
      strategy: selectedStrategy(),
      syncRoot: form.syncRoot.value === 'toolbar' ? 'toolbar' : 'other',
      removeLocalMissing: form.removeLocalMissing.checked,
      matchByUrl: form.matchByUrl.checked,
      destructiveFailsafe: form.destructiveFailsafe.checked,
      destructiveFailsafePercent: failsafePct,
      debugLogging: Boolean(debugLoggingInput?.checked),
    });
    setLoggingEnabled(saved.debugLogging === true);
    log.info('options', 'settings saved', { keys: changedSettingKeys(previous, saved) });
    if (previous.apiBaseUrl !== saved.apiBaseUrl) {
      await clearSyncState();
    }

    await chrome.runtime.sendMessage({ type: 'SETTINGS_SAVED' });
    showMsg('Settings saved. Host permission granted for the API origin.', 'ok');
  } catch (err) {
    log.error('options', 'settings save failed', {
      name: err?.name || 'Error',
      code: err?.code || null,
      status: err?.status ?? null,
    });
    showMsg(err?.message || String(err), 'error');
  }
});

btnToggleKey.addEventListener('click', () => {
  const showing = apiKeyInput.type === 'text';
  apiKeyInput.type = showing ? 'password' : 'text';
  btnToggleKey.textContent = showing ? BTN_SHOW_KEY : BTN_HIDE_KEY;
});

btnTest.addEventListener('click', async () => {
  showMsg('');
  showTestResult('Testing…');

  let apiBaseUrl;
  let apiKey;
  try {
    ({ apiBaseUrl, apiKey } = readServerFields());
  } catch (err) {
    showTestResult(err?.message || 'API base URL is not a valid URL.', 'error');
    return;
  }

  try {
    // First await must be permissions.request (Firefox)
    await grantHostFromUserGesture(apiBaseUrl);

    const previous = await getSettings();
    const saved = await saveSettings({ apiBaseUrl, apiKey });
    if (previous.apiBaseUrl !== saved.apiBaseUrl) {
      await clearSyncState();
    }

    // Probe from this page first (where the permission was just granted)
    const report = await runConnectionTestInPage(apiBaseUrl, apiKey);
    showTestResult(report, 'ok');

    // Also notify background so it warms up with the same settings
    try {
      await chrome.runtime.sendMessage({ type: 'TEST_CONNECTION' });
    } catch (err) {
      // non-fatal if background probe fails but page probe worked
      log.warn('options', 'background test failed', { name: err?.name || 'Error' });
    }
  } catch (err) {
    log.error('options', 'test connection failed', {
      name: err?.name || 'Error',
      code: err?.code || null,
      status: err?.status ?? null,
    });
    showTestResult(err?.message || String(err), 'error');
  }
});

debugLoggingInput?.addEventListener('change', async () => {
  const next = Boolean(debugLoggingInput.checked);
  if (!next) log.info('options', 'debug logging', { enabled: false });
  try {
    const saved = await saveSettings({ debugLogging: next });
    setLoggingEnabled(saved.debugLogging === true);
    if (next) log.info('options', 'debug logging', { enabled: true });
    showLogMsg('');
  } catch (err) {
    debugLoggingInput.checked = !next;
    setLoggingEnabled(!next);
    log.error('options', 'debug logging save failed', { name: err?.name || 'Error' });
    showLogMsg(DIAG_SAVE_FAILED, 'error');
  }
});

logLevel?.addEventListener('change', renderLogs);

document.getElementById('btn-log-refresh')?.addEventListener('click', async () => {
  showLogMsg('');
  try {
    await refreshLogView();
  } catch (err) {
    log.error('options', 'log refresh failed', { name: err?.name || 'Error' });
    showLogMsg(DIAG_EMPTY, 'error');
  }
});

document.getElementById('btn-log-copy')?.addEventListener('click', async () => {
  showLogMsg('');
  try {
    const text = await exportText();
    let copied = false;
    try {
      await navigator.clipboard.writeText(text);
      copied = true;
    } catch {
      const area = document.createElement('textarea');
      area.value = text;
      document.body.append(area);
      area.select();
      copied = document.execCommand('copy');
      area.remove();
    }
    showLogMsg(copied ? DIAG_COPIED : DIAG_COPY_FAILED, copied ? 'ok' : 'error');
  } catch (err) {
    log.error('options', 'log copy failed', { name: err?.name || 'Error' });
    showLogMsg(DIAG_COPY_FAILED, 'error');
  }
});

document.getElementById('btn-log-download')?.addEventListener('click', async () => {
  showLogMsg('');
  try {
    const text = await exportText();
    const blob = new Blob([text], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `bookmarks-sync-logs-${new Date().toISOString().replace(/[:.]/g, '-')}.json`;
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    showLogMsg(DIAG_DOWNLOADED, 'ok');
  } catch (err) {
    log.error('options', 'log download failed', { name: err?.name || 'Error' });
    showLogMsg(DIAG_COPY_FAILED, 'error');
  }
});

document.getElementById('btn-log-clear')?.addEventListener('click', async () => {
  if (!confirm(DIAG_CLEAR_CONFIRM)) return;
  showLogMsg('');
  try {
    await clearLogs();
    cachedLogs = [];
    renderLogs();
    showLogMsg(DIAG_CLEARED, 'ok');
  } catch (err) {
    log.error('options', 'log clear failed', { name: err?.name || 'Error' });
    showLogMsg(DIAG_COPY_FAILED, 'error');
  }
});

load();
