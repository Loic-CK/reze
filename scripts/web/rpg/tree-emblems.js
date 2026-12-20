"use strict";

/* ---------- Tree emblems ---------- */
function emblemKeyFor(n, treeKey) {
  if (n.kind === "hub") return treeKey === "zombie" ? "zombie_hub" : "human_hub";
  var hay = (String(n.id || "") + " " + String(n.name || "") + " " +
    String(n.perk || "") + " " + String(n.sector || "")).toLowerCase();
  if (hay.indexOf("glass_cannon") >= 0 || hay.indexOf("glass cannon") >= 0) return "skull_fire";
  if (hay.indexOf("boss_slayer") >= 0 || hay.indexOf("boss slayer") >= 0) return "dragon";
  if (hay.indexOf("fortress") >= 0) return "tower";
  if (hay.indexOf("blood_rush") >= 0 || hay.indexOf("blood rush") >= 0) return "claw";
  if (hay.indexOf("plague_lord") >= 0 || hay.indexOf("plague lord") >= 0) return "bio";
  var st = n.stats || {};
  for (var k in st) {
    if (!has(st, k)) continue;
    var m = STAT_META[k];
    if (m && m.icon) return m.icon;
  }
  if (n.perk) return "star";
  var kind = n.kind || "core";
  if (kind === "keystone") {
    var sec = String(n.sector || "").toLowerCase();
    if (sec === "acrobat") return "wings";
    if (sec === "arcanist") return "arcane_orb";
    return "star";
  }
  if (kind === "notable") return "crown";
  return "dot";
}
function drawEmblem(parent, emblemKey, isZombie, dimmed) {
  var PRIMARY = "#c7ff38", SECONDARY = "#27cce5", MID = "#7434dc", DARK = "#0b0e24",
      LIGHT = "#f6f3e8", PALE = "#bec2d3", INK = "#0b0e24",
      PINK = "#ff208b", VENOM = "#c7ff38";
  var acc = isZombie ? VENOM : SECONDARY;
  var acc2 = isZombie ? PINK : SECONDARY;
  if (isZombie && !dimmed) {
    PRIMARY = "#ff6cb2"; SECONDARY = "#ff208b"; MID = "#7434dc"; DARK = "#110a1f";
    LIGHT = "#f6f3e8"; PALE = "#e2cfe0"; INK = "#110a1f";
  }
  // Locked / feat-locked nodes are dimmed by swapping the palette for solid
  // muted tones — never via CSS opacity on the <g>, which forces a CEF1
  // saveLayer re-composite of the whole group.
  if (dimmed) {
    if (isZombie) {
      PRIMARY = "#6e3254"; SECONDARY = "#4d2240"; MID = "#46572e"; DARK = "#110a1f";
      LIGHT = "#9a6c85"; PALE = "#785770"; INK = "#110a1f";
      acc = "#46572e"; acc2 = "#6e3254";
    } else {
      PRIMARY = "#4e5b96"; SECONDARY = "#39447e"; MID = "#2c3566"; DARK = "#0b0e24";
      LIGHT = "#8e95b0"; PALE = "#69739c"; INK = "#0b0e24";
      acc = "#39447e"; acc2 = "#4e5b96";
    }
  }
  function P(d, fill, stroke, sw) {
    var a = { d: d, fill: fill || "none" };
    if (stroke) { a.stroke = stroke; a["stroke-width"] = sw || 1; a["stroke-linecap"] = "round"; a["stroke-linejoin"] = "round"; }
    return svgEl("path", a, parent);
  }
  function C(cx, cy, r, fill, stroke, sw) {
    var a = { cx: cx, cy: cy, r: r, fill: fill || "none" };
    if (stroke) { a.stroke = stroke; a["stroke-width"] = sw || 1; }
    return svgEl("circle", a, parent);
  }
  function R(x, y, w, h, fill, stroke, sw, rx) {
    var a = { x: x, y: y, width: w, height: h, fill: fill || "none" };
    if (rx != null) a.rx = rx;
    if (stroke) { a.stroke = stroke; a["stroke-width"] = sw || 1; }
    return svgEl("rect", a, parent);
  }
  function G(pts, fill, stroke, sw) {
    var a = { points: pts, fill: fill || "none" };
    if (stroke) { a.stroke = stroke; a["stroke-width"] = sw || 1; a["stroke-linejoin"] = "round"; }
    return svgEl("polygon", a, parent);
  }
  switch (emblemKey) {
    case "sword":
      G("4,-6 6,-4 -4,8 -6,6", PRIMARY, DARK, 0.8);
      P("M-6,6 L4,-6", null, LIGHT, 0.8);
      P("M-2.5,-0.5 L2.5,4.5", null, MID, 2.2);
      C(-5.2, 5.2, 1.3, SECONDARY, DARK, 0.6);
      break;
    case "crown":
      P("M-6,5 L-6,-3 L-3,0 L0,-6 L3,0 L6,-3 L6,5 Z", PRIMARY, DARK, 0.8);
      P("M-6,2.6 H6", null, MID, 1.1);
      C(-6, -4.2, 1.1, acc2);
      C(0, -7, 1.2, acc2);
      C(6, -4.2, 1.1, acc2);
      break;
    case "wind":
      P("M-7,-3 H0 A2.6,2.6 0 1 0 -2.6,-5.6", null, PRIMARY, 1.8);
      P("M-7,0.5 H4 A2.6,2.6 0 1 1 1.4,3.1", null, SECONDARY, 1.8);
      P("M-7,4 H-1 A2.2,2.2 0 1 1 -3.2,6", null, MID, 1.6);
      C(7, -3, 0.9, acc2);
      C(6, 3.4, 0.9, acc2);
      break;
    case "crystal":
      G("0,-7 5,-1 0,7 -5,-1", acc, DARK, 0.9);
      P("M-5,-1 H5 M0,-7 L0,7", null, LIGHT, 0.9);
      C(0, -1, 1.2, LIGHT);
      break;
    case "shield":
      P("M0,-7 L6,-4 L6,1 C6,5 3,7 0,8 C-3,7 -6,5 -6,1 L-6,-4 Z", PRIMARY, DARK, 0.9);
      P("M0,-4 V5.5 M-3.2,-0.5 H3.2", null, MID, 1.3);
      C(0, 0.5, 1.4, acc2);
      break;
    case "heart":
      P("M0,7 C-7,2 -7,-5 -2,-5 C0,-5 0,-3 0,-3 C0,-3 0,-5 2,-5 C7,-5 7,2 0,7 Z", acc2, DARK, 0.8);
      C(-2.2, -1.8, 1.2, LIGHT);
      break;
    case "bolt":
      G("2,-8 -4,1 -1,1 -2,8 4,-1 1,-1", PRIMARY, DARK, 0.7);
      P("M2,-8 L-3,0.5", null, LIGHT, 0.8);
      break;
    case "feather":
      P("M-5,7 C-6,-2 0,-7 7,-7 C7,0 2,6 -5,7 Z", acc, DARK, 0.8);
      P("M-5,7 L5,-5 M-1.5,2.5 L-4,5 M1,-0.5 L-1.5,2", null, LIGHT, 0.9);
      break;
    case "gem":
      G("-5,-4 5,-4 8,0 0,8 -8,0", PRIMARY, DARK, 0.8);
      P("M-8,0 H8 M-5,-4 L0,0 L5,-4 M0,0 V8", null, LIGHT, 0.8);
      C(0, 0, 1.3, acc2);
      break;
    case "star":
      G(starPoints(0, 0, 8, 3.4, 5), PRIMARY, DARK, 0.7);
      C(0, 0, 2.1, LIGHT);
      C(0, -5.6, 0.9, acc2);
      break;
    case "anchor":
      C(0, -6, 2.1, "none", PRIMARY, 1.5);
      P("M0,-3.9 V6 M-4,-1 H4 M-6,1.5 A6,6 0 0 0 6,1.5", null, PRIMARY, 1.7);
      C(0, -6, 1, acc2);
      break;
    case "bio":
      C(0, 0, 5.6, "none", acc, 1.6);
      C(0, 0, 1.7, acc2, DARK, 0.6);
      P("M0,-5.6 V-8.4 M0,5.6 V8.4 M-5.6,0 H-8.4 M5.6,0 H8.4 M-4,-4 L-6,-6 M4,4 L6,6 M4,-4 L6,-6 M-4,4 L-6,6", null, acc, 1.1);
      break;
    case "claw":
      P("M-5,-6 C-3,-2 -3,2 -5,6", null, PRIMARY, 1.9);
      P("M0,-7 C-1,-2 -1,2 0,7", null, LIGHT, 1.9);
      P("M5,-6 C3,-2 3,2 5,6", null, PRIMARY, 1.9);
      C(-5, -6, 0.9, acc2);
      C(0, -7, 0.9, acc2);
      C(5, -6, 0.9, acc2);
      break;
    case "human_hub":
      P("M0,-8 L7,-4.5 L7,1 C7,5.5 3.5,8 0,9 C-3.5,8 -7,5.5 -7,1 L-7,-4.5 Z", dimmed ? "#252d59" : "#7434dc", DARK, 1);
      P("M0,-5 V6 M-3.5,0.5 H3.5", null, PRIMARY, 1.7);
      C(0, -8, 1.2, SECONDARY, DARK, 0.6);
      break;
    case "zombie_hub":
      C(0, 0, 7.2, dimmed ? "#1b1026" : "#291338", acc, 1.3);
      C(0, 0, 3.1, acc, DARK, 0.7);
      P("M0,-7.2 V-9.4 M0,7.2 V9.4 M-7.2,0 H-9.4 M7.2,0 H9.4", null, acc, 1.2);
      C(0, 0, 1.1, dimmed ? "#9a6c85" : "#f6f3e8");
      break;
    case "skull_fire":
      G("0,-9.5 2.6,-5.5 0,-4.2 -2.6,-5.5", acc2, DARK, 0.6);
      C(0, -0.5, 4.6, PALE, DARK, 0.9);
      R(-2.6, 2.4, 5.2, 3.2, PALE, DARK, 0.8, 1);
      C(-1.8, -1.2, 1.05, INK);
      C(1.8, -1.2, 1.05, INK);
      P("M-1,3.8 H1", null, INK, 0.8);
      break;
    case "dragon":
      P("M-7,3.5 C-7,-3 -2,-8 3,-8 L7.5,-5 L4,-3 C6.5,-1 6.5,2.5 3,4.5 L-2,4.5 L-4.5,7 L-5.5,3.5 Z", PRIMARY, DARK, 0.8);
      C(2.2, -4.4, 1.05, INK);
      P("M-7,3.5 L-9.5,5.5 M3,-8 L4.5,-10", null, SECONDARY, 1.3);
      break;
    case "tower":
      R(-4.2, -6.5, 8.4, 13.5, MID, DARK, 0.9, 1);
      G("-6.2,-6.5 6.2,-6.5 0,-10.5", PRIMARY, DARK, 0.8);
      P("M-4.2,-2.5 H4.2 M-4.2,0.5 H4.2", null, PRIMARY, 1);
      R(-1.6, 3, 3.2, 4, INK);
      break;
    case "wings":
      P("M-1,-1.5 C-5,-6 -9.5,-4.5 -8.5,-0.5 C-7.5,2.5 -4,4 -1,3 Z", PRIMARY, DARK, 0.7);
      P("M1,-1.5 C5,-6 9.5,-4.5 8.5,-0.5 C7.5,2.5 4,4 1,3 Z", SECONDARY, DARK, 0.7);
      C(0, 0.5, 1.7, acc2, DARK, 0.6);
      P("M0,-2 V4", null, MID, 1);
      break;
    case "arcane_orb":
      C(0, 0, 5.6, acc, DARK, 1.1);
      C(-1.6, -1.8, 1.7, LIGHT);
      G(starPoints(0, 0, 2.6, 1.1, 5), LIGHT);
      P("M-7.8,0 H-5.6 M7.8,0 H5.6 M0,-7.8 V-5.6 M0,7.8 V5.6", null, acc2, 1.2);
      break;
    default:
      C(0, 0, 4.2, acc, DARK, 0.8);
      C(0, 0, 2.2, LIGHT);
      break;
  }
}
