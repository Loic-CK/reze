#!/usr/bin/env python3
"""Tests for the ReZE FastDL RPG web UI endpoints (scripts/fastdl.py).

Spins up an ephemeral FastDLServer on 127.0.0.1 with an OS-assigned port against
a temporary fake cstrike/ directory and exercises:

  - /healthz
  - the /cstrike/... security allowlist (addons/ must stay 403)
  - GET /rpg (self-contained PoE skill-tree SPA)
  - GET /api/rpg/state (token auth + credential stripping)
  - POST /api/rpg/action (bridge req/res round-trip, validation, timeout)
"""

import http.client
import json
import os
import re
import socket
import stat
import subprocess
import sys
import tempfile
import threading
import time
import unittest

REPO_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(REPO_ROOT, "scripts"))

import fastdl  # noqa: E402

VALID_TOKEN = "a1b2c3d4e5f6a7b8c9d0e1f2"  # 24 lowercase hex chars
EXPIRED_TOKEN = "b1b2c3d4e5f6a7b8c9d0e1f2"
RPG_WEB_DIR = os.path.join(REPO_ROOT, "scripts", "web")
RPG_ASSET_DIR = os.path.join(RPG_WEB_DIR, "rpg")
RPG_CSS_ASSETS = ("chrome.css", "skill-tree.css", "panels.css", "responsive.css")
RPG_JS_ASSETS = (
    "core.js",
    "state-api.js",
    "tree-emblems.js",
    "tree-paths.js",
    "profile.js",
    "tree-render.js",
    "tree-interaction.js",
    "tree-inspector.js",
    "features.js",
    "settings.js",
)
RPG_ASSETS = RPG_CSS_ASSETS + RPG_JS_ASSETS
RPG_CSS_PATHS = [os.path.join(RPG_WEB_DIR, "rpg_tree.css")] + [
    os.path.join(RPG_ASSET_DIR, name) for name in RPG_CSS_ASSETS
]
RPG_JS_PATHS = [os.path.join(RPG_WEB_DIR, "rpg_tree.js")] + [
    os.path.join(RPG_ASSET_DIR, name) for name in RPG_JS_ASSETS
]


def read_rpg_sources(paths):
    sources = []
    for path in paths:
        with open(path, "r", encoding="utf-8") as fh:
            sources.append(fh.read())
    return "\n".join(sources)


SENSITIVE_SNAPSHOT = {
    "playerId": "test-player",
    "profile": {
        "profileId": "test-player",
        "lastName": "Tester",
        "account": {
            "username": "tester",
            "salt": "SALTSECRET",
            "passHash": "HASHSECRET",
            "tokenHashes": ["TOKENSECRET"],
        },
        "economy": {"credits": 20, "xp": 120, "level": 3},
        "career": {"escapes": 2},
        "nested": {"salt": "NESTEDSECRET", "ok": True},
        "rpg": {"humanAllocated": ["h_start"], "zombieAllocated": ["z_start"]},
        "featsUnlocked": [],
    },
    "human": {
        "key": "human",
        "sp": 2,
        "hubId": "h_start",
        "allocated": ["h_start"],
        "bonuses": {"stats": {"max_hp": 5}, "perks": []},
        "nodes": [
            {"id": "h_start", "name": "Human Origin", "kind": "hub", "sector": "center",
             "x": 500, "y": 500, "cost": 0, "reqLevel": 1, "stats": {},
             "allocated": True, "canAllocate": {"ok": False}, "canRefund": {"ok": False},
             "edges": ["h_firepower_r1_0"]},
        ],
    },
    "feats": [],
}


