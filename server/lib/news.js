/**
 * Free fundamental layer:
 *   - RSS headlines from FXStreet / Investing.com / CoinDesk / Cointelegraph
 *   - keyword sentiment mapped to currencies
 *   - ForexFactory weekly calendar (high-impact news blackout)
 *
 * This is a *filter and a tie-breaker*, not a trade signal by itself.
 */

import { cached, clamp, fetchText, fetchJson } from "./util.js";

/* ------------------------------------------------------------------ */
/*  RSS parsing (regex based, zero dependency)                         */
/* ------------------------------------------------------------------ */

function decodeEntities(text = "") {
  return text
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#0?39;|&apos;/g, "'")
    .replace(/&nbsp;/g, " ")
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCharCode(parseInt(n, 16)))
    .replace(/&amp;/g, "&");
}

function stripTags(html = "") {
  return decodeEntities(html.replace(/<[^>]*>/g, " "))
    .replace(/\s+/g, " ")
    .trim();
}

function pick(block, tag) {
  const cdata = new RegExp(`<${tag}[^>]*>\\s*<!\\[CDATA\\[([\\s\\S]*?)\\]\\]>\\s*</${tag}>`, "i");
  const plain = new RegExp(`<${tag}[^>]*>([\\s\\S]*?)</${tag}>`, "i");
  const m = block.match(cdata) || block.match(plain);
  return m ? stripTags(m[1]) : "";
}

function pickLink(block) {
  const plain = pick(block, "link");
  if (plain) return plain;
  const atom = block.match(/<link[^>]*href=["']([^"']+)["']/i);
  return atom ? atom[1] : "";
}

function pickDate(block) {
  const raw = pick(block, "pubDate") || pick(block, "published") || pick(block, "updated") || pick(block, "dc:date");
  const ts = Date.parse(raw);
  return Number.isFinite(ts) ? ts : Date.now();
}

function parseFeed(xml, tag, feedName) {
  const items = [];
  const blocks = xml.split(/<(?:item|entry)[\s>]/i).slice(1);
  for (const raw of blocks) {
    const block = raw.slice(0, 6000);
    const title = pick(block, "title");
    if (!title || title.length < 8) continue;
    items.push({
      title,
      link: pickLink(block),
      summary: stripTags(pick(block, "description") || pick(block, "summary") || pick(block, "content")).slice(0, 260),
      at: pickDate(block),
      tag,
      feed: feedName,
    });
  }
  return items;
}

/* ------------------------------------------------------------------ */
/*  Sentiment                                                          */
/* ------------------------------------------------------------------ */

const POSITIVE = [
  "surge", "surges", "rally", "rallies", "gain", "gains", "rise", "rises", "jump", "jumps",
  "climb", "climbs", "strong", "stronger", "beat", "beats", "optimism", "record high",
  "upgrade", "upgraded", "rebound", "rebounds", "recover", "recovers", "boost", "boosts",
  "higher", "soars", "soar", "bullish", "inflows", "demand",
];
const NEGATIVE = [
  "fall", "falls", "drop", "drops", "plunge", "plunges", "slump", "slumps", "weak", "weaker",
  "miss", "misses", "recession", "fear", "fears", "selloff", "sell-off", "downgrade",
  "downgraded", "slide", "slides", "sink", "sinks", "lower", "crash", "crisis", "bearish",
  "outflows", "warning", "risk-off", "tumble", "tumbles",
];
const HAWKISH = ["hawkish", "rate hike", "hikes rates", "tightening", "higher rates", "inflation jumps"];
const DOVISH = ["dovish", "rate cut", "cuts rates", "easing", "lower rates", "stimulus"];

const CURRENCY_WORDS = {
  USD: [/\bdollar\b/i, /\busd\b/i, /\bfed\b/i, /\bfomc\b/i, /\bpowell\b/i, /\bunited states\b/i, /\bamerican\b/i, /\bgreenback\b/i],
  EUR: [/\beuro\b/i, /\beur\b/i, /\becb\b/i, /\blagarde\b/i, /\beurozone\b/i, /\bgerman/i],
  GBP: [/\bpound\b/i, /\bsterling\b/i, /\bgbp\b/i, /\bboe\b/i, /\bbailey\b/i, /\bbritain\b/i, /\buk\b/i],
  JPY: [/\byen\b/i, /\bjpy\b/i, /\bboj\b/i, /\bjapan/i, /\bueda\b/i],
  AUD: [/\baustralian dollar\b/i, /\baud\b/i, /\brba\b/i, /\baustralia/i],
  CAD: [/\bcanadian dollar\b/i, /\bcad\b/i, /\bboc\b/i, /\bcanada/i],
  CHF: [/\bfranc\b/i, /\bchf\b/i, /\bsnb\b/i, /\bswitzerland/i],
  NZD: [/\bnew zealand dollar\b/i, /\bnzd\b/i, /\brbnz\b/i, /\bzealand/i],
  XAU: [/\bgold\b/i, /\bbullion\b/i, /\bxau\b/i],
  BTC: [/\bbitcoin\b/i, /\bbtc\b/i],
  ETH: [/\bethereum\b/i, /\beth\b/i, /\bvitalik\b/i],
};

function headlineScore(title) {
  const text = title.toLowerCase();
  let score = 0;
  for (const w of POSITIVE) if (text.includes(w)) score += 1;
  for (const w of NEGATIVE) if (text.includes(w)) score -= 1;
  for (const w of HAWKISH) if (text.includes(w)) score += 0.8;
  for (const w of DOVISH) if (text.includes(w)) score -= 0.8;
  return clamp(score, -3, 3);
}

