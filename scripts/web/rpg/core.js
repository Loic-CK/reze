"use strict";
var SVGNS = "http://www.w3.org/2000/svg";

/* ---------- State ---------- */
var STATE = null;
var KEYS = ["human", "zombie"];
var TABS = ["human", "zombie", "feats", "lb", "account"];
var UI = {
  human: { sel: null, hover: null, search: "", filter: "all", lblMode: "auto", lblBucket: -1, busy: false, armed: false, armT: null },
  zombie: { sel: null, hover: null, search: "", filter: "all", lblMode: "auto", lblBucket: -1, busy: false, armed: false, armT: null }
};
var VIEWS = {
  human: { x: -80, y: -80, w: 1160, h: 1160 },
  zombie: { x: -80, y: -80, w: 1160, h: 1160 }
};
var DRAG = {
  human: { active: false, moved: false, sx: 0, sy: 0, vx: 0, vy: 0, rectW: 1, rectH: 1, pxToSvg: 1, dx: 0, dy: 0, rafId: null, wheelFactor: 1, wheelX: 0, wheelY: 0, wheelRafId: null },
  zombie: { active: false, moved: false, sx: 0, sy: 0, vx: 0, vy: 0, rectW: 1, rectH: 1, pxToSvg: 1, dx: 0, dy: 0, rafId: null, wheelFactor: 1, wheelX: 0, wheelY: 0, wheelRafId: null }
};
/* rAF with CEF1-safe fallback; .call(window,...) avoids illegal invocation. */
var RAF = window.requestAnimationFrame || window.webkitRequestAnimationFrame || null;
var CRAF = window.cancelAnimationFrame || window.webkitCancelAnimationFrame || null;
function raf(fn) {
  if (RAF) return RAF.call(window, fn);
  return setTimeout(fn, 16);
}
function cancelRaf(id) {
  if (CRAF) { CRAF.call(window, id); return; }
  clearTimeout(id);
}
var NODEREFS = { human: {}, zombie: {} };
var EDGEREFS = { human: [], zombie: [] };
var LB_METRIC = "level";
var FEAT_FILTER = "all";
/* Active tab + per-tree dirty flags: the hidden tree is rendered lazily on
   first switch instead of both trees rebuilding on every state refresh. */
var ACTIVE_TAB = "human";
var DIRTY_TREE = { human: true, zombie: true };
var DIRTY_PANEL = { feats: true, lb: true };

var SECTOR_LABELS = {
  human: ["FIREPOWER", "VANGUARD", "ACROBAT", "ARCANIST"],
  zombie: ["JUGGERNAUT", "COLOSSUS", "APEX", "PLAGUE"]
};

var LB_METRICS = [
  ["level", "Level"], ["escapes", "Escapes"], ["infects", "Infects"],
  ["bossKills", "Boss Kills"], ["damage", "Damage"]
];

var CAREER_TILES = [
  ["Escapes", "escapes"], ["Boss Kills", "bossKills"], ["Best Round Infects", "bestRoundInfects"],
  ["Infects", "infects"], ["Kills", "kills"], ["Headshots", "headshots"],
  ["Total Damage", "totalDamage"], ["Materia Casts", "materiaCasts"],
  ["Laser Survivals", "laserSurvivals"], ["Playtime", "__playtime"], ["Map Escapes", "__mapescapes"]
];

/* Triggered abilities only — raw perk IDs never shown to the player.
   Unknown IDs fall back to a prettified name (capFirst, underscores->spaces). */
var PERK_INFO = {
  adrenaline_surge: { name: "Adrenaline Surge", desc: "When your armor absorbs damage, gain +45 move speed for 2.5s (10s cooldown)." },
  blood_rush: { name: "Blood Rush", desc: "When you infect a human, gain +40 move speed and -20% knockback taken for 3.5s." },
  plague_lord: { name: "Plague Lord", desc: "When you infect a human, heal nearby zombies within 220u for 8% max HP." }
};

