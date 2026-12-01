/* ==================================================================
   Genz Mind Bot — Mini App client
   Three analysis tabs: Binary (real/OTC), Forex, Crypto (spot/futures).
   Vanilla JS, no build step. Talks to the local API only.
   ================================================================== */

(() => {
  "use strict";

  const tg = window.Telegram?.WebApp;
  const $ = (sel, root = document) => root.querySelector(sel);
  const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

  const LS = {
    disclaimer: "genz.disclaimer",
    history: "genz.history",
    token: "genz.token",
  };

  const TAB_KEYS = ["binary", "forex", "crypto"];

  const TAB_CFG = {
    binary: {
      scope: "binary",
      kinds: ["forex", "metal", "crypto"],
      timeframes: ["1m", "5m", "15m"],
      defaultSymbol: "EURUSD",
    },
    forex: {
      scope: "forex",
      kinds: ["forex", "metal"],
      timeframes: null,
      defaultSymbol: "XAUUSD",
    },
    crypto: {
      scope: "crypto",
      kinds: ["crypto"],
      timeframes: null,
      defaultSymbol: "BTCUSD",
    },
  };

  const TAB_LABEL = { binary: "Binary", forex: "Forex", crypto: "Crypto" };

  const state = {
    cfg: null,
    token: sessionStorage.getItem(LS.token) || "",
    user: null,
    activeTab: "binary",
    view: "binary",
    tabs: {
      binary: { symbol: "EURUSD", tf: "5m", mode: "real", signal: null, loading: false, locked: true },
      forex: { symbol: "XAUUSD", tf: "5m", mode: "real", signal: null, loading: false, locked: true },
      crypto: { symbol: "BTCUSD", tf: "5m", mode: "real", market: "spot", signal: null, loading: false, locked: true },
    },
    quotes: { spot: {}, futures: {} },
    bannerMounted: {},
    scan: { scope: "binary", tf: "5m", cache: [], at: 0 },
    adsStep: 0,
    adTotal: 0,
    adPhase: "",
    adBusy: false,
    history: readHistory(),
    newsCache: null,
    lastNewsAt: 0,
  };

  /* ------------------------------ boot ------------------------------ */

  document.addEventListener("DOMContentLoaded", boot);

  async function boot() {
    try {
      if (tg) {
        tg.ready();
        tg.expand();
        try { tg.setHeaderColor("#f7efe5"); } catch {}
        try { tg.setBackgroundColor("#f7efe5"); } catch {}
      }

      bindUi();

      try {
        state.cfg = await api("/api/config", { auth: false });
      } catch (err) {
        renderFatal("Cannot reach the server", err.message);
        return;
      }

      window.AdManager?.configure(state.cfg.ads);
      initTabDefaults();

      const ok = await ensureSession();
      if (!ok) return;

      paintChrome();
      renderAll();
      maybeShowDisclaimer();
      ensureBanner("binary");

      await Promise.allSettled([loadQuotes("binary"), loadSignal("binary")]);
      startTimers();
    } catch (err) {
      console.error(err);
      renderFatal("Something went wrong", err.message);
    }
  }

  async function ensureSession() {
    const initData = tg?.initData || "";
    try {
      const res = await fetch("/api/session", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ initData }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        showBlocked(data.error || "Open this app from the Telegram bot.");
        return false;
      }
      state.token = data.token;
      state.user = data.user || null;
      sessionStorage.setItem(LS.token, data.token);
      return true;
    } catch {
      showBlocked("Network error while signing in. Check your connection and retry.");
      return false;
    }
  }

  /* ------------------------------ api ------------------------------ */

  async function api(path, { method = "GET", body, auth = true } = {}) {
    const headers = {};
    if (body) headers["content-type"] = "application/json";
    if (auth && state.token) headers.authorization = `Bearer ${state.token}`;

    const res = await fetch(path, { method, headers, body: body ? JSON.stringify(body) : undefined });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const err = new Error(data.error || `HTTP ${res.status}`);
      err.status = res.status;
      throw err;
    }
    return data;
  }

  function track(type, extra = {}) {
    if (!state.token) return;
    api("/api/event", { method: "POST", body: { type, ...extra } }).catch(() => {});
  }

  function haptic(kind = "selection") {
    try {
      if (kind === "success") tg?.HapticFeedback?.notificationOccurred?.("success");
      else if (kind === "error") tg?.HapticFeedback?.notificationOccurred?.("error");
      else tg?.HapticFeedback?.selectionChanged?.();
    } catch {}
  }

  /* ------------------------------ chrome ------------------------------ */

  function paintChrome() {
    const name = state.user?.firstName || "Guest";
    const av = $("#userBtn");
    if (av) av.textContent = name.slice(0, 1).toUpperCase();

    const bot = state.cfg.botUsername;
    const note = $("#buildNote");
    if (note) {
      note.textContent = [
        state.cfg.app.name,
        state.cfg.devMode ? "dev mode" : "live",
        bot ? `@${bot}` : "",
        "v1.1",
      ]
        .filter(Boolean)
        .join(" · ");
    }
  }

  function bindUi() {
    document.addEventListener("click", onDocumentClick);

    $("#acceptDisclaimer")?.addEventListener("click", () => {
      localStorage.setItem(LS.disclaimer, String(state.cfg?.app?.disclaimerVersion || 1));
      $("#disclaimerModal")?.classList.add("hidden");
    });

    $("#blockedRetry")?.addEventListener("click", () => location.reload());
    $("#newsRefresh")?.addEventListener("click", () => renderNews(true));
    $("#scanClose")?.addEventListener("click", closeScan);
    $("#userBtn")?.addEventListener("click", () => {
      const u = state.user;
      toast(u?.firstName ? `Signed in as ${u.firstName}${u.username ? ` (@${u.username})` : ""}` : "Guest session");
    });

    $("#scanModal")?.addEventListener("click", (event) => {
      if (event.target.id === "scanModal") closeScan();
    });
  }

  function onDocumentClick(event) {
    const nav = event.target.closest(".nav-btn");
    if (nav) return switchView(nav.dataset.view);

    const segBtn = event.target.closest(".seg-btn");
    if (segBtn) return onSegmented(segBtn);

    const asset = event.target.closest(".asset");
    if (asset) return selectSymbol(asset.dataset.tab, asset.dataset.symbol);

    const scanTf = event.target.closest("[data-scan-tf]");
    if (scanTf) return selectScanTf(scanTf.dataset.scanTf);

    const tf = event.target.closest(".tf");
    if (tf) return selectTf(tf.dataset.tab, tf.dataset.tf);

    const sectionHead = event.target.closest(".section-head");
    if (sectionHead) return sectionHead.parentElement.classList.toggle("open");

    const watch = event.target.closest(".gate-btn");
    if (watch) return startUnlock(watch.dataset.tab || state.activeTab);

    if (event.target.closest("#copyBtn")) return copySignal();
    if (event.target.closest("#shareBtn")) return shareSignal();
    if (event.target.closest("#refreshBtn")) return refreshSignal();

    const retry = event.target.closest("[data-retry]");
    if (retry) return loadSignal(retry.dataset.retry || state.activeTab, true);

    const guideLink = event.target.closest("[data-open-guide]");
    if (guideLink) {
      switchView("guide");
      setTimeout(() => $("#risk")?.scrollIntoView({ behavior: "smooth", block: "start" }), 120);
      return;
    }

    const scanOpen = event.target.closest("[data-scan]");
    if (scanOpen) return openScan(scanOpen.dataset.scan);

    const scanCard = event.target.closest(".scan-card");
    if (scanCard) return openScanResult(scanCard);

    const resultBtn = event.target.closest("[data-hkey]");
    if (resultBtn) return markHistory(resultBtn.dataset.hkey, resultBtn.dataset.result);
  }

  function switchView(view) {
    if (!view) return;
    const changed = state.view !== view;
    state.view = view;
    if (isAnalysisView(view)) state.activeTab = view;

    $$(".view").forEach((el) => el.classList.toggle("active", el.id === `view-${view}`));
    $$(".nav-btn").forEach((el) => el.classList.toggle("active", el.dataset.view === view));
    haptic();

    if (isAnalysisView(view)) {
      ensureBanner(view);
      renderAssets(view);
      renderTfs(view);
      renderSeg(view);
      renderModeNote(view);
      /* Re-opening a tab is a new view, so it asks for one fresh ad. */
      if (changed && state.tabs[view].signal) {
        state.tabs[view].locked = true;
        state.adsStep = 0;
      }
      if (!state.tabs[view].signal) loadSignal(view);
      else renderSignal(view);
      loadQuotes(view);
    }
    if (view === "news") renderNews();
    if (view === "guide") renderHistory();
    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  /* ------------------------------ tabs / symbols ------------------------------ */

  function isAnalysisView(view) {
    return TAB_KEYS.includes(view);
  }

  function symbolsFor(key) {
    const kinds = TAB_CFG[key]?.kinds;
    if (!state.cfg?.symbols) return [];
    return kinds ? state.cfg.symbols.filter((s) => kinds.includes(s.kind)) : state.cfg.symbols;
  }

  function timeframesFor(key) {
    const all = state.cfg?.timeframes || ["5m"];
    const only = TAB_CFG[key]?.timeframes;
    if (!only) return all;
    const filtered = only.filter((tf) => all.includes(tf));
    return filtered.length ? filtered : all;
  }

  function marketFor(key) {
    if (key === "crypto" && state.tabs.crypto.market === "futures") return "futures";
    return "spot";
  }

  function initTabDefaults() {
    const firstTf = state.cfg?.timeframes?.[0] || "5m";

    for (const key of TAB_KEYS) {
      const list = symbolsFor(key);
      const prefer = TAB_CFG[key].defaultSymbol;
      state.tabs[key].symbol = list.some((s) => s.id === prefer) ? prefer : list[0]?.id || prefer;
      const tfs = timeframesFor(key);
      state.tabs[key].tf = tfs.includes("5m") ? "5m" : tfs[0] || firstTf;
    }
  }

  function symbolMeta(id) {
    return state.cfg?.symbols?.find((s) => s.id === id) || { digits: 5 };
  }

  function renderAll() {
    for (const key of TAB_KEYS) {
      renderAssets(key);
      renderTfs(key);
      renderSeg(key);
      renderModeNote(key);
    }
  }

  function renderAssets(key) {
    const host = $(`#assets-${key}`);
    if (!host || !state.cfg) return;
    const tab = state.tabs[key];
    const quotes = state.quotes[marketFor(key)] || {};

    host.innerHTML = symbolsFor(key)
      .map((s) => {
        const q = quotes[s.id];
        const price = q ? fmt(q.price, s.digits) : "—";
        const chg = q?.changePct;
        const cls = !Number.isFinite(chg) ? "flat" : chg > 0.02 ? "up" : chg < -0.02 ? "down" : "flat";
        const chgText = Number.isFinite(chg) ? `${chg >= 0 ? "+" : ""}${chg.toFixed(2)}%` : "—";
        return `
          <button class="asset ${s.id === tab.symbol ? "active" : ""}" data-tab="${key}" data-symbol="${s.id}">
            <div class="asset-top"><span class="asset-flag">${s.flag}</span><span>${s.id}</span></div>
            <div class="asset-price">${price}</div>
            <div class="asset-chg ${cls}">${chgText}</div>
          </button>`;
      })
      .join("");
  }

  function renderTfs(key) {
    const host = $(`#tfs-${key}`);
    if (!host) return;
    const tab = state.tabs[key];
    host.innerHTML = timeframesFor(key)
      .map(
        (tf) =>
          `<button class="tf ${tf === tab.tf ? "active" : ""}" data-tab="${key}" data-tf="${tf}">${tf.toUpperCase()}</button>`
      )
      .join("");
  }

  function renderSeg(key) {
    const seg = $(`#seg-${key}`);
    if (!seg) return;
    const tab = state.tabs[key];
    seg.querySelectorAll(".seg-btn").forEach((btn) => {
      const on = key === "crypto" ? btn.dataset.market === tab.market : btn.dataset.mode === tab.mode;
      btn.classList.toggle("active", on);
    });
  }

  function renderModeNote(key) {
    const host = $(`#note-${key}`);
    if (!host) return;
    let text = "";
    if (key === "binary" && state.tabs.binary.mode === "otc") {
      text = "OTC proxy: range-weighted real-market analysis — not the broker's own OTC tick feed.";
    } else if (key === "crypto" && state.tabs.crypto.market === "futures") {
      text = "Futures: Binance USDT-M perpetual candles. Prices can differ from spot.";
    }
    host.textContent = text;
    host.classList.toggle("hidden", !text);
  }

  function onSegmented(btn) {
    const seg = btn.closest(".segmented");
    const key = seg?.dataset.tab;
    if (!key) return;
    const tab = state.tabs[key];

    if (key === "crypto") {
      const market = btn.dataset.market;
      if (!market || market === tab.market) return;
      tab.market = market;
      loadQuotes(key);
    } else {
      const mode = btn.dataset.mode;
      if (!mode || mode === tab.mode) return;
      tab.mode = mode;
    }

    renderSeg(key);
    renderModeNote(key);
    renderAssets(key);
    loadSignal(key, true);
    haptic();
  }

  function selectSymbol(key, id) {
    const tab = state.tabs[key];
    if (!tab || !id || id === tab.symbol) return;
    tab.symbol = id;
    renderAssets(key);
    loadSignal(key, true);
    haptic();
  }

  function selectTf(key, tf) {
    const tab = state.tabs[key];
    if (!tab || !tf || tf === tab.tf) return;
    tab.tf = tf;
    renderTfs(key);
    loadSignal(key, true);
    haptic();
  }

  /* ------------------------------ quotes ------------------------------ */

  async function loadQuotes(key) {
    const market = marketFor(key);
    try {
      const data = await api(`/api/quotes?market=${market}`);
      state.quotes[market] = data.quotes || {};
      for (const k of TAB_KEYS) {
        if (marketFor(k) === market) renderAssets(k);
      }
    } catch {
      /* keep the last quotes on screen */
    }
  }

  /* ------------------------------ signal ------------------------------ */

  function activeSignal() {
    return state.tabs[state.activeTab]?.signal || null;
  }

  async function loadSignal(key, force = false, opts = {}) {
    const tab = state.tabs[key];
    if (!tab) return;

    /* Latest request wins: switching symbol / tf / mode mid-flight must
       not be swallowed by the previous response. */
    tab.reqId = (tab.reqId || 0) + 1;
    const reqId = tab.reqId;
    tab.loading = true;

    const wrap = $(`#signalWrap-${key}`);
    const prev = tab.signal;
    const changed =
      force ||
      !prev ||
      prev.symbol !== tab.symbol ||
      prev.tf !== tab.tf ||
      (key === "binary" && prev.marketMode !== tab.mode) ||
      (key === "crypto" && prev.market !== tab.market);
    if (wrap && changed) wrap.innerHTML = skeletonCard();

    const params = new URLSearchParams({ symbol: tab.symbol, tf: tab.tf });
    if (key === "binary") params.set("mode", tab.mode);
    if (key === "crypto") params.set("market", tab.market);

    try {
      const data = await api(`/api/signal?${params.toString()}`);
      if (tab.reqId !== reqId) return;
      tab.signal = data.signal;
      /* Every user-initiated look at a signal starts locked and needs one ad.
         Background refreshes keep the current unlock so the screen does not
         re-lock while the user is reading it. */
      if (!opts.keepUnlock) {
        tab.locked = true;
        state.adsStep = 0;
        state.adTotal = Math.max(1, state.cfg?.ads?.adsPerUnlock || 1);
      }
      renderSignal(key);
      if (tab.signal?.demo) $("#demoBanner")?.classList.remove("hidden");
    } catch (err) {
      if (tab.reqId !== reqId) return;
      if (wrap) wrap.innerHTML = errorCard(err.message, key);
    } finally {
      if (tab.reqId === reqId) tab.loading = false;
    }
  }

  function isLocked(key = state.activeTab) {
    const tab = state.tabs[key];
    return !tab || tab.locked !== false;
  }

  function actionOf(s) {
    if (s?.action) return s.action;
    return s?.direction === "CALL" ? "BUY" : s?.direction === "PUT" ? "SELL" : "WAIT";
  }

  function sideClass(s) {
    const action = actionOf(s);
    return action === "BUY" ? "buy" : action === "SELL" ? "sell" : "wait";
  }

  function sideArrow(action) {
    return action === "BUY" ? "▲" : action === "SELL" ? "▼" : "•";
  }

  function renderSignal(key) {
    const wrap = $(`#signalWrap-${key}`);
    if (!wrap) return;
    const s = state.tabs[key]?.signal;

    if (!s) {
      wrap.innerHTML = skeletonCard();
      return;
    }
    if (s.status === "no-data") {
      wrap.innerHTML = `
        <div class="empty">
          <div class="e-icon">🕐</div>
          <h3>${escapeHtml(s.label || state.tabs[key].symbol)} — no data yet</h3>
          <p>${escapeHtml(s.message || "Try another timeframe.")}</p>
          <button class="ghost-btn" data-retry="${key}" style="margin-top:12px">Retry</button>
        </div>`;
      return;
    }

    const locked = isLocked(key);
    const dirClass = sideClass(s);

    if (locked) {
      wrap.innerHTML = `
        <div class="signal-card ${dirClass} locked">
          <div class="blurrable">${cardBody(s)}</div>
          <div class="gate-overlay" id="gateOverlay-${key}"></div>
        </div>`;
      updateGate(key);
      return;
    }

    wrap.innerHTML = `
      <div class="signal-card ${dirClass}">${cardBody(s)}</div>
      ${sectionsHtml(s)}`;

    trackSignalView(s);
  }

  function cardBody(s) {
    const meta = symbolMeta(s.symbol);
    const digits = meta.digits ?? 5;
    const dirClass = sideClass(s);
    const action = actionOf(s);
    const arrow = sideArrow(action);
    const chg = s.changePct;
    const chgCls = !Number.isFinite(chg) ? "flat" : chg > 0.02 ? "up" : chg < -0.02 ? "down" : "flat";
    const chgText = Number.isFinite(chg) ? `${chg >= 0 ? "+" : ""}${chg.toFixed(2)}%` : "—";

    const modeBadge =
      s.marketMode === "otc"
        ? `<span class="badge-mode otc">OTC proxy</span>`
        : s.market === "futures"
          ? `<span class="badge-mode fut">FUTURES</span>`
          : "";

    return `
      <div class="sig-top">
        <div class="sig-pair">
          <div class="sig-flag">${s.flag || "📈"}</div>
          <div>
            <div class="sig-name">${escapeHtml(s.label || s.symbol)}</div>
            <div class="sig-sub">
              <span class="badge-tf">${escapeHtml(s.tfLabel || s.tf)}</span>
              ${modeBadge}
              <span>${escapeHtml(s.setup || "")}</span>
            </div>
          </div>
        </div>
        <div class="sig-price">
          <b>${fmt(s.price, digits)}</b>
          <span class="${chgCls}">${chgText}</span>
        </div>
      </div>

      <div class="sig-main">
        <div class="dir-badge ${dirClass}">
          <div class="dir-label">${arrow} ${action}</div>
          <div class="dir-sub">${
            action === "WAIT"
              ? "No clean edge — wait"
              : `${s.grade && s.grade !== "—" ? `${s.grade} grade · ` : ""}${s.alignedCount}/${s.totalChecks} checks aligned`
          }</div>
        </div>
        <div class="ring ${dirClass}" style="--p:${Math.max(0, Math.min(100, s.confidence))}">
          <div class="ring-inner"><b>${s.confidence}%</b><span>confluence</span></div>
        </div>
      </div>

      <div class="sig-meta">
        <div class="meta-cell"><span>Expiry</span><b>${escapeHtml(s.expiryLabel)}</b></div>
        <div class="meta-cell"><span>Entry</span><b>${fmt(s.entry, digits)}</b></div>
        <div class="meta-cell"><span>Invalidation</span><b>${fmt(s.invalidation, digits)}</b></div>
        <div class="meta-cell"><span>Target</span><b>${fmt(s.target, digits)}</b></div>
      </div>

      <p class="summary">${escapeHtml(s.summary)}</p>
      <p class="summary-ur">${escapeHtml(s.summaryUr)}</p>

      <div class="sig-actions">
        <button class="action-btn primary" id="copyBtn">Copy</button>
        <button class="action-btn" id="shareBtn">Share</button>
        <button class="action-btn" id="refreshBtn">↻ New scan</button>
      </div>`;
  }

  function sectionsHtml(s) {
    return `
      ${s.proxyNote ? `<div class="proxy-note">ℹ️ ${escapeHtml(s.proxyNote)}</div>` : ""}
      <div class="section open">
        <div class="section-head">Why this signal <span class="chev">▾</span></div>
        <div class="section-body">${reasonsHtml(s)}</div>
      </div>
      <div class="section">
        <div class="section-head">Indicators <span class="chev">▾</span></div>
        <div class="section-body">${indicatorsHtml(s)}</div>
      </div>
      <div class="section">
        <div class="section-head">Price action &amp; levels <span class="chev">▾</span></div>
        <div class="section-body">${priceActionHtml(s)}</div>
      </div>
      <div class="section">
        <div class="section-head">News &amp; events <span class="chev">▾</span></div>
        <div class="section-body">${newsHtml(s)}</div>
      </div>
      <div class="risk-note">${escapeHtml(s.riskNote || "")}</div>
      <div class="disclaimer-box">${escapeHtml(s.disclaimer || "")}</div>`;
  }

  function reasonsHtml(s) {
    const sign = Math.sign(s.rawScore || 0);
    return (s.reasons || [])
      .map((r) => {
        const against = sign !== 0 && Math.sign(r.dir) === -sign && Math.abs(r.dir) >= 0.2;
        const cls = r.aligned ? "aligned" : against ? "against" : "neutral";
        const tick = r.aligned ? "✅" : against ? "⚠️" : "•";
        return `
          <div class="reason ${cls}">
            <div class="tick">${tick}</div>
            <div>
              <div class="r-label">${escapeHtml(r.label)}</div>
              <div class="r-text">${escapeHtml(r.text)}</div>
            </div>
            <div class="r-weight">${r.weight}</div>
          </div>`;
      })
      .join("");
  }

  function indicatorsHtml(s) {
    const i = s.indicators || {};
    const meta = symbolMeta(s.symbol);
    const d = meta.digits ?? 5;
    const items = [
      ["RSI 14", i.rsi, i.rsi >= 70 ? "overbought" : i.rsi <= 30 ? "oversold" : "neutral"],
      ["MACD hist", i.macdHist, i.macdHist > 0 ? "bullish" : i.macdHist < 0 ? "bearish" : "flat"],
      ["ADX 14", i.adx, i.adx >= 25 ? "trending" : i.adx >= 18 ? "weak trend" : "ranging"],
      ["Stoch K", i.stochK, i.stochK >= 80 ? "overbought" : i.stochK <= 20 ? "oversold" : "mid"],
      ["Stoch D", i.stochD, ""],
      ["BB %B", i.bbPercentB, i.bbPercentB > 80 ? "upper band" : i.bbPercentB < 20 ? "lower band" : "inside"],
      ["ATR", i.atr, `${s.atrPct}% of price`],
      ["EMA 9", i.ema9, ""],
      ["EMA 21", i.ema21, ""],
      ["EMA 50", i.ema50, ""],
      ["EMA 200", i.ema200, ""],
      ["VWAP 20", i.vwap, ""],
    ];

    return `
      <div class="ind-grid">
        ${items
          .map(
            ([label, value, note]) => `
            <div class="ind">
              <span>${label}</span>
              <b>${typeof value === "number" ? fmt(value, label.startsWith("EMA") || label.includes("VWAP") ? d : 2) : "—"}</b>
              ${note ? `<i class="muted">${escapeHtml(String(note))}</i>` : ""}
            </div>`
          )
          .join("")}
      </div>
      <p class="tiny muted" style="margin:10px 0 0">
        Band width is at the ${i.bbWidthRank ?? "—"}th percentile of the last 100 bars.
        ADX ${i.adx} with +DI ${i.plusDI} / −DI ${i.minusDI}.
      </p>`;
  }

  function priceActionHtml(s) {
    const meta = symbolMeta(s.symbol);
    const d = meta.digits ?? 5;
    const patterns = s.patterns || [];
    const fvg = s.fvg || {};
    const zones = s.zones || {};

    const chips = patterns.length
      ? patterns
          .map((p) => `<span class="chip ${p.dir === "bull" ? "bull" : p.dir === "bear" ? "bear" : "neutral"}">${escapeHtml(p.name)}</span>`)
          .join("")
      : `<span class="chip neutral">No strong pattern</span>`;

    return `
      <div class="pattern-chips">${chips}</div>
      <div class="kv-row" style="margin-top:10px"><span>Structure</span><b>${escapeHtml(s.structure?.label || "—")}</b></div>
      <div class="kv-row"><span>Support (${s.levels?.supportTouches || 1} touches)</span><b>${fmt(s.levels?.support, d)}</b></div>
      <div class="kv-row"><span>Resistance (${s.levels?.resistanceTouches || 1} touches)</span><b>${fmt(s.levels?.resistance, d)}</b></div>
      <div class="kv-row"><span>Distance to support</span><b>${s.levels?.distanceToSupportAtr}× ATR</b></div>
      <div class="kv-row"><span>Distance to resistance</span><b>${s.levels?.distanceToResistanceAtr}× ATR</b></div>
      <div class="kv-row"><span>FVG demand</span><b>${zoneRange(fvg.demand, d)}</b></div>
      <div class="kv-row"><span>FVG supply</span><b>${zoneRange(fvg.supply, d)}</b></div>
      <div class="kv-row"><span>Demand zone</span><b>${zoneRange(zones.demand, d)}</b></div>
      <div class="kv-row"><span>Supply zone</span><b>${zoneRange(zones.supply, d)}</b></div>
      <div class="kv-row"><span>Open gaps / live zones</span><b>${fvg.openCount ?? 0} / ${zones.liveCount ?? 0}</b></div>
      <div class="kv-row"><span>Volatility</span><b>${escapeHtml(s.volatility)} (${s.atrRatio}× avg)</b></div>
      <div class="kv-row"><span>Session</span><b>${escapeHtml(s.session)}</b></div>`;
  }

  function zoneRange(z, d) {
    if (!z) return "—";
    return `${fmt(z.bottom, d)} – ${fmt(z.top, d)}`;
  }

  function newsHtml(s) {
    const news = s.news || {};
    const calendar = s.calendar || {};
    const headlines = news.headlines || [];

    const headlineHtml = headlines.length
      ? headlines
          .map((h) => {
            const dot = h.score > 0 ? "var(--buy)" : h.score < 0 ? "var(--sell)" : "var(--muted)";
            return `
              <a class="news-item" href="${escapeAttr(h.link || "#")}" target="_blank" rel="noopener">
                <div class="n-title">${escapeHtml(h.title)}</div>
                <div class="n-meta">
                  <span class="dot-s" style="background:${dot}"></span>
                  <span>${escapeHtml(h.feed || "news")}</span>
                  <span>·</span>
                  <span>${timeAgo(h.at)}</span>
                </div>
              </a>`;
          })
          .join("")
      : `<p class="tiny muted">No relevant headlines for this pair right now.</p>`;

    const events = (calendar.events || [])
      .map(
        (e) => `
        <div class="kv-row">
          <span>${escapeHtml(e.currency)} · ${escapeHtml(e.title)}</span>
          <b>${new Date(e.at).toISOString().slice(11, 16)} UTC</b>
        </div>`
      )
      .join("");

    return `
      <div class="kv-row"><span>News sentiment</span><b>${escapeHtml(news.word || "neutral")} (${news.score ?? 0})</b></div>
      <div style="margin-top:6px">${headlineHtml}</div>
      ${
        calendar.risk
          ? `<div class="risk-note" style="margin-top:10px">⚠️ High-impact news within ${calendar.minutes} minutes. Signals can slip — consider skipping.</div>`
          : ""
      }
      ${events ? `<div style="margin-top:8px">${events}</div>` : ""}`;
  }

  /* ------------------------------ per-view ad gate ------------------------------ */

  function updateGate(key) {
    const host = $(`#gateOverlay-${key}`);
    if (!host) return;

    let label;
    if (state.adBusy) {
      label = state.adPhase === "loading" ? `<span class="spin">◌</span> Loading ad…` : "Ad playing…";
    } else {
      label = "▶ Watch ad";
    }

    host.innerHTML = `
      <div class="gate-card">
        <div class="gate-lock">🔒</div>
        <h3>Signal locked</h3>
        <p>Watch 1 short ad to reveal this signal.</p>
        <button class="gate-btn" data-tab="${key}" ${state.adBusy ? "disabled" : ""}>${label}</button>
        <p class="gate-note">One ad per signal view keeps Genz Mind free.</p>
      </div>`;
  }

  async function startUnlock(key) {
    if (state.adBusy) return;
    const tab = state.tabs[key] || state.tabs[state.activeTab];

    if (!window.AdManager) {
      /* no ad layer at all: do not block the user */
      return unlockTab(key);
    }

    state.adBusy = true;
    state.adPhase = "loading";
    state.adsStep = 0;
    state.adTotal = 1;
    updateGate(key);
    track("ad_request", { symbol: tab.symbol, tf: tab.tf, tab: key });

    let result;
    try {
      result = await window.AdManager.runAd({ type: "rewarded", seconds: 5 });
    } catch {
      result = { ok: false };
    }

    state.adBusy = false;
    state.adPhase = "";

    if (!result || !result.ok) {
      updateGate(key);
      toast("Ad could not load. Please try again.");
      return;
    }

    track(result.shown ? "ad_shown" : "ad_failed", { value: result.shown ?? 0 });
    unlockTab(key);
  }

  function unlockTab(key) {
    const tab = state.tabs[key];
    if (tab) tab.locked = false;
    state.adBusy = false;
    state.adsStep = 0;
    renderSignal(key);
    toast("Signal unlocked");
    haptic("success");
  }

  /* ------------------------------ copy / share ------------------------------ */

  function signalText(s) {
    const action = actionOf(s);
    const reasons = (s.reasons || []).filter((r) => r.aligned).slice(0, 3).map((r) => `✅ ${r.text}`);
    const modeLine =
      s.marketMode === "otc"
        ? "🏷 Mode: OTC proxy (real-market range bias)"
        : s.market === "futures"
          ? "🏷 Mode: Futures (USDT-M perpetual)"
          : "";
    return [
      `🎯 GENZ MIND — ${s.label} ${s.tfLabel}`,
      `━━━━━━━━━━━━━━`,
      `${action === "BUY" ? "🟢" : action === "SELL" ? "🔴" : "⚪"} ${action} · ${s.confidence}% confluence${s.grade && s.grade !== "—" ? ` · Grade ${s.grade}` : ""}`,
      ...(modeLine ? [modeLine] : []),
      `⏱ Expiry: ${s.expiryLabel}`,
      `💵 Entry: ${s.entry}`,
      `📊 Setup: ${s.setup}`,
      `━━━━━━━━━━━━━━`,
      ...reasons,
      `━━━━━━━━━━━━━━`,
      `🛡 Invalidation: ${s.invalidation}`,
      `🎯 Target: ${s.target}`,
      `📰 News: ${s.news?.word || "neutral"}`,
      ``,
      `⚠️ Educational only — not financial advice.`,
    ].join("\n");
  }

  async function copySignal() {
    const s = activeSignal();
    if (!s) return;
    const text = signalText(s);
    try {
      await navigator.clipboard.writeText(text);
      toast("Signal copied");
    } catch {
      const ta = document.createElement("textarea");
      ta.value = text;
      document.body.appendChild(ta);
      ta.select();
      document.execCommand("copy");
      ta.remove();
      toast("Signal copied");
    }
    track("copy", { symbol: s.symbol, tf: s.tf });
    haptic("success");
  }

  function shareSignal() {
    const s = activeSignal();
    if (!s) return;
    const text = signalText(s);
    const url = state.cfg?.publicUrl || location.href;
    track("share", { symbol: s.symbol, tf: s.tf });

    if (tg?.openTelegramLink) {
      tg.openTelegramLink(`https://t.me/share/url?url=${encodeURIComponent(url)}&text=${encodeURIComponent(text)}`);
      return;
    }
    if (navigator.share) {
      navigator.share({ title: "Genz Mind signal", text, url }).catch(() => {});
      return;
    }
    copySignal();
  }

  async function refreshSignal() {
    if (window.AdManager?.hasZones?.()) window.AdManager.showExtra().catch(() => {});
    await loadSignal(state.activeTab, true);
    toast("Fresh scan loaded");
  }

  /* ------------------------------ scan ------------------------------ */

  function openScan(scope) {
    if (!TAB_CFG[scope]) return;
    state.scan.scope = scope;
    state.scan.tf = state.tabs[scope].tf;
    const title = $("#scanTitle");
    if (title) title.textContent = `${TAB_LABEL[scope]} setups`;
    renderScanTfs();
    $("#scanModal")?.classList.remove("hidden");
    renderScan(true);
  }

  function closeScan() {
    $("#scanModal")?.classList.add("hidden");
  }

  function selectScanTf(tf) {
    state.scan.tf = tf;
    renderScanTfs();
    renderScan(true);
  }

  function renderScanTfs() {
    const host = $("#scanTfs");
    if (!host) return;
    host.innerHTML = timeframesFor(state.scan.scope)
      .map(
        (tf) =>
          `<button class="tf ${tf === state.scan.tf ? "active" : ""}" data-scan-tf="${tf}">${tf.toUpperCase()}</button>`
      )
      .join("");
  }

  function renderScanLocked(scope) {
    const host = $("#scanList");
    if (!host) return;
    host.innerHTML = `
      <div class="empty">
        <div class="e-icon">🔒</div>
        <h3>Top setups locked</h3>
        <p>Watch 1 short ad to reveal the strongest ${escapeHtml(TAB_LABEL[scope])} setups.</p>
        <button class="ghost-btn" id="scanUnlockBtn" style="margin-top:12px">Watch 1 short ad</button>
      </div>`;
    $("#scanUnlockBtn")?.addEventListener("click", async () => {
      await startUnlock(scope);
      if (isLocked(scope)) renderScanLocked(scope);
      else renderScan(true);
    });
  }

  async function renderScan(force = false) {
    const host = $("#scanList");
    if (!host) return;

    const scope = state.scan.scope;
    const tab = state.tabs[scope];

    /* Same 1-ad-per-view rule as the signal card: no setup data is shown
       until this tab has been unlocked. */
    if (isLocked(scope)) {
      renderScanLocked(scope);
      return;
    }

    const cacheKey = `${scope}:${state.scan.tf}:${tab.mode}:${tab.market}`;

    if (!force && state.scan.cacheKey === cacheKey && state.scan.at && Date.now() - state.scan.at < 20000) {
      host.innerHTML = scanCards(state.scan.cache, scope);
      return;
    }

    host.innerHTML = `<div class="skeleton"><div class="sk-line"></div><div class="sk-line" style="width:70%"></div><div class="sk-line" style="width:85%"></div></div>`;

    const params = new URLSearchParams({ tf: state.scan.tf, scope });
    if (scope === "binary") params.set("mode", tab.mode);
    if (scope === "crypto") params.set("market", tab.market);

    try {
      const data = await api(`/api/scan?${params.toString()}`);
      state.scan.cache = data.signals || [];
      state.scan.cacheKey = cacheKey;
      state.scan.at = Date.now();
      host.innerHTML = state.scan.cache.length
        ? scanCards(state.scan.cache, scope)
        : `<div class="empty"><div class="e-icon">🌙</div><h3>No strong setup</h3><p>Nothing clears the filter on ${state.scan.tf.toUpperCase()} right now. That is a normal answer.</p></div>`;
    } catch (err) {
      host.innerHTML = `<div class="empty"><div class="e-icon">⚠️</div><h3>Scan failed</h3><p>${escapeHtml(err.message)}</p></div>`;
    }
  }

  function scanCards(list, scope) {
    return list
      .map((s) => {
        const action = actionOf(s);
        const cls = action === "BUY" ? "up" : action === "SELL" ? "down" : "flat";
        return `
          <button class="scan-card" data-scope="${scope}" data-symbol="${s.symbol}" data-tf="${s.tf}">
            <div class="scan-flag">${s.flag || "📈"}</div>
            <div class="scan-body">
              <div class="scan-title">${escapeHtml(s.label)} <span class="badge-tf">${escapeHtml(s.tfLabel)}</span></div>
              <div class="scan-sub">${escapeHtml(s.setup)} · ${escapeHtml(s.expiryLabel)} · ${s.alignedCount}/${s.totalChecks} checks</div>
            </div>
            <div class="scan-right">
              <div class="scan-dir ${cls}">${action}</div>
              <div class="scan-conf">${s.confidence}%</div>
            </div>
          </button>`;
      })
      .join("");
  }

  function openScanResult(card) {
    const scope = card.dataset.scope || state.scan.scope;
    const tab = state.tabs[scope];
    if (!tab) return;
    tab.symbol = card.dataset.symbol;
    tab.tf = card.dataset.tf;
    closeScan();
    switchView(scope);
    renderAssets(scope);
    renderTfs(scope);
    loadSignal(scope, true);
  }

  /* ------------------------------ news ------------------------------ */

  async function renderNews(force = false) {
    const host = $("#newsList");
    if (!host) return;
    if (!force && state.lastNewsAt && Date.now() - state.lastNewsAt < 120000 && state.newsCache) {
      host.innerHTML = newsCards(state.newsCache);
      return;
    }

    host.innerHTML = `<div class="skeleton"><div class="sk-line"></div><div class="sk-line" style="width:80%"></div></div>`;
    try {
      const data = await api("/api/news");
      state.newsCache = data;
      state.lastNewsAt = Date.now();
      host.innerHTML = newsCards(data);
    } catch (err) {
      host.innerHTML = `<div class="empty"><div class="e-icon">📡</div><h3>News feed unavailable</h3><p>${escapeHtml(err.message)}</p></div>`;
    }
  }

  function newsCards(data) {
    const events = (data.calendar || []).slice(0, 5).map((e) => {
      const when = new Date(e.at);
      return `
        <div class="news-card event">
          <div class="nc-title">⚠️ ${escapeHtml(e.currency)} — ${escapeHtml(e.title)}</div>
          <div class="nc-meta">
            <span>High impact</span><span>·</span>
            <span>${when.toISOString().slice(5, 10)} ${when.toISOString().slice(11, 16)} UTC</span>
            ${e.forecast ? `<span>·</span><span>fcst ${escapeHtml(e.forecast)}</span>` : ""}
          </div>
        </div>`;
    });

    const items = (data.items || []).map((it) => {
      const dot = it.score > 0 ? "var(--buy)" : it.score < 0 ? "var(--sell)" : "var(--muted)";
      return `
        <a class="news-card" href="${escapeAttr(it.link || "#")}" target="_blank" rel="noopener">
          <div class="nc-title">${escapeHtml(it.title)}</div>
          <div class="nc-meta">
            <span class="dot-s" style="width:6px;height:6px;border-radius:50%;background:${dot};display:inline-block"></span>
            <span>${escapeHtml(it.feed || it.tag || "news")}</span>
            <span>·</span>
            <span>${timeAgo(it.at)}</span>
          </div>
        </a>`;
    });

    return [...events, ...items].join("") || `<div class="empty"><div class="e-icon">📰</div><h3>No news yet</h3><p>The feeds are quiet right now.</p></div>`;
  }

  /* ------------------------------ history ------------------------------ */

  function readHistory() {
    try {
      const raw = JSON.parse(localStorage.getItem(LS.history) || "[]");
      return Array.isArray(raw) ? raw : [];
    } catch {
      return [];
    }
  }

  function saveHistory() {
    localStorage.setItem(LS.history, JSON.stringify(state.history.slice(0, 60)));
  }

  function trackSignalView(s) {
    if (!s || s.status !== "ready") return;
    const bucket = Math.floor(Date.now() / 600000);
    const key = `${s.symbol}-${s.tf}-${s.marketMode || "real"}-${bucket}`;
    if (state.history.some((h) => h.key === key)) return;

    state.history.unshift({
      key,
      symbol: s.symbol,
      label: s.label,
      tf: s.tf,
      action: actionOf(s),
      direction: s.direction,
      confidence: s.confidence,
      entry: s.entry,
      expiry: s.expiryLabel,
      at: Date.now(),
      result: null,
    });
    state.history = state.history.slice(0, 60);
    saveHistory();
  }

  function markHistory(key, result) {
    const row = state.history.find((h) => h.key === key);
    if (!row) return;
    row.result = row.result === result ? null : result;
    saveHistory();
    renderHistory();
    track("result", { value: row.result, symbol: row.symbol, tf: row.tf });
  }

  function renderHistory() {
    const stats = $("#historyStats");
    const list = $("#historyList");
    if (!stats || !list) return;

    const wins = state.history.filter((h) => h.result === "win").length;
    const losses = state.history.filter((h) => h.result === "loss").length;
    const decided = wins + losses;
    const rate = decided ? Math.round((wins / decided) * 100) : 0;

    stats.innerHTML = `
      <div class="stat"><span>Tracked</span><b>${state.history.length}</b></div>
      <div class="stat"><span>Wins</span><b class="up">${wins}</b></div>
      <div class="stat"><span>Win rate</span><b>${decided ? `${rate}%` : "—"}</b></div>`;

    list.innerHTML = state.history.length
      ? state.history
          .slice(0, 12)
          .map(
            (h) => `
            <div class="history-item">
              <div class="h-main">
                <div>${sideArrow(actionOf(h))} <b>${escapeHtml(h.label || h.symbol)}</b> ${escapeHtml(h.tf)} · ${escapeHtml(actionOf(h))} · ${h.confidence}%</div>
                <div class="h-sub">${new Date(h.at).toLocaleString()} · ${escapeHtml(h.expiry)}</div>
              </div>
              <button class="mini-btn win" data-hkey="${escapeAttr(h.key)}" data-result="win" ${h.result === "win" ? "style='background:rgba(25,201,143,.2)'" : ""}>✅</button>
              <button class="mini-btn loss" data-hkey="${escapeAttr(h.key)}" data-result="loss" ${h.result === "loss" ? "style='background:rgba(255,95,134,.2)'" : ""}>❌</button>
            </div>`
          )
          .join("")
      : `<p class="tiny muted">No signals tracked yet. Unlock a signal and it will appear here.</p>`;
  }

  /* ------------------------------ banners ------------------------------ */

  function ensureBanner(key) {
    if (state.bannerMounted[key]) return;
    const host = $(`#adBanner-${key}`);
    if (!host) return;
    state.bannerMounted[key] = true;
    window.AdManager?.mountBanner(host);
  }

  /* ------------------------------ timers ------------------------------ */

  function startTimers() {
    setInterval(() => {
      if (!document.hidden) loadQuotes(state.activeTab);
    }, 15000);

    setInterval(() => {
      if (document.hidden || !isAnalysisView(state.view) || isLocked(state.activeTab)) return;
      const key = state.activeTab;
      if (state.tabs[key].loading) return;
      /* background refresh must not re-lock a signal the user just unlocked */
      loadSignal(key, false, { keepUnlock: true });
    }, 75000);
  }

  /* ------------------------------ states & helpers ------------------------------ */

  function skeletonCard() {
    return `
      <div class="card skeleton" style="padding:16px">
        <div class="sk-line" style="width:45%"></div>
        <div class="sk-line" style="height:64px"></div>
        <div class="sk-line" style="width:80%"></div>
        <div class="sk-line" style="width:65%"></div>
        <div class="sk-line" style="width:35%"></div>
      </div>`;
  }

  function errorCard(message, key) {
    return `
      <div class="empty">
        <div class="e-icon">⚠️</div>
        <h3>Could not load the signal</h3>
        <p>${escapeHtml(message || "Unknown error")}</p>
        <button class="ghost-btn" data-retry="${key || state.activeTab}" style="margin-top:12px">Retry</button>
      </div>`;
  }

  function renderFatal(title, message) {
    const wrap = $(`#signalWrap-${state.activeTab}`) || $("#signalWrap-binary");
    if (!wrap) return;
    wrap.innerHTML = `
      <div class="empty">
        <div class="e-icon">🔌</div>
        <h3>${escapeHtml(title)}</h3>
        <p>${escapeHtml(message || "")}</p>
        <button class="ghost-btn" onclick="location.reload()" style="margin-top:12px">Reload</button>
      </div>`;
  }

  function showBlocked(message) {
    const modal = $("#blockedModal");
    const text = $("#blockedText");
    const link = $("#blockedLink");
    if (text) text.textContent = message || "Open this app from the Genz Mind bot.";

    const bot = state.cfg?.botUsername;
    if (link && bot) {
      link.href = `https://t.me/${bot.replace(/^@/, "")}`;
      link.textContent = `Open @${bot.replace(/^@/, "")}`;
      link.classList.remove("hidden");
    }
    modal?.classList.remove("hidden");
  }

  function maybeShowDisclaimer() {
    const accepted = Number(localStorage.getItem(LS.disclaimer) || 0);
    const version = Number(state.cfg?.app?.disclaimerVersion || 1);
    if (accepted < version) $("#disclaimerModal")?.classList.remove("hidden");
  }

  let toastTimer = null;
  function toast(message, ms = 2600) {
    const el = $("#toast");
    if (!el) return;
    el.textContent = message;
    el.classList.remove("hidden");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.add("hidden"), ms);
  }

  function fmt(value, digits = 2) {
    const n = Number(value);
    if (!Number.isFinite(n)) return "—";
    return n.toFixed(digits);
  }

  function timeAgo(ts) {
    const s = Math.max(0, Math.round((Date.now() - Number(ts || 0)) / 1000));
    if (s < 60) return `${s}s ago`;
    const m = Math.round(s / 60);
    if (m < 60) return `${m}m ago`;
    const h = Math.round(m / 60);
    if (h < 24) return `${h}h ago`;
    return `${Math.round(h / 24)}d ago`;
  }

  function escapeHtml(value) {
    return String(value ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function escapeAttr(value) {
    return escapeHtml(value).replace(/`/g, "&#96;");
  }

  /* expose for debugging in the Telegram console */
  window.GenzMind = { state, loadSignal, loadQuotes };
})();
