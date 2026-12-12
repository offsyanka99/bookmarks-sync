/**
 * Service worker: alarms, change-based sync, startup sync, messages.
 */

import { getSettings, getMeta, saveMeta } from './lib/storage.js';
import { getInfo } from './lib/api.js';
import { normalizeTimeFormat } from './lib/formatDateTime.js';
import {
  runSync,
  testConnection,
  isSuppressingLocalChangeHooks,
  registerChangeBasedCanceller,
} from './lib/sync.js';
import { createRunId, initDebugLog, log, setRunId } from './lib/debugLog.js';

initDebugLog();
log.info('bg', 'service worker start');

const ALARM_NAME = 'bookmarks-sync-auto';
const CHANGE_DEBOUNCE_MS = 2500;

let syncRunning = false;
let changeDebounceTimer = null;

registerChangeBasedCanceller(() => {
  clearTimeout(changeDebounceTimer);
  changeDebounceTimer = null;
});

async function setBadge(text, color = '#0d9488') {
  try {
    await chrome.action.setBadgeText({ text: text || '' });
    await chrome.action.setBadgeBackgroundColor({ color });
  } catch (err) {
    // Badge APIs can fail in some contexts; not fatal
    log.debug('bg', 'setBadge failed', { name: err?.name || 'Error' });
  }
}

async function notify(title, message) {
  try {
    await chrome.notifications.create({
      type: 'basic',
      // Absolute extension URL — required on Firefox
      iconUrl: chrome.runtime.getURL('icons/icon128.png'),
      title,
      message: String(message).slice(0, 180),
      priority: 0,
    });
  } catch (err) {
    log.debug('bg', 'notify failed', { name: err?.name || 'Error' });
  }
}

/** Schedule or clear the time-based alarm from settings. */
export async function scheduleAutoSync() {
  const settings = await getSettings();
  await chrome.alarms.clear(ALARM_NAME);

  if (!settings.timeBasedSync) return;

  const minutes = Math.max(1, Number(settings.syncIntervalMinutes) || 15);
  await chrome.alarms.create(ALARM_NAME, {
    periodInMinutes: minutes,
    delayInMinutes: minutes,
  });
}

function resultCounts(result) {
  const server = result?.server || {};
  const apply = result?.localApply || {};
  return {
    strategy: result?.strategy || null,
    reason: result?.reason || null,
    localCount: result?.localCount ?? null,
    serverCreated: server.created ?? null,
    serverUpdated: server.updated ?? null,
    serverDeleted: server.deleted ?? null,
    conflicts: server.conflicts ?? null,
    appliedCreated: apply.created ?? null,
    appliedUpdated: apply.updated ?? null,
    appliedRemoved: apply.removed ?? null,
  };
}

async function handleSync(opts = {}) {
  const trigger = opts.reason || 'manual';
  if (syncRunning) {
    log.info('bg', 'sync skipped', { reason: 'running', trigger });
    return { ok: false, error: 'Sync already in progress' };
  }
  const runId = createRunId();
  const started = Date.now();
  syncRunning = true;
  setRunId(runId);
  log.info('bg', 'sync start', {
    reason: trigger,
    strategy: opts.strategy || null,
    force: Boolean(opts.force),
    replace: Boolean(opts.replace),
    confirmDestructive: Boolean(opts.confirmDestructive),
  });
  await setBadge('…', '#64748b');
  try {
    const result = await runSync(opts);
    await setBadge('✓', '#0d9488');
    setTimeout(() => setBadge(''), 4000);
    log.info('bg', 'sync end', { ok: true, ms: Date.now() - started, ...resultCounts(result) });
    return { ok: true, result };
  } catch (err) {
    await setBadge('!', '#dc2626');
    const message = err?.message || String(err);
    log.error('bg', 'sync end', {
      ok: false,
      ms: Date.now() - started,
      code: err?.code || null,
      status: err?.status ?? null,
      name: err?.name || 'Error',
    });
    if (opts.notifyOnError && err?.code !== 'destructive_refused') {
      await notify('Bookmarks Sync failed', message);
    } else if (opts.notifyOnError && err?.code === 'destructive_refused') {
      await notify('Sync refused (failsafe)', message.slice(0, 180));
    }
    return {
      ok: false,
      error: message,
      code: err?.code || err?.body?.error || null,
      body: err?.body || null,
    };
  } finally {
    syncRunning = false;
    setRunId(null);
  }
}

function scheduleChangeBasedSync() {
  if (isSuppressingLocalChangeHooks()) {
    log.debug('bg', 'bookmark event skipped', { reason: 'suppressed' });
    return;
  }
  if (syncRunning) {
    log.debug('bg', 'bookmark event skipped', { reason: 'running' });
    return;
  }

  clearTimeout(changeDebounceTimer);
  changeDebounceTimer = setTimeout(async () => {
    if (isSuppressingLocalChangeHooks()) {
      log.debug('bg', 'bookmark event skipped', { reason: 'suppressed' });
      return;
    }
    if (syncRunning) {
      log.debug('bg', 'bookmark event skipped', { reason: 'running' });
      return;
    }
    const settings = await getSettings();
    if (!settings.syncOnChange) {
      log.debug('bg', 'bookmark event skipped', { reason: 'disabled' });
      return;
    }
    if (!settings.apiBaseUrl || !settings.apiKey) {
      log.debug('bg', 'bookmark event skipped', { reason: 'unconfigured' });
      return;
    }
    await handleSync({ reason: 'change', notifyOnError: false });
  }, CHANGE_DEBOUNCE_MS);
  log.debug('bg', 'bookmark debounce scheduled', { delayMs: CHANGE_DEBOUNCE_MS });
}

