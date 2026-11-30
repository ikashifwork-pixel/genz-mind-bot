/**
 * Pure indicator math. Every series has the same length as its input and
 * contains null until the indicator has enough bars (no fake zero padding).
 */

export function sma(values, period) {
  const out = new Array(values.length).fill(null);
  let sum = 0;
  for (let i = 0; i < values.length; i += 1) {
    const v = Number.isFinite(values[i]) ? values[i] : 0;
    sum += v;
    if (i >= period) sum -= Number.isFinite(values[i - period]) ? values[i - period] : 0;
    if (i >= period - 1) out[i] = sum / period;
  }
  return out;
}

export function ema(values, period) {
  const out = new Array(values.length).fill(null);
  let start = 0;
  while (start < values.length && !Number.isFinite(values[start])) start += 1;
  if (values.length - start < period) return out;
  let sum = 0;
  for (let i = start; i < start + period; i += 1) sum += values[i];
  let prev = sum / period;
  out[start + period - 1] = prev;
  const k = 2 / (period + 1);
  for (let i = start + period; i < values.length; i += 1) {
    prev = values[i] * k + prev * (1 - k);
    out[i] = prev;
  }
  return out;
}

export function rsi(values, period = 14) {
  const out = new Array(values.length).fill(null);
  if (values.length <= period) return out;
  let gain = 0;
  let loss = 0;
  for (let i = 1; i <= period; i += 1) {
    const d = values[i] - values[i - 1];
    if (d >= 0) gain += d;
    else loss -= d;
  }
  let avgGain = gain / period;
  let avgLoss = loss / period;
  out[period] = avgLoss === 0 ? 100 : 100 - 100 / (1 + avgGain / avgLoss);
  for (let i = period + 1; i < values.length; i += 1) {
    const d = values[i] - values[i - 1];
    avgGain = (avgGain * (period - 1) + Math.max(d, 0)) / period;
    avgLoss = (avgLoss * (period - 1) + Math.max(-d, 0)) / period;
    out[i] = avgLoss === 0 ? 100 : 100 - 100 / (1 + avgGain / avgLoss);
  }
  return out;
}

export function macd(values, fast = 12, slow = 26, signalPeriod = 9) {
  const fastEma = ema(values, fast);
  const slowEma = ema(values, slow);
  const line = values.map((_, i) =>
    fastEma[i] != null && slowEma[i] != null ? fastEma[i] - slowEma[i] : null
  );
  const signal = ema(line, signalPeriod);
  const hist = line.map((v, i) => (v != null && signal[i] != null ? v - signal[i] : null));
  return { line, signal, hist };
}

function compact(values) {
  const idx = [];
  const vals = [];
  values.forEach((v, i) => {
    if (v != null && Number.isFinite(v)) {
      idx.push(i);
      vals.push(v);
    }
  });
  return { idx, vals };
}

function expand(idx, vals, length) {
  const out = new Array(length).fill(null);
  idx.forEach((at, k) => {
    out[at] = vals[k];
  });
  return out;
}

export function stochastic(candles, kPeriod = 14, kSmooth = 3, dPeriod = 3) {
  const n = candles.length;
  const raw = new Array(n).fill(null);
  for (let i = kPeriod - 1; i < n; i += 1) {
    let hh = -Infinity;
    let ll = Infinity;
    for (let j = i - kPeriod + 1; j <= i; j += 1) {
      if (candles[j].h > hh) hh = candles[j].h;
      if (candles[j].l < ll) ll = candles[j].l;
    }
    raw[i] = hh === ll ? 50 : ((candles[i].c - ll) / (hh - ll)) * 100;
  }
  const a = compact(raw);
  const k = expand(a.idx, sma(a.vals, kSmooth), n);
  const b = compact(k);
  const d = expand(b.idx, sma(b.vals, dPeriod), n);
  return { k, d, raw };
}

export function stdev(values, period) {
  const out = new Array(values.length).fill(null);
  for (let i = period - 1; i < values.length; i += 1) {
    let sum = 0;
    for (let j = i - period + 1; j <= i; j += 1) sum += values[j];
    const mean = sum / period;
    let acc = 0;
    for (let j = i - period + 1; j <= i; j += 1) acc += (values[j] - mean) ** 2;
    out[i] = Math.sqrt(acc / period);
  }
  return out;
}

export function bollinger(values, period = 20, mult = 2) {
  const mid = sma(values, period);
  const sd = stdev(values, period);
  const upper = mid.map((m, i) => (m != null && sd[i] != null ? m + mult * sd[i] : null));
  const lower = mid.map((m, i) => (m != null && sd[i] != null ? m - mult * sd[i] : null));
  const width = mid.map((m, i) =>
    m != null && upper[i] != null && lower[i] != null && m !== 0 ? ((upper[i] - lower[i]) / m) * 100 : null
  );
  const percentB = values.map((v, i) =>
    upper[i] != null && lower[i] != null && upper[i] !== lower[i]
      ? ((v - lower[i]) / (upper[i] - lower[i])) * 100
      : null
  );
  return { mid, upper, lower, width, percentB };
}

