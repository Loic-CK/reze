"use strict";

/* ---------- Tree rendering ---------- */
function polyPoints(cx, cy, r, n, rot) {
  var pts = [];
  for (var k = 0; k < n; k++) {
    var a = (rot || 0) + (k * 2 * Math.PI) / n;
    pts.push((cx + r * Math.cos(a)).toFixed(1) + "," + (cy + r * Math.sin(a)).toFixed(1));
  }
  return pts.join(" ");
}
function starPoints(cx, cy, rOut, rIn, points) {
  var pts = [];
  for (var k = 0; k < points * 2; k++) {
    var a = -Math.PI / 2 + (k * Math.PI) / points;
    var r = (k % 2 === 0) ? rOut : rIn;
    pts.push((cx + r * Math.cos(a)).toFixed(1) + "," + (cy + r * Math.sin(a)).toFixed(1));
  }
  return pts.join(" ");
}
function wedgePath(i) {
  var a0 = (i * 90 - 90) * Math.PI / 180, a1 = (i * 90) * Math.PI / 180;
  var r0 = 40, r1 = 470;
  var p = function (r, a) { return (500 + r * Math.cos(a)).toFixed(1) + "," + (500 + r * Math.sin(a)).toFixed(1); };
  return "M" + p(r0, a0) + "L" + p(r1, a0) + "A" + r1 + "," + r1 + " 0 0 1 " + p(r1, a1) +
    "L" + p(r0, a1) + "A" + r0 + "," + r0 + " 0 0 0 " + p(r0, a0) + "Z";
}
function diamondPoints(cx, cy, r) {
  return cx.toFixed(1) + "," + (cy - r).toFixed(1) + " " +
    (cx + r).toFixed(1) + "," + cy.toFixed(1) + " " +
    cx.toFixed(1) + "," + (cy + r).toFixed(1) + " " +
    (cx - r).toFixed(1) + "," + cy.toFixed(1);
}
function bevelArc(r) {
  var a0 = -Math.PI * 0.78, a1 = -Math.PI * 0.22;
  return "M" + (r * Math.cos(a0)).toFixed(1) + "," + (r * Math.sin(a0)).toFixed(1) +
    " A" + r.toFixed(1) + "," + r.toFixed(1) + " 0 0 1 " +
    (r * Math.cos(a1)).toFixed(1) + "," + (r * Math.sin(a1)).toFixed(1);
}
function nodeState(n) {
  if (n.allocated) return "allocated";
  if (n.reqFeat && !featProgress(n.reqFeat).unlocked) return "featlocked";
  if (canAlloc(n)) return "allocatable";
  return "locked";
}

/* ---------- Search / filter predicates ---------- */
function passesFilter(key, n) {
  var f = UI[key].filter;
  if (f === "allocatable") return !n.allocated && canAlloc(n) && !(n.reqFeat && !featProgress(n.reqFeat).unlocked);
  if (f === "allocated") return !!n.allocated;
  if (f === "keystone") return n.kind === "keystone";
  if (f === "feat") return !!n.reqFeat;
  return true;
}
function passesSearch(key, n) {
  var q = UI[key].search;
  if (!q) return true;
  if (String(n.name || "").toLowerCase().indexOf(q) >= 0) return true;
  if (String(n.perk || "").toLowerCase().indexOf(q) >= 0) return true;
  if (String(n.sector || "").toLowerCase().indexOf(q) >= 0) return true;
  if (String(n.id || "").toLowerCase().indexOf(q) >= 0) return true;
  var st = n.stats || {};
  for (var k in st) {
    if (!has(st, k)) continue;
    if (statLabel(k).toLowerCase().indexOf(q) >= 0) return true;
    if (fmtVal(k, st[k]).toLowerCase().indexOf(q) >= 0) return true;
  }
  return false;
}
function emphasized(key, n) { return passesFilter(key, n) && passesSearch(key, n); }

