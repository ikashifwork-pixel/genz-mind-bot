/**
 * Genz Mind signal engine.
 *
 * One timeframe-agnostic confluence model. Every input is an independent
 * check with its own weight, so the "why" list is honest and the score can
 * be audited instead of invented.
 *
 * This produces a *probabilistic bias* for a binary-options style trade
 * (CALL / PUT + expiry). It is not a guarantee and never claims a win rate.
 */

import {
  ema, sma, rsi, macd, stochastic, bollinger, atr, atrSeries, adx,
  donchian, rollingVwap, slope, valueAt, percentileRank, lastDefined,
} from "./indicators.js";
import { detectPatterns, marketStructure, keyLevels, fairValueGaps, supplyDemandZones } from "./patterns.js";
import { newsSentiment, calendarRisk } from "./news.js";
import { clamp, round } from "./util.js";

export const DISCLAIMER =
  "Educational analysis only. Binary options and leveraged trading can lose your whole stake. " +
  "No signal is certain, past behaviour does not predict the future, and you alone are responsible " +
  "for every trade you place. Never trade money you cannot afford to lose.";

export const TF_LABEL = { "1m": "M1", "5m": "M5", "15m": "M15", "1h": "H1", "4h": "H4", "1d": "D1" };

const EXPIRY = {
  "1m": 120,
  "5m": 600,
  "15m": 900,
  "1h": 3600,
  "4h": 14400,
  "1d": 86400,
};

export function expiryLabel(seconds) {
  if (seconds < 3600) return `${Math.round(seconds / 60)} min`;
  if (seconds < 86400) {
    const h = seconds / 3600;
    return `${Number.isInteger(h) ? h : h.toFixed(1)} hour${h === 1 ? "" : "s"}`;
  }
  const d = seconds / 86400;
  return `${Number.isInteger(d) ? d : d.toFixed(1)} day${d === 1 ? "" : "s"}`;
}

export function sessionInfo(date = new Date()) {
  const h = date.getUTCHours() + date.getUTCMinutes() / 60;
  const london = h >= 7 && h < 16.5;
  const ny = h >= 12.5 && h < 21;
  const overlap = london && ny;
  const asian = h >= 0 && h < 7;
  const label = overlap
    ? "London + New York overlap"
    : london
    ? "London session"
    : ny
    ? "New York session"
    : asian
    ? "Asian session"
    : "Late session";
  const weight = overlap ? 1 : london || ny ? 0.8 : asian ? 0.45 : 0.35;
  return { london, ny, overlap, asian, label, weight, hourUtc: h };
}

function closedBars(candles, stepMs, now) {
  if (!candles?.length) return [];
  const closed = candles.filter((c) => c.t + stepMs <= now + 1500);
  return closed.length >= 30 ? closed : candles;
}

function gradeFor(confidence) {
  if (confidence >= 82) return "A+";
  if (confidence >= 74) return "A";
  if (confidence >= 66) return "B";
  if (confidence >= 58) return "C";
  return "—";
}

function component(key, label, weight, dir, text, extra = {}) {
  return {
    key,
    label,
    weight,
    dir: clamp(dir, -1, 1),
    text,
    ...extra,
  };
}

/**
 * @param {object} symbol  config symbol object
 * @param {string} tf      "1m" | "5m" | "15m" | "1h" | "4h" | "1d"
 * @param {object} data    getMarketData() result
 * @param {object} ctx     { news, calendar, cfg, now }
 */
