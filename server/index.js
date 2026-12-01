/**
 * Genz Mind Bot - HTTP server (zero dependencies).
 *
 * Serves the Telegram Mini App from /public and a small JSON API:
 *   GET  /api/config
 *   POST /api/session
 *   GET  /api/quotes
 *   GET  /api/signal?symbol=EURUSD&tf=5m
 *   GET  /api/scan?tf=5m
 *   GET  /api/candles?symbol=EURUSD&tf=5m
 *   GET  /api/news
 *   GET  /api/calendar
 *   POST /api/event
 *   GET  /api/health
 */

import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { loadEnv, cached, clamp } from "./lib/util.js";
import { getMarketData, getQuotes, TIMEFRAMES } from "./lib/market.js";
import { getNews, getCalendar } from "./lib/news.js";
import { analyze, analyzeMany, DISCLAIMER } from "./lib/engine.js";
import { validateInitData, signSession, verifySession } from "./lib/telegram.js";
import { WalletStore } from "./lib/wallet.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const PUBLIC_DIR = path.join(ROOT, "public");
const CONFIG_FILE = path.join(ROOT, "genz.config.json");

loadEnv(path.join(ROOT, ".env"));

/* ------------------------------------------------------------------ */
/*  Config (hot reloaded when the file changes)                        */
/* ------------------------------------------------------------------ */

let cfgCache = null;
let cfgMtime = 0;
let cfgChecked = 0;

function loadConfig() {
  const raw = fs.readFileSync(CONFIG_FILE, "utf8");
  const cfg = JSON.parse(raw);

  cfg.telegram.botToken = process.env.BOT_TOKEN || cfg.telegram.botToken || "";
  /* On Vercel the platform knows its own origin, so prefer it over a stale
     PUBLIC_URL that may have been left over from a local tunnel. */
  const vercelHost =
    process.env.VERCEL_PROJECT_PRODUCTION_URL || process.env.VERCEL_URL || "";
  const publicUrl =
    (process.env.VERCEL && vercelHost ? `https://${vercelHost}` : "") ||
    process.env.PUBLIC_URL ||
    process.env.RENDER_EXTERNAL_URL ||
    "";
  cfg.telegram.webAppUrl = publicUrl || cfg.telegram.webAppUrl || "";
  cfg.server.publicUrl = publicUrl || cfg.server.publicUrl || "";
  cfg.telegram.botUsername =
    process.env.BOT_USERNAME || cfg.telegram.botUsername || "genz_mind_signals_bot";
  cfg.server.port = Number(process.env.PORT || cfg.server.port || 8080);
  if (process.env.ADS_PER_UNLOCK) cfg.ads.adsPerUnlock = Number(process.env.ADS_PER_UNLOCK) || cfg.ads.adsPerUnlock;
  cfg.devMode = process.env.DEV_MODE === "false" ? false : true;

  /* sensible defaults */
  cfg.signals = cfg.signals || {};
  cfg.signals.minConfidence = clamp(Number(cfg.signals.minConfidence) || 55, 40, 95);
  cfg.signals.neutralBand = clamp(Number(cfg.signals.neutralBand) || 9, 1, 40);
  cfg.signals.topCount = clamp(Number(cfg.signals.topCount) || 4, 1, 8);
  cfg.ads = cfg.ads || {};
  cfg.ads.adsPerUnlock = clamp(Number(cfg.ads.adsPerUnlock) || 2, 1, 6);
  cfg.ads.unlockMinutes = clamp(Number(cfg.ads.unlockMinutes) || 10, 1, 240);
  cfg.ads.cooldownSeconds = clamp(Number(cfg.ads.cooldownSeconds) || 45, 5, 600);
  cfg.ads.sessionCap = clamp(Number(cfg.ads.sessionCap) || 16, 1, 100);
  cfg.ads.zones = cfg.ads.zones || {};
  cfg.ads.houseAd = cfg.ads.houseAd || { enabled: false };

  /* coin economy */
  cfg.coins = cfg.coins || {};
  cfg.coins.enabled = cfg.coins.enabled !== false;
  cfg.coins.adReward = clamp(Number(cfg.coins.adReward) || 6, 1, 200);
  cfg.coins.adCooldownSeconds = clamp(Number(cfg.coins.adCooldownSeconds) || 20, 5, 600);
  cfg.coins.adDailyCap = clamp(Number(cfg.coins.adDailyCap) || 12, 1, 100);
  cfg.coins.dailyBonus = clamp(Number(cfg.coins.dailyBonus) || 5, 0, 200);
  cfg.coins.referralInviter = clamp(Number(cfg.coins.referralInviter) || 30, 0, 500);
  cfg.coins.referralInvitee = clamp(Number(cfg.coins.referralInvitee) || 15, 0, 500);
  cfg.coins.unlockSingleCost = clamp(Number(cfg.coins.unlockSingleCost) || 3, 1, 500);
  cfg.coins.unlockAllCost = clamp(Number(cfg.coins.unlockAllCost) || 10, 1, 1000);
  cfg.coins.unlockMinutes = clamp(Number(cfg.coins.unlockMinutes) || 10, 1, 240);

  cfg.symbolsById = Object.fromEntries(cfg.symbols.map((s) => [s.id, s]));
  cfg.timeframes = (cfg.timeframes || Object.keys(TIMEFRAMES)).filter((t) => TIMEFRAMES[t]);

  return cfg;
}

