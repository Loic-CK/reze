"""Contract and behavior tests for ReZE GitHub release publishing and hardening."""

from __future__ import annotations

import http.server
import json
import os
from pathlib import Path
import re
import subprocess
import threading
import unittest
from urllib.parse import parse_qs, urlparse

import yaml


ROOT = Path(__file__).resolve().parent.parent


class TestReleasePipelinePublish(unittest.TestCase):
    def test_create_release_gates_and_uploads_six_assets(self):
        version = (ROOT / "VERSION").read_text(encoding="utf-8").strip()
        release_tag = f"v{version}"
        state = {"exists": True, "fail_upload_idx": -1, "upload_count": 0}
        created_bodies: list[dict] = []
        patched_bodies: list[tuple[str, dict]] = []
        deleted_paths: list[str] = []
        uploaded_names: list[str] = []

        class ReleaseHandler(http.server.BaseHTTPRequestHandler):
            def do_GET(self):  # noqa: N802
                code = 200 if state["exists"] else 404
                body = b'{"tag_name":"exists"}' if state["exists"] else b'{"message":"Not Found"}'
                self.send_response(code)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)

            def do_POST(self):  # noqa: N802
                length = int(self.headers.get("Content-Length", "0"))
                raw = self.rfile.read(length)
                parsed = urlparse(self.path)
                if parsed.path.endswith("/releases"):
                    created_bodies.append(json.loads(raw.decode("utf-8")))
                    upload_url = f"http://127.0.0.1:{server.server_address[1]}/upload/assets{{?name,label}}"
                    body = json.dumps({"id": 42, "upload_url": upload_url}).encode("utf-8")
                    self.send_response(201)
                    self.send_header("Content-Type", "application/json")
                    self.send_header("Content-Length", str(len(body)))
                    self.end_headers()
                    self.wfile.write(body)
                elif parsed.path == "/upload/assets":
                    idx = state["upload_count"]
                    state["upload_count"] += 1
                    if idx == state["fail_upload_idx"]:
                        self.send_response(500)
                        self.send_header("Content-Length", "2")
                        self.end_headers()
                        self.wfile.write(b"{}")
                        return
                    qs = parse_qs(parsed.query)
                    uploaded_names.extend(qs.get("name", []))
                    self.send_response(201)
                    self.send_header("Content-Length", "2")
                    self.end_headers()
                    self.wfile.write(b"{}")
                else:
                    self.send_response(404)
                    self.end_headers()

            def do_PATCH(self):  # noqa: N802
                length = int(self.headers.get("Content-Length", "0"))
                raw = self.rfile.read(length)
                patched_bodies.append((self.path, json.loads(raw.decode("utf-8"))))
                self.send_response(200)
                self.send_header("Content-Length", "2")
                self.end_headers()
                self.wfile.write(b"{}")

            def do_DELETE(self):  # noqa: N802
                deleted_paths.append(self.path)
                self.send_response(204)
                self.end_headers()

            def log_message(self, format, *args):  # noqa: A002
                pass

        server = http.server.HTTPServer(("127.0.0.1", 0), ReleaseHandler)
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        rel_dir = ROOT / "build/release"
        rel_dir_existed = rel_dir.exists()
        expected_files = [
            f"reze-native-{release_tag}.tar.gz",
            f"reze-native-{release_tag}.tar.gz.sha256",
            "reze_mm_i386.so",
            "SHA256SUMS.txt",
            f"reze-server-{release_tag}.cdx.json",
            f"reze-server-{release_tag}.cdx.json.sha256",
        ]
        created_tmp: list[Path] = []
        env = {
            **os.environ,
            "GITHUB_API_URL": f"http://127.0.0.1:{server.server_address[1]}",
            "GITHUB_TOKEN": "test-token",
        }
        script = str(ROOT / "scripts/ci/release-github.sh")
        try:
            # 1. Refuses tags without non-empty CHANGELOG section.
            missing_cl = subprocess.run(
                [script, "create-release", "v9.9.9"],
                cwd=ROOT, env=env, capture_output=True, text=True,
            )
            self.assertNotEqual(missing_cl.returncode, 0)
            self.assertIn("no non-empty section for v9.9.9", missing_cl.stderr)

            # 2. Refuses immutable existing release.
            dupe = subprocess.run(
                [script, "create-release", release_tag],
                cwd=ROOT, env=env, capture_output=True, text=True,
            )
            self.assertNotEqual(dupe.returncode, 0)
            self.assertIn("already exists", dupe.stderr)

            # 3. Fails when artifacts are missing.
            state["exists"] = False
            missing_art = subprocess.run(
                [script, "create-release", release_tag],
                cwd=ROOT, env=env, capture_output=True, text=True,
            )
            self.assertNotEqual(missing_art.returncode, 0)
            self.assertIn("missing or empty", missing_art.stderr)

            # 4. Mid-upload failure deletes draft instead of publishing half-populated release.
            rel_dir.mkdir(parents=True, exist_ok=True)
            for fname in expected_files:
                fp = rel_dir / fname
                if not fp.exists():
                    fp.write_text("fixture\n", encoding="utf-8")
                    created_tmp.append(fp)
            state["fail_upload_idx"] = 2
            failed_upload = subprocess.run(
                [script, "create-release", release_tag],
                cwd=ROOT, env=env, capture_output=True, text=True,
            )
            self.assertNotEqual(failed_upload.returncode, 0)
            self.assertIn("removing draft 42", failed_upload.stderr)
            self.assertTrue(created_bodies[0]["draft"])
            self.assertEqual(patched_bodies, [])
            self.assertEqual(deleted_paths, ["/repos/Loic-CK/reze/releases/42"])

            # 5. Clean create posts draft, uploads all 6 assets, then PATCHes draft=False.
            state["fail_upload_idx"] = -1
            state["upload_count"] = 0
            created_bodies.clear()
            uploaded_names.clear()
            deleted_paths.clear()
            ok = subprocess.run(
                [script, "create-release", release_tag],
                cwd=ROOT, env=env, capture_output=True, text=True, check=True,
            )
            self.assertIn(f"Published GitHub Release {release_tag} with 6 verified assets", ok.stdout)
            self.assertEqual(len(created_bodies), 1)
            self.assertEqual(created_bodies[0]["tag_name"], release_tag)
            self.assertTrue(created_bodies[0]["draft"])
            self.assertEqual(created_bodies[0]["prerelease"], "-" in release_tag)
            self.assertEqual(uploaded_names, expected_files)
            self.assertEqual(len(patched_bodies), 1)
            self.assertEqual(patched_bodies[0][0], "/repos/Loic-CK/reze/releases/42")
            self.assertFalse(patched_bodies[0][1]["draft"])
            self.assertEqual(deleted_paths, [])
        finally:
            server.shutdown()
            server.server_close()
            thread.join(timeout=2)
            for fp in created_tmp:
                fp.unlink(missing_ok=True)
            desc = rel_dir / "release_description.md"
            if desc.exists() and not rel_dir_existed:
                desc.unlink(missing_ok=True)
            if not rel_dir_existed and rel_dir.exists() and not any(rel_dir.iterdir()):
                rel_dir.rmdir()

    def test_release_workflow_gates_abi_scan_sbom_and_publish(self):
        wf_path = ROOT / ".github/workflows/release.yml"
        text = wf_path.read_text(encoding="utf-8")
        data = yaml.safe_load(text)
        self.assertEqual(data["permissions"], {"contents": "write", "packages": "write"})
        on_cfg = data.get("on", data.get(True))
        self.assertEqual(on_cfg["push"]["tags"], ["v*"])
        self.assertEqual(data["env"]["GHCR_IMAGE_PREFIX"], "ghcr.io/loic-ck/reze")

        steps = data["jobs"]["release"]["steps"]
        for step in steps:
            uses = step.get("uses")
            if uses and not uses.startswith("./"):
                self.assertRegex(uses, r"@[0-9a-f]{40}$", f"Unpinned action: {uses}")

        names = [s["name"] for s in steps]
        self.assertLess(names.index("Verify annotated SemVer tag, changelog & immutability"), names.index("Build native i386 release tarball"))
        self.assertLess(names.index("Run tarball smoke test and native ABI contract"), names.index("Build, boot-smoke, scan, SBOM & push server image"))
        self.assertLess(names.index("Build, boot-smoke, scan, SBOM & push server image"), names.index("Publish GitHub Release with verified assets and SBOM"))

        publish = next(s["run"] for s in steps if s["name"] == "Build, boot-smoke, scan, SBOM & push server image")
        build_idx = publish.index("docker build")
        smoke_idx = publish.index("--entrypoint /bin/sh")
        trivy_idx = publish.index("ghcr.io/aquasecurity/trivy:")
        syft_idx = publish.index("ghcr.io/anchore/syft:")
        push_idx = publish.index("docker push")
        self.assertLess(build_idx, smoke_idx)
        self.assertLess(smoke_idx, trivy_idx)
        self.assertLess(trivy_idx, syft_idx)
        self.assertLess(syft_idx, push_idx)
        for token in (
            "--cap-drop ALL",
            "--security-opt no-new-privileges",
            "--network none",
            'test "$(id -u)" = "1000"',
            "test -x /usr/local/bin/reze-entrypoint",
            "bash -n /usr/local/bin/reze-entrypoint",
            "/opt/reze-seed/hlds/cstrike/addons/reze/dlls/reze_mm_i386.so",
            "/opt/reze-seed/hlds/cstrike/addons/amxmodx/modules/reze_ez_amxx_i386.so",
            "/opt/reze-seed/hlds/cstrike/addons/reze/scripts",
            "/opt/reze-seed/hlds/cstrike/addons/reze/configs",
            "test ! -e /opt/reze-seed/hlds/cstrike/server.cfg",
            "/var/run/docker.sock:/var/run/docker.sock",
            "--no-progress",
            "--ignore-unfixed",
            "--severity CRITICAL,HIGH",
            "--exit-code 1",
            "-o cyclonedx-json",
            "build/release/reze-server-${TAG_NAME}.cdx.json",
            "build/release/reze-server-${TAG_NAME}.cdx.json.sha256",
        ):
            self.assertIn(token, publish)
        self.assertRegex(
            publish,
            r"ghcr\.io/aquasecurity/trivy:[0-9]+\.[0-9]+\.[0-9]+@sha256:[0-9a-f]{64}",
        )
        self.assertRegex(
            publish,
            r"ghcr\.io/anchore/syft:v[0-9]+\.[0-9]+\.[0-9]+@sha256:[0-9a-f]{64}",
        )
        subprocess.run(["bash", "-n"], input=publish, text=True, check=True)

    def test_renovate_config_valid_and_matches_repo_pins(self):
        cfg = json.loads((ROOT / "renovate.json").read_text(encoding="utf-8"))
        self.assertEqual(cfg["$schema"], "https://docs.renovatebot.com/renovate-schema.json")
        self.assertIn("config:recommended", cfg["extends"])
        self.assertIs(cfg["automerge"], False)
        self.assertIs(cfg["dependencyDashboard"]["enabled"], True)
        self.assertTrue(cfg["schedule"])
        self.assertEqual(cfg["prConcurrentLimit"], 2)
        self.assertTrue(cfg["dockerfile"]["enabled"])
        self.assertTrue(cfg["github-actions"]["enabled"])
        self.assertTrue(cfg["customManagers"])

        sample_files = {
            "scripts/fetch-sdk.sh": (ROOT / "scripts/fetch-sdk.sh").read_text(encoding="utf-8"),
            "scripts/install_assets.py": (ROOT / "scripts/install_assets.py").read_text(encoding="utf-8"),
            ".github/workflows/ci.yml": (ROOT / ".github/workflows/ci.yml").read_text(encoding="utf-8"),
            ".github/workflows/release.yml": (ROOT / ".github/workflows/release.yml").read_text(encoding="utf-8"),
        }
        matched_total = 0
        for mgr in cfg["customManagers"]:
            self.assertEqual(mgr["customType"], "regex")
            if mgr.get("datasourceTemplate") == "git-refs":
                pkg_url = mgr.get("packageNameTemplate", "")
                self.assertTrue(pkg_url.startswith("https://github.com/"), pkg_url)
                self.assertTrue(pkg_url.endswith(".git"), pkg_url)
            for pattern in mgr["matchStrings"]:
                py_pattern = re.sub(r"\(\?<([A-Za-z_][A-Za-z0-9_]*)>", r"(?P<\1>", pattern)
                rx = re.compile(py_pattern)
                hits = [
                    rel for rel, content in sample_files.items()
                    if any(re.search(fp.strip("/"), rel) for fp in mgr["managerFilePatterns"])
                    and rx.search(content)
                ]
                self.assertTrue(hits, f"Renovate pattern matched no files: {pattern}")
                matched_total += len(hits)
        self.assertGreaterEqual(matched_total, 8)

        rules = cfg["packageRules"]
        bullseye_rule = next(r for r in rules if r.get("matchCurrentValue") == "/bullseye/")
        bullseye_rx = re.compile(bullseye_rule["allowedVersions"].strip("/"))
        self.assertRegex("bullseye-slim", bullseye_rx)
        self.assertRegex("22-bullseye-slim", bullseye_rx)
        self.assertNotRegex("trixie-slim", bullseye_rx)
        trixie_rule = next(r for r in rules if r.get("matchCurrentValue") == "/trixie/")
        trixie_rx = re.compile(trixie_rule["allowedVersions"].strip("/"))
        self.assertRegex("trixie-slim", trixie_rx)
        self.assertRegex("24-trixie-slim", trixie_rx)
        self.assertNotRegex("bookworm-slim", trixie_rx)
        for target in ("scripts/fetch-sdk.sh", "scripts/install_assets.py"):
            rule = next(r for r in rules if target in r.get("matchFileNames", ()))
            self.assertIs(rule.get("dependencyDashboardApproval"), True)

    def test_reproducible_packaging_and_opt_in_ccache(self):
        pkg = (ROOT / "scripts/ci/build-and-package.sh").read_text(encoding="utf-8")
        for token in (
            "export SOURCE_DATE_EPOCH=",
            "--sort=name",
            '--mtime="@${SOURCE_DATE_EPOCH}"',
            "--owner=0",
            "--group=0",
            "--numeric-owner",
            "gzip -n",
            "check-glibc.sh",
            "SHA256SUMS.txt",
            "scripts/lib/ipc_stats.py",
        ):
            self.assertIn(token, pkg)

        build = (ROOT / "scripts/build-native.sh").read_text(encoding="utf-8")
        for token in (
            "REZE_CCACHE",
            "-DCMAKE_C_COMPILER_LAUNCHER=ccache",
            "-DCMAKE_CXX_COMPILER_LAUNCHER=ccache",
            "[INFO] ccache enabled",
            "[INFO] ccache disabled",
            "SOURCE_DATE_EPOCH",
        ):
            self.assertIn(token, build)

    def test_deploy_manifests_are_hardened(self):
        compose = yaml.safe_load((ROOT / "deploy/compose.yaml").read_text(encoding="utf-8"))
        reze = compose["services"]["reze"]
        self.assertIs(reze["init"], True)
        self.assertIn("ALL", reze["cap_drop"])
        self.assertIn("no-new-privileges:true", reze["security_opt"])
        self.assertEqual(reze["environment"]["PORT"], "${REZE_PORT:-27099}")
        self.assertIn("reze-data:/data", reze["volumes"])
        self.assertIn("reze-data", compose["volumes"])
        caddy = compose["services"]["caddy"]
        self.assertIn("fastdl", caddy["profiles"])
        self.assertIn("ALL", caddy["cap_drop"])
        self.assertIn("no-new-privileges:true", caddy["security_opt"])
        self.assertRegex(caddy["image"], r"^caddy:[0-9]+\.[0-9]+\.[0-9]+-alpine@sha256:[0-9a-f]{64}$")

        unit = (ROOT / "deploy/reze.service").read_text(encoding="utf-8")
        for line in (
            "User=reze",
            "NoNewPrivileges=true",
            "ProtectSystem=strict",
            "PrivateTmp=true",
            "Restart=on-failure",
            "WorkingDirectory=/opt/reze",
            "Environment=FASTDL=0",
            "Environment=DISCORD_BOT=0",
            "ExecStart=/opt/reze/start.sh",
        ):
            self.assertIn(line, unit)

        for name, script in (
            ("reze-fastdl.service", "/opt/reze/scripts/fastdl.py"),
            ("reze-discord.service", "/opt/reze/scripts/discord_bot.py"),
        ):
            companion = (ROOT / "deploy" / name).read_text(encoding="utf-8")
            for line in (
                "BindsTo=reze.service",
                "PartOf=reze.service",
                "After=reze.service",
                "User=reze",
                "NoNewPrivileges=true",
                "ProtectSystem=strict",
                "PrivateTmp=true",
                "Restart=on-failure",
                "ReadWritePaths=/opt/reze/hlds/cstrike/addons/reze/data",
                script,
            ):
                self.assertIn(line, companion, name)
            exec_line = next(line for line in companion.splitlines() if line.startswith("ExecStart="))
            self.assertNotIn("--daemon", exec_line, name)


if __name__ == "__main__":
    unittest.main()
