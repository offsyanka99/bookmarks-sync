/**
 * Toggleable diagnostic log for the extension.
 *
 * Off by default. Warnings and errors always reach the console. Debug and info
 * reach the console only while logging is on. Persistence follows the same
 * switch, except error entries are always written. Logging never throws.
 */

import { getClientInfo } from './clientInfo.js';

export const LOG_LIMITS = {
  maxEntries: 1000,
  maxBytes: 500 * 1024,
};

const FLUSH_MS = 1000;
const STRING_CAP = 200;
const MAX_DEPTH = 6;
const MAX_KEYS = 40;
const MAX_ARRAY = 30;
const STORAGE_KEY = 'debugLogs';

/** Bookmark fields, not the server address or the match-by-URL setting. */
const KEEP_KEYS = new Set(['apibaseurl', 'matchbyurl']);
const REDACT_KEY = /api[_-]?key|authorization|password|token|url|title/i;
const SECRET_KEY = /api[_-]?key|authorization|password|token/i;

const LEVELS = new Set(['debug', 'info', 'warn', 'error']);

let enabled = false;
let ready = false;
let epoch = 0;
let activeRunId = null;
let timer = null;
let bootPromise = null;
let listening = false;
/** @type {object[]} */
let queue = [];
/** @type {{ entry: object, printed: boolean }[]} */
let held = [];
let tail = Promise.resolve();

function storageArea() {
  try {
    return globalThis.chrome?.storage?.local || null;
  } catch {
    return null;
  }
}

