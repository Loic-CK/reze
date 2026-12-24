"""Contract tests for SonarQube Cloud config, pipeline, and setup flags."""

from __future__ import annotations

import pathlib
import re
import shlex
import subprocess
import unittest

import yaml

ROOT = pathlib.Path(__file__).resolve().parent.parent


class TestSonarQubeSetup(unittest.TestCase):
    def test_sonar_properties_contain_no_account_secrets_and_point_to_compile_db(self):
        props_path = ROOT / "sonar-project.properties"
        text = props_path.read_text(encoding="utf-8")
        self.assertIn("sonar.host.url=https://sonarcloud.io", text)
        self.assertIn("sonar.cfamily.compile-commands=build/native/compile_commands.json", text)
        self.assertIn(".sonar-scanner/**", text)
        self.assertIn("sonar.python.version=", text)
        self.assertNotRegex(text, r"(?m)^sonar\.organization=")
        self.assertNotRegex(text, r"(?m)^sonar\.projectKey=")
        self.assertNotIn("sonar.token", text)
        self.assertNotIn("sonar.login", text)

    def test_cloudbuild_sonar_yaml_pins_scanner_and_isolates_secret(self):
        data = yaml.safe_load((ROOT / "cloudbuild.sonar.yaml").read_text(encoding="utf-8"))
        self.assertEqual(data["options"]["logging"], "CLOUD_LOGGING_ONLY")
        secrets = data["availableSecrets"]["secretManager"]
        self.assertEqual(len(secrets), 1)
        self.assertEqual(secrets[0]["env"], "SONAR_TOKEN")

        steps = {step["id"]: step for step in data["steps"]}
        self.assertEqual(
            list(steps.keys()),
            ["check-sonar-config", "export-compile-commands", "run-coverage", "fetch-history", "sonar-scan"],
        )
        for step_id in ("check-sonar-config", "export-compile-commands", "run-coverage", "fetch-history"):
            self.assertNotIn("secretEnv", steps[step_id])
            self.assertEqual(steps[step_id]["waitFor"], ["-"])
        self.assertEqual(
            steps["sonar-scan"]["waitFor"],
            ["check-sonar-config", "export-compile-commands", "run-coverage", "fetch-history"],
        )
        self.assertEqual(data["substitutions"]["_GIT_REPO_URL"], "https://gitlab.com/reze-cs/reze.git")
        self.assertEqual(data["substitutions"]["_SONAR_WAIT_GATE"], "false")
        self.assertEqual(steps["fetch-history"]["env"], ["BRANCH_NAME=$BRANCH_NAME"])
        self.assertIn("REZE_SDK_ROOT=/nonexistent", steps["run-coverage"]["env"])
        self.assertEqual(steps["sonar-scan"]["env"], ["PROJECT_ID=$PROJECT_ID", "BRANCH_NAME=$BRANCH_NAME"])
        self.assertEqual(steps["sonar-scan"]["secretEnv"], ["SONAR_TOKEN"])
        builder = (ROOT / "scripts/docker/ci-builder.Dockerfile").read_text()
        self.assertRegex(
            builder,
            r"FROM sonarsource/sonar-scanner-cli:[0-9][^\s@]+@sha256:[0-9a-f]{64} AS scanner",
        )
        self.assertTrue(steps["sonar-scan"]["name"].endswith("/ci-lint:trixie"))
        scan_script = " ".join(steps["sonar-scan"]["args"])
        cache = ('--bucket "$${PROJECT_ID}_cloudbuild" --object reze-cache/sonar-cache.tar.gz '
                 '--dir /workspace/.sonar-cache/cache || true')
        restore = f"python3 scripts/ci/gcs_cache.py restore {cache}"
        save = f"python3 scripts/ci/gcs_cache.py save {cache}"
        self.assertEqual(scan_script.count("gcs_cache.py"), 2)
        self.assertNotIn("SONAR_TOKEN", scan_script)
        self.assertLess(scan_script.index("mkdir -p /workspace/.sonar-cache/cache"), scan_script.index(restore))
        self.assertLess(scan_script.index(restore), scan_script.index('-Dsonar.userHome=/workspace/.sonar-cache'))
        self.assertTrue(scan_script.rstrip().endswith(
            f'if [[ "$$BRANCH_NAME" == "main" ]]; then\n  {save}\nfi'))
        self.assertIn("/opt/sonar-scanner/bin/sonar-scanner", scan_script)
        self.assertIn("-Dsonar.scanner.skipJreProvisioning=true", scan_script)
        self.assertIn("-Dsonar.nodejs.executable=$$(command -v node)", scan_script)
        self.assertIn('"$${NODE_ARG[@]}"', scan_script)
        self.assertLess(scan_script.index("sha256sum -c"), scan_script.index("zipfile -e"))
        history = " ".join(steps["fetch-history"]["args"])
        self.assertIn("--is-shallow-repository", history)
        self.assertIn("fetch --unshallow", history)
        export_script = " ".join(steps["export-compile-commands"]["args"])
        self.assertIn("CMAKE_EXPORT_COMPILE_COMMANDS=ON", export_script)
        self.assertIn("scripts/lib/paths.sh", export_script)
        self.assertIn('-DREZE_SDK_DIR="$$PWD/sdk"', export_script)

    def test_build_native_exports_compile_commands(self):
        text = (ROOT / "scripts/build-native.sh").read_text(encoding="utf-8")
        self.assertIn("-DCMAKE_EXPORT_COMPILE_COMMANDS=ON", text)

    def test_gcp_ci_setup_sonar_dry_run_and_required_flags(self):
        bad = subprocess.run(
            [
                "bash",
                "scripts/gcp-ci-setup.sh",
                "--project",
                "demo-project",
                "--skip-image-build",
                "--enable-sonar",
                "--dry-run",
            ],
            cwd=ROOT,
            capture_output=True,
            text=True,
        )
        self.assertNotEqual(bad.returncode, 0)
        self.assertIn("--sonar-org", bad.stderr)

        good = subprocess.run(
            [
                "bash",
                "scripts/gcp-ci-setup.sh",
                "--project",
                "demo-project",
                "--skip-image-build",
                "--enable-sonar",
                "--sonar-org",
                "my-org",
                "--sonar-project-key",
                "my-org_reze",
                "--dry-run",
            ],
            cwd=ROOT,
            capture_output=True,
            text=True,
            check=True,
        )
        self.assertIn("reze-sonar-main", good.stdout)
        self.assertIn("cloudbuild.sonar.yaml", good.stdout)
        sonar_line = next(
            line for line in good.stdout.splitlines() if "--name=reze-sonar-main" in line
        )
        self.assertIn(
            "--included-files=native/**,scripts/**,configs/reze/**,tests/**,sonar-project.properties,cloudbuild.sonar.yaml",
            shlex.split(sonar_line),
        )
        self.assertIn("_SONAR_ORG=my-org", good.stdout)
        self.assertIn("_SONAR_PROJECT_KEY=my-org_reze", good.stdout)
        self.assertIn("_SONAR_TOKEN_SECRET=sonar-token", good.stdout)

    def test_sonarqube_doc_links_resolve(self):
        doc = ROOT / "docs/SONARQUBE.md"
        text = doc.read_text(encoding="utf-8")
        links = re.findall(r"\[[^\]]+\]\(([^)#]+)(?:#[^)]*)?\)", text)
        for target in links:
            if target.startswith(("http://", "https://")):
                continue
            resolved = (doc.parent / target).resolve()
            self.assertTrue(resolved.exists(), f"Broken link in docs/SONARQUBE.md: {target}")


if __name__ == "__main__":
    unittest.main()
