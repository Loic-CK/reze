#!/usr/bin/env python3
"""Tests for the RPG web UI frontend: CEF1 safety, ES5 syntax, BFS, and themes."""

import json
import os
import re
import subprocess
import sys
import tempfile
import unittest

TESTS_DIR = os.path.dirname(os.path.abspath(__file__))
if TESTS_DIR not in sys.path:
    sys.path.insert(0, TESTS_DIR)

from test_rpg_web_ui import (  # noqa: E402
    REPO_ROOT,
    RPG_CSS_PATHS,
    RPG_JS_PATHS,
    FastDLWebUITestBase,
    read_rpg_sources,
)


class FastDLWebUIFrontendTest(FastDLWebUITestBase):
    def test_rpg_page_ui_ux_and_js_syntax(self):
        status, _headers, raw = self.request("GET", "/rpg?t=test")
        self.assertEqual(status, 200)
        html = raw.decode("utf-8")
        # CSS & JS placeholders must be inlined at serve time
        self.assertNotIn("/* __INLINE_CSS__ */", html)
        self.assertNotIn("/* __INLINE_JS__ */", html)

        js_src = read_rpg_sources(RPG_JS_PATHS)
        all_ui_src = html + "\n" + js_src
        self.assertIn("Authorization\", \"Bearer \" + authToken", js_src)
        self.assertIn("window.location.hash", js_src)
        self.assertNotIn("/api/rpg/state?t=", js_src)
        self.assertNotIn("token: TOKEN", js_src)
        with open(
            os.path.join(REPO_ROOT, "native", "scripts", "addons", "rpg", "web.js"),
            "r",
            encoding="utf-8",
        ) as fh:
            web_bridge = fh.read()
        self.assertIn(
            "isPrivateHost(originHost(dlOrigin))",
            web_bridge,
            "sv_downloadurl must not redirect RPG sessions to a public CDN",
        )
        # Every stat key configured in configs/reze/rpg.json should have metadata in STAT_META
        with open(os.path.join(REPO_ROOT, "configs", "reze", "rpg.json"), "r", encoding="utf-8") as fh:
            rpg_cfg = json.load(fh)
        stat_keys = set()
        for tree_key in ("human", "zombie"):
            for node in rpg_cfg.get("trees", {}).get(tree_key, []):
                stat_keys.update(node.get("stats", {}).keys())
        self.assertGreater(len(stat_keys), 0)
        for skey in sorted(stat_keys):
            self.assertIn(skey, all_ui_src, f"missing stat key {skey!r} in rpg_tree UI")

        # UI/UX features & snapshot wiring fixes present
        for marker in (
            "nextLevelXp",
            "accountLocked",
            "fullCostAp",
            "bosses",
            "viewport-",
            "bfsAllMinPaths",
            "tree-tooltip",
            "tree-search",
            "canvas-legend",
            "lbl-toggle",
        ):
            self.assertIn(marker, all_ui_src, marker)

        # Strict XSS-safe DOM builders (zero innerHTML) & valid JS syntax
        self.assertNotIn(".innerHTML", js_src)
        self.assertNotIn("innerHTML", js_src)
        for js_path in RPG_JS_PATHS:
            chk = subprocess.run(["node", "--check", js_path], capture_output=True, text=True)
            self.assertEqual(chk.returncode, 0, f"{js_path}: {chk.stderr}")

    def test_rpg_page_cef1_crash_safety(self):
        # CEF1 (the Chromium build embedded in the CS 1.6 client) hard-crashes
        # on SVG <filter> primitives, and does not support CSS
        # filter/backdrop-filter, CSS custom properties (var(--...)), or CSS
        # grid. The /rpg page must ship none of those, and the two skill trees
        # rendered into one page need per-tree unique SVG <defs> gradient IDs.
        status, _headers, raw = self.request("GET", "/rpg?t=test")
        self.assertEqual(status, 200)
        html = raw.decode("utf-8")

        css_src = read_rpg_sources(RPG_CSS_PATHS)
        js_src = read_rpg_sources(RPG_JS_PATHS)
        # The legacy entry points remain inlined; component assets are served above.
        with open(RPG_CSS_PATHS[0], "r", encoding="utf-8") as fh:
            self.assertIn(fh.read(), html)
        with open(RPG_JS_PATHS[0], "r", encoding="utf-8") as fh:
            self.assertIn(fh.read(), html)

        # --- Zero SVG filter crash triggers in the served HTML and JS ---
        for src, name in ((html, "served html"), (js_src, "RPG scripts")):
            self.assertNotIn("<filter", src, name)
            self.assertNotIn('svgEl("filter"', src, name)
            self.assertNotIn("svgEl('filter'", src, name)
            self.assertNotIn('createElementNS(SVGNS, "filter"', src, name)
            for prim in ("feGaussianBlur", "feMerge", "feMergeNode", "feDropShadow"):
                self.assertNotIn(prim, src, f"{prim} in {name}")
            self.assertNotIn('filter="url(', src, name)
            self.assertNotIn('filter: "url(', src, name)
            self.assertNotIn("filter: 'url(", src, name)

        # --- Zero CSS filter / backdrop-filter declarations in rpg_tree.css
        #     and in the served HTML <style> block. The regex is anchored on
        #     CSS declarations so class names like .filter-chips or attributes
        #     like data-filter="all" do NOT false-match. ---
        style_blocks = re.findall(r"<style[^>]*>(.*?)</style>", html,
                                  re.DOTALL | re.IGNORECASE)
        self.assertTrue(style_blocks, "served /rpg page must inline a <style> block")
        html_css = "\n".join(style_blocks)
        filter_decl_re = re.compile(
            r"(?:^|[;{]\s*)(?:-webkit-)?(?:backdrop-)?filter\s*:",
            re.MULTILINE | re.IGNORECASE)
        filter_trans_re = re.compile(r"transition\s*:[^;]*\bfilter\b", re.IGNORECASE)
        for src, name in ((css_src, "RPG styles"), (html_css, "served <style>")):
            m = filter_decl_re.search(src)
            self.assertIsNone(m, f"CSS filter/backdrop-filter declaration in {name}: "
                                 f"{m.group(0).strip()!r}" if m else name)
            m = filter_trans_re.search(src)
            self.assertIsNone(m, f"transition animates the filter property in {name}: "
                                 f"{m.group(0).strip()!r}" if m else name)

        # --- CEF1 CSS compatibility in rpg_tree.css ---
        self.assertNotIn("var(--", css_src, "CSS custom properties unsupported by CEF1")
        m = re.search(r"display\s*:\s*grid\b", css_src)
        self.assertIsNone(m, f"display: grid unsupported by CEF1: {m.group(0)!r}" if m
                          else "display: grid unsupported by CEF1")
        self.assertNotIn("grid-template-columns", css_src)

        # --- Zero SVG gradients in the tree renderer: node halos are flat
        #     translucent <circle> fills and the CSS .canvas-stage paints the
        #     backdrop, so CEF1 never evaluates an SVG gradient shader and no
        #     per-tree <defs> ID collisions are possible at all. ---
        for src, name in ((js_src, "RPG scripts"), (html, "served html")):
            self.assertNotIn("radialGradient", src, name)
            self.assertNotIn("linearGradient", src, name)
            self.assertNotIn("url(#", src, name)
        self.assertNotIn("<defs", js_src, "RPG scripts must not emit a <defs> block")
        self.assertNotIn("makeGlow(", js_src)

    def test_rpg_page_multipath_and_drag_perf(self):
        """Multi-min-path BFS, transform-based pan/zoom, rAF drag coalescing,
        and perk ability labels in the /rpg tree UI."""
        status, _headers, raw = self.request("GET", "/rpg?t=test")
        self.assertEqual(status, 200)
        html = raw.decode("utf-8")
        js_src = read_rpg_sources(RPG_JS_PATHS)
        css_src = read_rpg_sources(RPG_CSS_PATHS)
        with open(RPG_JS_PATHS[0], "r", encoding="utf-8") as fh:
            self.assertIn(fh.read(), html)
        with open(RPG_CSS_PATHS[0], "r", encoding="utf-8") as fh:
            self.assertIn(fh.read(), html)

        # --- 1. All-minimum-paths BFS helper + its UI wiring ---
        self.assertIn("function bfsAllMinPaths(key, targetId)", js_src)
        self.assertIn("function bfsPath(key, targetId)", js_src)  # compat wrapper
        self.assertIn("parents[nb].push(cur)", js_src)  # multi-parent collection
        self.assertIn('"edge path"', js_src)   # every min-path edge highlighted
        self.assertIn('" path-step"', js_src)  # every min-path node highlighted
        self.assertIn("Min paths (", js_src)
        self.assertIn("more routes", js_src)

        # --- 2. Pan/zoom via viewport <g> transform, never via viewBox mutation ---
        self.assertIn('"viewport-" + key', js_src)
        self.assertIn('vp.setAttribute("transform"', js_src)
        self.assertNotIn('setAttribute("viewBox"', js_src)
        self.assertIn("translate(", js_src)
        # CEF1 drag-lag fixes: cached rect + rAF coalescing + drag guards.
        self.assertIn("d.pxToSvg", js_src)
        self.assertIn("Math.min(d.rectW, d.rectH)", js_src)
        self.assertIn("requestAnimationFrame", js_src)
        self.assertIn("webkitRequestAnimationFrame", js_src)
        self.assertIn("cancelRaf(d.rafId)", js_src)
        self.assertIn("if (DRAG[key].active) return;", js_src)
        self.assertIn('"dragstart"', js_src)
        self.assertNotIn('width: 2600', js_src)  # giant backdrop rect removed
        self.assertIn('"fill-opacity": "0.14"', js_src)  # flat halo circles
        self.assertIn(".tree-svg.dragging .node", css_src)
        self.assertIn(".tree-svg.dragging .sector-label", css_src)
        # Selection/search/filter must not rebuild the whole SVG DOM.
        self.assertIn("applyHoverFx(key);\n        updateLabels(key);", js_src)

        # --- 3. Perk ability labels + armor_shred percent formatting ---
        self.assertIn("var PERK_INFO = {", js_src)
        for perk, title in (
            ("adrenaline_surge", "Adrenaline Surge"),
            ("blood_rush", "Blood Rush"),
            ("plague_lord", "Plague Lord"),
        ):
            self.assertIn(perk + ': { name: "' + title + '"', js_src)
        self.assertIn("Ability: ", js_src)
        self.assertNotIn("Perk: ", js_src)  # raw perk IDs are never rendered
        self.assertIn('armor_shred: { label: "Armor Shred", fmt: "pct"', js_src)

        # --- 4. Pure ES5 / CEF1 lexical safety + valid syntax ---
        self.assertNotIn("=>", js_src)
        self.assertIsNone(re.search(r"\blet\s", js_src), "let keyword in rpg_tree.js")
        self.assertIsNone(re.search(r"\bconst\s", js_src), "const keyword in rpg_tree.js")
        self.assertNotIn("`", js_src, "template literal in rpg_tree.js")
        self.assertNotIn("innerHTML", js_src)
        for js_path in RPG_JS_PATHS:
            chk = subprocess.run(["node", "--check", js_path], capture_output=True, text=True)
            self.assertEqual(chk.returncode, 0, f"{js_path}: {chk.stderr}")

        # --- 5. Functional check of bfsAllMinPaths on a diamond graph ---
        # a(allocated) -> b -> d and a -> c -> d are both 2-hop minimum routes;
        # e is unreachable. Extract the pure functions and run them under node.
        harness = r'''
var fs = require("fs");
var src = fs.readFileSync(process.argv[2], "utf8");
function extract(name) {
  var idx = src.indexOf("function " + name + "(");
  if (idx < 0) throw new Error("missing function " + name);
  var start = src.indexOf("{", idx), depth = 0;
  for (var j = start; j < src.length; j++) {
    var ch = src.charAt(j);
    if (ch === "{") depth++;
    else if (ch === "}") { depth--; if (depth === 0) return src.slice(idx, j + 1); }
  }
  throw new Error("unbalanced braces in " + name);
}
var code = ["has", "tree", "nodeById", "pathSp", "pathNames",
            "bfsAllMinPaths", "bfsPath"].map(extract).join("\n");
var DATA = { key: "human", sp: 0, allocated: ["a"], nodes: [
  { id: "a", name: "A", allocated: true, cost: 0, edges: ["b", "c"] },
  { id: "b", name: "B", cost: 2, edges: ["d"] },
  { id: "c", name: "C", cost: 5, edges: ["d"] },
  { id: "d", name: "D", cost: 3, edges: [] },
  { id: "e", name: "E", cost: 1, edges: [] }
], bonuses: { stats: {}, perks: [] } };
eval(code);
tree = function () { return DATA; };
var all = bfsAllMinPaths("human", "d");
var single = bfsAllMinPaths("human", "b");
var none = bfsAllMinPaths("human", "e");
var selfAlloc = bfsAllMinPaths("human", "a");
console.log(JSON.stringify({
  paths: all.paths, hops: all.hops, minSp: all.minSp,
  edges: Object.keys(all.edgeSet).sort(),
  nodes: Object.keys(all.nodeSet).sort(),
  wrap: bfsPath("human", "d"),
  singlePaths: single.paths, singleHops: single.hops,
  nonePaths: none.paths.length,
  selfPaths: selfAlloc.paths
}));
'''
        with tempfile.NamedTemporaryFile("w", suffix=".js", delete=False) as fh:
            fh.write(js_src)
            combined_js_path = fh.name
        self.addCleanup(os.unlink, combined_js_path)
        with tempfile.NamedTemporaryFile("w", suffix=".js", delete=False) as fh:
            fh.write(harness)
            harness_path = fh.name
        self.addCleanup(os.unlink, harness_path)
        run = subprocess.run(["node", harness_path, combined_js_path], capture_output=True, text=True)
        self.assertEqual(run.returncode, 0, run.stderr)
        out = json.loads(run.stdout)
        # Both 2-hop routes are collected, with every edge/node on either route.
        self.assertEqual(out["hops"], 2)
        self.assertEqual(sorted(out["paths"]), [["a", "b", "d"], ["a", "c", "d"]])
        self.assertEqual(out["edges"], ["a|b", "a|c", "b|d", "c|d"])
        self.assertEqual(out["nodes"], ["a", "b", "c", "d"])
        self.assertEqual(out["minSp"], 5)  # min(2+3 via b, 5+3 via c)
        self.assertEqual(out["wrap"], ["a", "b", "d"])  # bfsPath -> paths[0]
        self.assertEqual(out["singlePaths"], [["a", "b"]])
        self.assertEqual(out["singleHops"], 1)
        self.assertEqual(out["nonePaths"], 0)        # unreachable node
        self.assertEqual(out["selfPaths"], [["a"]])  # already-allocated target

    def test_rpg_page_arpg_stone_gold_theme(self):
        """Style #1 (Dark Fantasy Stone & Burnished Gold): the served /rpg page
        must carry the forged altar backdrop, recessed conduits, socket housings
        and multi-tone emblems (JS is inlined verbatim into the page)."""
        status, _headers, raw = self.request("GET", "/rpg?t=test")
        self.assertEqual(status, 200)
        html = raw.decode("utf-8")
        js_src = read_rpg_sources(RPG_JS_PATHS)
        css_src = read_rpg_sources(RPG_CSS_PATHS)
        for marker in ("drawEmblem", "socket-well", "edge-groove", "altar-band", "bevel-hi"):
            self.assertIn(marker, html + "\n" + js_src + "\n" + css_src, marker)
        # The theme must stay CEF1/ES5 safe: no gradients, defs or filters.
        with open(RPG_JS_PATHS[0], "r", encoding="utf-8") as fh:
            self.assertIn(fh.read(), html)
        for banned in ("<defs", "radialGradient", "linearGradient", "url(#", "makeGlow("):
            self.assertNotIn(banned, js_src)

    def test_rpg_page_theme_switching_and_cef1_perf(self):
        """Human vs. Zombie theme switching keeps the pane theme classes and
        toggles the body mode class, the zombie inspector gets crimson/venom
        medallion colors, trees render lazily per tab, and the CEF1 hot paths
        (diff-cached hover FX, rAF-coalesced wheel zoom, palette-swapped
        dimmed emblems) are wired in rpg_tree.js / rpg_tree.css."""
        status, _headers, raw = self.request("GET", "/rpg?t=test")
        self.assertEqual(status, 200)
        html = raw.decode("utf-8")
        js_src = read_rpg_sources(RPG_JS_PATHS)
        css_src = read_rpg_sources(RPG_CSS_PATHS)
        with open(RPG_JS_PATHS[0], "r", encoding="utf-8") as fh:
            self.assertIn(fh.read(), html)
        with open(RPG_CSS_PATHS[0], "r", encoding="utf-8") as fh:
            self.assertIn(fh.read(), html)

        # --- 1. showTab preserves theme classes + switches body mode class ---
        self.assertIn('var ACTIVE_TAB = "human";', js_src)
        self.assertIn("var DIRTY_TREE = { human: true, zombie: true };", js_src)
        self.assertIn('TABS[i] === "human" ? " theme-human" : (TABS[i] === "zombie" ? " theme-zombie" : "")',
                      js_src)
        self.assertIn('pane.className = "tabpane" + themeCls + (TABS[i] === name ? " active" : "");',
                      js_src)
        self.assertIn('document.body.className = (name === "zombie" ? "mode-zombie" : "mode-human");',
                      js_src)
        # Lazy tree rendering: dirty hidden tree builds only on switch.
        self.assertIn("if ((name === \"human\" || name === \"zombie\") && DIRTY_TREE[name] && STATE) {",
                      js_src)
        self.assertIn("DIRTY_TREE.human = true;", js_src)
        self.assertIn("DIRTY_TREE.zombie = true;", js_src)
        self.assertIn("if (KEYS[i] === ACTIVE_TAB) {", js_src)

        # --- 2. renderInspector branches on Sticker Drop human/zombie colors ---
        self.assertIn('var isZ = key === "zombie";', js_src)
        self.assertIn('st === "allocated" ? (isZ ? "#ff208b" : "#c7ff38")', js_src)
        self.assertIn('st === "allocated" ? (isZ ? "#ff8dc4" : "#f6f3e8")', js_src)
        self.assertIn('st === "allocatable" ? (isZ ? "#c7ff38" : "#27cce5")', js_src)
        self.assertIn('fill: isZ ? (st === "allocated" ? "#291338" : "#160c24")', js_src)
        self.assertIn('drawEmblem(inspEmblem, emblemKeyFor(n, key), isZ, st === "locked" || st === "featlocked");',
                      js_src)
        for legacy_hex in (
            "#f0b443", "#d99b3c", "#8a6a2f", "#4a3818", "#ffe9ad", "#e8d9b8",
            "#1a120a", "#16110d", "#0e0a07", "#6b5230", "#5c4527", "#752825",
            "#4d1b19", "#3a2d18", "#110c08",
        ):
            self.assertNotIn(legacy_hex, js_src.lower(), f"legacy hex {legacy_hex} remained in RPG JS")

        # --- 2b. DESIGN-03 ARIA & semantics ---
        for marker in (
            'class="skip-link" href="#main-content"',
            'id="main-content" tabindex="-1"',
            'id="toast" class="toast" role="status" aria-live="polite"',
            'id="fatal" class="fatal" role="alert"',
            'role="tabpanel" aria-labelledby="tabbtn-human"',
            'role="tabpanel" aria-labelledby="tabbtn-zombie"',
            'role="tabpanel" aria-labelledby="tabbtn-feats"',
            'role="tabpanel" aria-labelledby="tabbtn-lb"',
            'role="tabpanel" aria-labelledby="tabbtn-account"',
            'id="svg-human" class="tree-svg" viewBox="0 0 1000 1000" preserveAspectRatio="xMidYMid meet" role="img"',
            'id="svg-zombie" class="tree-svg" viewBox="0 0 1000 1000" preserveAspectRatio="xMidYMid meet" role="img"',
            'class="lg-shape" viewBox="0 0 20 20" aria-hidden="true"',
            'data-target="reg-pass" aria-controls="reg-pass" aria-pressed="false"',
            'data-target="log-pass" aria-controls="log-pass" aria-pressed="false"',
            'id="h-account" aria-label="',
        ):
            self.assertIn(marker, html, marker)
        self.assertIn('b.setAttribute("aria-pressed", showing ? "true" : "false");', js_src)

        # --- 2c. TRYHARD-04 CEF1-safe i18n (en, es, pt, tr, ro, fr) ---
        self.assertIn('id="lang-select"', html)
        self.assertIn('var LANGS = ["en", "es", "pt", "tr", "ro", "fr"];', js_src)
        self.assertIn("document.documentElement.lang = LANG;", js_src)
        self.assertIn("STAT_LABELS_I18N", js_src)
        for code in ("en", "es", "pt", "tr", "ro", "fr"):
            self.assertIn(f'<option value="{code}">', html)

        # --- 3. CEF1 perf: diff-cached hover FX + rAF-coalesced wheel zoom ---
        self.assertIn("lastCls", js_src)
        self.assertIn("lastGrooveCls", js_src)
        self.assertIn("lastGlow", js_src)
        self.assertIn("lastDim", js_src)
        self.assertIn("if (cls !== r.lastCls)", js_src)
        self.assertIn('rr.g.setAttribute("opacity", "0.22")', js_src)
        self.assertIn('rr.g.removeAttribute("opacity")', js_src)
        self.assertNotIn('setAttribute("opacity", "1")', js_src)
        self.assertIn("wheelRafId", js_src)
        self.assertIn("wheelFactor", js_src)
        self.assertIn("d.wheelFactor *= (dy > 0 ? 1.15 : 0.87);", js_src)
        self.assertIn("zoomAt(key, d.wheelX, d.wheelY, d.wheelFactor);", js_src)
        # Dimmed locked nodes come from a swapped solid palette, not <g> opacity.
        self.assertIn("function drawEmblem(parent, emblemKey, isZombie, dimmed)", js_src)
        self.assertIn('drawEmblem(emblemGrp, emblemKeyFor(n, key), key === "zombie", st === "locked" || st === "featlocked");',
                      js_src)

        # --- 4. CSS theme hooks (land with the rpg_tree.css overhaul) ---
        for sel in (".mode-zombie", ".theme-zombie .insp-card",
                    ".theme-zombie .canvas-stage", ".lg-dot.crimson"):
            self.assertIn(sel, css_src, sel)
        self.assertNotIn("repeating-linear-gradient", css_src)
        self.assertNotIn("inset 0 0 70px", css_src)
        self.assertNotIn(".emblem-grp { opacity:", css_src)

        # --- 5. Still pure ES5 / CEF1-safe / valid syntax ---
        self.assertNotIn("=>", js_src)
        self.assertIsNone(re.search(r"\blet\s", js_src), "let keyword in rpg_tree.js")
        self.assertIsNone(re.search(r"\bconst\s", js_src), "const keyword in rpg_tree.js")
        self.assertNotIn("`", js_src, "template literal in rpg_tree.js")
        self.assertNotIn("innerHTML", js_src)
        for js_path in RPG_JS_PATHS:
            chk = subprocess.run(["node", "--check", js_path], capture_output=True, text=True)
            self.assertEqual(chk.returncode, 0, f"{js_path}: {chk.stderr}")


if __name__ == "__main__":
    unittest.main()
