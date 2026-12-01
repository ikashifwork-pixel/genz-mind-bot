/**
 * Genz Mind Bot - Telegram bot (zero dependencies, long polling).
 *
 * Run the server first (npm start), then:  node bot/bot.js
 *
 * Commands:
 *   /start   welcome + Mini App button
 *   /app     open the Mini App
 *   /signal  latest signal  (e.g. /signal EURUSD 5m)
 *   /top     strongest signals on a timeframe  (e.g. /top 15m)
 *   /news    latest headlines + upcoming high-impact events
 *   /risk    risk rules
 *   /help    command list
 */

import path from "node:path";
import { fileURLToPath } from "node:url";
import { loadEnv } from "../server/lib/util.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
loadEnv(path.join(ROOT, ".env"));

const TOKEN = process.env.BOT_TOKEN || "";
/* PaaS platforms expose their public origin automatically, so the menu
   button works without hardcoding the generated hostname. */
const VERCEL_HOST =
  process.env.VERCEL_PROJECT_PRODUCTION_URL || process.env.VERCEL_URL || "";
const PUBLIC_URL = (
  process.env.PUBLIC_URL ||
  process.env.RENDER_EXTERNAL_URL ||
  (VERCEL_HOST ? `https://${VERCEL_HOST}` : "")
).replace(/\/$/, "");
/* Serverless: call the deployed origin. Local: talk to localhost directly. */
const LOCAL_API =
  process.env.VERCEL && PUBLIC_URL
    ? PUBLIC_URL
    : `http://127.0.0.1:${process.env.PORT || 8080}`;
const BOT_API = `https://api.telegram.org/bot${TOKEN}`;

if (!TOKEN) {
  console.error("\n  BOT_TOKEN is missing. Add it to .env (get it from @BotFather).\n");
  process.exit(1);
}

const log = (...a) => console.log(`[${new Date().toISOString().slice(11, 19)}]`, ...a);

