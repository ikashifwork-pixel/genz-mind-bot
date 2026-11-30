/* ==================================================================
   Client-side ad overrides (merged on top of the server config).

   Monetag zone: 12369741  (rewarded interstitial + rewarded popup)

   Keeping it here means you can change zones without restarting the
   server. Anything set in genz.config.json is overridden by this file.
   ================================================================== */

window.GENZ_ADS = {
  zones: {
    rewarded: "12369741",
    interstitial: "",
    inApp: "",
    banner: "",
  },
};
