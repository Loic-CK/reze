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
import sys
import tempfile
import threading
import time
import unittest

REPO_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SCRIPTS_DIR = os.path.join(REPO_ROOT, "scripts")
if SCRIPTS_DIR not in sys.path:
    sys.path.insert(0, SCRIPTS_DIR)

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


class FastDLWebUITestBase(unittest.TestCase):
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


class FastDLWebUITest(FastDLWebUITestBase):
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
            csp = headers.get("Content-Security-Policy", "")
            self.assertIn("object-src 'none'", csp)
            self.assertIn("form-action 'self'", csp)
            self.assertIn(b"rpg.web.allow_http_ip", data)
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


if __name__ == "__main__":
    unittest.main()
