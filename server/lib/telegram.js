/**
 * Telegram WebApp authentication.
 *
 * The Mini App receives `initData` from the Telegram client. We verify it
 * with the bot token using the documented HMAC scheme, then hand the client
 * a short-lived signed session token so API calls do not need to resend it.
 */

import crypto from "node:crypto";

function safeEqual(a, b) {
  const bufA = Buffer.from(a);
  const bufB = Buffer.from(b);
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

export function validateInitData(initData, botToken, maxAgeSeconds = 86400) {
  if (!initData || typeof initData !== "string") {
    return { ok: false, error: "initData missing" };
  }
  if (!botToken) {
    return { ok: false, error: "BOT_TOKEN is not configured on the server" };
  }

  const params = new URLSearchParams(initData);
  const hash = params.get("hash");
  if (!hash) return { ok: false, error: "hash missing" };
  params.delete("hash");

  const secretKey = crypto.createHmac("sha256", "WebAppData").update(botToken).digest();
  const given = Buffer.from(hash, "hex");

  /* Build the data-check-string from a set of fields. Telegram's docs say
     "all received fields except hash", but since Bot API 8.0 some clients
     also send an Ed25519 `signature` field and implementations disagree on
     whether it belongs in the HMAC string. We accept either variant, which
     is still a token-verified HMAC, so there is no security downgrade. */
  function compute(excludeSignature) {
    const pairs = [];
    for (const [key, value] of params.entries()) {
      if (excludeSignature && key === "signature") continue;
      pairs.push([key, value]);
    }
    pairs.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
    const dataCheckString = pairs.map(([k, v]) => `${k}=${v}`).join("\n");
    return crypto.createHmac("sha256", secretKey).update(dataCheckString).digest();
  }

  const matched = safeEqual(given, compute(false)) || safeEqual(given, compute(true));
  if (!matched) return { ok: false, error: "signature is invalid" };

  const authDate = Number(params.get("auth_date") || 0);
  if (authDate && Date.now() / 1000 - authDate > maxAgeSeconds) {
    return { ok: false, error: "initData expired, reopen the app" };
  }

  let user = null;
  try {
    user = JSON.parse(params.get("user") || "null");
  } catch {
    user = null;
  }

  return {
    ok: true,
    user,
    authDate,
    queryId: params.get("query_id") || "",
    startParam: params.get("start_param") || "",
  };
}

/* ------------------------------------------------------------------ */
/*  Session tokens                                                     */
/* ------------------------------------------------------------------ */

const b64url = (buf) => Buffer.from(buf).toString("base64url");

export function signSession(userId, secret, ttlSeconds = 12 * 3600) {
  const payload = b64url(JSON.stringify({ uid: String(userId), exp: Math.floor(Date.now() / 1000) + ttlSeconds }));
  const sig = crypto.createHmac("sha256", secret).update(payload).digest("base64url");
  return `${payload}.${sig}`;
}

export function verifySession(token, secret) {
  if (!token || typeof token !== "string" || !token.includes(".")) return null;
  const [payload, sig] = token.split(".");
  if (!payload || !sig) return null;
  const expected = crypto.createHmac("sha256", secret).update(payload).digest("base64url");
  if (!safeEqual(Buffer.from(sig), Buffer.from(expected))) return null;
  try {
    const data = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
    if (!data?.uid || !data?.exp) return null;
    if (data.exp * 1000 < Date.now()) return null;
    return data;
  } catch {
    return null;
  }
}
