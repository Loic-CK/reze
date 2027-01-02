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
        self.assertEqual(data["permissions"], {"contents": "read"})
        self.assertIs(data["concurrency"]["cancel-in-progress"], False)
        on_cfg = data.get("on", data.get(True))
        self.assertEqual(on_cfg["push"]["tags"], ["v*"])
        self.assertEqual(data["env"]["GHCR_IMAGE_PREFIX"], "ghcr.io/loic-ck/reze")

        jobs = data["jobs"]
        self.assertEqual(set(jobs.keys()), {"verify-and-build", "publish-image", "publish-release"})

        for job_name, job in jobs.items():
            for step in job["steps"]:
                uses = step.get("uses")
                if uses and not uses.startswith("./"):
                    self.assertRegex(
                        uses,
                        r"@[0-9a-f]{40}$",
                        f"Unpinned action in {job_name}: {uses}",
                    )
                run_cmd = step.get("run")
                if run_cmd:
                    subprocess.run(["bash", "-n"], input=run_cmd, text=True, check=True)

        # 1. verify-and-build: read-only + security-events: write for SARIF, never pushes/releases.
        build_job = jobs["verify-and-build"]
        self.assertEqual(build_job["permissions"], {"contents": "read", "security-events": "write"})
        self.assertNotIn("needs", build_job)
        self.assertEqual(
            build_job["outputs"],
            {
                "channel_tag": "${{ steps.gates.outputs.channel_tag }}",
                "image_sha256": "${{ steps.export_artifacts.outputs.image_sha256 }}",
                "release_bundle_sha256": "${{ steps.export_artifacts.outputs.release_bundle_sha256 }}",
            },
        )
        build_steps = build_job["steps"]
        build_checkout = next(s for s in build_steps if (s.get("uses") or "").startswith("actions/checkout@"))
        self.assertIs(build_checkout["with"]["persist-credentials"], False)
        build_names = [s["name"] for s in build_steps]
        self.assertLess(
            build_names.index("Verify annotated SemVer tag, changelog & immutability"),
            build_names.index("Build native i386 release tarball"),
        )
        self.assertLess(
            build_names.index("Run tarball smoke test and native ABI contract"),
            build_names.index("Build and boot-smoke server image"),
        )
        self.assertLess(
            build_names.index("Build and boot-smoke server image"),
            build_names.index("Scan server image with Trivy"),
        )
        self.assertLess(
            build_names.index("Scan server image with Trivy"),
            build_names.index("Upload Trivy SARIF to GitHub Security"),
        )
        self.assertLess(
            build_names.index("Scan server image with Trivy"),
            build_names.index("Generate SBOM and export server image"),
        )
        self.assertLess(
            build_names.index("Generate SBOM and export server image"),
            build_names.index("Upload verified server image archive"),
        )
        self.assertLess(
            build_names.index("Generate SBOM and export server image"),
            build_names.index("Upload verified release bundle"),
        )

        build_image = next(
            s["run"] for s in build_steps if s["name"] == "Build and boot-smoke server image"
        )
        self.assertLess(build_image.index("docker build"), build_image.index("--entrypoint /bin/sh"))
        for token in (
            'docker manifest inspect "${IMAGE}:${TAG_NAME}"',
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
        ):
            self.assertIn(token, build_image)

        build_native_cmd = next(
            s["with"]["command"]
            for s in build_steps
            if s["name"] == "Build native i386 binaries" or s["name"] == "Build native i386 release tarball"
        )
        self.assertIn('chown -R "$(stat -c \'%u:%g\' .)" build/release', build_native_cmd)

        trivy_scan = next(s["run"] for s in build_steps if s["name"] == "Scan server image with Trivy")
        for token in (
            "/var/run/docker.sock:/var/run/docker.sock",
            "${RUNNER_TEMP}/trivy-out:/trivy-out",
            "--no-progress",
            "--ignore-unfixed",
            "--severity CRITICAL,HIGH",
            "--format sarif",
            "--output /trivy-out/trivy-server.sarif",
            "--exit-code 1",
        ):
            self.assertIn(token, trivy_scan)
        self.assertRegex(
            trivy_scan,
            r"ghcr\.io/aquasecurity/trivy:[0-9]+\.[0-9]+\.[0-9]+@sha256:[0-9a-f]{64}",
        )
        trivy_check = next(s for s in build_steps if s["name"] == "Check Trivy SARIF report presence")
        self.assertIn("!cancelled()", trivy_check["if"])
        sarif_upload = next(s for s in build_steps if s["name"] == "Upload Trivy SARIF to GitHub Security")
        self.assertIn("!cancelled()", sarif_upload["if"])
        self.assertTrue(sarif_upload["uses"].startswith("github/codeql-action/upload-sarif@"))
        self.assertEqual(sarif_upload["with"]["sarif_file"], "${{ runner.temp }}/trivy-out/trivy-server.sarif")

        export_step = next(
            s["run"] for s in build_steps if s["name"] == "Generate SBOM and export server image"
        )
        self.assertLess(export_step.index("ghcr.io/anchore/syft:"), export_step.index("docker save"))
        for token in (
            "-o cyclonedx-json",
            "build/release/reze-server-${TAG_NAME}.cdx.json",
            "build/release/reze-server-${TAG_NAME}.cdx.json.sha256",
            "build/docker/reze-server-image.tar",
            "sha256sum reze-server-image.tar > reze-server-image.tar.sha256",
        ):
            self.assertIn(token, export_step)
        self.assertRegex(
            export_step,
            r"ghcr\.io/anchore/syft:v[0-9]+\.[0-9]+\.[0-9]+@sha256:[0-9a-f]{64}",
        )
        build_job_raw = yaml.safe_dump(build_job)
        self.assertNotIn("docker push", build_job_raw)
        self.assertNotIn("docker/login-action", build_job_raw)
        self.assertNotIn("create-release", build_job_raw)

        upload_steps = [s for s in build_steps if (s.get("uses") or "").startswith("actions/upload-artifact@")]
        self.assertEqual(len(upload_steps), 2)
        upload_by_step_name = {s["name"]: s for s in upload_steps}
        img_upload = upload_by_step_name["Upload verified server image archive"]
        bundle_upload = upload_by_step_name["Upload verified release bundle"]
        self.assertNotEqual(img_upload["with"]["name"], bundle_upload["with"]["name"])
        self.assertEqual(img_upload["with"]["retention-days"], 1)
        self.assertEqual(bundle_upload["with"]["retention-days"], 7)
        bundle_paths = {line.strip() for line in bundle_upload["with"]["path"].splitlines() if line.strip()}
        self.assertEqual(
            bundle_paths,
            {
                "build/release/reze-native-${{ github.ref_name }}.tar.gz",
                "build/release/reze-native-${{ github.ref_name }}.tar.gz.sha256",
                "build/release/reze_mm_i386.so",
                "build/release/SHA256SUMS.txt",
                "build/release/reze-server-${{ github.ref_name }}.cdx.json",
                "build/release/reze-server-${{ github.ref_name }}.cdx.json.sha256",
            },
        )

        # 2. publish-image: depends on verify-and-build, scoped to release environment, attests GHCR digest.
        img_job = jobs["publish-image"]
        self.assertEqual(img_job["needs"], ["verify-and-build"])
        self.assertEqual(img_job["environment"], "release")
        self.assertEqual(
            img_job["permissions"],
            {
                "contents": "read",
                "packages": "write",
                "id-token": "write",
                "attestations": "write",
            },
        )
        self.assertEqual(img_job["outputs"]["image_digest"], "${{ steps.push.outputs.digest }}")
        img_steps = img_job["steps"]
        img_uses = [s.get("uses", "") for s in img_steps]
        self.assertTrue(any(u.startswith("actions/download-artifact@") for u in img_uses))
        self.assertTrue(any(u.startswith("docker/login-action@") for u in img_uses))
        self.assertTrue(any(u.startswith("actions/attest-build-provenance@") for u in img_uses))
        img_dl = next(s for s in img_steps if (s.get("uses") or "").startswith("actions/download-artifact@"))
        self.assertEqual(img_dl["with"]["name"], img_upload["with"]["name"])
        load_step_obj = next(s for s in img_steps if "docker load" in s.get("run", ""))
        self.assertEqual(
            load_step_obj["env"]["EXPECTED_IMAGE_SHA256"],
            "${{ needs.verify-and-build.outputs.image_sha256 }}",
        )
        load_step = load_step_obj["run"]
        self.assertIn('[[ ! "${EXPECTED_IMAGE_SHA256}" =~ ^[0-9a-f]{64}$ ]]', load_step)
        direct_img_check = 'printf \'%s  reze-server-image.tar\\n\' "${EXPECTED_IMAGE_SHA256}" | sha256sum -c -'
        self.assertIn(direct_img_check, load_step)
        self.assertLess(load_step.index(direct_img_check), load_step.index("docker load"))
        self.assertLess(load_step.index("sha256sum -c reze-server-image.tar.sha256"), load_step.index("docker load"))
        self.assertNotIn("ACTUAL_IMAGE_SHA256", load_step)
        push_step_obj = next(s for s in img_steps if "docker push" in s.get("run", ""))
        self.assertEqual(
            push_step_obj["env"]["CHANNEL_TAG"],
            "${{ needs.verify-and-build.outputs.channel_tag }}",
        )
        push_step = push_step_obj["run"]
        self.assertIn('docker manifest inspect "${IMAGE}:${TAG_NAME}"', push_step)
        self.assertIn('docker push "${IMAGE}:${TAG_NAME}"', push_step)
        self.assertIn('docker push "${IMAGE}:${CHANNEL_TAG}"', push_step)
        self.assertNotIn("docker build", yaml.safe_dump(img_job))

        # 3. publish-release: depends on verify-and-build & publish-image, scoped to release environment, attests artifacts & SBOM.
        rel_job = jobs["publish-release"]
        self.assertEqual(rel_job["needs"], ["verify-and-build", "publish-image"])
        self.assertEqual(rel_job["environment"], "release")
        self.assertEqual(
            rel_job["permissions"],
            {
                "contents": "write",
                "id-token": "write",
                "attestations": "write",
            },
        )
        rel_steps = rel_job["steps"]
        rel_names = [s["name"] for s in rel_steps]
        rel_uses = [s.get("uses", "") for s in rel_steps]
        self.assertTrue(any(u.startswith("actions/attest-build-provenance@") for u in rel_uses))
        sbom_step = next(s for s in rel_steps if (s.get("uses") or "").startswith("actions/attest-sbom@"))
        self.assertIs(sbom_step["with"]["push-to-registry"], True)
        self.assertLess(
            rel_names.index("Attest native release artifacts"),
            rel_names.index("Publish GitHub Release with verified assets and SBOM"),
        )
        self.assertLess(
            rel_names.index("Attest server image CycloneDX SBOM"),
            rel_names.index("Publish GitHub Release with verified assets and SBOM"),
        )
        checkout_step = next(s for s in rel_steps if (s.get("uses") or "").startswith("actions/checkout@"))
        self.assertIs(checkout_step["with"]["persist-credentials"], False)
        sparse = {line.strip() for line in checkout_step["with"]["sparse-checkout"].splitlines() if line.strip()}
        self.assertEqual(sparse, {"/CHANGELOG.md", "/scripts/ci/release-github.sh"})
        rel_dl = next(s for s in rel_steps if (s.get("uses") or "").startswith("actions/download-artifact@"))
        self.assertEqual(rel_dl["with"]["name"], bundle_upload["with"]["name"])
        verify_bundle_obj = next(s for s in rel_steps if "sha256sum -c SHA256SUMS.txt" in s.get("run", ""))
        self.assertEqual(
            verify_bundle_obj["env"]["EXPECTED_BUNDLE_SHA256"],
            "${{ needs.verify-and-build.outputs.release_bundle_sha256 }}",
        )
        verify_bundle = verify_bundle_obj["run"]
        self.assertIn('[[ ! "${EXPECTED_BUNDLE_SHA256}" =~ ^[0-9a-f]{64}$ ]]', verify_bundle)
        self.assertIn('sha256sum -c "reze-native-${TAG_NAME}.tar.gz.sha256"', verify_bundle)
        self.assertIn('sha256sum -c "reze-server-${TAG_NAME}.cdx.json.sha256"', verify_bundle)
        self.assertIn('if [[ "${ACTUAL_BUNDLE_SHA256}" != "${EXPECTED_BUNDLE_SHA256}" ]]; then', verify_bundle)
        publish_rel = next(s["run"] for s in rel_steps if "create-release" in s.get("run", ""))
        self.assertIn('./scripts/ci/release-github.sh create-release "${TAG_NAME}"', publish_rel)

    def test_dependabot_config_valid_and_guards_base_images(self):
        self.assertFalse((ROOT / "renovate.json").exists())
        cfg = yaml.safe_load((ROOT / ".github/dependabot.yml").read_text(encoding="utf-8"))
        self.assertEqual(cfg["version"], 2)
        updates = cfg["updates"]
        self.assertEqual(len(updates), 3)

        by_key = {(entry["package-ecosystem"], entry["directory"]): entry for entry in updates}
        self.assertIn(("github-actions", "/"), by_key)
        self.assertIn(("docker", "/scripts/docker"), by_key)
        self.assertIn(("docker-compose", "/deploy"), by_key)

        for entry in updates:
            self.assertEqual(entry["schedule"]["interval"], "monthly")
            self.assertLessEqual(entry["open-pull-requests-limit"], 2)
            self.assertTrue(entry.get("groups"))

        docker_ignores = by_key[("docker", "/scripts/docker")]["ignore"]
        for base in ("debian", "node"):
            matching = [r for r in docker_ignores if r.get("dependency-name") == base]
            self.assertTrue(matching, f"Missing Dependabot major ignore rule for {base}")
            self.assertIn("version-update:semver-major", matching[0].get("update-types", []))

        compose_ignores = by_key[("docker-compose", "/deploy")]["ignore"]
        self.assertTrue(
            any(r.get("dependency-name") == "ghcr.io/loic-ck/reze/server" for r in compose_ignores),
            "Missing Dependabot ignore rule for parameterized self-published server image",
        )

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
