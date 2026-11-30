/**
 * Market data layer.
 *
 * Free, no-key providers, tried in order so one blocked host never kills
 * the app:
 *   quotes   : TradingView scanner -> Swissquote BBO -> Yahoo chart meta -> Binance
 *   candles  : Binance (crypto) -> Yahoo chart API
 *   gold spot: TradingView -> Swissquote -> gold-api.com (Yahoo only has futures)
 */

import { cached, fetchJson, fetchText, clamp, sleep } from "./util.js";

const YAHOO_HOSTS = ["https://query1.finance.yahoo.com", "https://query2.finance.yahoo.com"];

export const TIMEFRAMES = {
  "1m": { seconds: 60, yahoo: "1m", range: "5d", binance: "1m", htf: "15m", ttl: 25_000 },
  "5m": { seconds: 300, yahoo: "5m", range: "1mo", binance: "5m", htf: "1h", ttl: 45_000 },
  "15m": { seconds: 900, yahoo: "15m", range: "1mo", binance: "15m", htf: "1h", ttl: 90_000 },
  "1h": { seconds: 3600, yahoo: "1h", range: "3mo", binance: "1h", htf: "4h", ttl: 240_000 },
  "4h": { seconds: 14400, yahoo: null, range: "6mo", binance: "4h", htf: "1d", ttl: 480_000 },
  "1d": { seconds: 86400, yahoo: "1d", range: "2y", binance: "1d", htf: "1d", ttl: 900_000 },
};

export const HTF_OF = { "1m": "15m", "5m": "1h", "15m": "1h", "1h": "4h", "4h": "1d", "1d": "1d" };

/* ------------------------------------------------------------------ */
/*  Candles                                                            */
/* ------------------------------------------------------------------ */

function toCandles(result) {
  const q = result?.indicators?.quote?.[0];
  const stamps = result?.timestamp;
  if (!q || !Array.isArray(stamps) || !stamps.length) return null;
  const out = [];
  for (let i = 0; i < stamps.length; i += 1) {
    const o = q.open?.[i];
    const h = q.high?.[i];
    const l = q.low?.[i];
    const c = q.close?.[i];
    if (![o, h, l, c].every((v) => Number.isFinite(v) && v > 0)) continue;
    out.push({ t: stamps[i] * 1000, o, h, l, c, v: Number.isFinite(q.volume?.[i]) ? q.volume[i] : 0 });
  }
  return out.length >= 30 ? out : null;
}

async function yahooCandles(ticker, interval, range) {
  const path =
    `/v8/finance/chart/${encodeURIComponent(ticker)}` +
    `?interval=${interval}&range=${range}&includePrePost=false&events=div%2Csplit`;

  /* Yahoo is the only free intraday FX feed, and a single host can flake.
     Query both hosts in parallel, then retry once before giving up. */
  const attempt = async () => {
    const results = await Promise.allSettled(
      YAHOO_HOSTS.map(async (host) => {
        const body = await fetchJson(`${host}${path}&_=${Date.now()}`, { timeout: 7000 });
        return toCandles(body?.chart?.result?.[0]);
      })
    );
    for (const r of results) {
      if (r.status === "fulfilled" && r.value) return r.value;
    }
    return null;
  };

  const first = await attempt();
  if (first) return first;
  await sleep(250);
  return attempt();
}

async function binanceCandles(symbol, interval, limit = 320, market = "spot") {
  try {
    const base =
      market === "futures"
        ? "https://fapi.binance.com/fapi/v1/klines"
        : "https://api.binance.com/api/v3/klines";
    const rows = await fetchJson(
      `${base}?symbol=${symbol}&interval=${interval}&limit=${limit}`,
      { timeout: 9000 }
    );
    if (!Array.isArray(rows) || rows.length < 30) return null;
    return rows
      .map((r) => ({
        t: Number(r[0]),
        o: Number(r[1]),
        h: Number(r[2]),
        l: Number(r[3]),
        c: Number(r[4]),
        v: Number(r[5]),
      }))
      .filter((c) => [c.t, c.o, c.h, c.l, c.c].every((v) => Number.isFinite(v) && v > 0));
  } catch {
    return null;
  }
}

/** Merge N source bars into one (used for 4h from 1h). */
export function aggregate(candles, factor) {
  if (!Number.isFinite(factor) || factor <= 1) return candles;
  const step = candles[1] ? candles[1].t - candles[0].t : 0;
  if (!step) return candles;
  const bucketMs = step * factor;
  const out = [];
  let bucket = null;
  for (const c of candles) {
    const key = Math.floor(c.t / bucketMs) * bucketMs;
    if (!bucket || bucket.t !== key) {
      if (bucket) out.push(bucket);
      bucket = { t: key, o: c.o, h: c.h, l: c.l, c: c.c, v: c.v || 0 };
    } else {
      bucket.h = Math.max(bucket.h, c.h);
      bucket.l = Math.min(bucket.l, c.l);
      bucket.c = c.c;
      bucket.v += c.v || 0;
    }
  }
  if (bucket) out.push(bucket);
  return out;
}