async function tg(method, payload = {}) {
  const res = await fetch(`${BOT_API}/${method}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(45_000),
  });
  const body = await res.json().catch(() => ({}));
  if (!body.ok) throw new Error(`${method}: ${body.description || res.status}`);
  return body.result;
}

async function localApi(pathname) {
  const res = await fetch(`${LOCAL_API}${pathname}`, {
    headers: { "x-bot-token": TOKEN },
    signal: AbortSignal.timeout(30_000),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body.error || `API ${res.status}`);
  return body;
}

/* ------------------------------------------------------------------ */
/*  Formatting                                                         */
/* ------------------------------------------------------------------ */

const esc = (s = "") => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/* Direction lives only inside the Mini App. Chat replies intentionally hide
   BUY/SELL, entry, target and invalidation so the ad-funded app stays the
   only place where a tradable call is revealed. */
function formatSignal(sig) {
  if (!sig || sig.status === "no-data") {
    return "⚠️ Signal data is not available for that pair right now. Try another pair or timeframe.";
  }

  const gradeText = sig.grade && sig.grade !== "—" ? ` · Grade ${sig.grade}` : "";
  const modeLine =
    sig.marketMode === "otc"
      ? "🏷 Mode: OTC proxy (real-market range bias)"
      : sig.market === "futures"
        ? "🏷 Mode: Futures (USDT-M perpetual)"
        : "";

  if (sig.status === "wait") {
    return [
      `⚪ <b>${esc(sig.label)} · ${esc(sig.tfLabel)}</b>`,
      "━━━━━━━━━━━━━━━━━━",
      `No clean edge right now (${sig.confidence}% confluence).`,
      `Best to wait for the next closed candle.`,
      "",
      `🧠 ${esc(sig.reasons?.[0]?.text || "")}`,
      "",
      "⚠️ Educational only — not financial advice.",
    ].join("\n");
  }

  return [
    `🎯 <b>GENZ MIND ANALYSIS READY</b> — ${esc(sig.flag || "")} <b>${esc(sig.label)}</b> ${esc(sig.tfLabel)}`,
    "━━━━━━━━━━━━━━━━━━",
    `🧠 Confluence: <b>${sig.confidence}%</b>${gradeText}`,
    ...(modeLine ? [modeLine] : []),
    `⏱ Setup window: <b>${esc(sig.expiryLabel)}</b>`,
    "",
    "🔒 <b>Direction is hidden here.</b>",
    "Open the Mini App and watch 1 short ad to reveal the full BUY/SELL call with entry, target and invalidation.",
    "",
    "⚠️ <i>Educational analysis only. No signal is guaranteed. Risk only what you can afford to lose.</i>",
  ].join("\n");
}

function formatTop(list, tf) {
  if (!list?.length) {
    return `No qualifying setups on ${esc(tf)} right now. That is normal — waiting is a position too.`;
  }
  /* Never expose symbols, directions or confidence in chat. The Mini App is
     the only place where the actual setups are revealed (after 1 ad). */
  return [
    `🔥 <b>Top setups ready · ${esc(tf.toUpperCase())}</b>`,
    "━━━━━━━━━━━━━━━━━━",
    `🎯 <b>${list.length}</b> strong setup${list.length > 1 ? "s" : ""} found.`,
    "🔒 Details are only inside the Mini App.",
    "Open the app and watch 1 short ad per setup to reveal BUY/SELL, entry, target and invalidation.",
    "",
    "⚠️ Educational only — not financial advice.",
  ].join("\n");
}

function formatNews(data) {
  const lines = ["📰 <b>Market news</b>", "━━━━━━━━━━━━━━━━━━"];
  for (const item of (data.items || []).slice(0, 6)) {
    const dot = item.score > 0 ? "🟢" : item.score < 0 ? "🔴" : "⚪";
    lines.push(`${dot} ${esc(item.title)}`);
  }
  const events = (data.calendar || []).filter((e) => e.impact === "high").slice(0, 4);
  if (events.length) {
    lines.push("", "⚠️ <b>High-impact events</b>");
    for (const e of events) {
      const when = new Date(e.at).toISOString().slice(5, 16).replace("T", " ");
      lines.push(`• ${esc(e.currency)} ${esc(e.title)} — ${when} UTC`);
    }
  }
  lines.push("", "<i>News is context, not a signal.</i>");
  return lines.join("\n");
}

/* ------------------------------------------------------------------ */
/*  Commands                                                           */
/* ------------------------------------------------------------------ */

const HELP = [
  "🤖 <b>Genz Mind Bot</b>",
  "",
  "Free trading analysis with technical + fundamental checks, multiple timeframes, patterns and indicators.",
  "",
  "<b>Commands</b>",
  "/app — open the Mini App",
  "/signal EURUSD 5m — latest signal",
  "/signal EURUSD 5m otc — OTC proxy bias",
  "/signal BTCUSD 5m futures — futures signal",
  "/top 15m — strongest setups",
  "/top 5m forex — strongest forex setups",
  "/top 5m crypto futures — strongest futures setups",
  "/news — headlines + high-impact events",
  "/risk — risk rules",
  "/help — this message",
  "",
  "⚠️ <i>Educational analysis only. Binary options and leverage can lose your whole balance.</i>",
].join("\n");

function startKeyboard() {
  const rows = [];
  if (PUBLIC_URL) rows.push([{ text: "🚀 Open Genz Mind", web_app: { url: PUBLIC_URL } }]);
  rows.push([{ text: "🔥 Top setups", callback_data: "top" }]);
  rows.push([{ text: "📰 News", callback_data: "news" }]);
  return { inline_keyboard: rows };
}

export async function handleUpdate(update) {
  try {
    if (update.callback_query) {
      const cq = update.callback_query;
      await tg("answerCallbackQuery", { callback_query_id: cq.id }).catch(() => {});
      if (cq.data === "top") {
        const data = await localApi("/api/scan?tf=15m");
        await tg("sendMessage", {
          chat_id: cq.message.chat.id,
          text: formatTop(data.signals, "15m"),
          parse_mode: "HTML",
          reply_markup: startKeyboard(),
        });
      }
      if (cq.data === "news") {
        const data = await localApi("/api/news");
        await tg("sendMessage", { chat_id: cq.message.chat.id, text: formatNews(data), parse_mode: "HTML" });
      }
      return;
    }

    const msg = update.message;
    if (!msg || !msg.text) return;
    const text = msg.text.trim();
    if (!text.startsWith("/")) return;

    const [rawCmd, ...args] = text.split(/\s+/);
    const cmd = rawCmd.split("@")[0].toLowerCase();
    const chatId = msg.chat.id;

    if (cmd === "/start") {
      await tg("sendMessage", {
        chat_id: chatId,
        text: [
          `👋 <b>Welcome to ${esc("Genz Mind Bot")}</b>`,
          "",
          "Free signals with full analysis:",
          "• Binary (real + OTC), Forex and Crypto (spot + futures)",
          "• 15 markets — forex, gold and crypto",
          "• Binary timeframes 1m / 5m / 15m",
          "• trend, EMA stack, MACD, RSI, stochastic, Bollinger, ADX",
          "• candlestick patterns, structure, support/resistance, FVG, zones",
          "• news sentiment + economic calendar filter",
          "",
          "Tap the button below to open the Mini App.",
          "",
          "⚠️ <i>Educational analysis only. No signal is guaranteed and you alone are responsible for your trades.</i>",
        ].join("\n"),
        parse_mode: "HTML",
        reply_markup: startKeyboard(),
      });
      return;
    }

    if (cmd === "/app") {
      if (!PUBLIC_URL) {
        await tg("sendMessage", { chat_id: chatId, text: "PUBLIC_URL is not configured on the server yet." });
        return;
      }
      await tg("sendMessage", {
        chat_id: chatId,
        text: "Tap to open Genz Mind 👇",
        reply_markup: startKeyboard(),
      });
      return;
    }

    if (cmd === "/signal") {
      const symbol = (args[0] || "EURUSD").toUpperCase();
      const tf = (args[1] || "5m").toLowerCase();
      const extra = args.slice(2).map((a) => a.toLowerCase());
      const mode = extra.includes("otc") ? "otc" : "real";
      const market = extra.includes("futures") ? "futures" : "spot";
      await tg("sendChatAction", { chat_id: chatId, action: "typing" }).catch(() => {});
      const data = await localApi(
        `/api/signal?symbol=${encodeURIComponent(symbol)}&tf=${encodeURIComponent(tf)}&mode=${mode}&market=${market}`
      );
      await tg("sendMessage", {
        chat_id: chatId,
        text: formatSignal(data.signal),
        parse_mode: "HTML",
        reply_markup: PUBLIC_URL ? { inline_keyboard: [[{ text: "📱 Full analysis", web_app: { url: PUBLIC_URL } }]] } : undefined,
      });
      return;
    }

    if (cmd === "/top" || cmd === "/scan") {
      const tf = (args[0] || "5m").toLowerCase();
      const rest = args.slice(1).map((a) => a.toLowerCase());
      const scope = ["binary", "forex", "crypto"].find((s) => rest.includes(s)) || "binary";
      const mode = rest.includes("otc") ? "otc" : "real";
      const market = rest.includes("futures") ? "futures" : "spot";
      await tg("sendChatAction", { chat_id: chatId, action: "typing" }).catch(() => {});
      const data = await localApi(
        `/api/scan?tf=${encodeURIComponent(tf)}&scope=${scope}&mode=${mode}&market=${market}`
      );
      await tg("sendMessage", {
        chat_id: chatId,
        text: formatTop(data.signals, tf),
        parse_mode: "HTML",
        reply_markup: PUBLIC_URL
          ? { inline_keyboard: [[{ text: "📱 Reveal in Mini App", web_app: { url: PUBLIC_URL } }]] }
          : undefined,
      });
      return;
    }

    if (cmd === "/news") {
      const data = await localApi("/api/news");
      await tg("sendMessage", { chat_id: chatId, text: formatNews(data), parse_mode: "HTML" });
      return;
    }

    if (cmd === "/risk") {
      await tg("sendMessage", {
        chat_id: chatId,
        text: [
          "🛡 <b>Risk rules</b>",
          "",
          "1. Risk a fixed small % per trade (1–2% max).",
          "2. Never martingale a loss.",
          "3. Skip signals during high-impact news.",
          "4. A signal is a bias, not a promise.",
          "5. Keep a journal — judge results over 100+ trades.",
          "",
          "<i>If you are new, practise on a demo account first.</i>",
        ].join("\n"),
        parse_mode: "HTML",
      });
      return;
    }

    await tg("sendMessage", { chat_id: chatId, text: HELP, parse_mode: "HTML", reply_markup: startKeyboard() });
  } catch (err) {
    log("update error:", err.message);
  }
}

/* ------------------------------------------------------------------ */
/*  Boot                                                               */
/* ------------------------------------------------------------------ */

export async function applyBranding() {
  try {
    const me = await tg("getMe");
    log(`bot @${me.username} connected`);

    await tg("setMyCommands", {
      commands: [
        { command: "app", description: "Open the Mini App" },
        { command: "signal", description: "Signal for a pair + timeframe" },
        { command: "top", description: "Strongest setups right now" },
        { command: "news", description: "Market news + events" },
        { command: "risk", description: "Risk rules" },
        { command: "help", description: "Command list" },
      ],
    }).catch(() => {});

    await tg("setMyName", { name: "Genz Mind" }).catch((e) => log("name:", e.message));
    await tg("setMyShortDescription", {
      short_description: "Free BUY/SELL signals with full technical + fundamental analysis.",
    }).catch((e) => log("short description:", e.message));
    await tg("setMyDescription", {
      description:
        "Genz Mind gives free BUY/SELL trading analysis across Binary (real + OTC), Forex and Crypto (spot + futures). " +
        "Every signal runs on closed candles with trend, momentum, candlestick patterns, FVG, demand/supply zones, " +
        "volume and news checks. Open the Mini App for the full breakdown. Educational only — not financial advice.",
    }).catch((e) => log("description:", e.message));

    if (PUBLIC_URL) {
      await tg("setChatMenuButton", {
        menu_button: { type: "web_app", text: "Genz Mind", web_app: { url: PUBLIC_URL } },
      }).catch((e) => log("menu button:", e.message));
      log(`Mini App URL: ${PUBLIC_URL}`);
    } else {
      log("PUBLIC_URL is empty - set it to your HTTPS URL to enable the Mini App button");
    }
  } catch (err) {
    log("boot warning:", err.message);
  }
}

export async function boot() {
  await applyBranding();

  let offset = 0;
  let backoff = 1000;

  for (;;) {
    try {
      const updates = await tg("getUpdates", { offset, timeout: 30, allowed_updates: ["message", "callback_query"] });
      backoff = 1000;
      for (const update of updates) {
        offset = update.update_id + 1;
        await handleUpdate(update);
      }
    } catch (err) {
      log("poll error:", err.message);
      await new Promise((r) => setTimeout(r, backoff));
      backoff = Math.min(backoff * 2, 30_000);
    }
  }
}

/* Poll only when this file is the entry point. On serverless platforms the
   webhook handler imports `handleUpdate` instead. */
const isDirectRun =
  process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isDirectRun) {
  process.on("SIGINT", () => {
    log("bot stopped");
    process.exit(0);
  });
  boot();
}
