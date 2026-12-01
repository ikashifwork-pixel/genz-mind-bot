/**
 * Telegram webhook endpoint (used on serverless hosting).
 *
 * The same update handler that powers local long polling is reused here, so
 * commands behave exactly the same. Configure the webhook once with:
 *
 *   https://api.telegram.org/bot<TOKEN>/setWebhook
 *     ?url=https://<your-app>/api/telegram&secret_token=<WEBHOOK_SECRET>
 */
import { handleUpdate } from "../bot/bot.js";

export const config = { maxDuration: 30 };

export default async function handler(req, res) {
  if (req.method !== "POST") {
    return res.status(200).json({ ok: true, hint: "Telegram webhook endpoint" });
  }

  const secret = process.env.WEBHOOK_SECRET || "";
  if (secret && req.headers["x-telegram-bot-api-secret-token"] !== secret) {
    return res.status(401).json({ ok: false });
  }

  try {
    await handleUpdate(req.body);
  } catch (err) {
    console.error("[webhook] update failed:", err.message);
  }

  /* Always 200 so Telegram does not retry the same update forever. */
  return res.status(200).json({ ok: true });
}