/* ------------------------------------------------------------------ */
/*  Gold spot                                                          */
/* ------------------------------------------------------------------ */

let GOLD = { price: null, at: 0, source: "" };

async function tvScan(tickers, columns = ["close", "change", "change_abs"]) {
  try {
    const body = await fetchJson("https://scanner.tradingview.com/global/scan", {
      method: "POST",
      timeout: 8000,
      headers: {
        "content-type": "application/json",
        origin: "https://www.tradingview.com",
        referer: "https://www.tradingview.com/",
      },
      body: JSON.stringify({ symbols: { tickers }, columns }),
    });
    const rows = body?.data;
    return Array.isArray(rows) && rows.length ? rows : null;
  } catch {
    return null;
  }
}

async function swissQuote(swissSymbol) {
  try {
    const body = await fetchJson(
      `https://forex-data-feed.swissquote.com/public-quotes/bboquotes/instrument/${encodeURIComponent(
        swissSymbol
      )}`,
      { timeout: 7000 }
    );
    const profiles = Array.isArray(body) ? body[0]?.spreadProfilePrices : null;
    if (!Array.isArray(profiles) || !profiles.length) return null;
    let best = null;
    for (const p of profiles) {
      const bid = Number(p?.bid);
      const ask = Number(p?.ask);
      if (!Number.isFinite(bid) || !Number.isFinite(ask) || bid <= 0 || ask <= 0) continue;
      const spread = ask - bid;
      if (!best || spread < best.spread) best = { bid, ask, spread };
    }
    return best ? (best.bid + best.ask) / 2 : null;
  } catch {
    return null;
  }
}

export async function goldSpot() {
  if (GOLD.price && Date.now() - GOLD.at < 5000) return GOLD;
  const now = Date.now();

  const rows = await tvScan(["FX_IDC:XAUUSD"]);
  const tvPrice = rows?.[0]?.d?.[0];
  if (Number.isFinite(tvPrice)) {
    GOLD = { price: tvPrice, at: now, source: "tradingview" };
    return GOLD;
  }

  const swiss = await swissQuote("XAU/USD");
  if (Number.isFinite(swiss)) {
    GOLD = { price: swiss, at: now, source: "swissquote" };
    return GOLD;
  }

  try {
    const body = await fetchJson("https://api.gold-api.com/price/XAU", { timeout: 6000 });
    if (Number.isFinite(body?.price)) {
      GOLD = { price: body.price, at: now, source: "gold-api" };
      return GOLD;
    }
  } catch {
    /* ignore */
  }

  return GOLD.price ? GOLD : null;
}

/* ------------------------------------------------------------------ */
/*  Synthetic candles (demo mode only)                                 */
/* ------------------------------------------------------------------ */

const DEMO_BASE = {
  EURUSD: 1.0865, GBPUSD: 1.2712, USDJPY: 157.2, AUDUSD: 0.6631, USDCAD: 1.3648,
  USDCHF: 0.8824, NZDUSD: 0.6089, EURJPY: 170.8, GBPJPY: 199.8, XAUUSD: 2648.5,
  BTCUSD: 96420, ETHUSD: 3345,
};

function demoCandles(symbolId, seconds, count = 320) {
  const base = DEMO_BASE[symbolId] || 1;
  const digits = base > 1000 ? 2 : base > 10 ? 3 : 5;
  const step = seconds * 1000;
  const start = Math.floor(Date.now() / step) * step - count * step;
  const vol = base * (symbolId === "XAUUSD" ? 0.0014 : symbolId.includes("BTC") ? 0.004 : 0.00055);
  let seed = symbolId.split("").reduce((a, ch) => a + ch.charCodeAt(0), 17) * 7919;
  const rand = () => {
    seed = (seed * 1103515245 + 12345) % 2147483648;
    return seed / 2147483648;
  };
  let price = base;
  let drift = 0;
  const out = [];
  for (let i = 0; i < count; i += 1) {
    if (i % 40 === 0) drift = (rand() - 0.5) * vol * 0.05;
    const meanRevert = (base - price) * 0.02;
    const move = drift + meanRevert + (rand() - 0.5) * vol;
    const o = price;
    const c = price + move;
    const h = Math.max(o, c) + rand() * vol * 0.4;
    const l = Math.min(o, c) - rand() * vol * 0.4;
    const r = (x) => Number(x.toFixed(digits));
    out.push({ t: start + i * step, o: r(o), h: r(h), l: r(l), c: r(c), v: 800 + rand() * 2400 });
    price = c;
  }
  return out;
}

