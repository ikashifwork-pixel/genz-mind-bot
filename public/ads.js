/* ==================================================================
   Ad manager — Monetag (SDK / interstitial / rewarded / in-page push)
   with a graceful house-ad fallback.

   Design rules:
   • Ads are only requested after an explicit user tap (policy safe).
   • Every step has a timeout so a blocked SDK can never freeze the UI.
   • If no zone is configured the app still works (house ad or instant).
   ================================================================== */

(function () {
  const state = {
    cfg: {
      enabled: true,
      sdkUrl: "https://libtl.com/sdk.js",
      zones: {},
      adsPerUnlock: 2,
      cooldownSeconds: 45,
      sessionCap: 16,
      unlockMinutes: 10,
      houseAd: { enabled: false },
    },
    zonePromises: {},
    session: 0,
    lastAdAt: 0,
    busy: false,
  };

  const $ = (id) => document.getElementById(id);
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  function configure(serverCfg) {
    const override = window.GENZ_ADS || {};
    state.cfg = {
      ...state.cfg,
      ...(serverCfg || {}),
      ...override,
      zones: { ...((serverCfg || {}).zones || {}), ...(override.zones || {}) },
      houseAd: { ...(state.cfg.houseAd || {}), ...((serverCfg || {}).houseAd || {}), ...(override.houseAd || {}) },
    };
  }

  function zoneFor(type) {
    return (state.cfg.zones || {})[type] || "";
  }

  function hasZones() {
    return Object.values(state.cfg.zones || {}).some(Boolean);
  }

  /* Monetag zones are per format. Use the best configured one first, then
     fall back through the other formats before giving up. */
  function primaryType() {
    const zones = state.cfg.zones || {};
    for (const type of ["rewarded", "interstitial", "inApp"]) {
      if (zones[type]) return type;
    }
    return null;
  }

  /* ---------------------------- SDK loader ---------------------------- */

  function loadZone(zone) {
    if (state.zonePromises[zone]) return state.zonePromises[zone];

    state.zonePromises[zone] = new Promise((resolve) => {
      const fnName = `show_${zone}`;
      if (typeof window[fnName] === "function") return resolve(window[fnName]);

      let settled = false;
      const done = (fn) => {
        if (settled) return;
        settled = true;
        resolve(typeof fn === "function" ? fn : null);
      };

      const script = document.createElement("script");
      script.src = state.cfg.sdkUrl || "https://libtl.com/sdk.js";
      script.async = true;
      script.dataset.zone = zone;
      script.dataset.sdk = fnName;
      script.onload = () => setTimeout(() => done(window[fnName]), 250);
      script.onerror = () => done(null);
      document.head.appendChild(script);

      setTimeout(() => done(window[fnName]), 9000);
    });

    return state.zonePromises[zone];
  }

  /* ---------------------------- one ad ---------------------------- */

  async function showNetworkAd(type) {
    const zone = zoneFor(type);
    if (!state.cfg.enabled || !zone) return { ok: false, reason: "no-zone" };

    const fn = await loadZone(zone);
    if (!fn) return { ok: false, reason: "sdk-failed" };

    return new Promise((resolve) => {
      let settled = false;
      const done = (result) => {
        if (settled) return;
        settled = true;
        resolve(result);
      };

      const timer = setTimeout(() => done({ ok: true, timedOut: true }), 25_000);

      try {
        /* Monetag formats: rewarded interstitial = fn(), rewarded popup =
           fn("pop"), in-app = fn({ type: "inApp", ... }). The rewarded
           formats resolve when the ad finished, so we await the promise. */
        let maybe;
        if (type === "rewarded-pop") {
          maybe = fn("pop");
        } else if (type === "inApp") {
          maybe = fn({
            type: "inApp",
            inAppSettings: { frequency: 1, capping: 0, interval: 0, timeout: 0, everyPage: false },
          });
          clearTimeout(timer);
          return done({ ok: true, inApp: true });
        } else {
          maybe = fn();
        }

        if (maybe && typeof maybe.then === "function") {
          maybe
            .then(() => {
              clearTimeout(timer);
              done({ ok: true });
            })
            .catch(() => {
              clearTimeout(timer);
              done({ ok: false, reason: "ad-error" });
            });
        } else {
          clearTimeout(timer);
          done({ ok: false, reason: "no-promise" });
        }
      } catch (err) {
        clearTimeout(timer);
        done({ ok: false, reason: "ad-error" });
      }
    });
  }

  /* ---------------------------- house ad ---------------------------- */

  async function showHouseAd(seconds = 6) {
    const house = state.cfg.houseAd || {};
    if (!house.enabled) return { ok: true, house: false, skipped: true };

    const modal = $("adModal");
    const body = $("adModalBody");
    if (!modal || !body) return { ok: true, house: false, skipped: true };

    body.innerHTML = `
      <div style="width:100%">
        <div style="font-size:26px;margin-bottom:8px">${house.icon || "📣"}</div>
        <div style="font-size:14px;font-weight:800;margin-bottom:4px">${escapeHtml(house.title || "Sponsored")}</div>
        <div style="font-size:12px;color:#8696ab;margin-bottom:14px">${escapeHtml(house.text || "")}</div>
        <div class="ad-count" id="houseCount">${seconds}</div>
        <div class="ad-progress"><i id="houseBar"></i></div>
        <div style="margin-top:14px">
          <a class="primary-btn" ${house.url ? `href="${house.url}" target="_blank" rel="noopener"` : ""} id="houseCta">
            ${house.cta || "Continue"}
          </a>
        </div>
      </div>`;

    modal.classList.remove("hidden");

    const countEl = $("houseCount");
    const bar = $("houseBar");
    const total = seconds;
    let left = seconds;

    await new Promise((resolve) => {
      const iv = setInterval(() => {
        left -= 1;
        if (countEl) countEl.textContent = String(Math.max(0, left));
        if (bar) bar.style.width = `${((total - left) / total) * 100}%`;
        if (left <= 0) {
          clearInterval(iv);
          resolve();
        }
      }, 1000);
    });

    modal.classList.add("hidden");
    return { ok: true, house: true };
  }

  /* ---------------------------- unlock flow ---------------------------- */

  async function runUnlock({ onProgress } = {}) {
    if (state.busy) return { ok: false, reason: "busy" };

    const cfg = state.cfg;
    const total = Math.max(1, Number(cfg.adsPerUnlock) || 1);
    const cooldownLeft = Math.max(0, cfg.cooldownSeconds * 1000 - (Date.now() - state.lastAdAt));

    /* Just watched an ad: do not punish the user again. */
    if (state.lastAdAt && cooldownLeft > 0) {
      return { ok: true, cooldown: true, total: 0, shown: 0 };
    }

    state.busy = true;
    try {
      if (!hasZones()) {
        onProgress?.({ step: 1, total: 1, phase: "loading" });
        await showHouseAd();
        onProgress?.({ step: 1, total: 1, phase: "done" });
        state.lastAdAt = Date.now();
        return { ok: true, house: 1, shown: 0, total: 1 };
      }

      let shown = 0;
      let house = 0;
      let failed = 0;

      const primary = primaryType() || "rewarded";
      const chain = [
        primary,
        ...["rewarded", "interstitial", "rewarded-pop", "inApp"].filter(
          (t) => t !== primary && zoneFor(t)
        ),
      ];

      for (let i = 0; i < total; i += 1) {
        onProgress?.({ step: i, total, phase: "loading" });

        let result = { ok: false };
        for (const type of chain) {
          result = await showNetworkAd(type);
          if (result.ok) break;
        }

        if (result.ok) {
          shown += 1;
          state.session += 1;
        } else {
          const fallback = await showHouseAd(4);
          if (fallback.house) house += 1;
          else failed += 1;
        }

        onProgress?.({ step: i + 1, total, phase: "done" });
        if (i < total - 1) await sleep(350);
      }

      state.lastAdAt = Date.now();
      return { ok: true, shown, house, failed, total };
    } finally {
      state.busy = false;
    }
  }

  /* ---------------------------- banner ---------------------------- */

  function mountBanner(el) {
    if (!el) return;
    el.innerHTML = "";

    const zone = zoneFor("banner");
    if (state.cfg.enabled && zone) {
      const wrap = document.createElement("div");
      wrap.style.minHeight = "60px";
      el.appendChild(wrap);
      const script = document.createElement("script");
      script.src = state.cfg.sdkUrl || "https://libtl.com/sdk.js";
      script.async = true;
      script.dataset.zone = zone;
      script.dataset.sdk = `show_${zone}`;
      wrap.appendChild(script);
      return;
    }

    const house = state.cfg.houseAd || {};
    if (!house.enabled) return;

    const a = document.createElement(house.url ? "a" : "div");
    if (house.url) {
      a.href = house.url;
      a.target = "_blank";
      a.rel = "noopener";
    }
    a.className = "house-ad";
    a.innerHTML = `
      <div class="ha-icon">${house.icon || "📣"}</div>
      <div class="ha-body">
        <div class="ad-tag-mini">Sponsored</div>
        <div class="ha-title">${escapeHtml(house.title || "")}</div>
        <div class="ha-text">${escapeHtml(house.text || "")}</div>
      </div>
      <div class="ha-cta">${escapeHtml(house.cta || "Open")} →</div>`;
    el.appendChild(a);
  }

  /* ---------------------------- extra ad ---------------------------- */

  async function showExtra() {
    if (!state.cfg.enabled || !state.cfg.extraAdOnRefresh) return { ok: false, reason: "disabled" };
    if (!hasZones()) return { ok: false, reason: "no-zone" };
    if (state.session >= state.cfg.sessionCap) return { ok: false, reason: "cap" };
    if (Date.now() - state.lastAdAt < state.cfg.cooldownSeconds * 1000) return { ok: false, reason: "cooldown" };

    const result = await showNetworkAd(primaryType() || "inApp");
    if (result.ok) {
      state.session += 1;
      state.lastAdAt = Date.now();
    }
    return result;
  }

  function escapeHtml(value) {
    return String(value || "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  /* ---------------------------- single rewarded ad ---------------------------- */

  async function runAd({ type = "rewarded", seconds = 5 } = {}) {
    if (state.busy) return { ok: false, reason: "busy" };
    state.busy = true;
    try {
      if (!hasZones()) {
        await showHouseAd(seconds);
        return { ok: true, house: true, shown: 0 };
      }

      let result = await showNetworkAd(primaryType() || type);
      if (!result.ok) {
        for (const fallbackType of ["rewarded", "interstitial", "rewarded-pop", "inApp"]) {
          if (!zoneFor(fallbackType)) continue;
          result = await showNetworkAd(fallbackType);
          if (result.ok) break;
        }
      }
      if (result.ok) return { ok: true, shown: 1 };

      const fallback = await showHouseAd(seconds);
      if (fallback.house) return { ok: true, house: true, shown: 0 };
      return { ok: false, reason: "ad-failed" };
    } finally {
      state.busy = false;
    }
  }

  window.AdManager = {
    configure,
    runUnlock,
    runAd,
    mountBanner,
    showExtra,
    hasZones,
    getState: () => state,
    getConfig: () => state.cfg,
  };
})();
