/**
 * Price-action layer: candlestick patterns, swing structure and key levels.
 * Everything works on CLOSED candles only.
 */

const body = (c) => Math.abs(c.c - c.o);
const range = (c) => Math.max(c.h - c.l, 1e-12);
const upperWick = (c) => c.h - Math.max(c.o, c.c);
const lowerWick = (c) => Math.min(c.o, c.c) - c.l;
const bullish = (c) => c.c > c.o;
const bearish = (c) => c.c < c.o;

function push(list, name, dir, strength, text) {
  list.push({ name, dir, strength: Math.max(0, Math.min(1, strength)), text });
}

/**
 * Detects the patterns that matter on the last 3 closed candles.
 * `dir` is "bull" | "bear" | "neutral".
 */
export function detectPatterns(bars) {
  const out = [];
  const n = bars.length;
  if (n < 3) return out;

  const c0 = bars[n - 1];
  const c1 = bars[n - 2];
  const c2 = bars[n - 3];

  const b0 = body(c0);
  const r0 = range(c0);
  const uw0 = upperWick(c0);
  const lw0 = lowerWick(c0);
  const bodyFrac = b0 / r0;
  const closePos = (c0.c - c0.l) / r0;

  /* --- single candle --- */
  if (bodyFrac < 0.12) {
    push(out, "Doji", "neutral", 0.35, "Doji candle — indecision, wait for the next close");
  }
  if (lw0 >= Math.max(b0 * 1.8, r0 * 0.45) && uw0 <= r0 * 0.28 && closePos > 0.6) {
    push(out, "Hammer", "bull", 0.75, "Hammer with a long lower wick — buyers rejected the drop");
  }
  if (uw0 >= Math.max(b0 * 1.8, r0 * 0.45) && lw0 <= r0 * 0.28 && closePos < 0.4) {
    push(out, "Shooting star", "bear", 0.75, "Shooting star with a long upper wick — sellers rejected the rally");
  }
  if (bodyFrac > 0.82 && bullish(c0) && closePos > 0.9) {
    push(out, "Bullish marubozu", "bull", 0.7, "Full-body bullish candle closing on its high");
  }
  if (bodyFrac > 0.82 && bearish(c0) && closePos < 0.1) {
    push(out, "Bearish marubozu", "bear", 0.7, "Full-body bearish candle closing on its low");
  }

  /* --- two candles --- */
  if (bullish(c0) && bearish(c1) && c0.c >= c1.o && c0.o <= c1.c && b0 > body(c1) * 0.9) {
    push(out, "Bullish engulfing", "bull", 0.85, "Bullish engulfing — the last candle swallowed the previous red body");
  }
  if (bearish(c0) && bullish(c1) && c0.c <= c1.o && c0.o >= c1.c && b0 > body(c1) * 0.9) {
    push(out, "Bearish engulfing", "bear", 0.85, "Bearish engulfing — the last candle swallowed the previous green body");
  }
  if (bullish(c1) && bearish(c0) && c0.o < c1.c && c0.c > c1.o && b0 < body(c1)) {
    push(out, "Bullish harami", "bull", 0.5, "Bullish harami — selling pressure is fading");
  }
  if (bearish(c1) && bullish(c0) && c0.o > c1.c && c0.c < c1.o && b0 < body(c1)) {
    push(out, "Bearish harami", "bear", 0.5, "Bearish harami — buying pressure is fading");
  }
  if (c0.h <= c1.h && c0.l >= c1.l) {
    push(out, "Inside bar", "neutral", 0.4, "Inside bar — compression before a breakout");
  }
  if (Math.abs(c0.l - c1.l) < range(c1) * 0.12 && bullish(c0) && bearish(c1)) {
    push(out, "Tweezer bottom", "bull", 0.6, "Tweezer bottom — the same low was bought twice");
  }
  if (Math.abs(c0.h - c1.h) < range(c1) * 0.12 && bearish(c0) && bullish(c1)) {
    push(out, "Tweezer top", "bear", 0.6, "Tweezer top — the same high was sold twice");
  }

  /* --- three candles --- */
  if (
    bearish(c2) &&
    body(c1) < body(c2) * 0.55 &&
    bullish(c0) &&
    c0.c > (c2.o + c2.c) / 2
  ) {
    push(out, "Morning star", "bull", 0.9, "Morning star — three-candle bullish reversal");
  }
  if (
    bullish(c2) &&
    body(c1) < body(c2) * 0.55 &&
    bearish(c0) &&
    c0.c < (c2.o + c2.c) / 2
  ) {
    push(out, "Evening star", "bear", 0.9, "Evening star — three-candle bearish reversal");
  }
  if (bullish(c0) && bullish(c1) && bullish(c2) && c0.c > c1.c && c1.c > c2.c) {
    push(out, "Three white soldiers", "bull", 0.8, "Three white soldiers — steady buying");
  }
  if (bearish(c0) && bearish(c1) && bearish(c2) && c0.c < c1.c && c1.c < c2.c) {
    push(out, "Three black crows", "bear", 0.8, "Three black crows — steady selling");
  }

  return out;
}