/* ---------- Tree rendering ---------- */
function renderTree(key) {
  var svg = $("svg-" + key);
  if (!svg) return;
  clear(svg);
  var t = tree(key);
  var nodes = t.nodes || [];
  var byId = {}, i, j;
  for (i = 0; i < nodes.length; i++) byId[nodes[i].id] = nodes[i];
  NODEREFS[key] = {};
  EDGEREFS[key] = [];

  // NOTE: the svg keeps its markup viewBox="0 0 1000 1000" forever; pan/zoom
  // is applied ONLY via the transform on this single viewport group, so CEF1
  // never re-rasterizes the whole tree on view changes. Flat translucent halos
  // and CSS .canvas-stage backdrop only — zero SVG gradient shader evaluations.
  var vp = svgEl("g", { id: "viewport-" + key }, svg);

  var labels = SECTOR_LABELS[key] || [];
  var isZombieTree = key === "zombie";
  // Opaque Sticker Drop wedges: translucent fills force CEF1 alpha blending
  // over the whole 1000x1000 canvas on every repaint.
  for (i = 0; i < labels.length; i++) {
    svgEl("path", {
      d: wedgePath(i), "class": "sector-wedge",
      fill: isZombieTree ? (i % 2 ? "#140b20" : "#1a0e29") : (i % 2 ? "#0b0e24" : "#11152f")
    }, vp);
  }
  // 8-sided central dais behind the hub at (500, 500).
  svgEl("polygon", { points: polyPoints(500, 500, 46, 8, Math.PI / 8), "class": "altar-dais", fill: isZombieTree ? "#1a0d26" : "#11152f", stroke: isZombieTree ? "#ff208b" : "#27cce5", "stroke-width": 1.5 }, vp);
  // Concentric radar rings: wide opaque dark track + etched neon/slate ring.
  var rings = [130, 245, 360, 468];
  for (i = 0; i < rings.length; i++) {
    var rr = rings[i];
    var dashed = rr === 245 || rr === 468;
    svgEl("circle", { cx: 500, cy: 500, r: rr, "class": "altar-band", fill: "none", stroke: isZombieTree ? "#110a1f" : "#080a1a", "stroke-width": 6 }, vp);
    var ringAttrs = { cx: 500, cy: 500, r: rr, "class": dashed ? "altar-ring-dashed" : "altar-ring", fill: "none", stroke: isZombieTree ? (dashed ? "#801f50" : "#541d46") : (dashed ? "#2c3566" : "#252d59"), "stroke-width": 1.6 };
    if (dashed) ringAttrs["stroke-dasharray"] = "7 5";
    svgEl("circle", ringAttrs, vp);
  }
  // 12 radial compass ticks around r = 456..472 (halved from 24 for CEF1).
  for (i = 0; i < 12; i++) {
    var ta = (i * 30) * Math.PI / 180;
    svgEl("line", {
      x1: (500 + 456 * Math.cos(ta)).toFixed(1), y1: (500 + 456 * Math.sin(ta)).toFixed(1),
      x2: (500 + 472 * Math.cos(ta)).toFixed(1), y2: (500 + 472 * Math.sin(ta)).toFixed(1),
      "class": "altar-tick", stroke: isZombieTree ? "#7d2354" : "#2c3566", "stroke-width": i % 3 === 0 ? 2.4 : 1.2
    }, vp);
  }
  // Single clean spoke lines with one diamond stud per spoke at r = 245.
  for (i = 0; i < 4; i++) {
    var sa = (i * 90) * Math.PI / 180;
    svgEl("line", {
      x1: (500 + 40 * Math.cos(sa)).toFixed(1), y1: (500 + 40 * Math.sin(sa)).toFixed(1),
      x2: (500 + 470 * Math.cos(sa)).toFixed(1), y2: (500 + 470 * Math.sin(sa)).toFixed(1),
      "class": "spoke", stroke: isZombieTree ? "#541d46" : "#252d59", "stroke-width": 1
    }, vp);
    svgEl("polygon", {
      points: diamondPoints(500 + 245 * Math.cos(sa), 500 + 245 * Math.sin(sa), 3.6),
      "class": "altar-stud", fill: isZombieTree ? "#ff208b" : "#27cce5", stroke: isZombieTree ? "#291338" : "#11152f", "stroke-width": 0.8
    }, vp);
  }
  for (i = 0; i < labels.length; i++) {
    var sec = labels[i].toLowerCase();
    var sx = 0, sy = 0, cnt = 0, acnt = 0;
    for (j = 0; j < nodes.length; j++) {
      if (String(nodes[j].sector || "").toLowerCase() === sec) {
        sx += nodes[j].x; sy += nodes[j].y; cnt++;
        if (nodes[j].allocated) acnt++;
      }
    }
    var lx, ly;
    if (cnt > 0) {
      sx /= cnt; sy /= cnt;
      var dx = sx - 500, dy = sy - 500;
      var d = Math.sqrt(dx * dx + dy * dy) || 1;
      lx = 500 + (dx / d) * 445; ly = 500 + (dy / d) * 445;
    } else {
      var ang = (i * 90 - 45) * Math.PI / 180;
      lx = 500 + Math.cos(ang) * 445; ly = 500 + Math.sin(ang) * 445;
    }
    (function (lbl, x, y, a, c) {
      var t1 = svgEl("text", { x: x.toFixed(0), y: y.toFixed(0), "text-anchor": "middle", "class": "sector-label" }, vp);
      t1.appendChild(document.createTextNode("\u2014 " + lbl + " \u2014"));
      t1.style.cursor = "pointer";
      var t2 = svgEl("text", { x: x.toFixed(0), y: (y + 22).toFixed(0), "text-anchor": "middle", "class": "sector-sub", fill: isZombieTree ? "#80325d" : "#4e5b96", "font-size": "11" }, vp);
      t2.appendChild(document.createTextNode(i18n("allocatedCount", { a: a, c: c })));
      t2.style.cursor = "pointer";
      on(t1, "click", function () { focusSector(key, lbl); });
      on(t2, "click", function () { focusSector(key, lbl); });
    })(labels[i], lx, ly, acnt, cnt);
  }

  var seen = {};
  for (i = 0; i < nodes.length; i++) {
    var n = nodes[i];
    var es = n.edges || [];
    for (j = 0; j < es.length; j++) {
      var a = n.id, b = es[j];
      var ek = a < b ? a + "|" + b : b + "|" + a;
      if (seen[ek]) continue;
      seen[ek] = 1;
      if (!byId[b]) continue;
      // Lean opaque conduits: one dark groove + one CSS-styled core line;
      // the translucent rail overlay is gone (extra alpha layer).
      var groove = svgEl("line", { x1: n.x, y1: n.y, x2: byId[b].x, y2: byId[b].y, "class": "edge-groove", stroke: isZombieTree ? "#0c0617" : "#060814", "stroke-width": 5 }, vp);
      var glow = svgEl("line", { x1: n.x, y1: n.y, x2: byId[b].x, y2: byId[b].y, "class": "edge-glow", display: "none" }, vp);
      var line = svgEl("line", { x1: n.x, y1: n.y, x2: byId[b].x, y2: byId[b].y, "class": "edge" }, vp);
      EDGEREFS[key].push({ a: a, b: b, line: line, glow: glow, groove: groove, lastCls: "", lastGrooveCls: "", lastGlow: "none" });
    }
  }
  for (i = 0; i < nodes.length; i++) renderNode(vp, key, nodes[i]);
  applyView(key);
  applyHoverFx(key);
  updateLabels(key);
  renderSectors(key);
}

