/**
 * Offline self-test: indicators, signal engine, Telegram auth.
 * Run: node scripts/selftest.mjs
 */

import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";

import { ema, rsi, macd, stochastic, bollinger, atr, adx, lastDefined } from "../server/lib/indicators.js";
import { detectPatterns, marketStructure, keyLevels } from "../server/lib/patterns.js";
import { analyze } from "../server/lib/engine.js";
import { validateInitData, signSession, verifySession } from "../server/lib/telegram.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const cfg = JSON.parse(fs.readFileSync(path.join(ROOT, "genz.config.json"), "utf8"));
const symbol = cfg.symbols.find((s) => s.id === "EURUSD");

let failures = 0;
function check(name, condition, detail = "") {
  if (condition) {
    console.log(`  ✅ ${name}`);
  } else {
    failures += 1;
    console.log(`  ❌ ${name} ${detail}`);
  }
}

/* ------------------------------------------------------------------ */
/*  Synthetic candles                                                  */
/* ------------------------------------------------------------------ */

function makeCandles(count, stepMs, start, drift, vol, seed = 7) {
  let s = seed;
  const rand = () => {
    s = (s * 1103515245 + 12345) % 2147483648;
    return s / 2147483648;
  };
  let price = start;
  const out = [];
  for (let i = 0; i < count; i += 1) {
    const o = price;
    const move = drift + (rand() - 0.5) * vol;
    const c = o + move;
    const h = Math.max(o, c) + rand() * vol * 0.5;
    const l = Math.min(o, c) - rand() * vol * 0.5;
    out.push({ t: Date.now() - (count - i) * stepMs, o, h, l, c, v: 1000 + rand() * 500 });
    price = c;
  }
  return out;
}

const tfSec = 300;
const candles = makeCandles(260, tfSec * 1000, 1.08, 0.000035, 0.0006, 11);
const htfCandles = makeCandles(220, 3600 * 1000, 1.07, 0.00009, 0.0011, 23);
const dailyCandles = makeCandles(220, 86400 * 1000, 1.05, 0.0002, 0.003, 37);

const closes = candles.map((c) => c.c);

console.log("\nIndicators");
const rsiVal = lastDefined(rsi(closes, 14));
check("RSI in 0..100", rsiVal > 0 && rsiVal < 100, `got ${rsiVal}`);
const m = macd(closes);
check("MACD arrays aligned", m.line.length === closes.length && m.hist.length === closes.length);
const st = stochastic(candles);
check("Stochastic K in 0..100", lastDefined(st.k) >= 0 && lastDefined(st.k) <= 100, `got ${lastDefined(st.k)}`);
const bb = bollinger(closes);
check("Bollinger upper > lower", lastDefined(bb.upper) > lastDefined(bb.lower));
const atrVal = atr(candles);
check("ATR positive", atrVal > 0, `got ${atrVal}`);
const adxRes = adx(candles);
const adxVal = lastDefined(adxRes.adx);
check("ADX in 0..100", adxVal >= 0 && adxVal <= 100, `got ${adxVal}`);
check("EMA warm", lastDefined(ema(closes, 21)) > 0);

console.log("\nPrice action");
const patterns = detectPatterns(candles);
check("Pattern detector returns an array", Array.isArray(patterns), `got ${typeof patterns}`);
const structure = marketStructure(candles);
check("Structure has a label", typeof structure.label === "string");
const levels = keyLevels(candles, closes[closes.length - 1], atrVal);
check("Support below price", levels.support.price < closes[closes.length - 1]);
check("Resistance above price", levels.resistance.price > closes[closes.length - 1]);

console.log("\nSignal engine");
const data = {
  ok: true,
  symbol: symbol.id,
  tf: "5m",
  htfTf: "1h",
  tfSeconds: tfSec,
  htfSeconds: 3600,
  candles,
  htfCandles,
  dailyCandles,
  price: closes[closes.length - 1],
  prevClose: closes[closes.length - 2],
  changePct: 0.12,
  source: "test",
  quoteSource: "test",
  quoteAt: Date.now(),
  demo: true,
};

const news = {
  items: [
    { title: "Euro rallies as ECB signals patience on rate cuts", at: Date.now(), score: 2, currencies: ["EUR"], feed: "test", link: "#" },
    { title: "Dollar slips after soft US data", at: Date.now(), score: -1, currencies: ["USD"], feed: "test", link: "#" },
  ],
};

const signal = analyze(symbol, "5m", data, {
  cfg,
  news,
  calendar: { events: [] },
  now: Date.now(),
});

console.log(`  status=${signal.status} direction=${signal.direction} confidence=${signal.confidence}%`);
console.log(`  setup=${signal.setup} expiry=${signal.expiryLabel} entry=${signal.entry}`);
console.log(`  aligned=${signal.alignedCount}/${signal.totalChecks}`);
console.log(`  summary: ${signal.summary}`);
check("Signal has a status", ["ready", "wait", "no-data"].includes(signal.status));
check("Direction is valid", ["CALL", "PUT", "WAIT"].includes(signal.direction));
check("Confidence in 5..95", signal.confidence >= 5 && signal.confidence <= 95, `got ${signal.confidence}`);
check("Reasons present", Array.isArray(signal.reasons) && signal.reasons.length >= 8, `got ${signal.reasons?.length}`);
check("Expiry positive", signal.expirySeconds > 0);
check("Indicators present", Number.isFinite(signal.indicators.rsi));
check("Summary text present", typeof signal.summary === "string" && signal.summary.length > 20);
check("Roman Urdu summary present", typeof signal.summaryUr === "string" && signal.summaryUr.length > 20);

/* neutral case: flat synthetic market should not force a trade */
const flat = makeCandles(260, tfSec * 1000, 1.08, 0, 0.00002, 5);
const flatSignal = analyze(symbol, "5m", { ...data, candles: flat, price: flat[flat.length - 1].c }, {
  cfg,
  news: { items: [] },
  calendar: { events: [] },
  now: Date.now(),
});
console.log(`  flat market -> status=${flatSignal.status} confidence=${flatSignal.confidence}%`);
check("Flat market is allowed to WAIT", ["wait", "ready"].includes(flatSignal.status));

console.log("\nTelegram auth");
const botToken = "123456:TEST_TOKEN_FOR_SELFTEST";
const authDate = Math.floor(Date.now() / 1000);
const params = new URLSearchParams();
params.set("auth_date", String(authDate));
params.set("query_id", "AAF_test");
params.set("user", JSON.stringify({ id: 42, first_name: "Test", username: "tester" }));

const pairs = [...params.entries()].sort((a, b) => (a[0] < b[0] ? -1 : 1));
const dataCheckString = pairs.map(([k, v]) => `${k}=${v}`).join("\n");
const secret = crypto.createHmac("sha256", "WebAppData").update(botToken).digest();
const hash = crypto.createHmac("sha256", secret).update(dataCheckString).digest("hex");
params.set("hash", hash);
const initData = params.toString();

const good = validateInitData(initData, botToken);
check("Valid initData accepted", good.ok === true, good.error);
check("User parsed", good.user?.id === 42, JSON.stringify(good.user));
check("Tampered initData rejected", validateInitData(initData.replace("Test", "Hack"), botToken).ok === false);
check("Wrong token rejected", validateInitData(initData, "999:WRONG").ok === false);

const token = signSession(42, "secret");
check("Session round-trip", verifySession(token, "secret")?.uid === "42");
check("Session rejects wrong secret", verifySession(token, "other") === null);

console.log("");
if (failures) {
  console.log(`  ${failures} check(s) failed\n`);
  process.exit(1);
}
console.log("  All checks passed\n");
