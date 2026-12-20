"use strict";

function showTab(name) {
  if (name === ACTIVE_TAB) return;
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
    if (d) {
      btns[j].className = "tab" + (d === name ? " active" : "");
      btns[j].setAttribute("aria-selected", d === name ? "true" : "false");
    }
  }
  document.body.className = (name === "zombie" ? "mode-zombie" : "mode-human");
  // Lazy tree rendering: a dirty hidden tree builds only when switched to.
  if ((name === "human" || name === "zombie") && DIRTY_TREE[name] && STATE) {
    renderTree(name);
    renderInspector(name);
    DIRTY_TREE[name] = false;
  }
  if (name === "feats" && DIRTY_PANEL.feats && STATE) {
    renderFeats();
  }
  if (name === "lb" && DIRTY_PANEL.lb && STATE) {
    renderLeaderboard();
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
      var mkKey = ui.lblMode === "all" ? "lblAll" : (ui.lblMode === "min" ? "lblMin" : "lblAuto");
      setText(lb, i18n("labelsPrefix") + i18n(mkKey));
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
          VIEWS[key] = { x: -80, y: -80, w: 1160, h: 1160 };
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

function renderAll() {
  DIRTY_TREE.human = true;
  DIRTY_TREE.zombie = true;
  DIRTY_PANEL.feats = true;
  DIRTY_PANEL.lb = true;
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
  if (ACTIVE_TAB === "feats") renderFeats();
  if (ACTIVE_TAB === "lb") renderLeaderboard();
}

/* ---------- Init ---------- */
function init() {
  LANG = detectLang();
  applyLangDom();
  var langSel = $("lang-select");
  if (langSel) on(langSel, "change", function () { setLang(langSel.value); });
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