function getConfig() {
  const now = Date.now();
  if (cfgCache && now - cfgChecked < 2000) return cfgCache;
  cfgChecked = now;
  try {
    const stat = fs.statSync(CONFIG_FILE);
    if (!cfgCache || stat.mtimeMs !== cfgMtime) {
      cfgCache = loadConfig();
      cfgMtime = stat.mtimeMs;
      log(`config loaded (${cfgCache.symbols.length} symbols, ${cfgCache.timeframes.length} timeframes)`);
    }
  } catch (err) {
    if (!cfgCache) throw err;
  }
  return cfgCache;
}

const cfg0 = getConfig();
const PORT = cfg0.server.port;
const DEV_MODE = cfg0.devMode;
const SECRET = process.env.SESSION_SECRET || "genz-mind-dev-secret-change-me";
const WALLET_DIR = process.env.VERCEL ? path.join("/tmp", "genz-data") : path.join(ROOT, "data");
const wallets = new WalletStore(path.join(WALLET_DIR, "wallets.json"));

/* ------------------------------------------------------------------ */
/*  Helpers                                                            */
/* ------------------------------------------------------------------ */

const startedAt = Date.now();

function log(...args) {
  const t = new Date().toISOString().slice(11, 19);
  console.log(`[${t}]`, ...args);
}

function json(res, status, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
    "content-length": Buffer.byteLength(body),
    "access-control-allow-origin": "*",
    "x-content-type-options": "nosniff",
  });
  res.end(body);
}

async function readJson(req, limit = 1_000_000) {
  /* Serverless platforms (Vercel) parse the JSON body before handing the
     request to the function, so the raw stream may already be consumed. */
  if (req.body !== undefined) {
    if (req.body && typeof req.body === "object") return req.body;
    if (typeof req.body === "string" && req.body.trim()) {
      try {
        return JSON.parse(req.body);
      } catch {
        return {};
      }
    }
  }

  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on("data", (chunk) => {
      size += chunk.length;
      if (size > limit) {
        reject(new Error("Body too large"));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      if (!chunks.length) return resolve({});
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString("utf8")));
      } catch {
        reject(new Error("Invalid JSON body"));
      }
    });
    req.on("error", reject);
  });
}

function clientIp(req) {
  const fwd = req.headers["x-forwarded-for"];
  if (typeof fwd === "string" && fwd.length) return fwd.split(",")[0].trim();
  return req.socket.remoteAddress || "unknown";
}

const buckets = new Map();
function rateLimit(key, max, windowMs) {
  const now = Date.now();
  let b = buckets.get(key);
  if (!b || now > b.reset) {
    b = { count: 0, reset: now + windowMs };
    buckets.set(key, b);
  }
  b.count += 1;
  return b.count <= max;
}

setInterval(() => {
  const now = Date.now();
  for (const [key, b] of buckets) if (now > b.reset + 60_000) buckets.delete(key);
}, 60_000).unref();