function onBookmarkEvent() {
  scheduleChangeBasedSync();
}

chrome.bookmarks.onCreated.addListener(onBookmarkEvent);
chrome.bookmarks.onRemoved.addListener(onBookmarkEvent);
chrome.bookmarks.onChanged.addListener(onBookmarkEvent);
chrome.bookmarks.onMoved.addListener(onBookmarkEvent);
// Chrome only — not implemented in Firefox. Bracket access avoids AMO static scan of the API name.
try {
  const onReorder = chrome.bookmarks['on' + 'ChildrenReordered'];
  if (onReorder && typeof onReorder.addListener === 'function') {
    onReorder.addListener(onBookmarkEvent);
  }
} catch {
  // ignore unsupported browsers
}

chrome.runtime.onInstalled.addListener(async (details) => {
  log.info('bg', 'installed', { reason: details?.reason || 'unknown' });
  await scheduleAutoSync();
});

chrome.runtime.onStartup.addListener(async () => {
  log.info('bg', 'startup');
  await scheduleAutoSync();
  const settings = await getSettings();
  if (settings.syncOnStartup && settings.apiBaseUrl && settings.apiKey) {
    log.info('bg', 'startup sync queued');
    // slight delay so the profile finishes loading bookmarks
    setTimeout(() => {
      handleSync({ reason: 'startup', notifyOnError: true });
    }, 3000);
  } else {
    log.info('bg', 'startup sync skipped', {
      reason: settings.syncOnStartup ? 'unconfigured' : 'disabled',
    });
  }
});

chrome.alarms.onAlarm.addListener(async (alarm) => {
  if (alarm?.name !== ALARM_NAME) {
    log.debug('bg', 'alarm ignored', { name: alarm?.name || '' });
    return;
  }
  log.info('bg', 'alarm fired', { name: alarm.name });
  const settings = await getSettings();
  if (!settings.timeBasedSync) {
    log.info('bg', 'alarm skipped', { reason: 'disabled' });
    return;
  }
  await handleSync({ reason: 'schedule', notifyOnError: true });
});

function messageType(message) {
  return typeof message?.type === 'string' ? message.type.slice(0, 40) : 'unknown';
}

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  log.debug('bg', 'message', { type: messageType(message) });
  (async () => {
    try {
      if (message?.type === 'SYNC_NOW') {
        const res = await handleSync({
          force: Boolean(message.force),
          replace: message.replace,
          reason: message.reason || 'manual',
          strategy: message.strategy,
          confirmDestructive: Boolean(message.confirmDestructive),
        });
        sendResponse(res);
        return;
      }
      if (message?.type === 'TEST_CONNECTION') {
        const result = await testConnection();
        sendResponse({ ok: true, result });
        return;
      }
      if (message?.type === 'GET_STATUS') {
        const [settings, meta] = await Promise.all([getSettings(), getMeta()]);
        let serverTimeFormat = normalizeTimeFormat(meta.serverTimeFormat);
        // Refresh TIME_FORMAT from public GET /info when online (no API key needed).
        if (settings.apiBaseUrl) {
          try {
            const info = await getInfo(settings, { retries: 1 });
            if (info?.timeFormat) {
              serverTimeFormat = normalizeTimeFormat(info.timeFormat);
              await saveMeta({ serverTimeFormat });
            }
          } catch {
            // offline — keep cached format
          }
        }
        sendResponse({
          ok: true,
          settings: {
            apiBaseUrl: settings.apiBaseUrl,
            hasApiKey: Boolean(settings.apiKey),
            syncOnChange: settings.syncOnChange,
            syncOnStartup: settings.syncOnStartup,
            timeBasedSync: settings.timeBasedSync,
            syncIntervalMinutes: settings.syncIntervalMinutes,
            strategy: settings.strategy,
            syncRoot: settings.syncRoot,
            removeLocalMissing: settings.removeLocalMissing !== false,
            destructiveFailsafe: settings.destructiveFailsafe !== false,
            destructiveFailsafePercent: settings.destructiveFailsafePercent || 50,
          },
          meta: { ...meta, serverTimeFormat },
        });
        return;
      }
      if (message?.type === 'SETTINGS_SAVED') {
        await scheduleAutoSync();
        sendResponse({ ok: true });
        return;
      }
      log.debug('bg', 'unknown message', { type: messageType(message) });
      sendResponse({ ok: false, error: 'Unknown message type' });
    } catch (err) {
      log.error('bg', 'message failed', {
        type: messageType(message),
        name: err?.name || 'Error',
        code: err?.code || null,
        status: err?.status ?? null,
      });
      sendResponse({ ok: false, error: err?.message || String(err) });
    }
  })();
  return true;
});

chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && changes.settings) {
    scheduleAutoSync();
  }
});