function scrubString(value) {
  let text = String(value);
  text = text.replace(/bearer\s+\S+/gi, 'Bearer [redacted]');
  text = text.replace(/\bbms_[A-Za-z0-9_-]+\b/g, 'bms_[redacted]');
  text = text.replace(/https?:\/\/[^\s'"<>]+/gi, '[url]');
  if (text.length > STRING_CAP) text = text.slice(0, STRING_CAP);
  return text;
}

function isSensitiveKey(key) {
  const name = String(key);
  if (KEEP_KEYS.has(name.toLowerCase())) return false;
  return REDACT_KEY.test(name);
}

/**
 * Drop secrets and bookmark content. Safe for cycles, Errors, and hostile values.
 * @param {unknown} value
 */
function redact(value, seen, depth) {
  if (value instanceof Error) {
    return redact(
      {
        name: value.name,
        message: value.message,
        code: value.code ?? null,
        status: value.status ?? null,
      },
      seen,
      depth
    );
  }
  if (typeof value === 'string') return scrubString(value);
  if (typeof value === 'number') return Number.isFinite(value) ? value : String(value);
  if (typeof value === 'boolean' || value == null) return value;
  if (typeof value === 'bigint') return String(value);
  if (typeof value === 'function') return '[function]';
  if (typeof value !== 'object') return scrubString(value);
  if (value instanceof Date) {
    try {
      return value.toISOString();
    } catch {
      return '[date]';
    }
  }
  if (seen.has(value)) return '[circular]';
  if (depth >= MAX_DEPTH) return '[max-depth]';
  seen.add(value);

  if (Array.isArray(value)) {
    const capped = value.slice(0, MAX_ARRAY).map((item) => {
      try {
        return redact(item, seen, depth + 1);
      } catch {
        return '[unreadable]';
      }
    });
    if (value.length > MAX_ARRAY) {
      return { _truncated: value.length, items: capped };
    }
    return capped;
  }

  const out = {};
  const keys = Object.keys(value).slice(0, MAX_KEYS);
  for (const key of keys) {
    try {
      if (isSensitiveKey(key)) {
        out[key] = '[redacted]';
        continue;
      }
      const child = value[key];
      if (KEEP_KEYS.has(String(key).toLowerCase()) && typeof child === 'string') {
        out[key] = child.length > STRING_CAP ? child.slice(0, STRING_CAP) : child;
        continue;
      }
      out[key] = redact(child, seen, depth + 1);
    } catch {
      out[key] = '[unreadable]';
    }
  }
  if (Object.keys(value).length > MAX_KEYS) out._truncatedKeys = Object.keys(value).length;
  return out;
}

function jsonBytes(value) {
  try {
    return new TextEncoder().encode(JSON.stringify(value)).length;
  } catch {
    return Number.POSITIVE_INFINITY;
  }
}

function trimEntries(entries) {
  const safe = [];
  for (const entry of entries) {
    try {
      JSON.stringify(entry);
      safe.push(entry);
    } catch {
      // skip entries that cannot be stored
    }
  }
  const out = safe.slice(-LOG_LIMITS.maxEntries);
  while (out.length > 1 && jsonBytes(out) > LOG_LIMITS.maxBytes) out.shift();
  return out;
}

function clearTimer() {
  if (timer) {
    clearTimeout(timer);
    timer = null;
  }
}

function scheduleFlush() {
  if (timer) return;
  timer = setTimeout(() => {
    timer = null;
    void flushLogs();
  }, FLUSH_MS);
  if (typeof timer.unref === 'function') timer.unref();
}

function enqueue(entry) {
  queue.push(entry);
  if (queue.length > LOG_LIMITS.maxEntries) {
    queue.splice(0, queue.length - LOG_LIMITS.maxEntries);
  }
  if (entry.lvl === 'error') {
    void flushLogs();
    return;
  }
  scheduleFlush();
}

function applyEnabled(value) {
  enabled = value === true;
  ready = true;
  if (!enabled) {
    held = [];
    return;
  }
  const pending = held;
  held = [];
  for (const item of pending) {
    if (!item.printed) print(item.entry);
    enqueue(item.entry);
  }
}

function onStorageChanged(changes, area) {
  try {
    if (area !== 'local' || !changes?.settings) return;
    const next = changes.settings.newValue;
    if (!next || typeof next !== 'object') return;
    if (!Object.prototype.hasOwnProperty.call(next, 'debugLogging')) return;
    epoch += 1;
    applyEnabled(next.debugLogging === true);
  } catch {
    // ignore
  }
}

function ensureListener() {
  if (listening) return;
  let onChanged;
  try {
    onChanged = globalThis.chrome?.storage?.onChanged;
  } catch {
    return;
  }
  if (!onChanged?.addListener) return;
  listening = true;
  try {
    onChanged.addListener(onStorageChanged);
  } catch {
    listening = false;
  }
}

function start() {
  try {
    ensureListener();
    const storage = storageArea();
    if (!storage?.get) {
      ready = true;
      return Promise.resolve(enabled);
    }
    const seen = epoch;
    return Promise.resolve()
      .then(() => storage.get({ settings: {} }))
      .then((got) => {
        if (seen !== epoch) return enabled;
        applyEnabled(got?.settings?.debugLogging === true);
        return enabled;
      })
      .catch(() => {
        if (seen === epoch) ready = true;
        return enabled;
      });
  } catch {
    ready = true;
    return Promise.resolve(enabled);
  }
}

export function initDebugLog() {
  if (!bootPromise) bootPromise = start();
  return bootPromise;
}

export function setLoggingEnabled(value) {
  try {
    epoch += 1;
    applyEnabled(value === true);
  } catch {
    // ignore
  }
}

export function setRunId(id) {
  try {
    activeRunId = id ? String(id).slice(0, 32) : null;
  } catch {
    activeRunId = null;
  }
}

export function createRunId() {
  try {
    const bytes = new Uint8Array(4);
    crypto.getRandomValues(bytes);
    return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  } catch {
    return Math.random().toString(16).slice(2, 10);
  }
}

function makeEntry(level, scope, msg, data) {
  const entry = {
    t: Date.now(),
    lvl: LEVELS.has(level) ? level : 'debug',
    scope: scrubString(scope == null ? '' : scope).slice(0, 80),
    msg: scrubString(msg == null ? '' : msg).slice(0, STRING_CAP),
  };
  if (activeRunId) entry.runId = activeRunId;
  if (data !== undefined) entry.data = redact(data, new WeakSet(), 0);
  return entry;
}

function print(entry) {
  try {
    const method = entry.lvl === 'error' ? 'error' : entry.lvl === 'warn' ? 'warn' : entry.lvl === 'info' ? 'info' : 'debug';
    const fn = console[method] || console.log;
    const prefix = `[bookmarks-sync:${entry.scope}]`;
    if (entry.data !== undefined) fn(prefix, entry.msg, entry.data);
    else fn(prefix, entry.msg);
  } catch {
    // ignore
  }
}

function write(level, scope, msg, data) {
  try {
    const alwaysConsole = level === 'warn' || level === 'error';
    const persist = level === 'error' || (ready && enabled);
    if (ready && !alwaysConsole && !persist) return;
    const entry = makeEntry(level, scope, msg, data);
    if (alwaysConsole || (ready && enabled)) print(entry);
    if (persist) {
      enqueue(entry);
      return;
    }
    if (!ready) {
      held.push({ entry, printed: alwaysConsole });
      if (held.length > LOG_LIMITS.maxEntries) held.shift();
    }
  } catch {
    // logging must never break sync
  }
}

function withLogLock(task) {
  try {
    const locks = globalThis.navigator?.locks;
    if (typeof locks?.request !== 'function') return Promise.resolve().then(task);
    return locks.request('bookmarks-sync-debug-log', task);
  } catch {
    return Promise.resolve().then(task);
  }
}

/** Read-modify-write one batch. Caller holds the log lock. */
async function persistBatch() {
  clearTimer();
  if (queue.length === 0) return;
  const batch = queue.splice(0, queue.length);
  const storage = storageArea();
  if (!storage?.get || !storage?.set) return;
  let stored = [];
  try {
    const got = await storage.get({ [STORAGE_KEY]: [] });
    stored = Array.isArray(got?.[STORAGE_KEY]) ? got[STORAGE_KEY] : [];
  } catch {
    return;
  }
  const next = trimEntries(stored.concat(batch));
  try {
    await storage.set({ [STORAGE_KEY]: next });
  } catch {
    try {
      const smaller = trimEntries(next.slice(-Math.max(1, Math.ceil(next.length / 2))));
      await storage.set({ [STORAGE_KEY]: smaller });
    } catch {
      // storage failures stay inside the logger
    }
  }
}

async function drain() {
  if (queue.length === 0) {
    clearTimer();
    return;
  }
  try {
    await withLogLock(() => persistBatch());
  } catch {
    // a stuck or throwing lock must not break sync
  }
}

function chain(task) {
  const job = tail.then(task).catch(() => {});
  tail = job;
  return job;
}

export function flushLogs() {
  return chain(drain);
}

async function readLogs() {
  try {
    return await withLogLock(async () => {
      await persistBatch();
      const storage = storageArea();
      if (!storage?.get) return queue.slice();
      const got = await storage.get({ [STORAGE_KEY]: [] });
      const stored = Array.isArray(got?.[STORAGE_KEY]) ? got[STORAGE_KEY] : [];
      if (queue.length === 0) return stored;
      return trimEntries(stored.concat(queue));
    });
  } catch {
    return queue.slice();
  }
}

export function getLogs() {
  return chain(readLogs);
}

export function clearLogs() {
  return chain(async () => {
    try {
      await withLogLock(async () => {
        queue = [];
        held = [];
        clearTimer();
        const storage = storageArea();
        if (!storage?.set) return;
        await storage.set({ [STORAGE_KEY]: [] });
      });
    } catch {
      queue = [];
      held = [];
    }
  });
}

function settingsForExport(settings) {
  if (!settings || typeof settings !== 'object') return null;
  const out = {};
  for (const [key, value] of Object.entries(settings)) {
    if (SECRET_KEY.test(key)) continue;
    if (
      value == null ||
      typeof value === 'string' ||
      typeof value === 'number' ||
      typeof value === 'boolean'
    ) {
      out[key] = value;
    }
  }
  return out;
}

export function exportLogs() {
  return chain(async () => {
    const logs = await readLogs();
    let settings = null;
    try {
      const storage = storageArea();
      if (storage?.get) {
        const got = await storage.get({ settings: null });
        settings = settingsForExport(got?.settings);
      }
    } catch {
      settings = null;
    }
    let client = null;
    try {
      client = getClientInfo();
    } catch {
      client = null;
    }
    return {
      exportedAt: new Date().toISOString(),
      client,
      settings,
      logs,
    };
  });
}

export const log = {
  debug(scope, msg, data) {
    write('debug', scope, msg, data);
  },
  info(scope, msg, data) {
    write('info', scope, msg, data);
  },
  warn(scope, msg, data) {
    write('warn', scope, msg, data);
  },
  error(scope, msg, data) {
    write('error', scope, msg, data);
  },
};

export function debugLog(scope, message, extra) {
  log.debug(scope, message, extra);
}

export function debugWarn(scope, message, extra) {
  log.warn(scope, message, extra);
}

initDebugLog();