export function analyze(symbol, tf, data, ctx = {}) {
  const now = ctx.now || Date.now();
  const marketMode = ctx.marketMode === "otc" ? "otc" : "real";
  const market = ctx.market === "futures" ? "futures" : "spot";
  const tfSeconds = data.tfSeconds || { "1m": 60, "5m": 300, "15m": 900, "1h": 3600, "4h": 14400, "1d": 86400 }[tf];
  const tfMs = tfSeconds * 1000;

  if (!data?.ok || !data.candles?.length) {
    return {
      status: "no-data",
      symbol: symbol.id,
      tf,
      message: data?.error || "Market data is unavailable right now.",
      generatedAt: now,
    };
  }

  const bars = closedBars(data.candles, tfMs, now);
  if (bars.length < 55) {
    return {
      status: "no-data",
      symbol: symbol.id,
      tf,
      message: "Not enough closed candles yet. Try a higher timeframe.",
      generatedAt: now,
    };
  }

  const price = Number.isFinite(data.price) ? data.price : bars[bars.length - 1].c;
  const closes = bars.map((b) => b.c);
  const last = bars[bars.length - 1];
  const prev = bars[bars.length - 2] || last;

  /* ---------------------------- indicators ---------------------------- */
  const e9 = ema(closes, 9);
  const e21 = ema(closes, 21);
  const e50 = ema(closes, 50);
  const e200 = ema(closes, 200);
  const rsiSeries = rsi(closes, 14);
  const macdRes = macd(closes, 12, 26, 9);
  const stoch = stochastic(bars, 14, 3, 3);
  const bb = bollinger(closes, 20, 2);
  const atrSeriesRes = atrSeries(bars, 14);
  const atrValue = lastDefined(atrSeriesRes) || atr(bars, 14) || price * 0.001;
  const adxRes = adx(bars, 14);
  const donch = donchian(bars, 20);
  const vwapSeries = rollingVwap(bars, 20);

  const ema9 = valueAt(e9);
  const ema21 = valueAt(e21);
  const ema50 = valueAt(e50);
  const ema200 = valueAt(e200);
  const rsiValue = valueAt(rsiSeries) ?? 50;
  const rsiPrev = valueAt(rsiSeries, 3) ?? rsiValue;
  const macdLine = valueAt(macdRes.line);
  const macdSignal = valueAt(macdRes.signal);
  const macdHist = valueAt(macdRes.hist);
  const macdHistPrev = valueAt(macdRes.hist, 1);
  const stochK = valueAt(stoch.k);
  const stochD = valueAt(stoch.d);
  const stochKPrev = valueAt(stoch.k, 1);
  const stochDPrev = valueAt(stoch.d, 1);
  const bbUpper = valueAt(bb.upper);
  const bbMid = valueAt(bb.mid);
  const bbLower = valueAt(bb.lower);
  const bbPercentB = valueAt(bb.percentB);
  const bbWidth = valueAt(bb.width);
  const adxValue = valueAt(adxRes.adx) ?? 0;
  const plusDI = valueAt(adxRes.plusDI) ?? 0;
  const minusDI = valueAt(adxRes.minusDI) ?? 0;
  const donUpper = valueAt(donch.upper);
  const donLower = valueAt(donch.lower);
  const vwap = valueAt(vwapSeries);

  const atrHistory = atrSeriesRes.filter((v) => v != null).slice(-100);
  const atrAvg = atrHistory.length > 20 ? atrHistory.slice(-30).reduce((a, b) => a + b, 0) / Math.min(30, atrHistory.length) : atrValue;
  const atrRatio = atrAvg ? atrValue / atrAvg : 1;
  const bwHistory = bb.width.filter((v) => v != null).slice(-100);
  const bwRank = percentileRank(bwHistory, bbWidth);

  /* --------------------------- higher timeframe ----------------------- */
  const htfBars = closedBars(data.htfCandles || [], (data.htfSeconds || tfSeconds * 4) * 1000, now);
  const htfCloses = htfBars.map((b) => b.c);
  const htfE20 = valueAt(ema(htfCloses, 20));
  const htfE50 = valueAt(ema(htfCloses, 50));
  const htfE200 = valueAt(ema(htfCloses, 200));
  const htfAtr = atr(htfBars, 14) || atrValue;
  const htfSlope = slope(ema(htfCloses, 50), 5, price);

  let htfDir = 0;
  let htfText = "Higher-timeframe trend is not clear";
  if (htfE20 != null && htfE50 != null) {
    const spread = (htfE20 - htfE50) / Math.max(htfAtr, 1e-9);
    htfDir = clamp(spread / 0.55, -1, 1);
    if (price > htfE50) htfDir += 0.15;
    else htfDir -= 0.15;
    htfDir = clamp(htfDir, -1, 1);
    const htfTf = data.htfTf || "H1";
    htfText =
      Math.abs(spread) < 0.12
        ? `${htfTf} trend is flat — EMA20 and EMA50 are together`
        : `${htfTf} trend is ${spread > 0 ? "bullish" : "bearish"} — EMA20 ${spread > 0 ? "above" : "below"} EMA50, price ${price > htfE50 ? "above" : "below"} it`;
  }

  const dailyBars = data.dailyCandles || [];
  const dailyCloses = dailyBars.map((b) => b.c);
  const dailyE50 = valueAt(ema(dailyCloses, 50));
  const dailyE200 = valueAt(ema(dailyCloses, 200));
  const longBias = dailyE50 != null && dailyE200 != null ? Math.sign(dailyE50 - dailyE200) : 0;

  /* ----------------------------- components --------------------------- */
  const comps = [];

  comps.push(component("trend", `Higher-timeframe trend (${data.htfTf || "H1"})`, 16, htfDir, htfText));

  /* EMA stack */
  let stackDir = 0;
  let stackText = "EMAs are tangled — no clean stack";
  if (ema9 != null && ema21 != null && ema50 != null) {
    const up = ema9 > ema21 && ema21 > ema50;
    const down = ema9 < ema21 && ema21 < ema50;
    if (up) stackDir = 1;
    else if (down) stackDir = -1;
    else stackDir = clamp((ema9 - ema21) / Math.max(atrValue, 1e-9), -0.6, 0.6);
    if (ema200 != null) stackDir += price > ema200 ? 0.2 : -0.2;
    stackDir = clamp(stackDir, -1, 1);
    stackText = up
      ? `EMA stack is bullish: EMA9 > EMA21 > EMA50${ema200 != null ? " and price is above EMA200" : ""}`
      : down
      ? `EMA stack is bearish: EMA9 < EMA21 < EMA50${ema200 != null ? " and price is below EMA200" : ""}`
      : "EMAs are crossing — momentum is changing";
  }
  comps.push(component("ema", "EMA stack (9 / 21 / 50)", 12, stackDir, stackText));

  /* MACD */
  let macdDir = 0;
  let macdText = "MACD is not ready yet";
  if (macdHist != null) {
    const norm = clamp(macdHist / Math.max(atrValue * 0.25, 1e-9), -1, 1);
    const crossedUp = macdHistPrev != null && macdHistPrev <= 0 && macdHist > 0;
    const crossedDown = macdHistPrev != null && macdHistPrev >= 0 && macdHist < 0;
    macdDir = crossedUp ? 1 : crossedDown ? -1 : norm * 0.8;
    macdText = crossedUp
      ? "MACD just crossed bullish — momentum is turning up"
      : crossedDown
      ? "MACD just crossed bearish — momentum is turning down"
      : `MACD histogram is ${macdHist > 0 ? "positive (bullish)" : "negative (bearish)"} and ${
          macdHistPrev != null && Math.abs(macdHist) > Math.abs(macdHistPrev) ? "growing" : "shrinking"
        }`;
  }
  comps.push(component("macd", "MACD (12, 26, 9)", 12, macdDir, macdText));

  /* RSI */
  let rsiDir = 0;
  let rsiText = `RSI ${rsiValue.toFixed(0)}`;
  if (rsiValue >= 55 && rsiValue <= 72) {
    rsiDir = 1;
    rsiText = `RSI ${rsiValue.toFixed(0)} — buyers in control, not overbought`;
  } else if (rsiValue <= 45 && rsiValue >= 28) {
    rsiDir = -1;
    rsiText = `RSI ${rsiValue.toFixed(0)} — sellers in control, not oversold`;
  } else if (rsiValue > 72) {
    rsiDir = -0.35;
    rsiText = `RSI ${rsiValue.toFixed(0)} — overbought, continuation is risky`;
  } else if (rsiValue < 28) {
    rsiDir = 0.35;
    rsiText = `RSI ${rsiValue.toFixed(0)} — oversold, a bounce is possible`;
  } else {
    rsiDir = clamp((rsiValue - 50) / 25, -0.6, 0.6);
    rsiText = `RSI ${rsiValue.toFixed(0)} — neutral zone`;
  }
  rsiDir += clamp((rsiValue - rsiPrev) / 12, -0.35, 0.35);
  comps.push(component("rsi", "RSI (14)", 10, rsiDir, rsiText));

  /* Stochastic */
  let stochDir = 0;
  let stochText = "Stochastic is not ready yet";
  if (stochK != null && stochD != null) {
    const crossUp = stochKPrev != null && stochDPrev != null && stochKPrev <= stochDPrev && stochK > stochD;
    const crossDown = stochKPrev != null && stochDPrev != null && stochKPrev >= stochDPrev && stochK < stochD;
    if (crossUp && stochK < 80) stochDir = 1;
    else if (crossDown && stochK > 20) stochDir = -1;
    else if (stochK >= 80) stochDir = -0.3;
    else if (stochK <= 20) stochDir = 0.3;
    else stochDir = clamp((stochK - 50) / 50, -0.5, 0.5);
    stochText = crossUp
      ? `Stochastic crossed up at ${stochK.toFixed(0)} — short-term bullish trigger`
      : crossDown
      ? `Stochastic crossed down at ${stochK.toFixed(0)} — short-term bearish trigger`
      : `Stochastic K ${stochK.toFixed(0)} / D ${stochD.toFixed(0)} — ${
          stochK > 80 ? "overbought" : stochK < 20 ? "oversold" : "mid-range"
        }`;
  }
  comps.push(component("stoch", "Stochastic (14, 3, 3)", 8, stochDir, stochText));

  /* Bollinger */
  let bbDir = 0;
  let bbText = "Bollinger Bands are not ready yet";
  if (bbPercentB != null) {
    const trending = adxValue >= 25;
    if (trending) {
      bbDir = clamp((bbPercentB - 50) / 45, -1, 1);
      bbText = `Trend mode: price is at ${bbPercentB.toFixed(0)}% of the band (band walk ${
        bbPercentB > 50 ? "up" : "down"
      })`;
    } else {
      bbDir = clamp((50 - bbPercentB) / 45, -1, 1);
      bbText = `Range mode: price is at ${bbPercentB.toFixed(0)}% of the band — ${
        bbPercentB > 80 ? "stretched to the upper band" : bbPercentB < 20 ? "stretched to the lower band" : "inside the bands"
      }`;
    }
  }
  comps.push(component("bb", "Bollinger Bands (20, 2)", 8, bbDir, bbText));

  /* Candlestick patterns */
  const patterns = detectPatterns(bars);
  const bullP = patterns.filter((p) => p.dir === "bull").reduce((a, p) => a + p.strength, 0);
  const bearP = patterns.filter((p) => p.dir === "bear").reduce((a, p) => a + p.strength, 0);
  const patternDir = clamp(bullP - bearP, -1, 1);
  const topPattern = patterns.slice().sort((a, b) => b.strength - a.strength)[0];
  comps.push(
    component(
      "pattern",
      "Candlestick pattern",
      10,
      patternDir,
      topPattern ? topPattern.text : "No clear candlestick pattern on the last closed candle",
      { patterns }
    )
  );

  /* Market structure */
  const structure = marketStructure(bars, 2);
  comps.push(component("structure", "Market structure", 10, structure.dir, structure.text));

  /* Key levels */
  const levels = keyLevels(bars, price, atrValue);
  const nearSupport = levels.distanceToSupport;
  const nearResistance = levels.distanceToResistance;
  const levelDir = clamp((nearResistance - nearSupport) / 3, -1, 1);
  comps.push(
    component(
      "levels",
      "Support / resistance",
      6,
      levelDir,
      `Support ${nearSupport.toFixed(1)}×ATR below, resistance ${nearResistance.toFixed(1)}×ATR above — ${
        nearSupport < nearResistance ? "more room to the upside" : "more room to the downside"
      }`,
      { levels }
    )
  );

  /* Fair value gaps */
  const fvg = fairValueGaps(bars, price);
  let fvgDir = 0;
  let fvgText = "No fresh fair value gap near price";
  if (fvg.demand && fvg.supply) {
    fvgDir = 0.1;
    fvgText = `Open FVGs on both sides — demand ${round(fvg.demand.bottom, symbol.digits ?? 5)}–${round(
      fvg.demand.top,
      symbol.digits ?? 5
    )} below, supply ${round(fvg.supply.bottom, symbol.digits ?? 5)}–${round(fvg.supply.top, symbol.digits ?? 5)} above`;
  } else if (fvg.demand) {
    fvgDir = 0.55;
    fvgText = `Unfilled bullish FVG ${round(fvg.demand.bottom, symbol.digits ?? 5)}–${round(
      fvg.demand.top,
      symbol.digits ?? 5
    )} below price — dip-buy support`;
  } else if (fvg.supply) {
    fvgDir = -0.55;
    fvgText = `Unfilled bearish FVG ${round(fvg.supply.bottom, symbol.digits ?? 5)}–${round(
      fvg.supply.top,
      symbol.digits ?? 5
    )} above price — rally-sell resistance`;
  }
  comps.push(component("fvg", "Fair value gap (FVG)", 6, fvgDir, fvgText, { fvg }));

  /* Demand / supply order blocks */
  const zoneBook = supplyDemandZones(bars, price, atrValue);
  let zoneDir = 0;
  let zoneText = "No fresh demand or supply zone";
  if (zoneBook.demand && price <= zoneBook.demand.top + atrValue * 0.35) {
    zoneDir = 0.7;
    zoneText = `Price is testing demand ${round(zoneBook.demand.bottom, symbol.digits ?? 5)}–${round(
      zoneBook.demand.top,
      symbol.digits ?? 5
    )} — bounce bias`;
  } else if (zoneBook.supply && price >= zoneBook.supply.bottom - atrValue * 0.35) {
    zoneDir = -0.7;
    zoneText = `Price is testing supply ${round(zoneBook.supply.bottom, symbol.digits ?? 5)}–${round(
      zoneBook.supply.top,
      symbol.digits ?? 5
    )} — rejection bias`;
  } else if (zoneBook.demand && zoneBook.supply) {
    const roomUp = (zoneBook.supply.bottom - price) / Math.max(atrValue, 1e-9);
    const roomDown = (price - zoneBook.demand.top) / Math.max(atrValue, 1e-9);
    zoneDir = clamp((roomUp - roomDown) / 4, -0.4, 0.4);
    zoneText = `Nearest demand ${round(zoneBook.demand.bottom, symbol.digits ?? 5)}–${round(
      zoneBook.demand.top,
      symbol.digits ?? 5
    )} below, supply ${round(zoneBook.supply.bottom, symbol.digits ?? 5)}–${round(
      zoneBook.supply.top,
      symbol.digits ?? 5
    )} above`;
  }
  comps.push(component("zone", "Demand / supply zone", 6, zoneDir, zoneText, { zones: zoneBook }));

  /* Volume (skipped when the provider gives no volume, e.g. Yahoo FX) */
  const volSum = bars.slice(-20).reduce((a, b) => a + (b.v || 0), 0);
  if (volSum > 0) {
    const vAvg = lastDefined(sma(bars.map((b) => b.v || 0), 20)) || 0;
    const vLast = last.v || 0;
    const rel = vAvg ? vLast / vAvg : 1;
    const candleDir = Math.sign(last.c - last.o);
    const volDir = candleDir * clamp((rel - 0.75) / 1.1, -0.4, 1);
    comps.push(
      component(
        "volume",
        "Volume confirmation",
        4,
        volDir,
        `Last candle volume is ${rel.toFixed(2)}× the 20-bar average — ${
          rel > 1.3 ? "strong participation" : rel < 0.7 ? "thin participation" : "normal participation"
        }`
      )
    );
  }

  /* News sentiment */
  const sentiment = newsSentiment(ctx.news?.items, symbol);
  if (sentiment.count > 0) {
    const word =
      sentiment.score > 0.25 ? "bullish" : sentiment.score < -0.25 ? "bearish" : "mixed / neutral";
    comps.push(
      component(
        "news",
        "News sentiment",
        4,
        sentiment.score,
        `${sentiment.count} recent headlines for ${symbol.base}/${symbol.quote} read ${word}`
      )
    );
  }

  /* ------------------------------ score ------------------------------- */
  if (marketMode === "otc") {
    /* OTC books are broker-generated and usually mean-reverting, so the
       trend block is damped and the range blocks are boosted. This is a
       real-market proxy, not the broker's own tick feed. */
    const factors = {
      trend: 0.45,
      ema: 0.55,
      macd: 0.65,
      structure: 0.5,
      levels: 0.8,
      pattern: 1.1,
      rsi: 1.35,
      stoch: 1.4,
      bb: 1.6,
      volume: 1,
      news: 0.7,
      fvg: 1.2,
      zone: 1.3,
    };
    for (const c of comps) c.weight = round(c.weight * (factors[c.key] ?? 1), 2);
  }

  const totalWeight = comps.reduce((a, c) => a + c.weight, 0);
  const rawScore = comps.reduce((a, c) => a + c.dir * c.weight, 0) / totalWeight * 100;
  const band = ctx.cfg?.signals?.neutralBand ?? 9;

  let direction = "WAIT";
  if (rawScore >= band) direction = "CALL";
  else if (rawScore <= -band) direction = "PUT";

  /* --------------------------- confidence ----------------------------- */
  let confidence = 50 + Math.abs(rawScore) * 0.45;

  /* trend strength */
  if (adxValue < 18) confidence -= 7;
  else if (adxValue >= 32) confidence += 2;

  /* volatility regime */
  if (atrRatio > 2.2) confidence -= 6;
  else if (atrRatio < 0.5) confidence -= 4;

  /* dead session */
  const session = sessionInfo(new Date(now));
  const jpyPair = symbol.quote === "JPY" || symbol.base === "JPY";
  if (symbol.kind === "forex" && session.asian && !jpyPair && !["AUD", "NZD"].includes(symbol.base)) {
    confidence -= 3;
  }

  /* news blackout */
  const risk = calendarRisk(ctx.calendar, symbol, ctx.cfg?.news?.calendarRiskMinutes ?? 45, now);
  if (risk.risk) confidence = Math.min(confidence, 58);

  /* mixed timeframe: penalise a trade that fights the daily bias */
  if (longBias !== 0 && direction !== "WAIT" && Math.sign(rawScore) !== longBias) confidence -= 3;

  /* OTC proxy is an approximation — never let it look as strong as real data */
  if (marketMode === "otc") confidence -= 4;

  confidence = Math.round(clamp(confidence, 5, 95));

  const minConfidence = ctx.cfg?.signals?.minConfidence ?? 55;
  if (confidence < minConfidence) direction = "WAIT";

  /* ------------------------- setup description ------------------------ */
  let setup = "Momentum";
  let setupText = "Momentum is the main driver here";
  const nearUpper = donUpper != null && (donUpper - price) / atrValue <= 0.35;
  const nearLower = donLower != null && (price - donLower) / atrValue <= 0.35;
  const nearEma21 = ema21 != null && Math.abs(price - ema21) / atrValue <= 0.5;

  if (adxValue < 18) {
    setup = "Range scalp";
    setupText = "ADX is below 18 — price is ranging, keep the expiry short";
  } else if ((nearUpper && direction === "CALL") || (nearLower && direction === "PUT")) {
    setup = "Breakout";
    setupText = "Price is testing the 20-bar range edge with trend support";
  } else if (nearEma21 && htfDir !== 0 && Math.sign(htfDir) === Math.sign(rawScore)) {
    setup = "Pullback";
    setupText = "Price pulled back to the EMA21 inside a higher-timeframe trend";
  } else if (patterns.some((p) => p.dir !== "neutral" && p.strength >= 0.75)) {
    setup = "Reversal / continuation candle";
    setupText = "A strong candlestick pattern is driving this setup";
  }

  /* --------------------------- entry & levels ------------------------- */
  const slDistance = atrValue * 1.4;
  const entry = price;
  const invalidation =
    direction === "PUT" ? price + slDistance : price - slDistance;
  const target = direction === "PUT" ? levels.support?.price ?? price - slDistance * 1.5 : levels.resistance?.price ?? price + slDistance * 1.5;

  const expirySeconds = EXPIRY[tf] || tfSeconds * 2;

  /* ------------------------------ reasons ----------------------------- */
  const sign = Math.sign(rawScore);
  const reasons = comps
    .map((c) => {
      const contribution = c.dir * c.weight;
      return {
        key: c.key,
        label: c.label,
        weight: c.weight,
        dir: c.dir,
        contribution: round(contribution, 1),
        aligned: sign !== 0 && Math.sign(c.dir) === sign && Math.abs(c.dir) >= 0.2,
        text: c.text,
      };
    })
    .sort((a, b) => Math.abs(b.contribution) - Math.abs(a.contribution));

  const aligned = reasons.filter((r) => r.aligned);
  const against = reasons.filter((r) => sign !== 0 && Math.sign(r.dir) === -sign && Math.abs(r.dir) >= 0.2);

  /* ------------------------------ summary ----------------------------- */
  const action = direction === "CALL" ? "BUY" : direction === "PUT" ? "SELL" : "WAIT";
  const dirWord = action === "WAIT" ? "NO TRADE" : `${action} (${direction === "CALL" ? "up" : "down"})`;
  const top = aligned.slice(0, 3).map((r) => r.text);
  const topAgainst = against.slice(0, 2).map((r) => r.text);
  const modeTag = marketMode === "otc" ? "OTC proxy — " : market === "futures" ? "Futures — " : "";

  const summary =
    direction === "WAIT"
      ? `${modeTag}No clean edge on ${symbol.label} ${TF_LABEL[tf]}. The checks are mixed (${Math.round(
          confidence
        )}% confluence), so the honest answer is to wait for a better candle close.`
      : `${modeTag}${dirWord} bias on ${symbol.label} ${TF_LABEL[tf]} with ${confidence}% confluence. ${top[0]}. ${
          top[1] || ""
        }${risk.risk ? " High-impact news is close — reduce size or skip." : ""}`.trim();

  const summaryUr =
    direction === "WAIT"
      ? `${symbol.label} ${TF_LABEL[tf]} par abhi clear edge nahi hai. Checks mix ho rahe hain (${Math.round(
          confidence
        )}% confluence) — behtar candle close ka intezar karein.`
      : `${symbol.label} ${TF_LABEL[tf]} par ${action} bias, ${confidence}% confluence. ${
          htfDir > 0 ? "Higher timeframe trend upar" : htfDir < 0 ? "Higher timeframe trend neeche" : "Higher timeframe flat"
        }, ${patterns[0]?.name || "koi strong pattern nahi"}, aur momentum ${
          macdHist > 0 ? "bullish" : "bearish"
        }. Expiry ${expiryLabel(expirySeconds)} — stake chhota rakhein aur risk manage karein.`;

  /* ------------------------------ payload ----------------------------- */
  return {
    status: direction === "WAIT" ? "wait" : "ready",
    symbol: symbol.id,
    label: symbol.label,
    flag: symbol.flag,
    kind: symbol.kind,
    tf,
    tfLabel: TF_LABEL[tf],
    htfTf: data.htfTf || "H1",
    direction,
    action,
    dirWord,
    marketMode,
    marketModeLabel: marketMode === "otc" ? "OTC proxy (real-market range bias)" : "Real market",
    market,
    marketLabel: market === "futures" ? "Futures" : "Spot",
    proxyNote:
      marketMode === "otc"
        ? "Quotex OTC apni broker feed se price karta hai. Yeh signal real interbank market ka range-weighted proxy hai — broker ki OTC tick nahi."
        : "",
    confidence,
    grade: gradeFor(confidence),
    rawScore: round(rawScore, 1),
    setup,
    setupText,
    entry: round(entry, symbol.digits),
    price: round(price, symbol.digits),
    changePct: round(data.changePct || 0, 2),
    expirySeconds,
    expiryLabel: expiryLabel(expirySeconds),
    expiryOptions: [
      { seconds: tfSeconds, label: expiryLabel(tfSeconds) },
      { seconds: expirySeconds, label: expiryLabel(expirySeconds) },
      { seconds: Math.min(expirySeconds * 2, 86400), label: expiryLabel(Math.min(expirySeconds * 2, 86400)) },
    ],
    invalidation: round(invalidation, symbol.digits),
    target: round(target, symbol.digits),
    atr: round(atrValue, symbol.digits + 1),
    atrPct: round((atrValue / price) * 100, 2),
    atrRatio: round(atrRatio, 2),
    volatility: atrRatio > 1.6 ? "high" : atrRatio < 0.65 ? "low" : "normal",
    session: session.label,
    sessionWeight: session.weight,
    structure: { label: structure.label, dir: structure.dir, text: structure.text },
    levels: {
      support: round(levels.support.price, symbol.digits),
      resistance: round(levels.resistance.price, symbol.digits),
      supportTouches: levels.support.touches,
      resistanceTouches: levels.resistance.touches,
      distanceToSupportAtr: round(nearSupport, 2),
      distanceToResistanceAtr: round(nearResistance, 2),
    },
    indicators: {
      ema9: round(ema9 ?? price, symbol.digits),
      ema21: round(ema21 ?? price, symbol.digits),
      ema50: round(ema50 ?? price, symbol.digits),
      ema200: round(ema200 ?? price, symbol.digits),
      rsi: round(rsiValue, 1),
      macd: round(macdLine ?? 0, symbol.digits + 1),
      macdSignal: round(macdSignal ?? 0, symbol.digits + 1),
      macdHist: round(macdHist ?? 0, symbol.digits + 1),
      stochK: round(stochK ?? 50, 1),
      stochD: round(stochD ?? 50, 1),
      adx: round(adxValue, 1),
      plusDI: round(plusDI, 1),
      minusDI: round(minusDI, 1),
      bbUpper: round(bbUpper ?? price, symbol.digits),
      bbMid: round(bbMid ?? price, symbol.digits),
      bbLower: round(bbLower ?? price, symbol.digits),
      bbPercentB: round(bbPercentB ?? 50, 1),
      bbWidth: round(bbWidth ?? 0, 2),
      bbWidthRank: round(bwRank, 0),
      atr: round(atrValue, symbol.digits + 1),
      donchianUpper: round(donUpper ?? price, symbol.digits),
      donchianLower: round(donLower ?? price, symbol.digits),
      vwap: round(vwap ?? price, symbol.digits),
    },
    patterns: patterns.map((p) => ({ name: p.name, dir: p.dir, strength: round(p.strength, 2), text: p.text })),
    fvg: {
      demand: fvg.demand
        ? { bottom: round(fvg.demand.bottom, symbol.digits), top: round(fvg.demand.top, symbol.digits) }
        : null,
      supply: fvg.supply
        ? { bottom: round(fvg.supply.bottom, symbol.digits), top: round(fvg.supply.top, symbol.digits) }
        : null,
      openCount: fvg.count,
    },
    zones: {
      demand: zoneBook.demand
        ? { bottom: round(zoneBook.demand.bottom, symbol.digits), top: round(zoneBook.demand.top, symbol.digits) }
        : null,
      supply: zoneBook.supply
        ? { bottom: round(zoneBook.supply.bottom, symbol.digits), top: round(zoneBook.supply.top, symbol.digits) }
        : null,
      liveCount: zoneBook.zones.length,
    },
    reasons,
    alignedCount: aligned.length,
    totalChecks: reasons.length,
    news: {
      score: round(sentiment.score, 2),
      word: sentiment.score > 0.25 ? "bullish" : sentiment.score < -0.25 ? "bearish" : "neutral",
      headlines: sentiment.headlines,
      count: sentiment.count,
    },
    calendar: {
      risk: risk.risk,
      minutes: risk.minutes,
      events: risk.events.map((e) => ({
        title: e.title,
        currency: e.currency,
        at: e.at,
        impact: e.impact,
        forecast: e.forecast,
        previous: e.previous,
      })),
    },
    summary,
    summaryUr,
    riskNote: risk.risk
      ? "High-impact news is within the blackout window. Signals can slip through stops — consider skipping this one."
      : "Use a small fixed stake per trade and never martingale a loss.",
    candleTime: last.t,
    validUntil: last.t + tfMs,
    generatedAt: now,
    source: data.source,
    quoteSource: data.quoteSource,
    demo: !!data.demo,
    disclaimer: DISCLAIMER,
  };
}

/** Runs the engine across many symbols and returns the strongest first. */
export async function analyzeMany(symbols, tf, loader, ctx = {}, concurrency = 4) {
  const out = [];
  let i = 0;

  async function worker() {
    while (i < symbols.length) {
      const symbol = symbols[i];
      i += 1;
      try {
        const data = await loader(symbol, tf);
        const sig = analyze(symbol, tf, data, ctx);
        if (sig.status === "ready") out.push(sig);
      } catch {
        /* skip a broken symbol, keep the scan alive */
      }
    }
  }

  await Promise.all(Array.from({ length: Math.min(concurrency, symbols.length) }, worker));
  out.sort((a, b) => b.confidence - a.confidence);
  return out;
}