class FastDLWebUITest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.cstrike = os.path.join(self.tmp.name, "cstrike")
        os.makedirs(os.path.join(self.cstrike, "maps"))
        with open(os.path.join(self.cstrike, "maps", "de_test.bsp"), "wb") as fh:
            fh.write(b"BSPDATA")
        self.bridge = fastdl._rpg_bridge_dir(self.cstrike)
        self.sessions = os.path.join(self.bridge, "sessions")
        os.makedirs(self.sessions)
        # A file that exists on disk but MUST still be blocked by the allowlist.
        with open(os.path.join(self.sessions, "abc.json"), "w", encoding="utf-8") as fh:
            json.dump({"secret": 1}, fh)

        self.server = fastdl.FastDLServer(("127.0.0.1", 0), fastdl.FastDLRequestHandler, self.cstrike)
        self.port = self.server.server_address[1]
        self.thread = threading.Thread(target=self.server.serve_forever, daemon=True)
        self.thread.start()
        self.addCleanup(self._stop_server)

    def _stop_server(self):
        self.server.shutdown()
        self.server.server_close()
        self.thread.join(timeout=5)

    # ---------- helpers ----------

    def request(self, method, path, body=None, headers=None):
        conn = http.client.HTTPConnection("127.0.0.1", self.port, timeout=10)
        try:
            conn.request(method, path, body=body, headers=headers or {})
            resp = conn.getresponse()
            data = resp.read()
            return resp.status, dict(resp.getheaders()), data
        finally:
            conn.close()

    def get_json(self, path, token=None):
        headers = {"Authorization": "Bearer " + token} if token else None
        status, headers, data = self.request("GET", path, headers=headers)
        return status, headers, json.loads(data.decode("utf-8"))

    def post_json(self, path, obj, raw_body=None):
        body = raw_body if raw_body is not None else json.dumps(obj).encode("utf-8")
        status, headers, data = self.request(
            "POST", path, body=body, headers={"Content-Type": "application/json"})
        return status, headers, json.loads(data.decode("utf-8"))

    def write_session(self, token, snapshot=None, expires_in=3600):
        sess = {
            "token": token,
            "playerId": "test-player",
            "expiresAt": time.time() + expires_in,
            "snapshot": SENSITIVE_SNAPSHOT if snapshot is None else snapshot,
        }
        with open(os.path.join(self.sessions, token + ".json"), "w", encoding="utf-8") as fh:
            json.dump(sess, fh)
        return sess

    def bridge_files(self, prefix):
        if not os.path.isdir(self.bridge):
            return []
        return [f for f in os.listdir(self.bridge) if f.startswith(prefix)]

    def assert_no_sensitive(self, obj, path="root"):
        if isinstance(obj, dict):
            for key, value in obj.items():
                self.assertNotIn(key, ("salt", "passHash", "tokenHashes"),
                                 f"sensitive key {key!r} leaked at {path}")
                self.assert_no_sensitive(value, path + "." + str(key))
        elif isinstance(obj, list):
            for i, value in enumerate(obj):
                self.assert_no_sensitive(value, f"{path}[{i}]")

    def start_responder(self, snapshot):
        """Background thread emulating the game server: req_*.json -> res_<reqId>.json."""
        stop = threading.Event()
        seen = set()

        def loop():
            while not stop.is_set():
                try:
                    for name in os.listdir(self.bridge):
                        if name.startswith("req_") and name.endswith(".json"):
                            req_path = os.path.join(self.bridge, name)
                            try:
                                with open(req_path, "r", encoding="utf-8") as fh:
                                    req = json.load(fh)
                            except (OSError, ValueError):
                                continue
                            req_id = req.get("reqId", "")
                            if not req_id or req_id in seen:
                                continue
                            seen.add(req_id)
                            res = {"ok": True, "reqId": req_id, "action": req.get("action"),
                                   "snapshot": snapshot}
                            res_path = os.path.join(self.bridge, f"res_{req_id}.json")
                            tmp_path = res_path + ".tmp"
                            with open(tmp_path, "w", encoding="utf-8") as fh:
                                json.dump(res, fh)
                            os.replace(tmp_path, res_path)
                except OSError:
                    pass
                time.sleep(0.01)

        t = threading.Thread(target=loop, daemon=True)
        t.start()
        self.addCleanup(stop.set)
        return t

    # ---------- tests ----------

    def test_healthz(self):
        status, _headers, data = self.request("GET", "/healthz")
        self.assertEqual(status, 200)
        self.assertIn(b"ok", data)

    def test_cstrike_allowlist_intact(self):
        # Blocked even though the file exists on disk.
        status, _h, _d = self.request(
            "GET", "/cstrike/addons/reze/data/rpg_bridge/sessions/abc.json")
        self.assertEqual(status, 403)
        # .json inside addons/ stays blocked.
        status, _h, _d = self.request("GET", "/cstrike/addons/reze/config.json")
        self.assertEqual(status, 403)
        # Traversal attempt stays blocked.
        status, _h, _d = self.request("GET", "/cstrike/../fastdl.py")
        self.assertEqual(status, 403)
        # A legit game asset still downloads.
        status, _h, data = self.request("GET", "/cstrike/maps/de_test.bsp")
        self.assertEqual(status, 200)
        self.assertEqual(data, b"BSPDATA")

    def test_rpg_page_served(self):
        for path in ("/rpg?t=test", "/rpg/?t=test"):
            status, headers, data = self.request("GET", path)
            self.assertEqual(status, 200, path)
            self.assertIn("text/html", headers.get("Content-Type", ""))
            self.assertEqual(headers.get("Cache-Control"), "no-store")
            self.assertIn(b"<svg", data)
            self.assertIn(b'viewBox="0 0 1000 1000"', data)
            # HTML owns the tabs; authored RPG modules own sector/node metadata.
            for marker in (b"Human Tree", b"Zombie Tree", b"keystone",
                           b"Feats", b"Leaderboard", b"Account"):
                self.assertIn(marker, data, marker)
            # No third-party dependencies; all local assets are explicit and served.
            self.assertNotIn(b"http://", data.replace(b"http://www.w3.org/2000/svg", b""))
            self.assertNotIn(b"https://", data)
        self.assertEqual(set(fastdl.RPG_WEB_ASSETS), set(RPG_ASSETS))
        authored = []
        for name in RPG_ASSETS:
            status, headers, data = self.request("GET", f"/rpg/assets/{name}")
            self.assertEqual(status, 200, name)
            self.assertIn(
                "application/javascript" if name.endswith(".js") else "text/css",
                headers.get("Content-Type", ""),
            )
            with open(os.path.join(RPG_ASSET_DIR, name), "rb") as fh:
                self.assertEqual(data, fh.read(), name)
            authored.append(data)
        authored_data = b"\n".join(authored)
        for marker in (b"FIREPOWER", b"VANGUARD", b"JUGGERNAUT", b"PLAGUE"):
            self.assertIn(marker, authored_data, marker)

    def test_state_requires_valid_session(self):
        # Missing token.
        status, _h, body = self.get_json("/api/rpg/state")
        self.assertEqual(status, 401)
        self.assertEqual(body, {"ok": False, "reason": "invalid_or_expired_session"})
        # Malformed token (not hex / too short).
        status, _h, body = self.get_json("/api/rpg/state", token="zzzz")
        self.assertEqual(status, 401)
        self.assertFalse(body["ok"])
        # Path-traversal-looking token is rejected by the regex before any file read.
        status, _h, body = self.get_json("/api/rpg/state", token="../" * 8 + "abc")
        self.assertEqual(status, 401)
        self.assertFalse(body["ok"])
        # Well-formed but unknown token.
        status, _h, body = self.get_json("/api/rpg/state", token="c" * 24)
        self.assertEqual(status, 401)
        # Expired session.
        self.write_session(EXPIRED_TOKEN, expires_in=-60)
        status, _h, body = self.get_json("/api/rpg/state", token=EXPIRED_TOKEN)
        self.assertEqual(status, 401)
        self.assertEqual(body["reason"], "invalid_or_expired_session")

    def test_state_valid_token_and_sanitized(self):
        self.write_session(VALID_TOKEN)
        status, headers, body = self.get_json("/api/rpg/state", token=VALID_TOKEN)
        self.assertEqual(status, 200)
        self.assertEqual(headers.get("Cache-Control"), "no-store")
        self.assertTrue(body["ok"])
        snap = body["snapshot"]
        self.assertEqual(snap["profile"]["lastName"], "Tester")
        self.assertEqual(snap["profile"]["account"]["username"], "tester")
        self.assert_no_sensitive(snap)
        raw = json.dumps(body)
        for secret in ("SALTSECRET", "HASHSECRET", "TOKENSECRET", "NESTEDSECRET"):
            self.assertNotIn(secret, raw)

    def test_state_rate_limit_returns_429(self):
        self.write_session(VALID_TOKEN)
        old_rate = self.server.state_rate_per_min
        self.server.state_rate_per_min = 2.0
        try:
            for _ in range(2):
                status, _h, body = self.get_json("/api/rpg/state", token=VALID_TOKEN)
                self.assertEqual(status, 200)
                self.assertTrue(body["ok"])
            status, _h, body = self.get_json("/api/rpg/state", token=VALID_TOKEN)
            self.assertEqual(status, 429)
            self.assertEqual(body, {"ok": False, "reason": "rate_limited"})
        finally:
            self.server.state_rate_per_min = old_rate

    def test_state_rejects_oversized_session_file(self):
        # A session file beyond the 512 KiB cap is never fed to json.load().
        token = "d1b2c3d4e5f6a7b8c9d0e1f2"
        with open(os.path.join(self.sessions, token + ".json"), "w", encoding="utf-8") as fh:
            json.dump(
                {
                    "token": token,
                    "playerId": "test-player",
                    "expiresAt": time.time() + 3600,
                    "snapshot": {"pad": "x" * (600 * 1024)},
                },
                fh,
            )
        status, _h, body = self.get_json("/api/rpg/state", token=token)
        self.assertEqual(status, 401)
        self.assertEqual(body["reason"], "invalid_or_expired_session")

    def test_rpg_sensitive_routes_reject_plaintext_public_access(self):
        original_origin = self.server.public_origin
        original_trusted = self.server.trusted_proxy_networks
        self.server.public_origin = "https://rpg.example.test"
        try:
            status, _headers, body = self.request(
                "GET",
                "/api/rpg/state",
                headers={"Host": "rpg.example.test"},
            )
            self.assertEqual(status, 426)
            self.assertEqual(json.loads(body), {"ok": False, "reason": "https_required"})

            self.server.trusted_proxy_networks = []
            status, _headers, body = self.request(
                "GET",
                "/api/rpg/state",
                headers={
                    "Host": "rpg.example.test",
                    "X-Forwarded-Proto": "https",
                },
            )
            self.assertEqual(status, 426)
            self.assertEqual(json.loads(body)["reason"], "https_required")

            self.server.trusted_proxy_networks = original_trusted
            status, headers, body = self.request(
                "GET",
                "/api/rpg/state",
                headers={
                    "Host": "rpg.example.test",
                    "X-Forwarded-Proto": "https",
                    "Authorization": f"Bearer {VALID_TOKEN}",
                },
            )
            self.assertEqual(status, 401)
            self.assertEqual(json.loads(body)["reason"], "invalid_or_expired_session")
            self.assertIn("max-age=31536000", headers.get("Strict-Transport-Security", ""))
        finally:
            self.server.public_origin = original_origin
            self.server.trusted_proxy_networks = original_trusted

    def test_action_roundtrip_cleans_bridge(self):
        self.write_session(VALID_TOKEN)
        self.start_responder(SENSITIVE_SNAPSHOT)
        status, headers, body = self.post_json("/api/rpg/action", {
            "token": VALID_TOKEN,
            "action": "allocate",
            "treeKey": "human",
            "nodeId": "h_firepower_r1_0",
        })
        self.assertEqual(status, 200)
        self.assertEqual(headers.get("Cache-Control"), "no-store")
        self.assertTrue(body["ok"])
        self.assertEqual(body["action"], "allocate")
        self.assert_no_sensitive(body["snapshot"])
        self.assertNotIn("SALTSECRET", json.dumps(body))
        # req_ and res_ files are cleaned up after a successful round-trip.
        deadline = time.time() + 2
        while time.time() < deadline and (self.bridge_files("req_") or self.bridge_files("res_")):
            time.sleep(0.02)
        self.assertEqual(self.bridge_files("req_"), [])
        self.assertEqual(self.bridge_files("res_"), [])
        # The .tmp file is gone too.
        self.assertEqual(self.bridge_files("req_"), [])
        self.assertFalse(any(f.endswith(".tmp") for f in os.listdir(self.bridge)))

    def test_action_rejects_bad_token_and_action(self):
        self.write_session(VALID_TOKEN)
        self.start_responder(SENSITIVE_SNAPSHOT)
        # Invalid token -> 401.
        status, _h, body = self.post_json("/api/rpg/action", {
            "token": "not-a-token", "action": "allocate"})
        self.assertEqual(status, 401)
        self.assertEqual(body["reason"], "invalid_or_expired_session")
        # Valid token but invalid action -> 400.
        status, _h, body = self.post_json("/api/rpg/action", {
            "token": VALID_TOKEN, "action": "nuke_everything"})
        self.assertEqual(status, 400)
        self.assertFalse(body["ok"])
        # Unknown POST path -> 404 JSON.
        status, _h, body = self.post_json("/api/other", {"token": VALID_TOKEN})
        self.assertEqual(status, 404)
        self.assertFalse(body["ok"])
        # Oversized payload -> 413.
        status, _h, body = self.post_json(
            "/api/rpg/action", None,
            raw_body=json.dumps({"token": VALID_TOKEN, "action": "refresh",
                                 "pad": "x" * 5000}).encode("utf-8"))
        self.assertEqual(status, 413)
        self.assertEqual(body["reason"], "payload_too_large")

    def test_action_timeout_504_and_cleans_req(self):
        self.write_session(VALID_TOKEN)
        old_timeout = self.server.rpg_rpc_timeout
        self.server.rpg_rpc_timeout = 0.15
        try:
            status, _h, body = self.post_json("/api/rpg/action", {
                "token": VALID_TOKEN, "action": "refresh"})
        finally:
            self.server.rpg_rpc_timeout = old_timeout
        self.assertEqual(status, 504)
        self.assertEqual(body, {"ok": False, "reason": "server_timeout"})
        # Orphaned req_*.json is removed on timeout.
        deadline = time.time() + 2
        while time.time() < deadline and self.bridge_files("req_"):
            time.sleep(0.02)
        self.assertEqual(self.bridge_files("req_"), [])

    def test_unit_helpers(self):
        self.assertIsNone(fastdl._load_valid_session(self.bridge, ""))
        self.assertIsNone(fastdl._load_valid_session(self.bridge, "ABC123"))
        self.assertIsNone(fastdl._load_valid_session(self.bridge, "../etc/passwd"))
        self.assertTrue(fastdl.TOKEN_RE.match(VALID_TOKEN))
        self.assertFalse(fastdl.TOKEN_RE.match("A" * 24))
        self.assertFalse(fastdl.TOKEN_RE.match("a" * 23))
        self.assertTrue(fastdl.TOKEN_RE.match("a" * 64))
        self.assertFalse(fastdl.TOKEN_RE.match("a" * 65))
        sanitized = fastdl._sanitize_snapshot(SENSITIVE_SNAPSHOT)
        self.assert_no_sensitive(sanitized)
        self.assertEqual(sanitized["profile"]["account"]["username"], "tester")
        self.assertEqual(fastdl._rpg_bridge_dir("/x/cstrike"),
                         os.path.join("/x/cstrike", "addons", "reze", "data", "rpg_bridge"))
        self.assertEqual(self.server.rpg_rpc_timeout, 2.5)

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

        # --- 2. renderInspector branches on zombie colors ---
        self.assertIn('var isZ = key === "zombie";', js_src)
        self.assertIn('st === "allocated" ? (isZ ? "#d63830" : "#f0b443")', js_src)
        self.assertIn('st === "allocated" ? (isZ ? "#ff7266" : "#ffe9ad")', js_src)
        self.assertIn('st === "allocatable" ? (isZ ? "#9be64c" : "#d99b3c")', js_src)
        self.assertIn('fill: isZ ? (st === "allocated" ? "#2b1110" : "#180b0c")', js_src)
        self.assertIn('drawEmblem(inspEmblem, emblemKeyFor(n, key), isZ, st === "locked" || st === "featlocked");',
                      js_src)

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

    def test_web_base_url_written_and_blocked_from_fastdl(self):
        base_file = os.path.join(self.bridge, "web_base_url.txt")
        self.assertTrue(os.path.isfile(base_file))
        with open(base_file, "r", encoding="utf-8") as fh:
            self.assertEqual(fh.read().strip(), f"http://127.0.0.1:{self.port}")
        # Re-creates on /healthz if removed while running.
        os.remove(base_file)
        status, _h, _d = self.request("GET", "/healthz")
        self.assertEqual(status, 200)
        self.assertTrue(os.path.isfile(base_file))
        with open(base_file, "r", encoding="utf-8") as fh:
            self.assertEqual(fh.read().strip(), f"http://127.0.0.1:{self.port}")
        # Sensitive bridge metadata stays 403 over /cstrike/.
        status, _h, _d = self.request("GET", "/cstrike/addons/reze/data/rpg_bridge/web_base_url.txt")
        self.assertEqual(status, 403)

    def test_symlink_allowlist_bypass_blocked(self):
        # A forbidden file at the cstrike root, reachable only via symlink.
        cfg_path = os.path.join(self.cstrike, "server.cfg")
        with open(cfg_path, "w", encoding="utf-8") as fh:
            fh.write('rcon_password "supersecret"\n')
        # Symlink inside an allowed dir (maps/*.res passes the URL allowlist)
        # but resolves to server.cfg, which is NOT an allowlisted FastDL asset.
        os.symlink("../server.cfg", os.path.join(self.cstrike, "maps", "leak.res"))
        status, _h, data = self.request("GET", "/cstrike/maps/leak.res")
        self.assertEqual(status, 403)
        self.assertIn(b"403", data)
        # Symlink resolving into the RPG bridge sessions dir must also be 403.
        os.symlink(
            os.path.join("..", "addons", "reze", "data", "rpg_bridge", "sessions", "abc.json"),
            os.path.join(self.cstrike, "maps", "sess.res"))
        status, _h, _d = self.request("GET", "/cstrike/maps/sess.res")
        self.assertEqual(status, 403)
        # Sanity: the real allowlisted asset is still served.
        status, _h, data = self.request("GET", "/cstrike/maps/de_test.bsp")
        self.assertEqual(status, 200)
        self.assertEqual(data, b"BSPDATA")

    def test_token_redacted_in_logs(self):
        self.write_session(VALID_TOKEN)
        records = []
        original = fastdl.FastDLRequestHandler.log_message

        def capture(_handler_self, fmt, *args):
            records.append(fmt % args)

        fastdl.FastDLRequestHandler.log_message = capture
        try:
            status, _h, _body = self.request(
                "GET",
                f"/api/rpg/state?t={VALID_TOKEN}",
                headers={"Authorization": f"Bearer {VALID_TOKEN}"},
            )
        finally:
            fastdl.FastDLRequestHandler.log_message = original
        self.assertEqual(status, 200)
        self.assertTrue(records, "expected at least one access-log line")
        logs = "\n".join(records)
        self.assertIn("t=REDACTED", logs)
        self.assertNotIn(VALID_TOKEN, logs)

    def test_action_req_file_mode_0600(self):
        self.write_session(VALID_TOKEN)
        modes = []
        seen = set()
        stop = threading.Event()

        def loop():
            while not stop.is_set():
                try:
                    for name in os.listdir(self.bridge):
                        if name.startswith("req_") and name.endswith(".json"):
                            req_id = name[len("req_"):-len(".json")]
                            if req_id in seen:
                                continue
                            seen.add(req_id)
                            req_path = os.path.join(self.bridge, name)
                            try:
                                st = os.stat(req_path)
                                modes.append(stat.S_IMODE(st.st_mode))
                                with open(req_path, "r", encoding="utf-8") as fh:
                                    req = json.load(fh)
                            except (OSError, ValueError):
                                continue
                            res = {"ok": True, "reqId": req.get("reqId", req_id),
                                   "action": req.get("action")}
                            res_path = os.path.join(self.bridge, f"res_{req_id}.json")
                            tmp_path = res_path + ".tmp"
                            with open(tmp_path, "w", encoding="utf-8") as fh:
                                json.dump(res, fh)
                            os.replace(tmp_path, res_path)
                except OSError:
                    pass
                time.sleep(0.005)

        t = threading.Thread(target=loop, daemon=True)
        t.start()
        self.addCleanup(stop.set)
        status, _h, body = self.post_json("/api/rpg/action", {
            "token": VALID_TOKEN,
            "action": "refresh",
        })
        self.assertEqual(status, 200)
        self.assertTrue(body["ok"])
        self.assertEqual(modes, [0o600])

    def test_fastdl_ipv6_bind_family(self):
        # FastDLServer must infer the socket address family from the bind
        # address: an ("::1", 0) bind has to produce an AF_INET6 server that
        # still serves /healthz over IPv6 HTTP. Until that fix lands, the
        # AF_INET-only HTTPServer raises OSError on "::1" and we skip.
        try:
            srv = fastdl.FastDLServer(("::1", 0), fastdl.FastDLRequestHandler, self.cstrike)
        except OSError:
            self.skipTest("IPv6 loopback unavailable")
        self.assertEqual(srv.address_family, socket.AF_INET6)
        thread = threading.Thread(target=srv.serve_forever, daemon=True)
        thread.start()
        try:
            port = srv.server_address[1]
            conn = http.client.HTTPConnection("::1", port, timeout=10)
            try:
                conn.request("GET", "/healthz")
                resp = conn.getresponse()
                data = resp.read()
            finally:
                conn.close()
            self.assertEqual(resp.status, 200)
            self.assertIn(b"ok", data)
        finally:
            srv.shutdown()
            srv.server_close()
            thread.join(timeout=5)


if __name__ == "__main__":
    unittest.main()
