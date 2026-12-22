const { performance } = require('node:perf_hooks');

function integer(name, fallback, { min = 1, max = Number.MAX_SAFE_INTEGER } = {}) {
  const raw = process.env[name];
  if (raw === undefined || raw === '') return fallback;
  const value = Number(raw);
  if (!/^\d+$/.test(raw) || !Number.isSafeInteger(value) || value < min || value > max) {
    throw new Error(`Invalid ${name}: expected an integer from ${min} to ${max}`);
  }
  return value;
}

// Entries are inserted in expiry order. Never evict a live key to admit a new one.
function createWindow(capacity, duration, { now = () => performance.now(), maxKeys = 4096 } = {}) {
  const entries = new Map();
  function get(key, at) {
    for (const [oldKey, entry] of entries) {
      if (entry.until > at) break;
      entries.delete(oldKey);
    }
    return entries.get(key);
  }
  function seconds(ms) { return Math.max(1, Math.ceil(ms / 1000)); }
  function retry(key) {
    const at = now();
    const entry = get(key, at);
    if (entry) return entry.count >= capacity ? seconds(entry.until - at) : 0;
    if (entries.size >= maxKeys) return seconds(entries.values().next().value.until - at);
    return 0;
  }
  return {
    retry,
    take(key) {
      const wait = retry(key);
      if (wait) return wait;
      const entry = entries.get(key);
      if (entry) entry.count++;
      else entries.set(key, { count: 1, until: now() + duration });
      return 0;
    },
    clear(key) { entries.delete(key); },
  };
}

function createPacer(interval, options) {
  const window = createWindow(1, interval, options);
  return key => window.take(key);
}

function createSlots(max) {
  const active = new Map();
  let total = 0;
  return {
    get size() { return total; },
    full(keys) { return keys.some(([key, limit]) => (active.get(key) || 0) >= limit); },
    take(keys = []) {
      if (total >= max || this.full(keys)) return null;
      total++;
      for (const [key] of keys) active.set(key, (active.get(key) || 0) + 1);
      let released = false;
      return () => {
        if (released) return;
        released = true;
        total--;
        for (const [key] of keys) {
          const left = active.get(key) - 1;
          if (left) active.set(key, left);
          else active.delete(key);
        }
      };
    },
  };
}

const counters = new Map();
function count(key) {
  counters.set(key, (counters.get(key) || 0) + 1);
}

function limited(res, status, seconds, group, { html = false, plain = false, close = false } = {}) {
  count(`${group}.${status}`);
  const message = status === 429 ? 'Quá nhiều yêu cầu. Vui lòng thử lại sau.' : 'Hệ thống đang bận. Vui lòng thử lại sau.';
  res.set({ 'Retry-After': String(seconds), 'Cache-Control': 'no-store' });
  if (close) res.set('Connection', 'close');
  if (plain) return res.status(status).type('text/plain').send(`${message} (${seconds}s)`);
  if (html) return res.status(status).render('error', { title: String(status), message: `${message} (${seconds}s)` });
  return res.status(status).json({ error: message });
}

function drainCounters() {
  const snapshot = Object.fromEntries(counters);
  counters.clear();
  return snapshot;
}

module.exports = { integer, createWindow, createPacer, createSlots, limited, count, drainCounters };
