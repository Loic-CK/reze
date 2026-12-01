"use strict";

/* ---------- Tree interaction ---------- */
function applyHoverFx(key) {
  var refs = EDGEREFS[key] || [];
  var pathSet = {}, pathNodes = {};
  if (UI[key].hover) {
    // ALL minimum-hop routes: every edge/node on any of them is highlighted.
    var all = bfsAllMinPaths(key, UI[key].hover);
    for (var ek in all.edgeSet) if (has(all.edgeSet, ek)) pathSet[ek] = 1;
    for (var nid in all.nodeSet) if (has(all.nodeSet, nid)) pathNodes[nid] = 1;
  }
  var searchActive = !!(UI[key].search || UI[key].filter !== "all");
  for (var j = 0; j < refs.length; j++) {
    var r = refs[j];
    var ek = r.a < r.b ? r.a + "|" + r.b : r.b + "|" + r.a;
    var na = NODEREFS[key][r.a] ? NODEREFS[key][r.a].node : null;
    var nb = NODEREFS[key][r.b] ? NODEREFS[key][r.b].node : null;
    var cls = "edge";
    var glowShow = "none";
    if (na && nb && na.allocated && nb.allocated) { cls = "edge on"; glowShow = "inline"; }
    else if (pathSet[ek]) { cls = "edge path"; }
    else if (na && nb && ((na.allocated && canAlloc(nb)) || (nb.allocated && canAlloc(na)))) cls = "edge next";
    var dim = searchActive && !(na && nb && emphasized(key, na) && emphasized(key, nb));
    if (dim) cls += " dim";
    // Diff-cached: only touch the DOM when the computed value actually
    // changed (CEF1 setAttribute on every mouseover is a major lag source).
    if (cls !== r.lastCls) { r.line.setAttribute("class", cls); r.lastCls = cls; }
    if (r.groove) {
      var grooveCls = dim ? "edge-groove dim" : "edge-groove";
      if (grooveCls !== r.lastGrooveCls) { r.groove.setAttribute("class", grooveCls); r.lastGrooveCls = grooveCls; }
    }
    if (r.glow && glowShow !== r.lastGlow) {
      r.glow.setAttribute("display", glowShow);
      r.lastGlow = glowShow;
    }
  }
  var nrefs = NODEREFS[key] || {};
  for (var id in nrefs) {
    if (!has(nrefs, id)) continue;
    var rr = nrefs[id];
    var em = !searchActive || emphasized(key, rr.node);
    var nodeDim = !em;
    if (nodeDim !== rr.lastDim) {
      rr.lastDim = nodeDim;
      if (nodeDim) rr.g.setAttribute("opacity", "0.22");
      else rr.g.removeAttribute("opacity");
    }
    var nodeCls = "node " + nodeState(rr.node) +
      (UI[key].sel === id ? " selected" : "") + (UI[key].hover === id ? " hovered" : "") +
      (pathNodes[id] ? " path-step" : "");
    if (nodeCls !== rr.lastCls) {
      rr.g.setAttribute("class", nodeCls);
      rr.lastCls = nodeCls;
    }
  }
}

/* ---------- Zoom-aware labels ---------- */
function updateLabels(key) {
  var mode = UI[key].lblMode;
  var w = VIEWS[key].w;
  var refs = NODEREFS[key] || {};
  for (var id in refs) {
    if (!has(refs, id)) continue;
    var n = refs[id].node;
    var kind = n.kind || "core";
    // "Labels: Auto" only force-shows search/filter matches when a search or
    // filter is actually active; otherwise obey the zoom thresholds below.
    var searchActive = !!(UI[key].search || UI[key].filter !== "all");
    var always = kind === "hub" || kind === "keystone" || UI[key].sel === id || UI[key].hover === id || (searchActive && emphasized(key, n));
    var show = false;
    if (mode === "all") show = true;
    else if (mode === "min") show = always;
    else show = always || (kind === "notable" && w <= 1050) || (kind === "core" && w <= 660);
    refs[id].label.setAttribute("display", show ? "inline" : "none");
  }
}

/* ---------- View / zoom / pan ---------- */
function clampView(v) {
  v.w = Math.max(160, Math.min(2600, v.w));
  v.h = v.w;
  v.x = Math.max(-800, Math.min(1800 - v.w, v.x));
  v.y = Math.max(-800, Math.min(1800 - v.h, v.y));
  return v;
}
function applyView(key) {
  // Pan/zoom lives ONLY on the viewport <g> transform; the svg's markup
  // viewBox="0 0 1000 1000" is never touched (CEF1 re-rasterizes slowly).
  var vp = $("viewport-" + key);
  if (!vp) return;
  var v = VIEWS[key];
  var scale = 1000 / v.w;
  var tx = -v.x * scale, ty = -v.y * scale;
  vp.setAttribute("transform", "translate(" + tx.toFixed(1) + "," + ty.toFixed(1) + ") scale(" + scale.toFixed(4) + ")");
  var bucket = v.w <= 660 ? 2 : (v.w <= 1050 ? 1 : 0);
  if (bucket !== UI[key].lblBucket) {
    UI[key].lblBucket = bucket;
    updateLabels(key);
  }
}
function toSvgPoint(key, rect, cx, cy) {
  var svg = $("svg-" + key);
  if (!rect && svg) rect = svg.getBoundingClientRect();
  rect = rect || { left: 0, top: 0, width: 1000, height: 1000 };
  var v = VIEWS[key];
  // preserveAspectRatio="xMidYMid meet": the 1000x1000 user space is fitted
  // uniformly inside the element box, centered (letterboxed on one axis).
  var rectW = rect.width || 1, rectH = rect.height || 1;
  var svgScale = Math.min(rectW / 1000, rectH / 1000);
  if (!(svgScale > 0)) svgScale = 1;
  var ox = (rectW - 1000 * svgScale) / 2;
  var oy = (rectH - 1000 * svgScale) / 2;
  var ux = (cx - rect.left - ox) / svgScale;
  var uy = (cy - rect.top - oy) / svgScale;
  return {
    x: v.x + (ux / 1000) * v.w,
    y: v.y + (uy / 1000) * v.h
  };
}
function zoomAt(key, cx, cy, factor) {
  var svg = $("svg-" + key);
  var rect = svg ? svg.getBoundingClientRect() : null;
  var v = VIEWS[key];
  var p = toSvgPoint(key, rect, cx, cy);
  var nw = v.w * factor;
  VIEWS[key] = clampView({
    x: p.x - ((p.x - v.x) / v.w) * nw,
    y: p.y - ((p.y - v.y) / v.h) * nw,
    w: nw, h: nw
  });
  applyView(key);
}
function focusSector(key, label) {
  var nodes = tree(key).nodes || [];
  var sec = String(label).toLowerCase();
  var cx = 0, cy = 0, cnt = 0, i;
  for (i = 0; i < nodes.length; i++) {
    if (String(nodes[i].sector || "").toLowerCase() === sec) { cx += nodes[i].x; cy += nodes[i].y; cnt++; }
  }
  if (cnt > 0) { cx /= cnt; cy /= cnt; }
  else { cx = 500; cy = 500; }
  var w = 540;
  VIEWS[key] = clampView({ x: cx - w / 2, y: cy - w / 2, w: w, h: w });
  applyView(key);
}