/* Minimalist stroke glyphs (16x16 box around origin). */
var GLYPHS = {
  dot: "M0,-4 A4,4 0 1 0 0,4 A4,4 0 1 0 0,-4 Z",
  sword: "M-6,6 L5,-5 M2,-6 L6,-2 M-6,2 L-2,6",
  crown: "M-6,5 L-6,-3 L-3,0 L0,-5 L3,0 L6,-3 L6,5 Z",
  wind: "M-6,-2 H1 A2.5,2.5 0 1 0 -1.5,-4.5 M-6,1 H4 A2.5,2.5 0 1 1 1.5,3.5 M-6,4 H-1",
  crystal: "M0,-7 L5,-1 L0,7 L-5,-1 Z M-5,-1 H5 M0,-7 L0,7",
  shield: "M0,-7 L6,-4 L6,1 C6,5 3,7 0,8 C-3,7 -6,5 -6,1 L-6,-4 Z",
  heart: "M0,7 C-7,2 -7,-5 -2,-5 C0,-5 0,-3 0,-3 C0,-3 0,-5 2,-5 C7,-5 7,2 0,7 Z",
  bolt: "M2,-8 L-4,1 L-1,1 L-2,8 L4,-1 L1,-1 Z",
  feather: "M-5,7 C-6,-2 0,-7 7,-7 C7,0 2,6 -5,7 Z M-5,7 L5,-5",
  gem: "M-5,-4 H5 L8,0 L0,8 L-8,0 Z M-8,0 H8 M-5,-4 L0,0 L5,-4 M0,0 L0,8",
  star: "M0,-8 L2.2,-2.6 L8,-2.4 L3.4,1.2 L5,7 L0,3.6 L-5,7 L-3.4,1.2 L-8,-2.4 L-2.2,-2.6 Z",
  anchor: "M0,-7 m-2,0 a2,2 0 1 0 4,0 a2,2 0 1 0 -4,0 M0,-5 V6 M-4,-2 H4 M-6,1 A6,6 0 0 0 6,1",
  bio: "M0,-5.5 A5.5,5.5 0 1 0 0,5.5 A5.5,5.5 0 1 0 0,-5.5 M0,-1.5 A1.5,1.5 0 1 0 0,1.5 A1.5,1.5 0 1 0 0,-1.5",
  claw: "M-5,-6 C-3,-2 -3,2 -5,6 M0,-7 C-1,-2 -1,2 0,7 M5,-6 C3,-2 3,2 5,6"
};

/* ---------- DOM helpers ---------- */
function $(id) { return document.getElementById(id); }
function has(o, k) { return Object.prototype.hasOwnProperty.call(o, k); }
function on(node, ev, fn) { if (node && node.addEventListener) node.addEventListener(ev, fn); }
function clear(node) { while (node.firstChild) node.removeChild(node.firstChild); }
function setText(node, s) {
  var n = typeof node === "string" ? $(node) : node;
  if (!n) return;
  clear(n);
  n.appendChild(document.createTextNode(String(s)));
}
function el(tag, cls, parent, text) {
  var n = document.createElement(tag);
  if (cls) n.className = cls;
  if (parent) parent.appendChild(n);
  if (text != null) n.appendChild(document.createTextNode(String(text)));
  return n;
}
function svgEl(name, attrs, parent) {
  var n = document.createElementNS(SVGNS, name);
  if (attrs) for (var k in attrs) n.setAttribute(k, attrs[k]);
  if (parent) parent.appendChild(n);
  return n;
}
function ensure(id, tag, cls, parent) {
  var n = $(id);
  if (n) return n;
  n = document.createElement(tag);
  n.id = id;
  if (cls) n.className = cls;
  if (parent) parent.appendChild(n);
  return n;
}
function fmtNum(n) {
  n = Number(n || 0);
  var neg = n < 0;
  var s = String(Math.abs(Math.round(n)));
  s = s.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  return (neg ? "-" : "") + s;
}
function capFirst(s) { s = String(s); return s.charAt(0).toUpperCase() + s.slice(1); }
function perkLabel(perkId) {
  var info = PERK_INFO[perkId];
  if (info) return info.name;
  return capFirst(String(perkId).replace(/_/g, " "));
}
function perkFull(perkId) {
  var info = PERK_INFO[perkId];
  if (info) return "Ability: " + info.name + " — " + info.desc;
  return "Ability: " + capFirst(String(perkId).replace(/_/g, " "));
}
function fmtDuration(sec) {
  sec = Math.max(0, Math.round(Number(sec || 0)));
  var h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), s = sec % 60;
  if (h > 0) return h + "h " + m + "m";
  if (m > 0) return m + "m " + s + "s";
  return s + "s";
}
function unlockedCount() {
  var fs = feats();
  var un = profile().featsUnlocked || [];
  var n = 0;
  for (var i = 0; i < fs.length; i++) {
    var pr = fs[i].progress || featProgress(fs[i].id);
    if (pr.unlocked || un.indexOf(fs[i].id) >= 0) n++;
  }
  return n;
}
function setBadgeText(id, v) {
  var n = $(id);
  if (!n) return;
  var b = null;
  for (var i = 0; i < n.childNodes.length; i++) {
    if (n.childNodes[i].nodeType === 1) { b = n.childNodes[i]; break; }
  }
  if (b) setText(b, v);
  else setText(n, v);
}

/* ---------- HTTP ---------- */