function authenticate(req) {
  const cfg = getConfig();
  const botToken = cfg.telegram.botToken;

  if (botToken && req.headers["x-bot-token"] === botToken) return { userId: "bot", via: "bot" };

  const auth = req.headers.authorization || "";
  const token = auth.startsWith("Bearer ") ? auth.slice(7) : "";
  const session = verifySession(token, SECRET);
  if (session) return { userId: session.uid, via: "session" };

  if (DEV_MODE || !botToken) return { userId: `guest:${clientIp(req)}`, via: "guest" };
  return null;
}

function sanitizeUser(user) {
  if (!user) return null;
  return {
    id: user.id,
    firstName: user.first_name || "",
    lastName: user.last_name || "",
    username: user.username || "",
    language: user.language_code || "",
    premium: !!user.is_premium,
    photo: user.photo_url || "",
  };
}

function publicConfig() {
  const cfg = getConfig();
  return {
    app: {
      name: cfg.app.name,
      shortName: cfg.app.shortName,
      tagline: cfg.app.tagline,
      channel: cfg.app.channel,
      support: cfg.app.support,
      disclaimerVersion: cfg.app.disclaimerVersion || 1,
    },
    symbols: cfg.symbols.map((s) => ({
      id: s.id,
      label: s.label,
      flag: s.flag,
      kind: s.kind,
      digits: s.digits,
      pip: s.pip,
      base: s.base,
      quote: s.quote,
    })),
    timeframes: cfg.timeframes,
    ads: cfg.ads,
    signals: {
      minConfidence: cfg.signals.minConfidence,
      neutralBand: cfg.signals.neutralBand,
      topCount: cfg.signals.topCount,
    },
    coins: cfg.coins,
    authRequired: !!cfg.telegram.botToken && !DEV_MODE,
    devMode: DEV_MODE,
    botUsername: cfg.telegram.botUsername || "",
    publicUrl: cfg.server.publicUrl || "",
    serverTime: Date.now(),
    disclaimer: DISCLAIMER,
  };
}

/* ------------------------------------------------------------------ */
/*  API                                                                */
/* ------------------------------------------------------------------ */

function signalTtl(tf) {
  return tf === "1m" || tf === "5m" ? 20_000 : 40_000;
}

async function buildSignal(symbolId, tf, mode = "real", market = "spot") {
  const cfg = getConfig();
  const symbol = cfg.symbolsById[symbolId];
  if (!symbol) throw new Error(`Unknown symbol ${symbolId}`);
  if (!TIMEFRAMES[tf]) throw new Error(`Unknown timeframe ${tf}`);

  const marketMode = mode === "otc" ? "otc" : "real";
  const marketKind = market === "futures" ? "futures" : "spot";

  return cached(`signal:${symbolId}:${tf}:${marketMode}:${marketKind}`, signalTtl(tf), async () => {
    const [data, news, calendar] = await Promise.all([
      getMarketData(symbol, tf, { market: marketKind }),
      getNews(cfg),
      getCalendar(cfg).catch(() => ({ events: [] })),
    ]);
    return analyze(symbol, tf, data, {
      news,
      calendar,
      cfg,
      now: Date.now(),
      marketMode,
      market: marketKind,
    });
  });
}

