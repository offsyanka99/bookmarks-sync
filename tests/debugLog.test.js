const { describe, it, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { pathToFileURL } = require('url');

describe('extension debug log', () => {
  /** @type {Record<string, unknown>} */
  let data;
  /** @type {typeof import('../bookmarks-extension/chrome/lib/debugLog.js')} */
  let mod;
  const originalConsole = {};

  function installChrome() {
    data = {
      debugLogs: [],
      settings: {
        debugLogging: false,
        apiKey: 'bms_secretvalue',
        apiBaseUrl: 'http://127.0.0.1:31059',
        matchByUrl: true,
        strategy: 'merge',
      },
    };
    const listeners = new Set();
    globalThis.chrome = {
      runtime: {
        getManifest: () => ({ version: '1.2.2' }),
      },
      storage: {
        local: {
          async get(defaults) {
            const out = {};
            for (const [key, fallback] of Object.entries(defaults || {})) {
              out[key] = Object.prototype.hasOwnProperty.call(data, key) ? data[key] : fallback;
            }
            return out;
          },
          async set(values) {
            Object.assign(data, values);
            const changes = {};
            for (const [key, value] of Object.entries(values)) {
              changes[key] = { newValue: value };
            }
            for (const fn of listeners) fn(changes, 'local');
          },
        },
        onChanged: {
          addListener(fn) {
            listeners.add(fn);
          },
        },
      },
    };
  }

  before(async () => {
    for (const name of ['debug', 'info', 'warn', 'error']) {
      originalConsole[name] = console[name];
      console[name] = () => {};
    }
    installChrome();
    const href = pathToFileURL(
      path.join(__dirname, '..', 'bookmarks-extension', 'chrome', 'lib', 'debugLog.js')
    ).href;
    mod = await import(href);
    await mod.initDebugLog();
  });

  after(() => {
    for (const [name, fn] of Object.entries(originalConsole)) console[name] = fn;
  });

  beforeEach(async () => {
    for (const name of ['debug', 'info', 'warn', 'error']) console[name] = () => {};
    data.debugLogs = [];
    data.settings = {
      debugLogging: false,
      apiKey: 'bms_secretvalue',
      apiBaseUrl: 'http://127.0.0.1:31059',
      matchByUrl: true,
      strategy: 'merge',
    };
    mod.setLoggingEnabled(false);
    mod.setRunId(null);
    await mod.flushLogs();
    await mod.clearLogs();
  });

  it('persists nothing while disabled except errors', async () => {
    let warnings = 0;
    let debugs = 0;
    console.warn = () => {
      warnings += 1;
    };
    console.debug = () => {
      debugs += 1;
    };
    mod.log.debug('sync', 'hidden');
    mod.log.info('sync', 'hidden');
    mod.log.warn('sync', 'visible');
    mod.debugLog('sync', 'alias hidden');
    await mod.flushLogs();
    assert.deepEqual(data.debugLogs, []);
    assert.equal(debugs, 0);
    assert.equal(warnings, 1);

    mod.log.error('sync', 'kept', { apiKey: 'secret' });
    await mod.flushLogs();
    assert.equal(data.debugLogs.length, 1);
    assert.equal(data.debugLogs[0].lvl, 'error');
    assert.equal(data.debugLogs[0].data.apiKey, '[redacted]');
  });

  it('trims the ring buffer to the newest entries', async () => {
    mod.setLoggingEnabled(true);
    for (let i = 0; i < mod.LOG_LIMITS.maxEntries + 5; i += 1) {
      mod.log.debug('sync', `n${i}`);
    }
    await mod.flushLogs();
    const logs = data.debugLogs;
    assert.equal(logs.length, mod.LOG_LIMITS.maxEntries);
    assert.equal(logs[0].msg, 'n5');
    assert.equal(logs.at(-1).msg, `n${mod.LOG_LIMITS.maxEntries + 4}`);
  });

  it('trims the ring buffer to the byte cap and keeps the newest', async () => {
    mod.setLoggingEnabled(true);
    const fat = 'x'.repeat(500);
    for (let i = 0; i < 1000; i += 1) {
      mod.log.debug('sync', `b${i}`, { a: fat, b: fat, c: fat });
    }
    await mod.flushLogs();
    const logs = data.debugLogs;
    const bytes = new TextEncoder().encode(JSON.stringify(logs)).length;
    assert.ok(logs.length < 1000);
    assert.ok(logs.length > 10);
    assert.ok(bytes <= mod.LOG_LIMITS.maxBytes);
    assert.equal(logs.at(-1).msg, 'b999');
    assert.notEqual(logs[0].msg, 'b0');
    assert.equal(logs.at(-1).data.a.length, 200);
  });

  it('redacts secrets, urls, and titles, including nested values', async () => {
    mod.setLoggingEnabled(true);
    mod.log.error('api', 'secrets', {
      apiKey: 'k',
      Authorization: 'Bearer abc.def',
      password: 'pw',
      nested: {
        url: 'https://bookmark.example/a',
        title: 'Hello',
        token: 'page-token',
        keep: 1,
      },
      apiBaseUrl: 'http://127.0.0.1:31059',
      matchByUrl: true,
      note: 'see https://bookmark.example/secret and Bearer supersecret and bms_abcdef',
    });
    await mod.flushLogs();
    const dataEntry = data.debugLogs.at(-1).data;
    assert.equal(dataEntry.apiKey, '[redacted]');
    assert.equal(dataEntry.Authorization, '[redacted]');
    assert.equal(dataEntry.password, '[redacted]');
    assert.equal(dataEntry.nested.url, '[redacted]');
    assert.equal(dataEntry.nested.title, '[redacted]');
    assert.equal(dataEntry.nested.token, '[redacted]');
    assert.equal(dataEntry.nested.keep, 1);
    assert.equal(dataEntry.apiBaseUrl, 'http://127.0.0.1:31059');
    assert.equal(dataEntry.matchByUrl, true);
    assert.equal(dataEntry.note.includes('https://'), false);
    assert.match(dataEntry.note, /\[url\]/);
    assert.match(dataEntry.note, /Bearer \[redacted\]/);
    assert.match(dataEntry.note, /bms_\[redacted\]/);
  });

  it('serializes Error objects and does not throw on cycles', async () => {
    mod.setLoggingEnabled(true);
    const err = new Error('boom https://secret.example/path');
    err.code = 'E_BOOM';
    err.status = 500;
    const box = { ok: true };
    box.self = box;
    assert.doesNotThrow(() => {
      mod.log.error('sync', 'failed', err);
      mod.log.error('sync', 'cycle', box);
    });
    await mod.flushLogs();
    const logs = data.debugLogs;
    const errorEntry = logs.find((entry) => entry.msg === 'failed');
    const cycleEntry = logs.find((entry) => entry.msg === 'cycle');
    assert.equal(errorEntry.data.name, 'Error');
    assert.equal(errorEntry.data.code, 'E_BOOM');
    assert.equal(errorEntry.data.status, 500);
    assert.equal(errorEntry.data.message.includes('https://'), false);
    assert.equal(cycleEntry.data.ok, true);
    assert.equal(cycleEntry.data.self, '[circular]');
  });

  it('does not propagate a throwing chrome.storage', async () => {
    const local = globalThis.chrome.storage.local;
    const origGet = local.get;
    const origSet = local.set;
    local.get = () => {
      throw new Error('get failed');
    };
    local.set = () => {
      throw new Error('set failed');
    };
    try {
      mod.setLoggingEnabled(true);
      assert.doesNotThrow(() => mod.log.error('sync', 'still safe', { url: 'https://secret.example/a' }));
      await assert.doesNotReject(mod.flushLogs());
      await assert.doesNotReject(mod.getLogs());
      await assert.doesNotReject(mod.exportLogs());
      await assert.doesNotReject(mod.clearLogs());
      local.set = async () => {
        throw new Error('set reject');
      };
      assert.doesNotThrow(() => mod.log.error('sync', 'still safe'));
      await assert.doesNotReject(mod.flushLogs());
    } finally {
      local.get = origGet;
      local.set = origSet;
    }
  });

  it('leaves stored logs in place when sync state is cleared', async () => {
    mod.setLoggingEnabled(true);
    mod.log.error('sync', 'keep me');
    await mod.flushLogs();
    const storage = await import(
      pathToFileURL(
        path.join(__dirname, '..', 'bookmarks-extension', 'chrome', 'lib', 'storage.js')
      ).href
    );
    assert.equal(storage.normalizeSettings({}).debugLogging, false);
    assert.equal(storage.normalizeSettings({ debugLogging: true }).debugLogging, true);
    assert.equal(storage.normalizeSettings({ debugLogging: 'yes' }).debugLogging, false);
    await storage.clearSyncState();
    const logs = await mod.getLogs();
    assert.equal(logs.some((entry) => entry.msg === 'keep me'), true);
    assert.equal(Array.isArray(data.debugLogs), true);
    assert.equal(data.debugLogs.some((entry) => entry.msg === 'keep me'), true);
  });

  it('exports a header without the API key and keeps the run id', async () => {
    mod.setLoggingEnabled(true);
    const runId = mod.createRunId();
    mod.setRunId(runId);
    mod.log.info('sync', 'merge done', { pushed: 3 });
    mod.debugWarn('sync', 'careful');
    const exported = await mod.exportLogs();
    assert.equal(exported.client.version, '1.2.2');
    assert.equal(exported.settings.apiKey, undefined);
    assert.equal(exported.settings.apiBaseUrl, 'http://127.0.0.1:31059');
    assert.equal(exported.settings.matchByUrl, true);
    assert.equal(exported.logs.at(-1).runId, runId);
    assert.equal(exported.logs.some((entry) => entry.msg === 'merge done'), true);
    assert.equal(JSON.stringify(exported).includes('bms_secretvalue'), false);
  });
});
