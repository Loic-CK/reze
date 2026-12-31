"""Contract tests for SonarQube Cloud config and GitHub Actions workflow."""

from __future__ import annotations

import pathlib
import re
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

    def test_sonar_workflow_pins_scanner_and_isolates_secret(self):
        data = yaml.safe_load((ROOT / ".github/workflows/sonar.yml").read_text(encoding="utf-8"))
        self.assertEqual(data["permissions"], {"contents": "read"})
        self.assertEqual(data["env"]["SONAR_WAIT_GATE"], "false")

        steps = data["jobs"]["sonar"]["steps"]
        for step in steps:
            uses = step.get("uses")
            if uses and not uses.startswith("./"):
                self.assertRegex(uses, r"@[0-9a-f]{40}$", f"Unpinned action: {uses}")

        by_name = {s["name"]: s for s in steps}
        checkout = by_name["Checkout repository with full history"]
        self.assertEqual(checkout["with"]["fetch-depth"], 0)
        export = by_name["Export compile_commands.json"]["run"]
        self.assertIn("CMAKE_EXPORT_COMPILE_COMMANDS=ON", export)
        self.assertIn("scripts/lib/paths.sh", export)

        scan = by_name["Run coverage and SonarQube scan"]
        self.assertEqual(scan["env"]["SONAR_TOKEN"], "${{ secrets.SONAR_TOKEN }}")
        self.assertIn("/opt/sonar-scanner/bin/sonar-scanner", scan["run"])
        self.assertIn("-Dsonar.scanner.skipJreProvisioning=true", scan["run"])
        self.assertIn("run-coverage.sh --ci --out build/coverage", scan["run"])
        self.assertLess(scan["run"].index("sha256sum -c"), scan["run"].index("zipfile -e"))

        builder = (ROOT / "scripts/docker/ci-builder.Dockerfile").read_text(encoding="utf-8")
        self.assertRegex(
            builder,
            r"FROM sonarsource/sonar-scanner-cli:[0-9][^\s@]+@sha256:[0-9a-f]{64} AS scanner",
        )

    def test_build_native_exports_compile_commands(self):
        text = (ROOT / "scripts/build-native.sh").read_text(encoding="utf-8")
        self.assertIn("-DCMAKE_EXPORT_COMPILE_COMMANDS=ON", text)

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