const routes = {
  "GET /api/health": async () => ({
    status: 200,
    body: {
      ok: true,
      name: getConfig().app.name,
      uptimeSeconds: Math.round((Date.now() - startedAt) / 1000),
      devMode: DEV_MODE,
      botConfigured: !!getConfig().telegram.botToken,
      adsConfigured: Object.values(getConfig().ads.zones || {}).some(Boolean),
      node: process.version,
    },
  }),

  "GET /api/config": async () => ({ status: 200, body: publicConfig() }),

  "POST /api/session": async (req) => {
    const cfg = getConfig();
    const body = await readJson(req);
    const botToken = cfg.telegram.botToken;

    if (botToken) {
      const check = validateInitData(body.initData, botToken);
      if (check.ok) {
        const uid = check.user?.id ?? `tg:${check.queryId || "unknown"}`;
        return {
          status: 200,
          body: {
            token: signSession(uid, SECRET),
            user: sanitizeUser(check.user),
            verified: true,
            devMode: false,
          },
        };
      }
      if (!DEV_MODE) return { status: 401, body: { error: check.error, verified: false } };
    }

    return {
      status: 200,
      body: {
        token: signSession(`guest:${clientIp(req)}`, SECRET, 6 * 3600),
        user: { id: 0, firstName: "Guest" },
        verified: false,
        devMode: true,
      },
    };
  },

  "GET /api/wallet": async (req, url, auth) => ({
    status: 200,
    body: { wallet: wallets.view(auth.userId, getConfig()) },
  }),

  "POST /api/coins/ad": async (req, url, auth) => {
    if (!rateLimit(`coins-ad:${auth.userId}`, 40, 60_000)) {
      return { status: 429, body: { error: "Too many requests" } };
    }
    try {
      return { status: 200, body: wallets.grantAd(auth.userId, getConfig()) };
    } catch (err) {
      return { status: err.status || 400, body: { error: err.message } };
    }
  },

  "POST /api/coins/daily": async (req, url, auth) => {
    if (!rateLimit(`coins-daily:${auth.userId}`, 20, 60_000)) {
      return { status: 429, body: { error: "Too many requests" } };
    }
    try {
      return { status: 200, body: wallets.grantDaily(auth.userId, getConfig()) };
    } catch (err) {
      return { status: err.status || 400, body: { error: err.message } };
    }
  },

  "POST /api/coins/unlock": async (req, url, auth) => {
    if (!rateLimit(`coins-unlock:${auth.userId}`, 40, 60_000)) {
      return { status: 429, body: { error: "Too many requests" } };
    }
    const body = await readJson(req);
    try {
      const result = wallets.unlock(auth.userId, getConfig(), {
        symbol: String(body.symbol || "").toUpperCase(),
        tf: String(body.tf || ""),
        scope: body.scope === "all" ? "all" : "single",
      });
      return { status: 200, body: result };
    } catch (err) {
      return { status: err.status || 400, body: { error: err.message } };
    }
  },

  "POST /api/referral": async (req, url, auth) => {
    if (!rateLimit(`referral:${auth.userId}`, 10, 3600_000)) {
      return { status: 429, body: { error: "Too many referral attempts" } };
    }
    const body = await readJson(req);
    try {
      return { status: 200, body: wallets.applyReferral(auth.userId, getConfig(), body.code) };
    } catch (err) {
      return { status: err.status || 400, body: { error: err.message } };
    }
  },

  "GET /api/quotes": async (req, url, auth) => {
    const cfg = getConfig();
    if (!rateLimit(`quotes:${auth.userId}`, 120, 60_000)) return { status: 429, body: { error: "Too many requests" } };
    const market = url.searchParams.get("market") === "futures" ? "futures" : "spot";
    const quotes = await getQuotes(cfg.symbols, { market });
    return { status: 200, body: { quotes, market, at: Date.now() } };
  },

  "GET /api/signal": async (req, url, auth) => {
    const cfg = getConfig();
    const symbolId = (url.searchParams.get("symbol") || "EURUSD").toUpperCase();
    const tf = url.searchParams.get("tf") || "5m";
    const mode = url.searchParams.get("mode") || "real";
    const market = url.searchParams.get("market") || "spot";
    const max = cfg.signals.maxPerHourPerUser || 90;
    if (!rateLimit(`signal:${auth.userId}`, max, 3600_000)) {
      return { status: 429, body: { error: "Signal limit reached for this hour. Please wait." } };
    }
    try {
      const signal = await buildSignal(symbolId, tf, mode, market);
      return { status: 200, body: { signal, at: Date.now() } };
    } catch (err) {
      return { status: 400, body: { error: err.message } };
    }
  },

  "GET /api/scan": async (req, url, auth) => {
    const cfg = getConfig();
    const tf = url.searchParams.get("tf") || "5m";
    const scope = url.searchParams.get("scope") || "binary";
    const mode = url.searchParams.get("mode") || "real";
    const market = url.searchParams.get("market") || "spot";
    const marketMode = mode === "otc" ? "otc" : "real";
    const marketKind = market === "futures" ? "futures" : "spot";

    const kinds =
      scope === "forex" ? ["forex", "metal"] : scope === "crypto" ? ["crypto"] : null;
    const symbols = kinds ? cfg.symbols.filter((s) => kinds.includes(s.kind)) : cfg.symbols;

    if (!rateLimit(`scan:${auth.userId}`, 20, 60_000)) return { status: 429, body: { error: "Too many scans" } };
    try {
      const [news, calendar] = await Promise.all([
        getNews(cfg).catch(() => null),
        getCalendar(cfg).catch(() => null),
      ]);
      const signals = await cached(`scan:${scope}:${tf}:${marketMode}:${marketKind}`, 30_000, () =>
        analyzeMany(
          symbols,
          tf,
          (symbol, t) => getMarketData(symbol, t, { market: marketKind }),
          { cfg, news, calendar, marketMode, market: marketKind },
          4
        )
      );
      return {
        status: 200,
        body: { signals: signals.slice(0, cfg.signals.topCount), scope, tf, marketMode, market: marketKind, at: Date.now() },
      };
    } catch (err) {
      return { status: 400, body: { error: err.message } };
    }
  },

  "GET /api/candles": async (req, url, auth) => {
    const cfg = getConfig();
    const symbolId = (url.searchParams.get("symbol") || "EURUSD").toUpperCase();
    const tf = url.searchParams.get("tf") || "5m";
    const limit = clamp(Number(url.searchParams.get("limit")) || 120, 30, 400);
    const symbol = cfg.symbolsById[symbolId];
    if (!symbol) return { status: 400, body: { error: "Unknown symbol" } };
    if (!rateLimit(`candles:${auth.userId}`, 60, 60_000)) return { status: 429, body: { error: "Too many requests" } };
    const data = await getMarketData(symbol, tf);
    if (!data.ok) return { status: 502, body: { error: data.error } };
    return {
      status: 200,
      body: {
        symbol: symbolId,
        tf,
        source: data.source,
        price: data.price,
        candles: data.candles.slice(-limit).map((c) => ({
          t: c.t,
          o: Number(c.o.toFixed(symbol.digits)),
          h: Number(c.h.toFixed(symbol.digits)),
          l: Number(c.l.toFixed(symbol.digits)),
          c: Number(c.c.toFixed(symbol.digits)),
        })),
      },
    };
  },

  "GET /api/news": async () => {
    const cfg = getConfig();
    const [news, calendar] = await Promise.all([
      getNews(cfg).catch(() => ({ items: [], updatedAt: Date.now(), sources: 0 })),
      getCalendar(cfg).catch(() => ({ events: [], updatedAt: Date.now() })),
    ]);
    const now = Date.now();
    return {
      status: 200,
      body: {
        items: news.items,
        sources: news.sources,
        updatedAt: news.updatedAt,
        calendar: calendar.events
          .filter((e) => e.at > now - 2 * 3600_000 && e.at < now + 48 * 3600_000)
          .slice(0, 12),
      },
    };
  },

  "GET /api/calendar": async () => {
    const cfg = getConfig();
    const calendar = await getCalendar(cfg);
    return { status: 200, body: calendar };
  },

  "POST /api/event": async (req, url, auth) => {
    const body = await readJson(req);
    const type = String(body.type || "").slice(0, 40);
    const allowed = new Set(["ad_request", "ad_shown", "ad_failed", "unlock", "view", "copy", "share", "scan", "result"]);
    if (!allowed.has(type)) return { status: 400, body: { error: "Unknown event" } };
    if (!rateLimit(`event:${auth.userId}`, 200, 60_000)) return { status: 429, body: { error: "Too many events" } };
    try {
      fs.mkdirSync(path.join(ROOT, "logs"), { recursive: true });
      fs.appendFileSync(
        path.join(ROOT, "logs", "events.jsonl"),
        `${JSON.stringify({
          at: Date.now(),
          type,
          user: auth.via === "session" ? auth.userId : auth.via,
          symbol: body.symbol || null,
          tf: body.tf || null,
          value: body.value ?? null,
          meta: body.meta || null,
        })}\n`
      );
    } catch {
      /* logging must never break the app */
    }
    return { status: 200, body: { ok: true } };
  },
};

