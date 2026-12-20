"use strict";

function renderHeader() {
  var p = profile();
  var e = econ();
  var mapEl = $("h-map");
  if (mapEl) {
    var mn = String((STATE && STATE.mapName) || "");
    if (mn) { mapEl.style.display = ""; setText(mapEl, mn); }
    else mapEl.style.display = "none";
  }
  setText("h-name", p.lastName || p.name || p.profileId || i18n("player"));
  var lvl = Number(e.level || 1);
  setText("h-level", lvl);
  var xp = Number(e.xp || 0);
  var nextXp = Number(e.nextLevelXp || 0);
  if (!(nextXp > 0)) nextXp = 1000;
  var pct = xp <= nextXp ? (xp / nextXp) * 100 : ((xp % nextXp) / nextXp) * 100;
  pct = Math.max(0, Math.min(100, pct));
  var xpb = $("h-xp");
  if (xpb) xpb.style.width = pct + "%";
  setText("h-xp-text", fmtNum(xp) + " / " + fmtNum(nextXp) + " XP");
  setText("h-ap", fmtNum(e.credits || 0));
  setText("h-sph", tree("human").sp || 0);
  setText("h-spz", tree("zombie").sp || 0);
  setBadgeText("tb-human", tree("human").sp || 0);
  setBadgeText("tb-zombie", tree("zombie").sp || 0);
  setBadgeText("tb-feats", unlockedCount() + "/" + feats().length);
  var acc = p.account || {};
  var uname = p.username || acc.username || "";
  var locked = !!(p.accountLocked || uname);
  var hb = $("h-account");
  if (hb) {
    setText(hb, locked ? i18n("lockedPrefix") + uname : i18n("guest"));
    hb.setAttribute("aria-label", locked ? i18n("accountAriaLocked", { user: uname }) : i18n("accountAriaGuest"));
    hb.className = "pill account " + (locked ? "locked" : "guest");
  }
  var as = $("acct-status");
  if (as) {
    as.className = "acct-banner " + (locked ? "locked" : "guest");
    setText(as, locked ? i18n("acctBannerLocked", { user: uname }) : i18n("acctBannerGuest"));
  }
}

/* ---------- Account ---------- */
function wireAccount() {
  on($("form-register"), "submit", function (e) {
    if (e && e.preventDefault) e.preventDefault();
    var u = $("reg-user"), p = $("reg-pass");
    doAction("register", "", "", { username: u ? u.value : "", password: p ? p.value : "" });
    if (p) p.value = "";
    return false;
  });
  on($("form-login"), "submit", function (e) {
    if (e && e.preventDefault) e.preventDefault();
    var u = $("log-user"), p = $("log-pass");
    doAction("login", "", "", { username: u ? u.value : "", password: p ? p.value : "" });
    if (p) p.value = "";
    return false;
  });
  var toggles = document.getElementsByClassName ? document.getElementsByClassName("pw-toggle") : [];
  for (var m = 0; m < toggles.length; m++) {
    (function (b) {
      on(b, "click", function () {
        var tid = b.getAttribute("data-target");
        var inp = tid ? $(tid) : null;
        if (!inp) {
          var form = b.parentNode;
          while (form && String(form.tagName || "").toUpperCase() !== "FORM") form = form.parentNode;
          if (form) {
            var all = form.getElementsByTagName("input");
            for (var j = 0; j < all.length; j++) if (all[j].type === "password") { inp = all[j]; break; }
          }
        }
        if (inp) {
          var showing = inp.type === "password";
          inp.type = showing ? "text" : "password";
          b.setAttribute("aria-pressed", showing ? "true" : "false");
          setText(b, showing ? i18n("hide") : i18n("show"));
        }
      });
    })(toggles[m]);
  }
}
