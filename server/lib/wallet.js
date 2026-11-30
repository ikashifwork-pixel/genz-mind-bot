/**
 * Coin wallet — ads + daily bonus + referrals.
 *
 * File-backed JSON store so the whole app stays dependency-free. Every
 * mutation is written to disk before the API responds, which means a
 * crash cannot "lose" coins the user already earned.
 */

import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";

const CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

const utcDay = (ts = Date.now()) => new Date(ts).toISOString().slice(0, 10);

function httpError(status, message) {
  const err = new Error(message);
  err.status = status;
  return err;
}

function randomCode(len = 6) {
  const bytes = crypto.randomBytes(len);
  let out = "";
  for (let i = 0; i < len; i += 1) out += CODE_ALPHABET[bytes[i] % CODE_ALPHABET.length];
  return out;
}

export class WalletStore {
  constructor(file) {
    this.file = file;
    this.data = { users: {}, codes: {} };
    this.load();
  }

  load() {
    try {
      const raw = JSON.parse(fs.readFileSync(this.file, "utf8"));
      if (raw && typeof raw === "object" && raw.users) {
        this.data = { users: raw.users, codes: raw.codes || {} };
      }
    } catch {
      /* first run — keep the empty store */
    }
    /* rebuild the code index (also repairs a hand-edited file) */
    this.data.codes = {};
    for (const [id, wallet] of Object.entries(this.data.users)) {
      if (!wallet.refCode) wallet.refCode = this.newCode();
      this.data.codes[wallet.refCode] = id;
    }
  }