/* ------------------------------------------------------------------ */
/*  Static files                                                       */
/* ------------------------------------------------------------------ */

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon",
  ".webmanifest": "application/manifest+json",
  ".woff2": "font/woff2",
};

function serveStatic(pathname, req, res) {
  let rel = decodeURIComponent(pathname);
  if (rel === "/" || rel === "") rel = "/index.html";
  const full = path.resolve(PUBLIC_DIR, `.${rel}`);
  if (!full.startsWith(PUBLIC_DIR + path.sep) && full !== path.join(PUBLIC_DIR, "index.html")) {
    res.writeHead(403).end("Forbidden");
    return;
  }

  fs.stat(full, (err, stat) => {
    if (err || !stat.isFile()) {
      res.writeHead(404, { "content-type": "text/plain; charset=utf-8" }).end("Not found");
      return;
    }
    const ext = path.extname(full).toLowerCase();
    const noStore = [".html", ".css", ".js"].includes(ext);
    res.writeHead(200, {
      "content-type": MIME[ext] || "application/octet-stream",
      "cache-control": noStore ? "no-store" : "public, max-age=300",
      "content-length": stat.size,
      "x-content-type-options": "nosniff",
      "referrer-policy": "strict-origin-when-cross-origin",
    });
    if (req.method === "HEAD") return res.end();
    fs.createReadStream(full).pipe(res);
  });
}

