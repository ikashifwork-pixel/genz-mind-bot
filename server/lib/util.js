/**
 * Small shared helpers: HTTP fetch with timeout, TTL cache with stale
 * fallback, .env loader and number formatting.
 */

import fs from "node:fs";

const UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 " +
  "(KHTML, like Gecko) Chrome/124.0 Safari/537.36";

export async function fetchText(url, { timeout = 9000, headers = {}, method = "GET", body } = {}) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeout);
  try {
    const res = await fetch(url, {
      method,
      body,
      signal: ctrl.signal,
      redirect: "follow",
      headers: {
        "user-agent": UA,
        accept: "*/*",
        "accept-language": "en-US,en;q=0.9",
        ...headers,
      },
    });
    if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
    return await res.text();
  } finally {
    clearTimeout(timer);
  }
}

export async function fetchJson(url, opts = {}) {
  const text = await fetchText(url, opts);
  try {
    return JSON.parse(text);
  } catch {
    throw new Error(`Invalid JSON from ${url}`);
  }
}

/* ------------------------------------------------------------------ */
/*  TTL cache                                                          */
/* ------------------------------------------------------------------ */

const store = new Map();

const PENDING_MAX_MS = 25_000;

/**
 * Cache `fn()` under `key` for `ttl` ms. Concurrent callers share one
 * request. If a refresh fails, the last good value is served instead of
 * an error (markets keep working when a provider hiccups).
 *
 * A request can never block the cache forever: every caller is bounded by
 * `maxPendingMs` (default 25s) and a stale pending promise is abandoned, so
 * one stuck socket cannot poison the key for the rest of the process.
 */
export async function cached(key, ttl, fn, opts = {}) {
  const maxPendingMs = opts.maxPendingMs ?? PENDING_MAX_MS;
  const hit = store.get(key);
  const now = Date.now();
  if (hit && hit.value !== undefined && now - hit.at < ttl) return hit.value;

  const bound = (promise, ms, fallback) =>
    new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        if (fallback !== undefined) resolve(fallback);
        else reject(new Error(`timeout: ${key}`));
      }, Math.max(500, ms));
      promise.then(
        (v) => {
          clearTimeout(timer);
          resolve(v);
        },
        (e) => {
          clearTimeout(timer);
          reject(e);
        }
      );
    });

  if (hit && hit.pending) {
    const age = now - (hit.pendingAt || 0);
    if (age < maxPendingMs) return bound(hit.pending, maxPendingMs - age, hit.value);
  }

  const pending = (async () => {
    try {
      const value = await fn();
      store.set(key, { at: Date.now(), value });
      return value;
    } catch (err) {
      if (hit && hit.value !== undefined) {
        store.set(key, { at: hit.at, value: hit.value });
        return hit.value;
      }
      throw err;
    }
  })();

  store.set(key, { ...(hit || {}), pending, pendingAt: Date.now() });
  try {
    return await bound(pending, maxPendingMs, hit?.value);
  } finally {
    const cur = store.get(key);
    if (cur && cur.pending === pending) {
      const { pending: _drop, pendingAt: _dropAt, ...rest } = cur;
      store.set(key, rest);
    }
  }
}

export function cachePeek(key) {
  return store.get(key)?.value;
}

export function cacheClear(prefix = "") {
  for (const key of store.keys()) if (key.startsWith(prefix)) store.delete(key);
}

/* ------------------------------------------------------------------ */
/*  .env loader (zero dependency)                                      */
/* ------------------------------------------------------------------ */

export function loadEnv(file = ".env") {
  try {
    const raw = fs.readFileSync(file, "utf8");
    for (const line of raw.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith("#")) continue;
      const eq = trimmed.indexOf("=");
      if (eq < 1) continue;
      const key = trimmed.slice(0, eq).trim();
      let value = trimmed.slice(eq + 1).trim();
      if (
        (value.startsWith('"') && value.endsWith('"')) ||
        (value.startsWith("'") && value.endsWith("'"))
      ) {
        value = value.slice(1, -1);
      }
      if (process.env[key] === undefined) process.env[key] = value;
    }
  } catch {
    /* no .env file - fine */
  }
}

/* ------------------------------------------------------------------ */
/*  Formatting                                                         */
/* ------------------------------------------------------------------ */

export const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

export function round(value, digits = 2) {
  if (!Number.isFinite(value)) return 0;
  const p = 10 ** digits;
  return Math.round(value * p) / p;
}

export function pct(value, digits = 1) {
  if (!Number.isFinite(value)) return "—";
  return `${value >= 0 ? "+" : ""}${value.toFixed(digits)}%`;
}

export function fmtPrice(value, digits = 5) {
  if (!Number.isFinite(value)) return "—";
  return Number(value).toFixed(digits);
}

export function timeAgo(ts, now = Date.now()) {
  const s = Math.max(0, Math.round((now - ts) / 1000));
  if (s < 5) return "just now";
  if (s < 60) return `${s}s ago`;
  const m = Math.round(s / 60);
  if (m < 60) return `${m}m ago`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h}h ago`;
  return `${Math.round(h / 24)}d ago`;
}

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