/* ------------------------------------------------------------------ */
/*  Swing structure                                                    */
/* ------------------------------------------------------------------ */

export function swings(bars, lookback = 2) {
  const highs = [];
  const lows = [];
  for (let i = lookback; i < bars.length - lookback; i += 1) {
    let isHigh = true;
    let isLow = true;
    for (let j = 1; j <= lookback; j += 1) {
      if (bars[i].h <= bars[i - j].h || bars[i].h <= bars[i + j].h) isHigh = false;
      if (bars[i].l >= bars[i - j].l || bars[i].l >= bars[i + j].l) isLow = false;
    }
    if (isHigh) highs.push({ i, price: bars[i].h, t: bars[i].t });
    if (isLow) lows.push({ i, price: bars[i].l, t: bars[i].t });
  }
  return { highs, lows };
}

export function marketStructure(bars, lookback = 2) {
  const { highs, lows } = swings(bars, lookback);
  if (highs.length < 2 || lows.length < 2) {
    return { label: "Unclear", dir: 0, highs, lows, text: "Not enough swing points for structure" };
  }
  const h1 = highs[highs.length - 2].price;
  const h2 = highs[highs.length - 1].price;
  const l1 = lows[lows.length - 2].price;
  const l2 = lows[lows.length - 1].price;

  if (h2 > h1 && l2 > l1) {
    return {
      label: "Higher highs + higher lows",
      dir: 1,
      highs,
      lows,
      text: "Structure is bullish: higher highs and higher lows",
    };
  }
  if (h2 < h1 && l2 < l1) {
    return {
      label: "Lower highs + lower lows",
      dir: -1,
      highs,
      lows,
      text: "Structure is bearish: lower highs and lower lows",
    };
  }
  if (h2 > h1 && l2 < l1) {
    return { label: "Expanding range", dir: 0, highs, lows, text: "Range is expanding — both sides are being tested" };
  }
  return { label: "Compression / range", dir: 0, highs, lows, text: "Price is compressing into a range" };
}

/* ------------------------------------------------------------------ */
/*  Key levels                                                         */
/* ------------------------------------------------------------------ */

function clusterLevels(points, tolerance) {
  const sorted = [...points].sort((a, b) => a.price - b.price);
  const groups = [];
  for (const p of sorted) {
    const group = groups[groups.length - 1];
    if (group && Math.abs(p.price - group.sum / group.count) <= tolerance) {
      group.sum += p.price;
      group.count += 1;
      group.last = p;
    } else {
      groups.push({ sum: p.price, count: 1, last: p });
    }
  }
  return groups.map((g) => ({
    price: g.sum / g.count,
    touches: g.count,
    at: g.last?.t || 0,
  }));
}

/**
 * Nearest support/resistance built from swing points, with the number of
 * times each level was tested. Falls back to the 20-bar Donchian edges.
 */
export function keyLevels(bars, price, atrValue) {  const { highs, lows } = swings(bars, 2);
  const tolerance = Math.max(atrValue * 0.35, price * 0.0002);
  const points = [
    ...highs.map((h) => ({ price: h.price, t: h.t })),
    ...lows.map((l) => ({ price: l.price, t: l.t })),
  ];
  const clusters = clusterLevels(points, tolerance).sort((a, b) => b.touches - a.touches);

  const above = clusters.filter((c) => c.price > price + tolerance * 0.4).sort((a, b) => a.price - b.price);
  const below = clusters.filter((c) => c.price < price - tolerance * 0.4).sort((a, b) => b.price - a.price);

  let resistance = above[0] || null;
  let support = below[0] || null;

  if (!resistance) {
    const window = bars.slice(-20);
    resistance = { price: Math.max(...window.map((b) => b.h)), touches: 1, at: window[window.length - 1].t };
  }
  if (!support) {
    const window = bars.slice(-20);
    support = { price: Math.min(...window.map((b) => b.l)), touches: 1, at: window[window.length - 1].t };
  }

  return {
    support,
    resistance,
    tolerance,
    nearest: [...below.slice(0, 3), ...above.slice(0, 3)].sort((a, b) => a.price - b.price),
    distanceToSupport: (price - support.price) / Math.max(atrValue, 1e-9),
    distanceToResistance: (resistance.price - price) / Math.max(atrValue, 1e-9),
  };
}