/* ------------------------------------------------------------------ */
/*  Server                                                             */
/* ------------------------------------------------------------------ */

export async function handle(req, res) {
  const url = new URL(req.url, `http://${req.headers.host || "localhost"}`);

  if (req.method === "OPTIONS") {
    res.writeHead(204, {
      "access-control-allow-origin": "*",
      "access-control-allow-headers": "authorization, content-type, x-bot-token",
      "access-control-allow-methods": "GET, POST, OPTIONS",
    });
    return res.end();
  }

  if (!url.pathname.startsWith("/api/")) {
    if (req.method !== "GET" && req.method !== "HEAD") {
      res.writeHead(405).end("Method not allowed");
      return;
    }
    return serveStatic(url.pathname, req, res);
  }

  const route = routes[`${req.method} ${url.pathname}`];
  if (!route) return json(res, 404, { error: "Unknown endpoint" });

  /* These endpoints must be reachable *before* login:
     - /api/config  -> discover symbols + whether auth is required
     - /api/health  -> uptime probe
     - /api/session -> the login endpoint itself (validates Telegram initData) */
  const isPublic =
    url.pathname === "/api/config" ||
    url.pathname === "/api/health" ||
    url.pathname === "/api/session";
  const auth = isPublic ? { userId: `guest:${clientIp(req)}`, via: "public" } : authenticate(req);
  if (!auth) return json(res, 401, { error: "Open this app from the Telegram bot to continue." });

  try {
    const result = await route(req, url, auth);
    return json(res, result.status, result.body);
  } catch (err) {
    log("API error", url.pathname, err.message);
    return json(res, 500, { error: err.message || "Server error" });
  }
}

/* Only bind a port when executed directly. On Vercel the platform imports
   `handle` and calls it per request instead. */
const isDirectRun =
  process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isDirectRun) {
  const server = http.createServer(handle);

  server.listen(PORT, () => {
    const cfg = getConfig();
    const line = "=".repeat(58);
    console.log("");
    console.log(`  ${line}`);
    console.log(`   GENZ MIND BOT  -  Telegram Mini App + signal engine`);
    console.log(`  ${line}`);
    console.log(`   Local:      http://localhost:${PORT}`);
    console.log(`   Symbols:    ${cfg.symbols.length} (${cfg.symbols.slice(0, 5).map((s) => s.id).join(", ")}...)`);
    console.log(`   Timeframes: ${cfg.timeframes.join(", ")}`);
    console.log(`   Mode:       ${DEV_MODE ? "DEV - Telegram login optional" : "PRODUCTION - Telegram login required"}`);
    if (!cfg.telegram.botToken) console.log("   [!] BOT_TOKEN is empty - add it to .env before going live");
    if (!Object.values(cfg.ads.zones || {}).some(Boolean)) {
      console.log("   [!] No Monetag zone IDs yet - house ad / instant unlock fallback");
    }
    console.log(`  ${line}`);
    console.log("");
  });

  process.on("SIGINT", () => {
    log("shutting down");
    server.close(() => process.exit(0));
  });
}
