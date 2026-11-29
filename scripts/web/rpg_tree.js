/* ReZE RPG Skill Tree web UI.
   Pure ES5 IIFE. Talks to GET /api/rpg/state and POST /api/rpg/action.
   Builds all DOM with createElement/createElementNS/createTextNode only. */
(function () {
  "use strict";
  var SVGNS = "http://www.w3.org/2000/svg";

  /* ---------- Session token from ?t=... ---------- */
  var TOKEN = "";
  (function () {
    var m = /[?&]t=([^&]*)/.exec(window.location.search || "");
    if (m) { try { TOKEN = decodeURIComponent(m[1]); } catch (e) { TOKEN = m[1]; } }
  })();

  /* ---------- State ---------- */
  var STATE = null;
  var KEYS = ["human", "zombie"];
  var TABS = ["human", "zombie", "feats", "lb", "account"];
  var UI = {
    human: { sel: null, hover: null, search: "", filter: "all", lblMode: "auto", lblBucket: -1, busy: false, armed: false, armT: null },
    zombie: { sel: null, hover: null, search: "", filter: "all", lblMode: "auto", lblBucket: -1, busy: false, armed: false, armT: null }
  };
  var VIEWS = {
    human: { x: 0, y: 0, w: 1000, h: 1000 },
    zombie: { x: 0, y: 0, w: 1000, h: 1000 }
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

  /* Stat metadata: label, format, tradeoff polarity, glyph icon. */
  var STAT_META = {
    dmg_mult: { label: "Weapon Damage", fmt: "pct", lowerIsBetter: false, icon: "sword" },
    boss_dmg: { label: "Boss Damage", fmt: "pct", lowerIsBetter: false, icon: "crown" },
    kb_dealt: { label: "Knockback Dealt", fmt: "pct", lowerIsBetter: false, icon: "wind" },
    materia_cd_red: { label: "Materia Cooldown Reduction", fmt: "pct", lowerIsBetter: false, icon: "crystal" },
    dmg_taken: { label: "Damage Taken", fmt: "pct", lowerIsBetter: true, icon: "shield" },
    max_hp: { label: "Max Health", fmt: "int", unit: " HP", lowerIsBetter: false, icon: "heart" },
    spawn_armor: { label: "Spawn Armor", fmt: "int", unit: " AP", lowerIsBetter: false, icon: "shield" },
    speed: { label: "Move Speed", fmt: "int", unit: " u/s", lowerIsBetter: false, icon: "bolt" },
    gravity: { label: "Gravity", fmt: "pct", lowerIsBetter: true, icon: "feather" },
    ap_mult: { label: "AP Gain", fmt: "pct", lowerIsBetter: false, icon: "gem" },
    xp_mult: { label: "XP Gain", fmt: "pct", lowerIsBetter: false, icon: "star" },
    hp_mult: { label: "Max Health", fmt: "pct", lowerIsBetter: false, icon: "heart" },
    kb_taken: { label: "Knockback Taken", fmt: "pct", lowerIsBetter: true, icon: "anchor" },
    regen_hps: { label: "Health Regeneration", fmt: "num", unit: " HP/s", lowerIsBetter: false, icon: "bio" },
    armor_shred: { label: "Armor Shred", fmt: "pct", lowerIsBetter: false, icon: "claw" }
  };

  /* Triggered abilities only — raw perk IDs never shown to the player.
     Unknown IDs fall back to a prettified name (capFirst, underscores->spaces). */
  var PERK_INFO = {
    adrenaline_surge: { name: "Adrenaline Surge", desc: "When your armor absorbs damage, gain +45 move speed for 2.5s (10s cooldown)." },
    blood_rush: { name: "Blood Rush", desc: "When you infect a human, gain +40 move speed and -20% knockback taken for 3.5s." },
    plague_lord: { name: "Plague Lord", desc: "When you infect a human, heal nearby zombies within 220u for +150 HP." }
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
  function api(method, url, body, cb) {
    var x = new XMLHttpRequest();
    x.open(method, url, true);
    if (body) x.setRequestHeader("Content-Type", "application/json");
    // Bound every request so a hung/stalled server can never leave a busy
    // flag stuck: timeout and network errors complete the callback exactly
    // once with status 0.
    x.timeout = 8000;
    var finished = false;
    function finish(st, j, raw) {
      if (finished) return;
      finished = true;
      cb(st, j, raw);
    }
    x.onreadystatechange = function () {
      if (x.readyState !== 4) return;
      var j = null;
      try { j = JSON.parse(x.responseText); } catch (e) { j = null; }
      finish(x.status, j, x.responseText);
    };
    x.ontimeout = function () { finish(0, null, ""); };
    x.onerror = function () { finish(0, null, ""); };
    x.send(body ? JSON.stringify(body) : null);
  }

  var toastTimer = null;
  function toast(msg, isErr) {
    var t = $("toast");
    if (!t) return;
    t.className = "toast show" + (isErr ? " err" : "");
    clear(t);
    t.appendChild(document.createTextNode(msg));
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { t.className = "toast"; }, 3800);
  }
  function fatal(msg) {
    var f = $("fatal");
    if (f) { f.style.display = "block"; clear(f); f.appendChild(document.createTextNode(msg)); }
    toast(msg, true);
  }

  /* ---------- Snapshot accessors ---------- */
  function profile() { return (STATE && STATE.profile) || {}; }
  function econ() { return profile().economy || {}; }
  function tree(key) {
    return (STATE && STATE[key]) || { key: key, sp: 0, allocated: [], nodes: [], bonuses: { stats: {}, perks: [] } };
  }
  function feats() { return (STATE && STATE.feats) || []; }
  function featById(id) {
    var fs = feats();
    for (var i = 0; i < fs.length; i++) if (fs[i].id === id) return fs[i];
    return null;
  }
  function featName(id) { var f = featById(id); return f ? f.name : String(id); }
  function featProgress(id) {
    var f = featById(id);
    if (f && f.progress) return f.progress;
    var un = (profile().featsUnlocked || []).indexOf(id) >= 0;
    return { unlocked: un, current: 0, target: (f && f.target) || 1 };
  }
  function nodeById(key, id) {
    var ns = tree(key).nodes || [];
    for (var i = 0; i < ns.length; i++) if (ns[i].id === id) return ns[i];
    return null;
  }
  function canAlloc(n) {
    var c = n.canAllocate;
    if (c && typeof c === "object") return !!c.ok;
    return !!c;
  }
  function canRefund(n) {
    var c = n.canRefund;
    if (c && typeof c === "object") return !!c.ok;
    return !!c;
  }
  function allocObj(n, field) {
    var c = n[field];
    if (c && typeof c === "object") return c;
    return { ok: !!c, reason: "" };
  }

  /* ---------- Actions ---------- */
  function doAction(action, treeKey, nodeId, creds, done) {
    creds = creds || {};
    api("POST", "/api/rpg/action", {
      token: TOKEN,
      action: action,
      treeKey: treeKey || "",
      nodeId: nodeId || "",
      username: creds.username || "",
      password: creds.password || ""
    }, function (st, j) {
      if (st === 200 && j && j.ok) {
        toast(action + " - OK");
        if (j.snapshot) { STATE = j.snapshot; renderAll(); }
      } else {
        toast("Failed: " + (j && j.reason ? j.reason : "HTTP " + st), true);
      }
      if (done) done();
    });
  }
  function quickAction(key, n) {
    var ui = UI[key];
    if (ui.busy) return;
    ui.busy = true;
    doAction(n.allocated ? "refund" : "allocate", key, n.id, null, function () { ui.busy = false; });
  }
  /* Inspector Allocate/Refund/Respec share the same per-tree busy gate as
     quickAction so one in-flight action blocks every other trigger. */
  function inspAction(key, action, nodeId) {
    var ui = UI[key];
    if (ui.busy) return;
    ui.busy = true;
    doAction(action, key, nodeId, null, function () { ui.busy = false; });
  }
  function loadState() {
    if (!TOKEN) {
      fatal("No session token in URL (?t=...). Open this page through the in-game /rpg link.");
      return;
    }
    api("GET", "/api/rpg/state?t=" + encodeURIComponent(TOKEN), null, function (st, j) {
      if (st === 200 && j && j.ok) {
        STATE = j.snapshot || {};
        renderAll();
      } else {
        fatal("Session invalid or expired (" + (j && j.reason ? j.reason : "HTTP " + st) + "). Re-open /rpg in game.");
      }
    });
  }

  /* ---------- Stat formatting ---------- */
  function statLabel(k) {
    var m = STAT_META[k];
    return m ? m.label : String(k).replace(/_/g, " ");
  }
  function fmtPctVal(v) {
    var p = Math.round(v * 1000) / 10;
    var s = String(p);
    if (s.indexOf(".") >= 0) s = s.replace(/0+$/, "").replace(/\.$/, "");
    return s + "%";
  }
  function fmtVal(k, v) {
    if (typeof v !== "number") return String(v);
    var m = STAT_META[k];
    var sign = v > 0 ? "+" : "";
    if (m && m.fmt === "pct") return sign + fmtPctVal(v);
    if (m && m.fmt === "int") return sign + Math.round(v) + (m.unit || "");
    if (m && m.fmt === "num") return sign + (Math.round(v * 10) / 10) + (m.unit || "");
    if (Math.abs(v) < 1 && v !== 0) return sign + fmtPctVal(v);
    return sign + v;
  }
  function isTradeoff(k, v) {
    var m = STAT_META[k];
    if (m && m.lowerIsBetter) return v > 0;
    return v < 0;
  }
  function glyphFor(n) {
    var st = n.stats || {};
    for (var k in st) {
      if (!has(st, k)) continue;
      var m = STAT_META[k];
      if (m && GLYPHS[m.icon]) return GLYPHS[m.icon];
      if (GLYPHS[k]) return GLYPHS[k];
    }
    if (n.perk) return GLYPHS.star;
    var kind = n.kind || "core";
    if (kind === "hub") return GLYPHS.gem;
    if (kind === "keystone") return GLYPHS.star;
    if (kind === "notable") return GLYPHS.crown;
    return GLYPHS.dot;
  }

  /* ---------- ARPG stone & burnished-gold emblems ----------
     Multi-tone layered icons drawn with <path>/<circle>/<rect>/<polygon>
     only — zero defs blocks, zero gradients, zero filters (CEF1-safe). */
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
    var GOLD = "#f0b443", AMBER = "#d99b3c", BRONZE = "#8a6a2f", DARK = "#4a3818",
        LIGHT = "#ffe9ad", PALE = "#e8d9b8", INK = "#1a120a",
        RED = "#e04a3f", VENOM = "#9be64c";
    var acc = isZombie ? VENOM : GOLD;
    var acc2 = isZombie ? RED : AMBER;
    // Locked / feat-locked nodes are dimmed by swapping the palette for solid
    // muted tones — never via CSS opacity on the <g>, which forces a CEF1
    // saveLayer re-composite of the whole group.
    if (dimmed) {
      if (isZombie) {
        GOLD = "#7a3f3b"; AMBER = "#572b28"; BRONZE = "#4a5c32"; DARK = "#241110";
        LIGHT = "#996662"; PALE = "#7d5a56";
        acc = "#4a5c32"; acc2 = "#572b28";
      } else {
        GOLD = "#7a684c"; AMBER = "#5e4e38"; BRONZE = "#4a3d2b"; DARK = "#261e13";
        LIGHT = "#948266"; PALE = "#7d6f58";
        acc = "#7a684c"; acc2 = "#5e4e38";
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
        G("4,-6 6,-4 -4,8 -6,6", GOLD, DARK, 0.8);
        P("M-6,6 L4,-6", null, LIGHT, 0.8);
        P("M-2.5,-0.5 L2.5,4.5", null, BRONZE, 2.2);
        C(-5.2, 5.2, 1.3, AMBER, DARK, 0.6);
        break;
      case "crown":
        P("M-6,5 L-6,-3 L-3,0 L0,-6 L3,0 L6,-3 L6,5 Z", GOLD, DARK, 0.8);
        P("M-6,2.6 H6", null, BRONZE, 1.1);
        C(-6, -4.2, 1.1, acc2);
        C(0, -7, 1.2, acc2);
        C(6, -4.2, 1.1, acc2);
        break;
      case "wind":
        P("M-7,-3 H0 A2.6,2.6 0 1 0 -2.6,-5.6", null, GOLD, 1.8);
        P("M-7,0.5 H4 A2.6,2.6 0 1 1 1.4,3.1", null, AMBER, 1.8);
        P("M-7,4 H-1 A2.2,2.2 0 1 1 -3.2,6", null, BRONZE, 1.6);
        C(7, -3, 0.9, acc2);
        C(6, 3.4, 0.9, acc2);
        break;
      case "crystal":
        G("0,-7 5,-1 0,7 -5,-1", acc, DARK, 0.9);
        P("M-5,-1 H5 M0,-7 L0,7", null, LIGHT, 0.9);
        C(0, -1, 1.2, LIGHT);
        break;
      case "shield":
        P("M0,-7 L6,-4 L6,1 C6,5 3,7 0,8 C-3,7 -6,5 -6,1 L-6,-4 Z", GOLD, DARK, 0.9);
        P("M0,-4 V5.5 M-3.2,-0.5 H3.2", null, BRONZE, 1.3);
        C(0, 0.5, 1.4, acc2);
        break;
      case "heart":
        P("M0,7 C-7,2 -7,-5 -2,-5 C0,-5 0,-3 0,-3 C0,-3 0,-5 2,-5 C7,-5 7,2 0,7 Z", acc2, DARK, 0.8);
        C(-2.2, -1.8, 1.2, LIGHT);
        break;
      case "bolt":
        G("2,-8 -4,1 -1,1 -2,8 4,-1 1,-1", GOLD, DARK, 0.7);
        P("M2,-8 L-3,0.5", null, LIGHT, 0.8);
        break;
      case "feather":
        P("M-5,7 C-6,-2 0,-7 7,-7 C7,0 2,6 -5,7 Z", acc, DARK, 0.8);
        P("M-5,7 L5,-5 M-1.5,2.5 L-4,5 M1,-0.5 L-1.5,2", null, LIGHT, 0.9);
        break;
      case "gem":
        G("-5,-4 5,-4 8,0 0,8 -8,0", GOLD, DARK, 0.8);
        P("M-8,0 H8 M-5,-4 L0,0 L5,-4 M0,0 V8", null, LIGHT, 0.8);
        C(0, 0, 1.3, acc2);
        break;
      case "star":
        G(starPoints(0, 0, 8, 3.4, 5), GOLD, DARK, 0.7);
        C(0, 0, 2.1, LIGHT);
        C(0, -5.6, 0.9, acc2);
        break;
      case "anchor":
        C(0, -6, 2.1, "none", GOLD, 1.5);
        P("M0,-3.9 V6 M-4,-1 H4 M-6,1.5 A6,6 0 0 0 6,1.5", null, GOLD, 1.7);
        C(0, -6, 1, acc2);
        break;
      case "bio":
        C(0, 0, 5.6, "none", acc, 1.6);
        C(0, 0, 1.7, acc2, DARK, 0.6);
        P("M0,-5.6 V-8.4 M0,5.6 V8.4 M-5.6,0 H-8.4 M5.6,0 H8.4 M-4,-4 L-6,-6 M4,4 L6,6 M4,-4 L6,-6 M-4,4 L-6,6", null, acc, 1.1);
        break;
      case "claw":
        P("M-5,-6 C-3,-2 -3,2 -5,6", null, GOLD, 1.9);
        P("M0,-7 C-1,-2 -1,2 0,7", null, LIGHT, 1.9);
        P("M5,-6 C3,-2 3,2 5,6", null, GOLD, 1.9);
        C(-5, -6, 0.9, acc2);
        C(0, -7, 0.9, acc2);
        C(5, -6, 0.9, acc2);
        break;
      case "human_hub":
        P("M0,-8 L7,-4.5 L7,1 C7,5.5 3.5,8 0,9 C-3.5,8 -7,5.5 -7,1 L-7,-4.5 Z", "#b03a30", DARK, 1);
        P("M0,-5 V6 M-3.5,0.5 H3.5", null, GOLD, 1.7);
        C(0, -8, 1.2, GOLD, DARK, 0.6);
        break;
      case "zombie_hub":
        C(0, 0, 7.2, "#243312", VENOM, 1.3);
        C(0, 0, 3.1, VENOM, DARK, 0.7);
        P("M0,-7.2 V-9.4 M0,7.2 V9.4 M-7.2,0 H-9.4 M7.2,0 H9.4", null, VENOM, 1.2);
        C(0, 0, 1.1, "#eaffd0");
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
        P("M-7,3.5 C-7,-3 -2,-8 3,-8 L7.5,-5 L4,-3 C6.5,-1 6.5,2.5 3,4.5 L-2,4.5 L-4.5,7 L-5.5,3.5 Z", GOLD, DARK, 0.8);
        C(2.2, -4.4, 1.05, INK);
        P("M-7,3.5 L-9.5,5.5 M3,-8 L4.5,-10", null, AMBER, 1.3);
        break;
      case "tower":
        R(-4.2, -6.5, 8.4, 13.5, BRONZE, DARK, 0.9, 1);
        G("-6.2,-6.5 6.2,-6.5 0,-10.5", GOLD, DARK, 0.8);
        P("M-4.2,-2.5 H4.2 M-4.2,0.5 H4.2", null, GOLD, 1);
        R(-1.6, 3, 3.2, 4, INK);
        break;
      case "wings":
        P("M-1,-1.5 C-5,-6 -9.5,-4.5 -8.5,-0.5 C-7.5,2.5 -4,4 -1,3 Z", GOLD, DARK, 0.7);
        P("M1,-1.5 C5,-6 9.5,-4.5 8.5,-0.5 C7.5,2.5 4,4 1,3 Z", AMBER, DARK, 0.7);
        C(0, 0.5, 1.7, acc2, DARK, 0.6);
        P("M0,-2 V4", null, BRONZE, 1);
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

  /* ---------- Respec costs ---------- */
  function respecInfo() {
    var r = (STATE && STATE.respec) || {};
    var lvl = Number(econ().level || 1);
    var fullCost = r.fullCostAp != null ? Number(r.fullCostAp) : (r.fullResetCostAp != null ? Number(r.fullResetCostAp) : 250);
    var nodeCost = r.nodeCostAp != null ? Number(r.nodeCostAp) : 50;
    var freeUntil = r.freeUntilLevel != null ? Number(r.freeUntilLevel) : 10;
    var effFull = (lvl < freeUntil || fullCost <= 0) ? 0 : fullCost;
    var effNode = (lvl < freeUntil || nodeCost <= 0) ? 0 : nodeCost;
    return { lvl: lvl, fullCost: fullCost, nodeCost: nodeCost, freeUntil: freeUntil, effFull: effFull, effNode: effNode };
  }

  /* ---------- BFS all minimum-hop paths from the allocated set ----------
     Level-order BFS from every allocated node (dist 0). Every neighbor found
     at exactly dist[cur] + 1 is recorded as an additional parent, so ALL
     minimum-hop predecessors (left/right/center/top/bottom) are kept. */
  function bfsAllMinPaths(key, targetId) {
    var nodes = tree(key).nodes || [];
    var adj = {}, byId = {}, alloc = {}, i, j;
    for (i = 0; i < nodes.length; i++) {
      byId[nodes[i].id] = nodes[i];
      adj[nodes[i].id] = nodes[i].edges || [];
      if (nodes[i].allocated) alloc[nodes[i].id] = true;
    }
    var result = { edgeSet: {}, nodeSet: {}, paths: [], minSp: 0, hops: 0 };
    if (!byId[targetId]) return result;
    if (alloc[targetId]) {
      result.nodeSet[targetId] = 1;
      result.paths = [[targetId]];
      result.minSp = 0;
      return result;
    }
    var dist = {}, parents = {}, q = [];
    for (var a in alloc) {
      if (!has(alloc, a)) continue;
      dist[a] = 0;
      parents[a] = [];
      q.push(a);
    }
    var targetDist = -1, qi = 0;
    while (qi < q.length) {
      var cur = q[qi++];
      // Once the target's level is known, stop expanding at/beyond it; nodes
      // below that level still run so every equal-hop parent is collected.
      if (targetDist >= 0 && dist[cur] >= targetDist) continue;
      var es = adj[cur] || [];
      for (j = 0; j < es.length; j++) {
        var nb = es[j];
        if (!byId[nb]) continue;
        if (!has(dist, nb)) {
          dist[nb] = dist[cur] + 1;
          parents[nb] = [cur];
          q.push(nb);
          if (nb === targetId && targetDist < 0) targetDist = dist[nb];
        } else if (dist[nb] === dist[cur] + 1) {
          parents[nb].push(cur);
        }
      }
    }
    if (!has(dist, targetId)) return result;
    targetDist = dist[targetId];
    result.hops = targetDist;
    // Backtrack from the target through ALL parents: every node/edge touched
    // here lies on at least one minimum-hop path.
    var edgeSet = {}, nodeSet = {}, stack = [targetId];
    nodeSet[targetId] = 1;
    while (stack.length > 0) {
      var n = stack.pop();
      var ps = parents[n] || [];
      for (i = 0; i < ps.length; i++) {
        var p = ps[i];
        edgeSet[p < n ? p + "|" + n : n + "|" + p] = 1;
        if (!nodeSet[p]) { nodeSet[p] = 1; stack.push(p); }
      }
    }
    result.edgeSet = edgeSet;
    result.nodeSet = nodeSet;
    // Collect up to 6 concrete routes (allocated root -> target).
    var paths = [];
    var MAX_PATHS = 6;
    function backtrack(n, tail) {
      if (paths.length >= MAX_PATHS) return;
      var ps = parents[n] || [];
      if (ps.length === 0) { paths.push(tail.slice()); return; }
      for (var k = 0; k < ps.length && paths.length < MAX_PATHS; k++) {
        backtrack(ps[k], [ps[k]].concat(tail));
      }
    }
    backtrack(targetId, [targetId]);
    result.paths = paths;
    if (paths.length > 0) {
      var minSp = pathSp(key, paths[0]);
      for (i = 1; i < paths.length; i++) {
        var s = pathSp(key, paths[i]);
        if (s < minSp) minSp = s;
      }
      result.minSp = minSp;
    }
    return result;
  }
  /* Compatibility wrapper: first concrete minimum-hop route, or null. */
  function bfsPath(key, targetId) {
    var all = bfsAllMinPaths(key, targetId);
    return (all.paths.length > 0 ? all.paths[0] : null) || null;
  }
  function pathSp(key, path) {
    var sp = 0;
    for (var i = 0; i < path.length; i++) {
      var n = nodeById(key, path[i]);
      if (n && !n.allocated) sp += Number(n.cost || 0);
    }
    return sp;
  }
  function pathNames(key, path) {
    var names = [];
    for (var i = 0; i < path.length; i++) {
      var n = nodeById(key, path[i]);
      names.push(n ? n.name : String(path[i]));
    }
    return names;
  }

  /* ---------- Header ---------- */
  function renderHeader() {
    var p = profile();
    var e = econ();
    var mapEl = $("h-map");
    if (mapEl) {
      var mn = String((STATE && STATE.mapName) || "");
      if (mn) { mapEl.style.display = ""; setText(mapEl, mn); }
      else mapEl.style.display = "none";
    }
    setText("h-name", p.lastName || p.name || p.profileId || "Player");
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
      setText(hb, locked ? "Locked: " + uname : "Guest");
      hb.className = "pill account " + (locked ? "locked" : "guest");
    }
    var as = $("acct-status");
    if (as) {
      as.className = "acct-banner " + (locked ? "locked" : "guest");
      setText(as, locked ? "This profile is locked to account '" + uname + "'." : "Guest profile - register an account to lock it.");
    }
  }

  /* ---------- Geometry helpers ---------- */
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
    // Opaque solid-stone wedges: translucent fills force CEF1 alpha blending
    // over the whole 1000x1000 canvas on every repaint.
    for (i = 0; i < labels.length; i++) {
      svgEl("path", {
        d: wedgePath(i), "class": "sector-wedge",
        fill: isZombieTree ? (i % 2 ? "#180b0c" : "#1f0e10") : (i % 2 ? "#120e0b" : "#16110d")
      }, vp);
    }
    // Carved 8-sided central altar dais behind the hub at (500, 500).
    svgEl("polygon", { points: polyPoints(500, 500, 46, 8, Math.PI / 8), "class": "altar-dais", fill: isZombieTree ? "#1d0c0d" : "#0e0a07", stroke: isZombieTree ? "#7d2c28" : "#6b5230", "stroke-width": 1.5 }, vp);
    // Concentric carved stone altar bands: wide opaque dark track + etched ring.
    var rings = [130, 245, 360, 468];
    for (i = 0; i < rings.length; i++) {
      var rr = rings[i];
      var dashed = rr === 245 || rr === 468;
      svgEl("circle", { cx: 500, cy: 500, r: rr, "class": "altar-band", fill: "none", stroke: isZombieTree ? "#120708" : "#0c0907", "stroke-width": 6 }, vp);
      var ringAttrs = { cx: 500, cy: 500, r: rr, "class": dashed ? "altar-ring-dashed" : "altar-ring", fill: "none", stroke: isZombieTree ? "#752825" : "#5c4527", "stroke-width": 1.6 };
      if (dashed) ringAttrs["stroke-dasharray"] = "7 5";
      svgEl("circle", ringAttrs, vp);
    }
    // 12 radial compass ticks around r = 456..472 (halved from 24 for CEF1).
    for (i = 0; i < 12; i++) {
      var ta = (i * 30) * Math.PI / 180;
      svgEl("line", {
        x1: (500 + 456 * Math.cos(ta)).toFixed(1), y1: (500 + 456 * Math.sin(ta)).toFixed(1),
        x2: (500 + 472 * Math.cos(ta)).toFixed(1), y2: (500 + 472 * Math.sin(ta)).toFixed(1),
        "class": "altar-tick", stroke: isZombieTree ? "#7d2c28" : "#8a6a2f", "stroke-width": i % 3 === 0 ? 2.4 : 1.2
      }, vp);
    }
    // Single clean spoke lines with one diamond stud per spoke at r = 245.
    for (i = 0; i < 4; i++) {
      var sa = (i * 90) * Math.PI / 180;
      svgEl("line", {
        x1: (500 + 40 * Math.cos(sa)).toFixed(1), y1: (500 + 40 * Math.sin(sa)).toFixed(1),
        x2: (500 + 470 * Math.cos(sa)).toFixed(1), y2: (500 + 470 * Math.sin(sa)).toFixed(1),
        "class": "spoke", stroke: isZombieTree ? "#4d1b19" : "#3a2d18", "stroke-width": 1
      }, vp);
      svgEl("polygon", {
        points: diamondPoints(500 + 245 * Math.cos(sa), 500 + 245 * Math.sin(sa), 3.6),
        "class": "altar-stud", fill: isZombieTree ? "#a33832" : "#8a6a2f", stroke: isZombieTree ? "#4d1917" : "#4a3818", "stroke-width": 0.8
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
        var t2 = svgEl("text", { x: x.toFixed(0), y: (y + 22).toFixed(0), "text-anchor": "middle", "class": "sector-sub", fill: isZombieTree ? "#7d3935" : "#5e4c36", "font-size": "11" }, vp);
        t2.appendChild(document.createTextNode(a + " / " + c + " allocated"));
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
        var groove = svgEl("line", { x1: n.x, y1: n.y, x2: byId[b].x, y2: byId[b].y, "class": "edge-groove", stroke: "#070504", "stroke-width": 5 }, vp);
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
      if (st === "allocated") haloColor = key === "zombie" ? "#e04a3f" : "#f0b443";
      else haloColor = key === "zombie" ? "#9be64c" : "#d99b3c";
      svgEl("circle", { r: kind === "keystone" ? 40 : 24, "class": "halo", fill: haloColor, "fill-opacity": "0.14", "pointer-events": "none" }, g);
    }
    // Recessed stone well + outer bezel ring of the forged socket.
    svgEl("circle", { r: rOut + 4, "class": "socket-well", fill: "#0a0705", stroke: "#241a0e", "stroke-width": 1.5 }, g);
    svgEl("circle", { r: rOut + 6, "class": "outer-ring", fill: "none" }, g);
    // Tiered forged housing + inner bezel ring.
    var shape;
    if (kind === "hub") shape = svgEl("polygon", { points: polyPoints(0, 0, 29, 8, Math.PI / 8), "class": "shape" }, g);
    else if (kind === "keystone") shape = svgEl("polygon", { points: starPoints(0, 0, 32, 22, 8), "class": "shape" }, g);
    else if (kind === "notable") shape = svgEl("polygon", { points: polyPoints(0, 0, 20, 8, Math.PI / 8), "class": "shape" }, g);
    else shape = svgEl("circle", { r: 14, "class": "shape" }, g);
    var innerR = kind === "hub" ? 22 : kind === "keystone" ? 21 : kind === "notable" ? 15 : 11;
    svgEl("circle", { r: innerR, "class": "bezel-inner", fill: key === "zombie" ? "#180b0c" : "#14100b", stroke: key === "zombie" ? "#8c2f28" : "#8a6a2f", "stroke-width": 1.2 }, g);
    // Specular bevel highlight arc (opaque stroke — no alpha compositing).
    svgEl("path", { d: bevelArc(rOut - 1), "class": "bevel-hi", fill: "none", stroke: key === "zombie" ? "#9e4842" : "#a68a58", "stroke-width": 1.2, "stroke-linecap": "round" }, g);
    // Multi-tone layered RPG emblem in the socket; locked nodes get a muted
    // palette instead of a group opacity saveLayer.
    var escale = kind === "hub" ? 1.25 : kind === "keystone" ? 1.2 : kind === "notable" ? 0.95 : 0.72;
    var emblemGrp = svgEl("g", { "class": "emblem-grp", transform: "scale(" + escale + ")" }, g);
    drawEmblem(emblemGrp, emblemKeyFor(n, key), key === "zombie", st === "locked" || st === "featlocked");
    // Engraved stone nameplate.
    var lg = svgEl("g", { "class": "node-label-group", display: "none", transform: "translate(0," + (rOut + 9) + ")" }, g);
    var nm = String(n.name || n.id);
    var tw = nm.length * 6.3 + 12;
    svgEl("rect", { x: (-tw / 2).toFixed(1), y: 0, width: tw.toFixed(1), height: 15, rx: 1, "class": "node-label-bg", fill: "#110c08", "fill-opacity": "0.94", stroke: "#6b5230" }, lg);
    var tx = svgEl("text", { x: 0, y: 11, "text-anchor": "middle", "class": "node-label-text", fill: "#e8d9b8", "font-size": "10.5" }, lg);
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

  /* ---------- Hover FX (edges path highlight + dim) ---------- */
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

  /* ---------- Inspector ---------- */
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

  /* ---------- Feats & career ---------- */
  function renderFeats() {
    var p = profile();
    var c = p.career || {};
    var tiles = $("career-tiles");
    if (tiles) {
      clear(tiles);
      for (var i = 0; i < CAREER_TILES.length; i++) {
        var label = CAREER_TILES[i][0], k = CAREER_TILES[i][1], v;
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
          var b = el("button", "chip" + (nm === FEAT_FILTER ? " active" : ""), ff, capFirst(nm));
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
      if (unlocked) el("span", "unl", head, "UNLOCKED");
      el("div", "fdesc", card, f.desc || "");
      el("div", "fprog", card, "progress " + cur + " / " + tgt + "  |  +" + (f.bonusSp || 0) + " SP (" + (f.tree || "both") + ")");
      var bar = el("div", "bar gold", card);
      var fill = el("div", null, bar);
      fill.style.width = Math.max(0, Math.min(100, (cur / tgt) * 100)) + "%";
    }
    if (!fs.length) el("div", "insp-desc", list, "No feats defined.");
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
    var toggle = $("lb-toggle");
    if (toggle) {
      clear(toggle);
      for (var i = 0; i < LB_METRICS.length; i++) {
        (function (k, label) {
          var b = el("button", k === LB_METRIC ? "active" : "", toggle, label);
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
        name: selfName || "You", profileId: selfId, level: econ().level || 1,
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
    el("th", null, hr, "Player");
    el("th", null, hr, "Level");
    var ml = "Value";
    for (var m = 0; m < LB_METRICS.length; m++) if (LB_METRICS[m][0] === LB_METRIC) ml = LB_METRICS[m][1];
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
      if (isSelf) el("span", "you-tag", nameTd, " (you)");
      el("td", null, tr, String(Number(e.level || 1)));
      el("td", null, tr, fmtNum(lbValue(LB_METRIC, e)));
    }
  }

  /* ---------- Tabs ---------- */
  function showTab(name) {
    ACTIVE_TAB = name;
    for (var i = 0; i < TABS.length; i++) {
      var pane = $("tab-" + TABS[i]);
      if (pane) {
        // Keep the per-tree theme class on the pane; only the active flag moves.
        var themeCls = TABS[i] === "human" ? " theme-human" : (TABS[i] === "zombie" ? " theme-zombie" : "");
        pane.className = "tabpane" + themeCls + (TABS[i] === name ? " active" : "");
      }
    }
    var btns = document.getElementsByTagName("button");
    for (var j = 0; j < btns.length; j++) {
      var d = btns[j].getAttribute("data-tab");
      if (d) btns[j].className = "tab" + (d === name ? " active" : "");
    }
    document.body.className = (name === "zombie" ? "mode-zombie" : "mode-human");
    // Lazy tree rendering: a dirty hidden tree builds only when switched to.
    if ((name === "human" || name === "zombie") && DIRTY_TREE[name] && STATE) {
      renderTree(name);
      renderInspector(name);
      DIRTY_TREE[name] = false;
    }
  }

  /* ---------- Tree toolbar controls (bound to markup already in the page) ---------- */
  function initControls(key) {
    var ui = UI[key];
    var svg = $("svg-" + key);
    var s = $("search-" + key);
    if (s) {
      var deb = null;
      on(s, "input", function () {
        if (s.parentNode) s.parentNode.className = s.value ? "search-box has-q" : "search-box";
        if (deb) clearTimeout(deb);
        deb = setTimeout(function () {
          ui.search = String(s.value || "").toLowerCase();
          applyHoverFx(key);
          updateLabels(key);
        }, 120);
      });
    }
    var cb = $("search-clear-" + key);
    if (cb && s) {
      on(cb, "click", function () {
        s.value = "";
        if (s.parentNode) s.parentNode.className = "search-box";
        ui.search = "";
        applyHoverFx(key);
        updateLabels(key);
      });
    }
    var f = $("filters-" + key);
    if (f) {
      var fbs = f.getElementsByTagName("button");
      for (var i = 0; i < fbs.length; i++) {
        (function (b) {
          var nm = b.getAttribute("data-filter");
          if (!nm) return;
          on(b, "click", function () {
            ui.filter = nm;
            for (var j = 0; j < fbs.length; j++) {
              fbs[j].className = "chip" + (fbs[j].getAttribute("data-filter") === nm ? " active" : "");
            }
            applyHoverFx(key);
            updateLabels(key);
          });
        })(fbs[i]);
      }
    }
    var lb = $("lbl-" + key);
    if (lb) {
      on(lb, "click", function () {
        ui.lblMode = ui.lblMode === "auto" ? "all" : ui.lblMode === "all" ? "min" : "auto";
        setText(lb, "Labels: " + capFirst(ui.lblMode));
        updateLabels(key);
      });
    }
    if (!svg) return;
    var btns = document.getElementsByTagName("button");
    for (var k = 0; k < btns.length; k++) {
      var b = btns[k];
      if (b.getAttribute("data-key") !== key || !b.getAttribute("data-zoom")) continue;
      (function (btn, mode) {
        on(btn, "click", function () {
          var rect = svg.getBoundingClientRect();
          if (mode === "reset") {
            VIEWS[key] = { x: 0, y: 0, w: 1000, h: 1000 };
            applyView(key);
          } else {
            zoomAt(key, rect.left + rect.width / 2, rect.top + rect.height / 2, mode === "in" ? 0.8 : 1.25);
          }
        });
      })(b, b.getAttribute("data-zoom"));
    }
  }

  /* ---------- Canvas wheel/drag ---------- */
  function wireCanvas(key) {
    var svg = $("svg-" + key);
    if (!svg) return;
    var d = DRAG[key];
    var wheelEv = ("onwheel" in document) ? "wheel" : "mousewheel";
    on(svg, wheelEv, function (e) {
      e = e || window.event;
      var dy = 0;
      if (e.deltaY != null) dy = e.deltaY;
      else if (e.wheelDelta != null) dy = -e.wheelDelta;
      else if (e.detail != null) dy = e.detail;
      // Coalesce rapid wheel ticks into one zoomAt per animation frame;
      // CEF1 re-rasterizes on every viewBox-less transform change, so
      // burst scrolling must not queue dozens of zoom passes.
      d.wheelFactor *= (dy > 0 ? 1.15 : 0.87);
      d.wheelX = e.clientX;
      d.wheelY = e.clientY;
      if (d.wheelRafId == null) {
        d.wheelRafId = raf(function () {
          d.wheelRafId = null;
          zoomAt(key, d.wheelX, d.wheelY, d.wheelFactor);
          d.wheelFactor = 1;
        });
      }
      if (e.preventDefault) e.preventDefault();
      return false;
    });
    // Kill native SVG/image drag ghosting.
    on(svg, "dragstart", function (e) {
      e = e || window.event;
      if (e.preventDefault) e.preventDefault();
      return false;
    });
    on(svg, "mousedown", function (e) {
      e = e || window.event;
      var btn = e.button != null ? e.button : (e.which || 1);
      if (btn === 0 || btn === 1) { if (e.preventDefault) e.preventDefault(); }
      d.active = true; d.moved = false;
      d.sx = e.clientX; d.sy = e.clientY;
      d.vx = VIEWS[key].x; d.vy = VIEWS[key].y;
      // Cache the layout rect ONCE per drag — never call getBoundingClientRect()
      // inside mousemove (it forces layout on every mouse event in CEF1).
      var rect = svg.getBoundingClientRect();
      d.rectW = rect.width || 1;
      d.rectH = rect.height || 1;
      d.pxToSvg = VIEWS[key].w / Math.min(d.rectW, d.rectH);
      d.dx = 0; d.dy = 0;
      d.rafId = null;
    });
    on(window, "mousemove", function (e) {
      if (!d.active) return;
      e = e || window.event;
      var dxPx = e.clientX - d.sx, dyPx = e.clientY - d.sy;
      d.dx = dxPx; d.dy = dyPx;
      if (Math.abs(dxPx) + Math.abs(dyPx) > 4 && !d.moved) {
        d.moved = true;
        svg.setAttribute("class", "tree-svg dragging");
        UI[key].hover = null;
        showTip(key, false);
      }
      if (d.moved && d.rafId == null) {
        // Coalesce pan updates to one per animation frame.
        d.rafId = raf(function () {
          d.rafId = null;
          if (!d.active) return;
          var v = VIEWS[key];
          VIEWS[key] = clampView({
            x: d.vx - d.dx * d.pxToSvg,
            y: d.vy - d.dy * d.pxToSvg,
            w: v.w, h: v.h
          });
          applyView(key);
        });
      }
    });
    on(window, "mouseup", function () {
      // No drag in progress: skip every SVG class / view mutation — writing
      // the class attribute on each mouseup forces a CEF1 re-raster even
      // though nothing changed.
      if (!d.active) return;
      if (d.rafId != null) {
        cancelRaf(d.rafId);
        d.rafId = null;
      }
      if (d.wheelRafId != null) {
        cancelRaf(d.wheelRafId);
        d.wheelRafId = null;
        d.wheelFactor = 1;
      }
      if (d.moved) {
        var v = VIEWS[key];
        VIEWS[key] = clampView({
          x: d.vx - d.dx * d.pxToSvg,
          y: d.vy - d.dy * d.pxToSvg,
          w: v.w, h: v.h
        });
        applyView(key);
      }
      d.active = false;
      svg.setAttribute("class", "tree-svg");
      setTimeout(function () { d.moved = false; }, 0);
    });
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
            inp.type = inp.type === "password" ? "text" : "password";
            setText(b, inp.type === "password" ? "Show" : "Hide");
          }
        });
      })(toggles[m]);
    }
  }

  /* ---------- Render all ---------- */
  function renderAll() {
    DIRTY_TREE.human = true;
    DIRTY_TREE.zombie = true;
    renderHeader();
    // Only the visible tree rebuilds now; the hidden one stays dirty and is
    // rendered lazily on the next showTab() switch.
    for (var i = 0; i < KEYS.length; i++) {
      if (KEYS[i] === ACTIVE_TAB) {
        renderTree(KEYS[i]);
        renderInspector(KEYS[i]);
        DIRTY_TREE[KEYS[i]] = false;
      }
    }
    renderFeats();
    renderLeaderboard();
  }

  /* ---------- Init ---------- */
  function init() {
    var btns = document.getElementsByTagName("button");
    for (var i = 0; i < btns.length; i++) {
      (function (b) {
        var d = b.getAttribute("data-tab");
        if (d) on(b, "click", function () { showTab(d); });
      })(btns[i]);
    }
    // tb-human / tb-zombie / tb-feats are badge spans INSIDE the data-tab
    // buttons handled by the loop above — their clicks bubble up to the
    // button, so binding them again fired showTab() twice per click.
    // h-account has no data-tab attribute, so it keeps its own binding.
    on($("h-account"), "click", function () { showTab("account"); });
    on($("btn-refresh"), "click", function () { doAction("refresh", "", ""); });
    for (var k = 0; k < KEYS.length; k++) {
      initControls(KEYS[k]);
      wireCanvas(KEYS[k]);
    }
    wireAccount();
    on(document, "keydown", function (e) {
      e = e || window.event;
      var kc = e ? (e.key || e.keyCode) : null;
      if (kc === "Escape" || kc === 27) {
        for (var i = 0; i < KEYS.length; i++) {
          var kk = KEYS[i];
          UI[kk].hover = null;
          UI[kk].sel = null;
          UI[kk].search = "";
          var si = $("search-" + kk);
          if (si) {
            si.value = "";
            if (si.parentNode) si.parentNode.className = "search-box";
          }
          showTip(kk, false);
          if (kk === ACTIVE_TAB) {
            renderTree(kk);
            renderInspector(kk);
            DIRTY_TREE[kk] = false;
          } else {
            DIRTY_TREE[kk] = true;
          }
        }
      }
    });
    loadState();
  }
  if (window.addEventListener) window.addEventListener("load", init);
  else if (window.attachEvent) window.attachEvent("onload", init);
})();