/* ---------- Tooltip ---------- */
function ensureTip(key) {
  var tip = $("tooltip-" + key);
  if (tip) return tip;
  tip = document.createElement("div");
  tip.id = "tooltip-" + key;
  tip.className = "tree-tooltip";
  tip.style.position = "absolute";
  tip.style.zIndex = "60";
  tip.style.display = "none";
  var svg = $("svg-" + key);
  var stage = svg ? svg.parentNode : null;
  (stage || document.body).appendChild(tip);
  return tip;
}
function showTip(key, vis) {
  var t = ensureTip(key);
  t.className = "tree-tooltip" + (vis ? " show" : "");
  t.style.display = vis ? "block" : "none";
}
function placeTip(key, ev) {
  var tip = ensureTip(key);
  if (!ev || tip.style.display === "none") return;
  var stage = tip.parentNode;
  var sr = stage && stage.getBoundingClientRect ? stage.getBoundingClientRect() : { left: 0, top: 0, width: 1200, height: 800 };
  var x = ev.clientX - sr.left + 16;
  var y = ev.clientY - sr.top + 14;
  var tw = tip.offsetWidth || 300;
  var th = tip.offsetHeight || 180;
  if (x < 8) x = 8;
  if (x > sr.width - tw - 8) x = Math.max(8, sr.width - tw - 8);
  if (y < 8) y = 8;
  if (y > sr.height - th - 8) y = Math.max(8, sr.height - th - 8);
  tip.style.left = x + "px";
  tip.style.top = y + "px";
}
function statusText(key, n) {
  if (n.allocated) return "Allocated";
  if (n.reqFeat && !featProgress(n.reqFeat).unlocked) return "Feat locked: " + featName(n.reqFeat);
  if (canAlloc(n)) return "Allocatable now";
  var ca = allocObj(n, "canAllocate");
  return "Locked - " + (ca.reason || "requirements not met");
}
function renderTooltip(key, n, ev) {
  var tip = ensureTip(key);
  clear(tip);
  var head = el("div", "tt-head", tip);
  el("span", "badge " + (n.kind || "core"), head, n.kind || "core");
  el("span", "sector-pill", head, " " + (n.sector || "center"));
  el("div", "tt-title", tip, n.name);
  el("div", "tt-meta", tip, "Cost " + (n.cost || 0) + " SP  |  Lv " + (n.reqLevel || 1) + "  |  " + (n.sector || "center"));
  var st = el("div", "tt-stats", tip);
  var stats = n.stats || {};
  var any = false;
  for (var k in stats) {
    if (!has(stats, k)) continue;
    any = true;
    el("div", "statline " + (isTradeoff(k, stats[k]) ? "neg" : "pos"), st, statLabel(k) + ": " + fmtVal(k, stats[k]));
  }
  if (!any) el("div", "statline", st, "No direct stats");
  if (n.perk) el("div", "perk-tag", tip, perkFull(n.perk));
  el("div", "tt-status", tip, statusText(key, n));
  var all = bfsAllMinPaths(key, n.id);
  if (!n.allocated && all.paths.length > 0 && all.paths[0].length > 1) {
    if (all.paths.length > 1) {
      el("div", "tt-path", tip, "Min paths (" + all.paths.length + " routes, " + (all.paths[0].length - 1) + " hops, from " + all.minSp + " SP):");
      var showN = Math.min(3, all.paths.length);
      for (var pi = 0; pi < showN; pi++) {
        el("div", "tt-path", tip, pathNames(key, all.paths[pi]).join(" -> "));
      }
      if (all.paths.length > 3) el("div", "tt-path", tip, "(+" + (all.paths.length - 3) + " more routes)");
    } else {
      el("div", "tt-path", tip, "Path: " + pathNames(key, all.paths[0]).join(" -> ") + " (" + pathSp(key, all.paths[0]) + " SP)");
    }
  }
  el("div", "tt-hint", tip, n.allocated ? "Double-click / Shift-click to refund" :
    (canAlloc(n) ? "Double-click / Shift-click to allocate" : "Locked"));
  showTip(key, true);
  if (ev) placeTip(key, ev);
}
