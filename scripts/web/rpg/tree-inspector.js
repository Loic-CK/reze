"use strict";

/* ---------- Tree inspector ---------- */
function reqRow(grid, label, value, ok) {
  var d = el("div", "req-item" + (ok === false ? " fail" : ok === true ? " ok" : ""), grid);
  el("span", "req-k", d, label);
  el("span", "req-v", d, String(value));
}
function renderBonuses(box, key) {
  var t = tree(key);
  var b = t.bonuses || {};
  var stats = b.stats || {};
  var perks = b.perks || [];
  var card = el("div", "card bonuses-card", box);
  el("h4", null, card, "Active Tree Bonuses & Keystones");
  var grid = el("div", "bonus-grid", card);
  var any = false;
  for (var k in stats) {
    if (!has(stats, k)) continue;
    any = true;
    el("span", "bonus-chip " + (isTradeoff(k, stats[k]) ? "neg" : "pos"), grid, statLabel(k) + " " + fmtVal(k, stats[k]));
  }
  for (var p = 0; p < perks.length; p++) {
    any = true;
    if (perks[p]) el("span", "bonus-chip pos", grid, "Ability: " + perkLabel(perks[p]));
  }
  var nodes = t.nodes || [];
  for (var i = 0; i < nodes.length; i++) {
    var n = nodes[i];
    if (n.kind === "keystone" && n.allocated) {
      any = true;
      el("div", "ks-item", card, "[Keystone] " + n.name + (n.perk ? " — " + perkFull(n.perk) : ""));
    }
  }
  if (!any) el("div", "insp-row", card, "No bonuses allocated yet.");
}
function renderInspector(key) {
  var box = $("insp-" + key);
  if (!box) return;
  // The re-render below discards the old respec button: kill its arm timer
  // so a stale timeout cannot flip the freshly rendered button back to
  // "btn-danger" while it is armed.
  if (UI[key].armT) { clearTimeout(UI[key].armT); UI[key].armT = null; }
  UI[key].armed = false;
  clear(box);
  var n = nodeById(key, UI[key].sel);
  if (!n) {
    var ph = el("div", "card insp-card", box);
    el("h3", null, ph, key === "human" ? "Human Tree" : "Zombie Tree");
    el("div", "insp-desc", ph, "Click a node on the tree to inspect it. Double-click or Shift-click to allocate / refund.");
    renderBonuses(box, key);
    return;
  }
  var lvl = Number(econ().level || 1);
  var st = nodeState(n);
  var card = el("div", "card insp-card", box);
  var head = el("div", "insp-head", card);
  var ic = svgEl("svg", { width: 46, height: 46, viewBox: "-24 -24 48 48", "class": "insp-icon" }, head);
  var ikind = n.kind || "core";
  var irOut = ikind === "hub" || ikind === "keystone" ? 20 : ikind === "notable" ? 13 : 9;
  if (st === "allocated" || ikind === "keystone") {
    var ihc = st === "allocated" ? (key === "zombie" ? "#e04a3f" : "#f0b443") : (key === "zombie" ? "#9be64c" : "#d99b3c");
    svgEl("circle", { r: irOut + 3, "class": "halo", fill: ihc, "fill-opacity": "0.14", "pointer-events": "none" }, ic);
  }
  // Forged dark-stone / bronze medallion housing.
  svgEl("circle", { r: irOut + 2.5, "class": "socket-well", fill: "#0a0705", stroke: "#241a0e", "stroke-width": 1.2 }, ic);
  svgEl("circle", { r: irOut + 4, "class": "outer-ring", fill: "none", stroke: "#6b5230", "stroke-width": 1.2 }, ic);
  var shp;
  if (ikind === "hub") shp = svgEl("polygon", { points: polyPoints(0, 0, irOut, 8, Math.PI / 8), "class": "shape" }, ic);
  else if (ikind === "keystone") shp = svgEl("polygon", { points: starPoints(0, 0, irOut + 2, irOut - 5, 8), "class": "shape" }, ic);
  else if (ikind === "notable") shp = svgEl("polygon", { points: polyPoints(0, 0, irOut + 1, 8, Math.PI / 8), "class": "shape" }, ic);
  else shp = svgEl("circle", { r: irOut + 1, "class": "shape" }, ic);
  var isZ = key === "zombie";
  shp.setAttribute("fill", st === "allocated" ? (isZ ? "#d63830" : "#f0b443") : st === "allocatable" ? (isZ ? "#12170d" : "#14100b") : st === "featlocked" ? "#1c1016" : (isZ ? "#1a0d0e" : "#1a1410"));
  shp.setAttribute("stroke", st === "allocated" ? (isZ ? "#ff7266" : "#ffe9ad") : st === "allocatable" ? (isZ ? "#9be64c" : "#d99b3c") : st === "featlocked" ? "#e04a3f" : (isZ ? "#6e2b28" : "#8a6a2f"));
  shp.setAttribute("stroke-width", "2");
  svgEl("circle", { r: Math.max(4, irOut - 5), "class": "bezel-inner", fill: isZ ? (st === "allocated" ? "#2b1110" : "#180b0c") : (st === "allocated" ? "#2e2010" : "#14100b"), stroke: isZ ? "#8c2f28" : "#8a6a2f", "stroke-width": 1 }, ic);
  var inspEmblem = svgEl("g", { "class": "emblem-grp", transform: "scale(" + (irOut / 16).toFixed(2) + ")" }, ic);
  drawEmblem(inspEmblem, emblemKeyFor(n, key), isZ, st === "locked" || st === "featlocked");
  var tit = el("div", "insp-title", head);
  tit.appendChild(document.createTextNode(n.name));
  el("span", "badge " + (n.kind || "core"), head, n.kind || "core");
  el("span", "sector-pill", head, " " + (n.sector || "center"));
  el("span", "state-pill " + st, head, " " + st);
  var rg = el("div", "req-grid", card);
  reqRow(rg, "SP cost", (n.cost || 0) + " SP", true);
  var rl = Number(n.reqLevel || 1);
  reqRow(rg, "Level", "Lv " + lvl + " / needs " + rl, lvl >= rl);
  var all = bfsAllMinPaths(key, n.id);
  var path = all.paths.length > 0 ? all.paths[0] : null;
  reqRow(rg, "Path", path ? (path.length - 1) + " hop(s) from allocated" : "not connected", !!path);
  if (n.reqFeat) {
    var f = featById(n.reqFeat);
    var fp = featProgress(n.reqFeat);
    var tgt = Math.max(1, Number(fp.target || (f && f.target) || 1));
    var cur = Number(fp.current || 0);
    el("div", "insp-row", card, "Requires feat: " + (f ? f.name : n.reqFeat) + (fp.unlocked ? " (unlocked)" : ""));
    var bar = el("div", "bar", card);
    var fill = el("div", null, bar);
    fill.style.width = Math.max(0, Math.min(100, (cur / tgt) * 100)) + "%";
    el("div", "fprog", card, "progress " + cur + " / " + tgt);
  }
  var sl = el("div", "stat-list", card);
  var stats = n.stats || {};
  for (var k in stats) {
    if (!has(stats, k)) continue;
    el("div", "statline " + (isTradeoff(k, stats[k]) ? "neg" : "pos"), sl, statLabel(k) + ": " + fmtVal(k, stats[k]));
  }
  if (n.perk) el("div", "perk-tag", card, perkFull(n.perk));
  if (!n.allocated && !canAlloc(n)) {
    if (all.paths.length > 0 && all.paths[0].length > 1) {
      var pc = el("div", "path-callout", card);
      if (all.paths.length > 1) {
        el("div", null, pc, "Min paths (" + all.paths.length + " routes, " + (all.paths[0].length - 1) + " hops, from " + all.minSp + " SP):");
        var showN = Math.min(3, all.paths.length);
        for (var pi = 0; pi < showN; pi++) {
          el("div", null, pc, pathNames(key, all.paths[pi]).join(" -> "));
        }
        if (all.paths.length > 3) el("div", null, pc, "(+" + (all.paths.length - 3) + " more routes)");
      } else {
        el("div", null, pc, "Stepping stones: " + pathNames(key, path).join(" -> "));
        el("div", null, pc, "Total SP needed: " + pathSp(key, path));
      }
    } else if (!path) {
      el("div", "path-callout", card, "Not connected to your allocated nodes.");
    }
  }
  if (n.desc) el("div", "insp-desc", card, n.desc);
  var rs = respecInfo();
  var ca = allocObj(n, "canAllocate");
  var cr = allocObj(n, "canRefund");
  var act = el("div", "insp-actions", card);
  var bA = el("button", "btn-primary", act, "Allocate (" + (n.cost || 0) + " SP)");
  bA.disabled = !!n.allocated || !ca.ok;
  on(bA, "click", function () { inspAction(key, "allocate", n.id); });
  var bR = el("button", "btn-secondary", act, rs.effNode > 0 ? "Refund (" + rs.effNode + " AP)" : "Refund (Free)");
  bR.disabled = !n.allocated || !cr.ok || n.kind === "hub";
  on(bR, "click", function () { inspAction(key, "refund", n.id); });
  var bS = el("button", "btn-danger", act, rs.effFull > 0 ? "Respec (" + rs.effFull + " AP)" : "Respec (Free)");
  // The arm state lives on UI[key] (not a closure) so renderInspector can
  // clear a stale timer on every re-render.
  on(bS, "click", function () {
    var ui = UI[key];
    if (ui.busy) return;
    if (!ui.armed) {
      ui.armed = true;
      bS.className = "btn-confirm";
      setText(bS, "Confirm respec?");
      ui.armT = setTimeout(function () {
        ui.armT = null;
        ui.armed = false;
        bS.className = "btn-danger";
        setText(bS, rs.effFull > 0 ? "Respec (" + rs.effFull + " AP)" : "Respec (Free)");
      }, 2600);
    } else {
      if (ui.armT) { clearTimeout(ui.armT); ui.armT = null; }
      ui.armed = false;
      bS.className = "btn-danger";
      inspAction(key, "respec", "");
    }
  });
  var ar = el("div", "action-reason", card);
  if (n.allocated) {
    setText(ar, cr.ok ? "Refund returns " + (n.cost || 0) + " SP" + (rs.effNode > 0 ? " for " + rs.effNode + " AP" : " (free)")
      : (cr.reason || "Cannot refund this node"));
  } else if (!ca.ok) {
    setText(ar, ca.reason || "Requirements not met");
  } else {
    setText(ar, "Ready to allocate.");
  }
  renderBonuses(box, key);
}

/* ---------- Sector pills ---------- */
function renderSectors(key) {
  var host = $("sectors-" + key);
  if (!host) return;
  clear(host);
  var labels = SECTOR_LABELS[key] || [];
  var nodes = tree(key).nodes || [];
  for (var i = 0; i < labels.length; i++) {
    var sec = labels[i].toLowerCase(), cnt = 0, acnt = 0;
    for (var j = 0; j < nodes.length; j++) {
      if (String(nodes[j].sector || "").toLowerCase() === sec) {
        cnt++;
        if (nodes[j].allocated) acnt++;
      }
    }
    (function (lbl, a, c) {
      var b = el("button", "sector-jump", host, lbl + " · " + a + "/" + c);
      on(b, "click", function () { focusSector(key, lbl); });
    })(labels[i], acnt, cnt);
  }
}