/* ------------------------------------------------------------------ */
/*  Public API                                                         */
/* ------------------------------------------------------------------ */

async function candlesFor(symbol, tf, opts = {}) {
  const spec = TIMEFRAMES[tf];
  if (!spec) throw new Error(`Unknown timeframe ${tf}`);
  const market = opts.market === "futures" ? "futures" : "spot";

  const key = `candles:${symbol.id}:${tf}:${market}`;
  return cached(key, spec.ttl, async () => {
    /* crypto: Binance gives the cleanest candles (spot or perp) */
    if (symbol.binance && spec.binance) {
      const bin = await binanceCandles(symbol.binance, spec.binance, 320, market);
      if (bin) return { candles: bin, source: market === "futures" ? "binance-futures" : "binance" };
    }

    if (tf === "4h") {
      const hourly = await yahooCandles(symbol.yahoo, "1h", spec.range);
      if (hourly) return { candles: aggregate(hourly, 4), source: "yahoo" };
    } else {
      const raw = await yahooCandles(symbol.yahoo, spec.yahoo, spec.range);
      if (raw) return { candles: raw, source: "yahoo" };
    }

    return null;
  }).then((res) => {
    if (res) return res;
    /* simulated candles are opt-in only — never fake a live signal */
    if (process.env.ALLOW_DEMO === "1") {
      return { candles: demoCandles(symbol.id, spec.seconds), source: "simulated" };
    }
    return null;
  });
}

async function scaleGold(candles) {
  if (!candles?.length) return candles;
  const spot = await goldSpot();
  const last = candles[candles.length - 1].c;
  if (!spot?.price || !last) return candles;
  const factor = spot.price / last;
  if (!Number.isFinite(factor) || Math.abs(factor - 1) < 0.0002) return candles;
  return candles.map((c) => ({
    t: c.t,
    o: c.o * factor,
    h: c.h * factor,
    l: c.l * factor,
    c: c.c * factor,
    v: c.v,
  }));
}

/**
 * Everything the engine needs for one symbol + timeframe.
 */
export async function getMarketData(symbol, tf, opts = {}) {
  const market = opts.market === "futures" ? "futures" : "spot";
  const htfTf = HTF_OF[tf] || "1h";
  const [baseRes, htfRes, dailyRes] = await Promise.all([
    candlesFor(symbol, tf, { market }),
    htfTf === tf ? Promise.resolve(null) : candlesFor(symbol, htfTf, { market }),
    candlesFor(symbol, "1d", { market }),
  ]);

  if (!baseRes?.candles?.length) {
    return { ok: false, error: "No market data for this symbol right now", symbol: symbol.id, tf };
  }

  let candles = baseRes.candles;
  if (symbol.kind === "metal") candles = await scaleGold(candles);

  const quote = await getQuote(symbol, { market });
  const price = Number.isFinite(quote?.price) ? quote.price : candles[candles.length - 1].c;

  /* If the higher timeframe failed, aggregate the current series so the
     trend filter still works instead of silently going neutral. */
  const factor = TIMEFRAMES[htfTf] && TIMEFRAMES[tf] ? TIMEFRAMES[htfTf].seconds / TIMEFRAMES[tf].seconds : 1;
  const htfCandles =
    htfRes?.candles?.length ? htfRes.candles : factor > 1 ? aggregate(candles, factor) : candles;

  const dailyCandles = dailyRes?.candles?.length ? dailyRes.candles : htfCandles;
  const prevClose = quote?.prevClose ?? candles[candles.length - 2]?.c ?? price;

  return {
    ok: true,
    symbol: symbol.id,
    tf,
    htfTf,
    tfSeconds: TIMEFRAMES[tf].seconds,
    htfSeconds: TIMEFRAMES[htfTf]?.seconds || TIMEFRAMES[tf].seconds * 4,
    candles,
    htfCandles,
    dailyCandles,
    price,
    prevClose,
    changePct: prevClose ? ((price - prevClose) / prevClose) * 100 : 0,
    source: baseRes.source,
    market,
    quoteSource: quote?.source || baseRes.source,
    quoteAt: quote?.at || Date.now(),
    demo: baseRes.source === "simulated" || quote?.source === "simulated",
  };
}

/* ------------------------------------------------------------------ */
/*  Quotes                                                             */
/* ------------------------------------------------------------------ */