  save() {
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const tmp = `${this.file}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(this.data, null, 2));
    fs.renameSync(tmp, this.file);
  }

  newCode() {
    let code = randomCode(6);
    while (this.data.codes[code]) code = randomCode(6);
    return code;
  }

  ensure(userId) {
    const id = String(userId || "").slice(0, 80);
    if (!id) throw httpError(400, "Missing user id");

    let wallet = this.data.users[id];
    if (!wallet) {
      wallet = {
        id,
        coins: 0,
        refCode: this.newCode(),
        referredBy: null,
        createdAt: Date.now(),
        lastDailyDay: "",
        adDay: "",
        adCount: 0,
        lastAdAt: 0,
        lifetimeAds: 0,
        referrals: [],
        referralEarnings: 0,
        spent: 0,
        allUntil: 0,
        unlocks: {},
      };
      this.data.users[id] = wallet;
      this.data.codes[wallet.refCode] = id;
      this.save();
    }
    return wallet;
  }

  view(userId, cfg) {
    const wallet = this.ensure(userId);
    const c = cfg.coins;
    const now = Date.now();
    const day = utcDay(now);

    const adUsedToday = wallet.adDay === day ? wallet.adCount : 0;
    const cooldownLeft = Math.max(
      0,
      c.adCooldownSeconds * 1000 - (now - (wallet.lastAdAt || 0))
    );

    const unlocks = {};
    for (const [key, until] of Object.entries(wallet.unlocks || {})) {
      if (until > now) unlocks[key] = until;
    }

    return {
      coins: wallet.coins,
      refCode: wallet.refCode,
      referredBy: wallet.referredBy || null,
      referrals: (wallet.referrals || []).length,
      referralEarnings: wallet.referralEarnings || 0,
      spent: wallet.spent || 0,
      dailyAvailable: wallet.lastDailyDay !== day,
      adAvailable: adUsedToday < c.adDailyCap && cooldownLeft === 0,
      adLeftToday: Math.max(0, c.adDailyCap - adUsedToday),
      adCooldownLeft: cooldownLeft,
      allUntil: wallet.allUntil > now ? wallet.allUntil : 0,
      unlocks,
      adReward: c.adReward,
      dailyReward: c.dailyBonus,
      referralInviter: c.referralInviter,
      referralInvitee: c.referralInvitee,
      costs: { single: c.unlockSingleCost, all: c.unlockAllCost },
      unlockMinutes: c.unlockMinutes,
    };
  }

  grantAd(userId, cfg) {
    const wallet = this.ensure(userId);
    const c = cfg.coins;
    const now = Date.now();
    const day = utcDay(now);

    if (wallet.adDay !== day) {
      wallet.adDay = day;
      wallet.adCount = 0;
    }
    if (wallet.adCount >= c.adDailyCap) {
      throw httpError(429, `Aaj ki ad limit poori ho gayi (${c.adDailyCap}). Kal wapas aayein.`);
    }
    const cooldownLeft = c.adCooldownSeconds * 1000 - (now - (wallet.lastAdAt || 0));
    if (cooldownLeft > 0) {
      throw httpError(429, `Thoda intezar karein — ${Math.ceil(cooldownLeft / 1000)}s baad ad dekhein.`);
    }

    wallet.coins += c.adReward;
    wallet.adCount += 1;
    wallet.lifetimeAds = (wallet.lifetimeAds || 0) + 1;
    wallet.lastAdAt = now;
    this.save();

    return { awarded: c.adReward, wallet: this.view(userId, cfg) };
  }

  grantDaily(userId, cfg) {
    const wallet = this.ensure(userId);
    const c = cfg.coins;
    const day = utcDay();

    if (wallet.lastDailyDay === day) {
      throw httpError(429, "Aaj ka daily bonus already mil chuka hai. Kal wapas aayein.");
    }

    wallet.lastDailyDay = day;
    wallet.coins += c.dailyBonus;
    this.save();

    return { awarded: c.dailyBonus, wallet: this.view(userId, cfg) };
  }

  unlock(userId, cfg, { symbol, tf, scope } = {}) {
    const wallet = this.ensure(userId);
    const c = cfg.coins;
    const now = Date.now();
    const minutes = c.unlockMinutes;

    if (scope === "all") {
      if (wallet.allUntil > now) {
        return { already: true, spent: 0, wallet: this.view(userId, cfg) };
      }
      if (wallet.coins < c.unlockAllCost) {
        throw httpError(402, `Need ${c.unlockAllCost} coins — aapke paas ${wallet.coins} hain.`);
      }
      wallet.coins -= c.unlockAllCost;
      wallet.spent = (wallet.spent || 0) + c.unlockAllCost;
      wallet.allUntil = now + minutes * 60000;
      this.save();
      return { already: false, spent: c.unlockAllCost, wallet: this.view(userId, cfg) };
    }

    if (!symbol || !tf) throw httpError(400, "symbol and tf are required");

    const key = `${symbol}:${tf}`;
    wallet.unlocks = wallet.unlocks || {};
    if ((wallet.unlocks[key] || 0) > now) {
      return { already: true, spent: 0, wallet: this.view(userId, cfg) };
    }
    if (wallet.coins < c.unlockSingleCost) {
      throw httpError(402, `Need ${c.unlockSingleCost} coins — aapke paas ${wallet.coins} hain.`);
    }

    wallet.coins -= c.unlockSingleCost;
    wallet.spent = (wallet.spent || 0) + c.unlockSingleCost;
    wallet.unlocks[key] = now + minutes * 60000;

    /* prune stale keys so the file cannot grow forever */
    for (const [k, until] of Object.entries(wallet.unlocks)) {
      if (until < now - 24 * 3600_000) delete wallet.unlocks[k];
    }

    this.save();
    return { already: false, spent: c.unlockSingleCost, wallet: this.view(userId, cfg) };
  }

  applyReferral(userId, cfg, rawCode) {
    const wallet = this.ensure(userId);
    const c = cfg.coins;
    const code = String(rawCode || "")
      .trim()
      .toUpperCase()
      .replace(/^REF[_-]?/, "")
      .replace(/[^A-Z0-9]/g, "");

    if (code.length < 4 || code.length > 12) throw httpError(400, "Invite code theek nahi hai.");
    if (wallet.referredBy) throw httpError(409, "Aap pehle hi ek invite code use kar chuke hain.");

    const inviterId = this.data.codes[code];
    if (!inviterId) throw httpError(404, "Invite code valid nahi hai.");
    if (String(inviterId) === String(wallet.id)) throw httpError(400, "Apna hi code use nahi kar sakte.");

    const inviter = this.ensure(inviterId);

    wallet.referredBy = code;
    wallet.coins += c.referralInvitee;

    inviter.coins += c.referralInviter;
    inviter.referrals = inviter.referrals || [];
    inviter.referrals.push({ id: wallet.id, at: Date.now() });
    inviter.referralEarnings = (inviter.referralEarnings || 0) + c.referralInviter;

    this.save();

    return {
      awarded: c.referralInvitee,
      inviterAwarded: c.referralInviter,
      wallet: this.view(userId, cfg),
    };
  }
}