function currenciesIn(text) {
  const hits = [];
  for (const [code, patterns] of Object.entries(CURRENCY_WORDS)) {
    if (patterns.some((re) => re.test(text))) hits.push(code);
  }
  return hits;
}

/* ------------------------------------------------------------------ */
/*  Feed loading                                                       */
/* ------------------------------------------------------------------ */

async function loadFeed(feed) {
  const xml = await fetchText(feed.url, { timeout: 9000, headers: { accept: "application/rss+xml, application/xml, text/xml" } });
  const name = decodeEntities(
    (xml.match(/<title[^>]*>\s*(?:<!\[CDATA\[)?([\s\S]*?)(?:\]\]>)?\s*<\/title>/i)?.[1] || feed.tag)
      .replace(/<[^>]*>/g, "")
      .trim()
  ).slice(0, 40);
  return parseFeed(xml, feed.tag, name);
}

export async function getNews(cfg) {
  const newsCfg = cfg.news || {};
  if (newsCfg.enabled === false) return { items: [], updatedAt: Date.now(), sources: 0 };

  return cached("news:all", 10 * 60 * 1000, async () => {
    const feeds = newsCfg.feeds || [];
    const results = await Promise.allSettled(feeds.map((f) => loadFeed(f)));
    let items = [];
    for (const r of results) if (r.status === "fulfilled") items.push(...r.value);

    /* newest first, drop duplicate headlines */
    items.sort((a, b) => b.at - a.at);
    const seen = new Set();
    items = items.filter((it) => {
      const key = it.title.toLowerCase().replace(/[^a-z0-9]/g, "").slice(0, 70);
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });

    for (const it of items) {
      it.score = headlineScore(it.title);
      it.currencies = currenciesIn(`${it.title} ${it.summary}`);
    }

    return {
      items: items.slice(0, newsCfg.maxItems || 30),
      updatedAt: Date.now(),
      sources: results.filter((r) => r.status === "fulfilled").length,
    };
  });
}

/**
 * Net sentiment for a symbol, in -1..1.
 * A pair rises when its base currency is strong vs its quote currency.
 */
export function newsSentiment(items, symbol) {
  if (!items?.length) return { score: 0, count: 0, headlines: [] };

  const perCurrency = {};
  for (const it of items) {
    if (!it.currencies?.length) continue;
    for (const code of it.currencies) {
      if (!perCurrency[code]) perCurrency[code] = { sum: 0, n: 0 };
      perCurrency[code].sum += it.score;
      perCurrency[code].n += 1;
    }
  }
  const avg = (code) => (perCurrency[code]?.n ? perCurrency[code].sum / perCurrency[code].n : 0);

  const base = avg(symbol.base);
  const quote = avg(symbol.quote);
  let net = base - quote;

  /* Gold and crypto mostly react to the dollar and to risk appetite. */
  if (symbol.kind === "metal") net = base * 0.8 - quote * 0.6;
  if (symbol.kind === "crypto") {
    const cryptoItems = items.filter((it) => it.tag === "crypto");
    const cryptoAvg = cryptoItems.length
      ? cryptoItems.reduce((a, it) => a + it.score, 0) / cryptoItems.length
      : 0;
    net = (base ? base : cryptoAvg) * 0.9 - quote * 0.5;
  }

  const relevant = items
    .filter((it) => {
      const hasPair = it.currencies?.includes(symbol.base) || it.currencies?.includes(symbol.quote);
      if (symbol.kind === "crypto") return it.tag === "crypto" || it.currencies?.includes(symbol.base);
      if (symbol.kind === "metal") return it.tag === "commodities" || it.currencies?.includes(symbol.base);
      return hasPair;
    })
    .slice(0, 4);

  return {
    score: clamp(net / 2, -1, 1),
    count: relevant.length,
    base,
    quote,
    headlines: relevant.map((it) => ({
      title: it.title,
      at: it.at,
      score: it.score,
      link: it.link,
      feed: it.feed,
    })),
  };
}

/* ------------------------------------------------------------------ */
/*  Economic calendar                                                  */
/* ------------------------------------------------------------------ */

const COUNTRY_TO_CURRENCY = {
  USD: "USD", EUR: "EUR", GBP: "GBP", JPY: "JPY", AUD: "AUD", CAD: "CAD",
  CHF: "CHF", NZD: "NZD", CNY: "CNY", ALL: "*",
};

export async function getCalendar(cfg) {
  const url = cfg.news?.calendarUrl;
  if (!url) return { events: [], updatedAt: Date.now() };

  return cached("calendar:week", 30 * 60 * 1000, async () => {
    const rows = await fetchJson(url, { timeout: 12_000 });
    const events = (Array.isArray(rows) ? rows : [])
      .map((r) => {
        const at = Date.parse(r.date);
        return {
          title: String(r.title || "").trim(),
          currency: COUNTRY_TO_CURRENCY[String(r.country || "").toUpperCase()] || String(r.country || ""),
          impact: String(r.impact || "").toLowerCase(),
          at: Number.isFinite(at) ? at : 0,
          forecast: r.forecast || "",
          previous: r.previous || "",
        };
      })
      .filter((e) => e.at && e.title)
      .sort((a, b) => a.at - b.at);
    return { events, updatedAt: Date.now() };
  });
}

export function calendarRisk(calendar, symbol, minutes = 45, now = Date.now()) {
  const windowMs = minutes * 60 * 1000;
  const relevant = (calendar?.events || []).filter(
    (e) =>
      e.impact === "high" &&
      (e.currency === symbol.base || e.currency === symbol.quote || e.currency === "*") &&
      Math.abs(e.at - now) <= windowMs
  );
  return {
    risk: relevant.length > 0,
    minutes,
    events: relevant.slice(0, 3),
  };
}
