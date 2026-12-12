"use strict";

function api(method, url, body, cb, authToken) {
  var x = new XMLHttpRequest();
  x.open(method, url, true);
  if (body) x.setRequestHeader("Content-Type", "application/json");
  if (authToken) x.setRequestHeader("Authorization", "Bearer " + authToken);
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
(function () {
  var TOKEN = "";
  var m = /(?:^|&)t=([^&]*)/.exec((window.location.hash || "").replace(/^#/, ""));
  if (m) { try { TOKEN = decodeURIComponent(m[1]); } catch (e) { TOKEN = m[1]; } }
  if (TOKEN && window.history && window.history.replaceState) {
    window.history.replaceState(null, "", window.location.pathname);
  }

  function doAction(action, treeKey, nodeId, creds, done) {
    creds = creds || {};
    api("POST", "/api/rpg/action", {
      action: action,
      treeKey: treeKey || "",
      nodeId: nodeId || "",
      username: creds.username || "",
      password: creds.password || ""
    }, function (st, j) {
      // Session fixation guard: login/register rotate the token server-side.
      // Adopt the fresh token so subsequent requests keep working.
      if (j && typeof j.newToken === "string" && j.newToken !== "") {
        TOKEN = j.newToken;
      }
      if (st === 200 && j && j.ok) {
        toast(action + " - OK");
        if (j.snapshot) { STATE = j.snapshot; renderAll(); }
      } else {
        toast("Failed: " + (j && j.reason ? j.reason : "HTTP " + st), true);
      }
      if (done) done();
    }, TOKEN);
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
      fatal("No session token in URL (#t=...). Open this page through the in-game /rpg link.");
      return;
    }
    api("GET", "/api/rpg/state", null, function (st, j) {
      if (st === 200 && j && j.ok) {
        STATE = j.snapshot || {};
        renderAll();
      } else {
        fatal("Session invalid or expired (" + (j && j.reason ? j.reason : "HTTP " + st) + "). Re-open /rpg in game.");
      }
    }, TOKEN);
  }

  window.doAction = doAction;
  window.quickAction = quickAction;
  window.inspAction = inspAction;
  window.loadState = loadState;
})();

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