export function atrSeries(candles, period = 14) {
  const n = candles.length;
  const out = new Array(n).fill(null);
  if (n <= period) return out;
  const tr = new Array(n).fill(0);
  for (let i = 1; i < n; i += 1) {
    const c = candles[i];
    const p = candles[i - 1];
    tr[i] = Math.max(c.h - c.l, Math.abs(c.h - p.c), Math.abs(c.l - p.c));
  }
  let sum = 0;
  for (let i = 1; i <= period; i += 1) sum += tr[i];
  let prev = sum / period;
  out[period] = prev;
  for (let i = period + 1; i < n; i += 1) {
    prev = (prev * (period - 1) + tr[i]) / period;
    out[i] = prev;
  }
  return out;
}

export function atr(candles, period = 14) {
  const s = atrSeries(candles, period);
  for (let i = s.length - 1; i >= 0; i -= 1) if (s[i] != null) return s[i];
  return 0;
}

export function adx(candles, period = 14) {
  const n = candles.length;
  const plusDI = new Array(n).fill(null);
  const minusDI = new Array(n).fill(null);
  const adxOut = new Array(n).fill(null);
  if (n < period * 2 + 2) return { adx: adxOut, plusDI, minusDI };

  const tr = new Array(n).fill(0);
  const pdm = new Array(n).fill(0);
  const ndm = new Array(n).fill(0);
  for (let i = 1; i < n; i += 1) {
    const c = candles[i];
    const p = candles[i - 1];
    tr[i] = Math.max(c.h - c.l, Math.abs(c.h - p.c), Math.abs(c.l - p.c));
    const up = c.h - p.h;
    const down = p.l - c.l;
    pdm[i] = up > down && up > 0 ? up : 0;
    ndm[i] = down > up && down > 0 ? down : 0;
  }

  let trS = 0;
  let pS = 0;
  let nS = 0;
  for (let i = 1; i <= period; i += 1) {
    trS += tr[i];
    pS += pdm[i];
    nS += ndm[i];
  }

  const dx = new Array(n).fill(null);
  const write = (i) => {
    const pdi = trS > 0 ? (100 * pS) / trS : 0;
    const ndi = trS > 0 ? (100 * nS) / trS : 0;
    plusDI[i] = pdi;
    minusDI[i] = ndi;
    const sum = pdi + ndi;
    dx[i] = sum > 0 ? (100 * Math.abs(pdi - ndi)) / sum : 0;
  };

  write(period);
  for (let i = period + 1; i < n; i += 1) {
    trS = trS - trS / period + tr[i];
    pS = pS - pS / period + pdm[i];
    nS = nS - nS / period + ndm[i];
    write(i);
  }

  let sumDx = 0;
  for (let i = period; i < period * 2; i += 1) sumDx += dx[i] || 0;
  let prev = sumDx / period;
  adxOut[period * 2 - 1] = prev;
  for (let i = period * 2; i < n; i += 1) {
    prev = (prev * (period - 1) + (dx[i] || 0)) / period;
    adxOut[i] = prev;
  }
  return { adx: adxOut, plusDI, minusDI };
}

export function obv(candles) {
  const out = new Array(candles.length).fill(0);
  for (let i = 1; i < candles.length; i += 1) {
    const dir = Math.sign(candles[i].c - candles[i - 1].c);
    out[i] = out[i - 1] + dir * (candles[i].v || 0);
  }
  return out;
}

export function rollingVwap(candles, period = 20) {
  const out = new Array(candles.length).fill(null);
  for (let i = period - 1; i < candles.length; i += 1) {
    let pv = 0;
    let vol = 0;
    for (let j = i - period + 1; j <= i; j += 1) {
      const typical = (candles[j].h + candles[j].l + candles[j].c) / 3;
      const v = candles[j].v || 1;
      pv += typical * v;
      vol += v;
    }
    out[i] = vol ? pv / vol : null;
  }
  return out;
}

export function donchian(candles, period = 20) {
  const n = candles.length;
  const upper = new Array(n).fill(null);
  const lower = new Array(n).fill(null);
  for (let i = period - 1; i < n; i += 1) {
    let hh = -Infinity;
    let ll = Infinity;
    for (let j = i - period + 1; j <= i; j += 1) {
      if (candles[j].h > hh) hh = candles[j].h;
      if (candles[j].l < ll) ll = candles[j].l;
    }
    upper[i] = hh;
    lower[i] = ll;
  }
  return { upper, lower };
}

export function lastDefined(series) {
  if (!Array.isArray(series)) return null;
  for (let i = series.length - 1; i >= 0; i -= 1) {
    if (series[i] != null && Number.isFinite(series[i])) return series[i];
  }
  return null;
}

export function valueAt(series, offset = 0) {
  if (!Array.isArray(series)) return null;
  const i = series.length - 1 - offset;
  if (i < 0) return null;
  return Number.isFinite(series[i]) ? series[i] : null;
}

/** Average true slope of the last `n` points, as a fraction of price. */
export function slope(series, n = 5, price = 1) {
  const end = lastDefined(series);
  if (end == null) return 0;
  let idx = series.length - 1;
  while (idx >= 0 && !Number.isFinite(series[idx])) idx -= 1;
  const startIdx = Math.max(0, idx - n);
  let start = null;
  for (let i = startIdx; i <= idx; i += 1) {
    if (Number.isFinite(series[i])) {
      start = series[i];
      break;
    }
  }
  if (start == null || !price) return 0;
  return (end - start) / price / Math.max(1, idx - startIdx);
}

export function percentileRank(values, value) {
  const clean = values.filter((v) => Number.isFinite(v));
  if (!clean.length || !Number.isFinite(value)) return 50;
  let below = 0;
  for (const v of clean) if (v <= value) below += 1;
  return (below / clean.length) * 100;
}