function renderNode(vpGroup, key, n) {
  var kind = n.kind || "core";
  var rOut = kind === "hub" ? 29 : kind === "keystone" ? 29 : kind === "notable" ? 19 : 13;
  var st = nodeState(n);
  var g = svgEl("g", {
    "class": "node " + st, "data-id": n.id, transform: "translate(" + n.x + "," + n.y + ")",
    tabindex: "0", role: "button",
    "aria-label": String(n.name || n.id) + " (" + kind + ", " + st + ")"
  }, vpGroup);
  if (st === "allocated" || kind === "keystone") {
    // Flat translucent halo — zero SVG gradient shader evaluations per node.
    var haloColor;
    if (st === "allocated") haloColor = key === "zombie" ? "#ff208b" : "#c7ff38";
    else haloColor = key === "zombie" ? "#c7ff38" : "#27cce5";
    svgEl("circle", { r: kind === "keystone" ? 40 : 24, "class": "halo", fill: haloColor, "fill-opacity": "0.14", "pointer-events": "none" }, g);
  }
  // Recessed well + outer bezel ring of the Sticker Drop socket.
  svgEl("circle", { r: rOut + 4, "class": "socket-well", fill: key === "zombie" ? "#0c0617" : "#060814", stroke: key === "zombie" ? "#291338" : "#1a2046", "stroke-width": 1.5 }, g);
  svgEl("circle", { r: rOut + 6, "class": "outer-ring", fill: "none" }, g);
  // Tiered housing + inner bezel ring.
  var shape;
  if (kind === "hub") shape = svgEl("polygon", { points: polyPoints(0, 0, 29, 8, Math.PI / 8), "class": "shape" }, g);
  else if (kind === "keystone") shape = svgEl("polygon", { points: starPoints(0, 0, 32, 22, 8), "class": "shape" }, g);
  else if (kind === "notable") shape = svgEl("polygon", { points: polyPoints(0, 0, 20, 8, Math.PI / 8), "class": "shape" }, g);
  else shape = svgEl("circle", { r: 14, "class": "shape" }, g);
  var innerR = kind === "hub" ? 22 : kind === "keystone" ? 21 : kind === "notable" ? 15 : 11;
  svgEl("circle", { r: innerR, "class": "bezel-inner", fill: key === "zombie" ? "#160c24" : "#11152f", stroke: key === "zombie" ? "#541d46" : "#2c3566", "stroke-width": 1.2 }, g);
  // Specular bevel highlight arc (opaque stroke — no alpha compositing).
  svgEl("path", { d: bevelArc(rOut - 1), "class": "bevel-hi", fill: "none", stroke: key === "zombie" ? "#b04178" : "#4e5b96", "stroke-width": 1.2, "stroke-linecap": "round" }, g);
  // Multi-tone layered RPG emblem in the socket; locked nodes get a muted
  // palette instead of a group opacity saveLayer.
  var escale = kind === "hub" ? 1.25 : kind === "keystone" ? 1.2 : kind === "notable" ? 0.95 : 0.72;
  var emblemGrp = svgEl("g", { "class": "emblem-grp", transform: "scale(" + escale + ")" }, g);
  drawEmblem(emblemGrp, emblemKeyFor(n, key), key === "zombie", st === "locked" || st === "featlocked");
  // Sticker Drop nameplate.
  var lg = svgEl("g", { "class": "node-label-group", display: "none", transform: "translate(0," + (rOut + 9) + ")" }, g);
  var nm = String(n.name || n.id);
  var tw = nm.length * 6.3 + 12;
  svgEl("rect", { x: (-tw / 2).toFixed(1), y: 0, width: tw.toFixed(1), height: 15, rx: 1, "class": "node-label-bg", fill: key === "zombie" ? "#160c24" : "#11152f", "fill-opacity": "0.94", stroke: key === "zombie" ? "#b01760" : "#2c3566" }, lg);
  var tx = svgEl("text", { x: 0, y: 11, "text-anchor": "middle", "class": "node-label-text", fill: "#f6f3e8", "font-size": "10.5" }, lg);
  tx.appendChild(document.createTextNode(nm));
  var title = svgEl("title", {}, g);
  title.appendChild(document.createTextNode(nm + " [" + kind + "] " + st));
  NODEREFS[key][n.id] = { node: n, g: g, label: lg, lastCls: "", lastDim: false };
  (function (id, node) {
    g.addEventListener("mouseover", function (ev) {
      if (DRAG[key].active) return;
      UI[key].hover = id;
      renderTooltip(key, node, ev);
      applyHoverFx(key);
      updateLabels(key);
    });
    g.addEventListener("mousemove", function (ev) {
      if (DRAG[key].active) return;
      if (UI[key].hover === id) placeTip(key, ev);
    });
    g.addEventListener("mouseout", function () {
      if (DRAG[key].active) return;
      if (UI[key].hover !== id) return;
      UI[key].hover = null;
      showTip(key, false);
      applyHoverFx(key);
      updateLabels(key);
    });
    g.addEventListener("click", function (ev) {
      if (DRAG[key].moved) return;
      if (ev.stopPropagation) ev.stopPropagation();
      if (ev.shiftKey) { quickAction(key, node); return; }
      UI[key].sel = id;
      applyHoverFx(key);
      updateLabels(key);
      renderInspector(key);
    });
    g.addEventListener("dblclick", function (ev) {
      if (ev.preventDefault) ev.preventDefault();
      quickAction(key, node);
    });
    g.addEventListener("keydown", function (ev) {
      ev = ev || window.event;
      if (!ev) return;
      var k = ev.key != null ? ev.key : ev.keyCode;
      var isEnter = k === "Enter" || k === 13;
      var isSpace = k === " " || k === "Spacebar" || k === 32;
      if (!isEnter && !isSpace) return;
      if (ev.preventDefault) ev.preventDefault();
      if (ev.stopPropagation) ev.stopPropagation();
      if (DRAG[key].moved) return;
      if (ev.shiftKey) { quickAction(key, node); return; }
      UI[key].sel = id;
      applyHoverFx(key);
      updateLabels(key);
      renderInspector(key);
    });
  })(n.id, n);
}
