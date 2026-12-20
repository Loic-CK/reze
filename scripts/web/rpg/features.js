"use strict";

function renderFeats() {
  DIRTY_PANEL.feats = false;
  var p = profile();
  var c = p.career || {};
  var tiles = $("career-tiles");
  if (tiles) {
    clear(tiles);
    for (var i = 0; i < CAREER_TILES.length; i++) {
      var k = CAREER_TILES[i][1], label = i18n("c_" + k.replace(/^__/, "")) || CAREER_TILES[i][0], v;
      if (k === "__playtime") v = fmtDuration(p.playtimeSec || 0);
      else if (k === "__mapescapes") {
        v = 0;
        var me = c.mapEscapes || {};
        for (var mk in me) if (has(me, mk)) v += Number(me[mk] || 0);
      } else v = Number(c[k] || 0);
      var tile = el("div", "tile", tiles);
      el("div", "k", tile, label);
      el("div", "v", tile, k === "__playtime" ? v : fmtNum(v));
    }
  }
  var byPreset = c.bossKillsByPreset || {};
  var pk = [];
  for (var q in byPreset) if (has(byPreset, q)) pk.push(q + ": " + byPreset[q]);
  var pt = $("preset-tile");
  if (pt) {
    if (pk.length) { pt.style.display = "block"; setText("preset-list", pk.join("   ")); }
    else pt.style.display = "none";
  }
  var tabFeats = $("tab-feats");
  var ff = $("feat-filters");
  if (!ff && tabFeats) {
    ff = ensure("feat-filters", "div", "feat-filters", null);
    var fl = $("feat-list");
    if (fl) tabFeats.insertBefore(ff, fl);
    else tabFeats.appendChild(ff);
  }
  if (ff) {
    clear(ff);
    var opts = ["all", "unlocked", "locked"];
    for (var f2 = 0; f2 < opts.length; f2++) {
      (function (nm) {
        var fKey = nm === "unlocked" ? "filterUnlocked" : (nm === "locked" ? "filterLocked" : "filterAll");
        var b = el("button", "chip" + (nm === FEAT_FILTER ? " active" : ""), ff, i18n(fKey));
        b.setAttribute("data-ff", nm);
        on(b, "click", function () { FEAT_FILTER = nm; renderFeats(); });
      })(opts[f2]);
    }
  }
  var list = $("feat-list");
  if (!list) return;
  clear(list);
  var fs = feats();
  var unlockedIds = p.featsUnlocked || [];
  for (var j = 0; j < fs.length; j++) {
    var f = fs[j];
    var prog = f.progress || featProgress(f.id);
    var unlocked = !!prog.unlocked || unlockedIds.indexOf(f.id) >= 0;
    if (FEAT_FILTER === "unlocked" && !unlocked) continue;
    if (FEAT_FILTER === "locked" && unlocked) continue;
    var tgt = Math.max(1, Number(prog.target || f.target || 1));
    var cur = Number(prog.current || 0);
    var card = el("div", "feat" + (unlocked ? " unlocked" : ""), list);
    var head = el("div", null, card);
    el("span", "fname", head, f.name);
    if (unlocked) el("span", "unl", head, i18n("unlockedBadge"));
    el("div", "fdesc", card, f.desc || "");
    el("div", "fprog", card, "progress " + cur + " / " + tgt + "  |  +" + (f.bonusSp || 0) + " SP (" + (f.tree || "both") + ")");
    var bar = el("div", "bar gold", card);
    var fill = el("div", null, bar);
    fill.style.width = Math.max(0, Math.min(100, (cur / tgt) * 100)) + "%";
  }
  if (!fs.length) el("div", "insp-desc", list, i18n("noFeats"));
}

/* ---------- Leaderboard ---------- */
function lbEntries(metric) {
  var lb = (STATE && STATE.leaderboard) || {};
  if (Object.prototype.toString.call(lb) === "[object Array]") return lb;
  return lb[metric] || lb[String(metric).toLowerCase()] || (metric === "bossKills" ? lb.bosses : null) || [];
}
function lbValue(metric, e) {
  if (metric === "level") return Number(e.level || 1);
  if (metric === "escapes") return Number(e.escapes || 0);
  if (metric === "infects") return Number(e.infects || 0);
  if (metric === "bossKills") return Number(e.bossKills != null ? e.bossKills : (e.bosses || 0));
  if (metric === "damage") return Number(e.damage != null ? e.damage : (e.totalDamage || 0));
  return Number(e[metric] || 0);
}
function renderLeaderboard() {
  DIRTY_PANEL.lb = false;
  var toggle = $("lb-toggle");
  if (toggle) {
    clear(toggle);
    for (var i = 0; i < LB_METRICS.length; i++) {
      (function (k, label) {
        var b = el("button", k === LB_METRIC ? "active" : "", toggle, i18n("m_" + k) || label);
        on(b, "click", function () { LB_METRIC = k; renderLeaderboard(); });
      })(LB_METRICS[i][0], LB_METRICS[i][1]);
    }
  }
  var host = $("lb-table");
  if (!host) return;
  clear(host);
  var entries = lbEntries(LB_METRIC);
  var selfId = profile().profileId;
  var selfName = profile().lastName;
  if (!entries.length) {
    entries = [{
      name: selfName || i18n("you"), profileId: selfId, level: econ().level || 1,
      escapes: (profile().career || {}).escapes || 0,
      infects: (profile().career || {}).infects || 0,
      bossKills: (profile().career || {}).bossKills || 0,
      totalDamage: (profile().career || {}).totalDamage || 0
    }];
  }
  entries.sort(function (a, b) {
    return lbValue(LB_METRIC, b) - lbValue(LB_METRIC, a) ||
      (Number(b.xp || 0) - Number(a.xp || 0)) ||
      String(a.name || "").localeCompare(String(b.name || ""));
  });
  var table = el("table", "lb", host);
  // Real <thead>/<tbody> structure: the stylesheet targets
  // table.lb tbody tr:hover td, which never matched while rows were
  // appended directly to <table>.
  var thead = el("thead", null, table);
  var hr = el("tr", null, thead);
  el("th", null, hr, "#");
  el("th", null, hr, i18n("colPlayer"));
  el("th", null, hr, i18n("colLevel"));
  var ml = i18n("colValue");
  for (var m = 0; m < LB_METRICS.length; m++) if (LB_METRICS[m][0] === LB_METRIC) ml = i18n("m_" + LB_METRIC) || LB_METRICS[m][1];
  el("th", null, hr, ml);
  var tbody = el("tbody", null, table);
  var max = Math.min(entries.length, 25);
  for (var j = 0; j < max; j++) {
    var e = entries[j];
    var isSelf = (selfId && e.profileId === selfId) || (!selfId && e.name === selfName);
    var tr = el("tr", isSelf ? "is-self" : "", tbody);
    var rankTd = el("td", "rank", tr);
    el("span", "rank-badge" + (j === 0 ? " r1" : j === 1 ? " r2" : j === 2 ? " r3" : ""), rankTd, String(j + 1));
    var nameTd = el("td", null, tr);
    nameTd.appendChild(document.createTextNode(String(e.name || e.profileId || "?")));
    if (isSelf) el("span", "you-tag", nameTd, i18n("youTag"));
    el("td", null, tr, String(Number(e.level || 1)));
    el("td", null, tr, fmtNum(lbValue(LB_METRIC, e)));
  }
}

/* ---------- Tabs ---------- */