/* ------------------------------------------------------------------ */
/*  Fair value gaps (3-candle imbalance)                               */
/* ------------------------------------------------------------------ */

/**
 * A bullish FVG is the empty space between candle i-2's high and candle
 * i's low after a strong displacement up. Bearish is the mirror. Gaps
 * that price has already traded back through are marked filled and
 * ignored, because they are no longer fresh.
 */
export function fairValueGaps(bars, price, lookback = 90) {
  const start = Math.max(2, bars.length - lookback);
  const gaps = [];

  for (let i = start; i < bars.length; i += 1) {
    const a = bars[i - 2];
    const c = bars[i];
    if (!a || !c) continue;
    if (c.l > a.h) {
      gaps.push({ dir: "bull", top: c.l, bottom: a.h, at: bars[i - 1].t, idx: i, filled: false });
    } else if (c.h < a.l) {
      gaps.push({ dir: "bear", top: a.l, bottom: c.h, at: bars[i - 1].t, idx: i, filled: false });
    }
  }

  for (const gap of gaps) {
    for (let j = gap.idx + 1; j < bars.length; j += 1) {
      const b = bars[j];
      if (b.l <= gap.top && b.h >= gap.bottom) {
        gap.filled = true;
        break;
      }
    }
  }

  const open = gaps.filter((g) => !g.filled);
  const demand =
    open
      .filter((g) => g.dir === "bull" && g.top <= price)
      .sort((a, b) => b.top - a.top)[0] || null;
  const supply =
    open
      .filter((g) => g.dir === "bear" && g.bottom >= price)
      .sort((a, b) => a.bottom - b.bottom)[0] || null;

  return { open, demand, supply, count: open.length };
}

/* ------------------------------------------------------------------ */
/*  Supply / demand zones (order blocks)                               */
/* ------------------------------------------------------------------ */

/**
 * An order block is the last opposite candle before a strong impulse.
 * Bullish zone = last down candle before a big up candle; bearish zone =
 * last up candle before a big down candle. Zones closed through are
 * considered broken.
 */
export function supplyDemandZones(bars, price, atrValue, lookback = 100) {
  const start = Math.max(3, bars.length - lookback);
  const zones = [];

  for (let i = start; i < bars.length; i += 1) {
    const candle = bars[i];
    const prev = bars[i - 1];
    if (!candle || !prev) continue;

    const body = Math.abs(candle.c - candle.o);
    if (body < atrValue * 0.9) continue;

    const bullishImpulse = candle.c > candle.o;
    if (bullishImpulse && prev.c < prev.o) {
      zones.push({
        dir: "bull",
        top: Math.max(prev.o, prev.c),
        bottom: prev.l,
        at: prev.t,
        idx: i,
        strength: body / Math.max(atrValue, 1e-9),
        broken: false,
      });
    } else if (!bullishImpulse && prev.c > prev.o) {
      zones.push({
        dir: "bear",
        top: prev.h,
        bottom: Math.min(prev.o, prev.c),
        at: prev.t,
        idx: i,
        strength: body / Math.max(atrValue, 1e-9),
        broken: false,
      });
    }
  }

  for (const zone of zones) {
    for (let j = zone.idx + 1; j < bars.length; j += 1) {
      const b = bars[j];
      if (zone.dir === "bull" && b.c < zone.bottom) {
        zone.broken = true;
        break;
      }
      if (zone.dir === "bear" && b.c > zone.top) {
        zone.broken = true;
        break;
      }
    }
  }

  const live = zones.filter((z) => !z.broken && z.strength >= 0.9);
  const demand =
    live
      .filter((z) => z.dir === "bull" && z.bottom <= price + atrValue * 0.4)
      .sort((a, b) => b.top - a.top)[0] || null;
  const supply =
    live
      .filter((z) => z.dir === "bear" && z.top >= price - atrValue * 0.4)
      .sort((a, b) => a.bottom - b.bottom)[0] || null;

  return { zones: live, demand, supply };
}
