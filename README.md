---
title: Genz Mind Bot
emoji: 🧠
colorFrom: indigo
colorTo: pink
sdk: docker
app_port: 7860
pinned: false
---

# Genz Mind Bot 🧠📈

Telegram **Mini App + bot** jo **free BUY / SELL signals** deta hai — poora technical aur
fundamental analysis ke saath. Binary (real + OTC), Forex aur Crypto (spot + futures).

- Binary tab → sirf **BUY / SELL**, timeframes **1m / 5m / 15m**
- Forex tab → major pairs + gold
- Crypto tab → **spot** aur **futures** alag alag
- Har signal **closed candles** par banta hai: trend, EMA stack, MACD, RSI, stochastic,
  Bollinger, ADX, candlestick patterns, market structure, support/resistance,
  **FVG**, **demand/supply zones**, volume, multi-timeframe aur news sentiment
- Signal dekhne se pehle **2 ads** dekhna zaroori (Monetag, ya house-ad fallback)
- Zero npm dependencies — sirf **Node 22** chahiye

> ⚠️ Yeh tool sirf **education** ke liye hai. Financial advice nahi. Trading mein paisa
> doob sakta hai — apni risk le kar trade karein.

---

## 1. Quick start (localhost)

```powershell
cd "genz-mind-bot"
node server/index.js
```

Phir browser mein kholen: <http://localhost:8080>

- `DEV_MODE=true` hone ki wajah se guest login chalta hai (Telegram ke baghair test karne ke liye).
- Server band karne ke liye `Ctrl + C`.
- Windows par shortcut: `start.bat` double-click karein.

Self-test (offline indicators + engine + auth):

```powershell
npm test
```

---

## 2. Bot ko live karna (Telegram)

### Step 1 — Bot banayein

1. Telegram par **@BotFather** kholen → `/newbot`
2. Naam dein: `Genz Mind`
3. Username dein, e.g. `genz_mind_bot` (unique hona chahiye)
4. BotFather aap ko **token** dega: `123456789:AAH...` — isay safe rakhein

### Step 2 — `.env` banayein

```powershell
Copy-Item .env.example .env
notepad .env
```

```ini
BOT_TOKEN=123456789:AAH...apna-token-yahan
PUBLIC_URL=https://your-domain.com
PORT=8080
SESSION_SECRET=koi-lamba-random-string
DEV_MODE=false
ADS_PER_UNLOCK=2
```

> `DEV_MODE=false` production ke liye zaroori hai — warna koi bhi bina Telegram ke ghus sakta hai.

### Step 3 — HTTPS public URL

Telegram Mini App sirf **HTTPS** URL kholta hai. Teen aasan tareeqe:

| Tareeqa | Command / setup | Note |
| --- | --- | --- |
| Cloudflare Tunnel (free) | `cloudflared tunnel --url http://localhost:8080` | Turant `https://xxx.trycloudflare.com` milta hai (test ke liye) |
| ngrok | `ngrok http 8080` | Free plan par URL har restart par badalta hai |
| VPS + domain | Nginx/Caddy reverse proxy → `127.0.0.1:8080` | Permanent, production ke liye best |

Jo HTTPS URL mile, wohi `PUBLIC_URL` mein daalein (aakhir mein `/` na lagayein).

### Step 4 — Bot chalayein

```powershell
node bot/bot.js
```

Pehli baar chalane par bot khud hi set kar deta hai:

- commands (`/app`, `/signal`, `/top`, `/news`, `/risk`, `/help`)
- bot ka naam → **Genz Mind**
- short description + full description

### Step 5 — Profile photo (logo) upload

Logo already bana hua hai: **`assets/logo-512.png`**

1. @BotFather → `/setuserpic` → apna bot select karein
2. `assets/logo-512.png` upload karein

Naam/description badalna ho to: `/setname`, `/setdescription`, `/setabouttext`.

### Step 6 — Mini App button lagayein

@BotFather → `/mybots` → bot select → **Bot Settings** → **Menu Button** →
**Configure menu button** → URL: aapka `PUBLIC_URL` → button text: `Open App`.

Ab `/start` par neeche "Open App" button nazar aayega.

### Step 7 — Test