async function yahooQuote(symbol) {
  for (const host of YAHOO_HOSTS) {
    try {
      const body = await fetchJson(
        `${host}/v8/finance/chart/${encodeURIComponent(symbol.yahoo)}?interval=15m&range=1d&includePrePost=false`,
        { timeout: 8000 }
      );
      const meta = body?.chart?.result?.[0]?.meta;
      const price = meta?.regularMarketPrice;
      if (Number.isFinite(price)) {
        const prev = meta?.chartPreviousClose ?? meta?.previousClose ?? price;
        return { price, prevClose: prev, source: "yahoo", at: Date.now() };
      }
    } catch {
      /* next */
    }
  }
  return null;
}

export async function getQuote(symbol, opts = {}) {
  const market = opts.market === "futures" ? "futures" : "spot";
  return cached(`quote:${symbol.id}:${market}`, 5000, async () => {
    if (symbol.binance) {
      try {
        const base =
          market === "futures"
            ? "https://fapi.binance.com/fapi/v1/ticker/24hr"
            : "https://api.binance.com/api/v3/ticker/24hr";
        const body = await fetchJson(`${base}?symbol=${symbol.binance}`, { timeout: 6000 });
        const price = Number(body?.lastPrice);
        let prev = Number(body?.prevClosePrice);
        const pct = Number(body?.priceChangePercent);
        if (!Number.isFinite(prev) || prev <= 0) {
          if (Number.isFinite(pct)) prev = price / (1 + pct / 100);
          else prev = Number(body?.openPrice) || price;
        }
        if (Number.isFinite(price)) {
          return {
            price,
            prevClose: Number.isFinite(prev) ? prev : price,
            source: market === "futures" ? "binance-futures" : "binance",
            at: Date.now(),
          };
        }
      } catch {
        /* fall through */
      }
    }

    if (symbol.kind === "metal") {
      const spot = await goldSpot();
      if (spot?.price) return { price: spot.price, prevClose: spot.price, source: spot.source, at: spot.at };
    }

    if (symbol.tv) {
      const rows = await tvScan([symbol.tv]);
      const price = rows?.[0]?.d?.[0];
      const changeAbs = rows?.[0]?.d?.[2];
      if (Number.isFinite(price)) {
        return {
          price,
          prevClose: Number.isFinite(changeAbs) ? price - changeAbs : price,
          source: "tradingview",
          at: Date.now(),
        };
      }
    }

    if (symbol.swiss) {
      const px = await swissQuote(symbol.swiss);
      if (Number.isFinite(px)) return { price: px, prevClose: px, source: "swissquote", at: Date.now() };
    }

    const y = await yahooQuote(symbol);
    if (y) return y;

    if (process.env.ALLOW_DEMO === "1") {
      const series = demoCandles(symbol.id, 60, 2);
      const last = series[series.length - 1];
      return { price: last.c, prevClose: last.o, source: "simulated", at: Date.now() };
    }
    return null;
  }, { maxPendingMs: 12_000 });
}

export async function getQuotes(symbols, opts = {}) {
  const market = opts.market === "futures" ? "futures" : "spot";
  return cached(`quotes:batch:${market}:${symbols.map((s) => s.id).join(",")}`, 4000, async () => {
    const out = {};

    /* one TradingView request covers every FX / metal symbol */
    const tvSymbols = symbols.filter((s) => s.tv);
    if (tvSymbols.length) {
      const rows = await tvScan(tvSymbols.map((s) => s.tv));
      if (rows) {
        const bySymbol = Object.fromEntries(tvSymbols.map((s) => [s.tv, s]));
        for (const row of rows) {
          const symbol = bySymbol[row?.s];
          const price = row?.d?.[0];
          const changeAbs = row?.d?.[2];
          if (!symbol || !Number.isFinite(price)) continue;
          const prevClose = Number.isFinite(changeAbs) ? price - changeAbs : price;
          out[symbol.id] = {
            price,
            prevClose,
            changePct: prevClose ? ((price - prevClose) / prevClose) * 100 : 0,
            source: "tradingview",
            at: Date.now(),
          };
        }
      }
    }

    /* crypto + anything the batch missed */
    const missing = symbols.filter((s) => !out[s.id]);
    const rest = await Promise.all(
      missing.map(async (s) => {
        const q = await getQuote(s, { market }).catch(() => null);
        if (!q) return null;
        return [s.id, { ...q, changePct: q.prevClose ? ((q.price - q.prevClose) / q.prevClose) * 100 : 0 }];
      })
    );
    for (const row of rest) if (row) out[row[0]] = row[1];

    return out;
  }, { maxPendingMs: 20_000 });
}

/** Rough pip distance helper used by the UI. */
export function pipsBetween(a, b, pip) {
  return Math.abs(a - b) / (pip || 0.0001);
}

export { clamp };