Telegram mein apna bot kholen → `/start` → **Open App** → ad dekhein → signal khulega.

---

## 3. Bot commands

| Command | Kaam |
| --- | --- |
| `/start` | Welcome + Mini App button |
| `/app` | Mini App kholta hai |
| `/signal EURUSD 5m` | Us pair ka latest signal |
| `/signal EURUSD 5m otc` | OTC proxy bias |
| `/signal BTCUSD 5m futures` | Futures signal |
| `/top 15m` | Us timeframe ke strongest setups (binary) |
| `/top 5m forex` | Forex ke strongest setups |
| `/top 5m crypto futures` | Futures ke strongest setups |
| `/news` | Latest headlines + high-impact events |
| `/risk` | Risk rules |
| `/help` | Command list |

---

## 4. Ads (Monetag)

Abhi **house-ad** on hai (6 second countdown wala apna promo card) — is liye gate pehle din
se real lagta hai, Monetag zones ke baghair bhi.

### Monetag zones lagane ke 2 tareeqe

**A) Bina restart — `public/ads.config.js`:**

```js
window.GENZ_ADS = {
  zones: {
    rewarded: "1234567",      // Monetag "Rewarded interstitial" zone ID
    interstitial: "",
    inApp: "",
    banner: "",
  },
  adsPerUnlock: 2,
  unlockMinutes: 10,
};
```

**B) Permanent — `genz.config.json`:**

```json
"ads": {
  "enabled": true,
  "provider": "monetag",
  "sdkUrl": "https://libtl.com/sdk.js",
  "zones": { "rewarded": "1234567", "interstitial": "", "inApp": "", "banner": "" },
  "adsPerUnlock": 2,
  "unlockMinutes": 10,
  "houseAd": { "enabled": true }
}
```

Zones milne ke baad `houseAd.enabled` ko `false` kar dein.

**Kaam kaise karta hai:** user 2 ads dekhta hai → **saare tabs** 10 minute ke liye unlock
ho jate hain (per-tab ads nahi, warna 3 tabs par 6 ads dekhni parti). Refresh par
`extraAdOnRefresh` ek extra ad maang sakta hai.

---

## 5. Config (`genz.config.json`)

| Section | Kya control karta hai |
| --- | --- |
| `app` | Naam, tagline, Telegram channel/support link, disclaimer version |
| `server` | Port, public URL |
| `telegram` | Bot token, Mini App URL, bot username |
| `ads` | Monetag zones, ads per unlock, unlock minutes, house ad |
| `coins` | Coin wallet (ad reward, daily bonus, referral) — backend ready |
| `signals` | `minConfidence`, neutral band, rate limit, scan count |
| `symbols` | Pairs list (id, label, kind, yahoo/binance mapping, flag, digits) |
| `timeframes` | `1m, 5m, 15m, 1h, 4h, 1d` |
| `news` | RSS feeds + economic calendar URL |

Naya pair add karna ho to `symbols` array mein entry daal dein (`kind`: `forex`, `metal`,
`crypto`) aur server restart kar dein. Crypto ke liye `binance` field zaroori hai.

---

## 6. API (Mini App ke liye)

| Endpoint | Kaam |
| --- | --- |
| `GET /api/health` | Server status |
| `GET /api/config` | Public config (symbols, ads, coins) |
| `POST /api/session` | Telegram `initData` verify → session token |
| `GET /api/signal?symbol=EURUSD&tf=5m` | Single signal + full analysis |
| `GET /api/signal?symbol=EURUSD&tf=5m&mode=otc` | OTC proxy signal |
| `GET /api/signal?symbol=BTCUSD&tf=5m&market=futures` | Futures signal |
| `GET /api/scan?tf=5m&scope=crypto&market=futures` | Multiple setups |
| `GET /api/quotes?market=futures` | Live prices (spot/futures) |
| `GET /api/news` | Headlines + calendar |
| `GET /api/wallet` | Coin balance (backend ready) |

Sab `/api/*` routes (session ke ilawa) `Authorization: Bearer <token>` maangte hain.

---

## 7. Data sources (sirf free)

- **Crypto spot** → Binance `/api/v3/klines`
- **Crypto futures** → Binance USDT-M `/fapi/v1/klines`
- **Forex + Gold** → Yahoo Finance chart API
- **News** → FXStreet, Investing.com, CoinDesk, Cointelegraph (RSS)
- **Calendar** → ForexFactory weekly JSON (faireconomy mirror)

### OTC ke baare mein sach

Quotex ke OTC prices **sirf broker ki apni feed** se aate hain — koi free public API unhe
nahi deta. Is liye OTC mode **real-market range-weighted proxy** hai:

- trend weights damp
- RSI / stochastic / Bollinger boost
- confidence −4

UI par saaf likha hota hai *"OTC proxy — not the broker's own OTC tick feed"*. Hum jhooti
OTC ticks nahi banate.

### Demo data

Random/demo candles **default off** hain. Sirf testing ke liye:

```powershell
$env:ALLOW_DEMO=1; node server/index.js
```

Demo mode on hone par app par banner bhi dikhta hai.

---

## 8. Logo

Logo generator zero-dependency hai:

```powershell
node scripts/make-logo.mjs
```

Output:

- `assets/logo-512.png` → BotFather profile photo
- `assets/logo-1024.png` → store / social preview
- `public/icon-512.png` + `public/icon-1024.png` → app favicon / PWA icon

---

## 9. Troubleshooting

**"Signal locked" aur ad nahi khul raha**
→ Browser console check karein. Monetag zone galat/empty ho to house-ad chal jata hai.
Pop-up blocker off karein (Telegram in-app browser mein ads ke liye zaroori).

**`no-data` aa raha hai**
→ Yahoo FX feed kabhi kabhi flaky hota hai. App doosra host + retry karta hai, phir bhi
kuch pairs ke liye `no-data` imandari se dikhta hai (jhooti value nahi). 1–2 minute baad
dobara try karein ya timeframe badlein.

**Telegram ke bahar "initData invalid"**
→ Normal hai. Local test ke liye `DEV_MODE=true` rakhein.

**Bot start nahi hota — `BOT_TOKEN is missing`**
→ `.env` file project root mein honi chahiye (`.env.example` ki copy), aur usme token ho.

**Mini App blank page**
→ `PUBLIC_URL` HTTPS hona chahiye aur wohi URL BotFather ke Menu Button mein ho.
Server chal raha ho. Browser console mein mixed-content errors dekhein.

**Port already in use**

```powershell
Get-NetTCPConnection -LocalPort 8080 | Select-Object OwningProcess
Stop-Process -Id <PID> -Force
```

---

## 10. Project structure

```
genz-mind-bot/
├─ server/
│  ├─ index.js            HTTP server + API routes + static files
│  └─ lib/
│     ├─ market.js        Yahoo + Binance candles/quotes (spot/futures)
│     ├─ engine.js        confluence engine (BUY/SELL/WAIT + confidence)
│     ├─ indicators.js    EMA, RSI, MACD, stochastic, BB, ATR, ADX
│     ├─ patterns.js      candlestick patterns, structure, levels, FVG, zones
│     ├─ news.js          RSS sentiment + economic calendar
│     ├─ telegram.js      initData verify + session signing
│     ├─ wallet.js        coin wallet (ads / daily / referral)
│     └─ util.js          fetch, cache, .env loader
├─ bot/bot.js             Telegram bot (long polling)
├─ public/                Mini App (index.html, app.js, style.css, ads.js)
├─ scripts/               selftest.mjs, make-logo.mjs
├─ assets/                logo-512.png, logo-1024.png
├─ genz.config.json       symbols, ads, coins, news
└─ .env.example
```

---

## 11. Production checklist

- [ ] `.env` mein asli `BOT_TOKEN`
- [ ] `PUBLIC_URL` permanent HTTPS URL
- [ ] `SESSION_SECRET` lamba random string
- [ ] `DEV_MODE=false`
- [ ] Monetag zones daal diye, `houseAd.enabled=false`
- [ ] BotFather par logo + menu button set
- [ ] `npm test` pass
- [ ] Server process manager ke neeche (PM2 / systemd / NSSM) taake crash par restart ho
- [ ] Disclaimer aur "not financial advice" text review

---

**Genz Mind Bot** · free signals, funded by short ads · educational only
