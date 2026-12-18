#!/usr/bin/env python3
"""Focused tests for the generated ReZE QuickJS API reference."""

import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import unittest


REPO_ROOT = Path(__file__).resolve().parents[1]
GENERATOR = REPO_ROOT / "scripts" / "generate_reze_api.py"
if str(REPO_ROOT) not in sys.path:
    sys.path.insert(0, str(REPO_ROOT))

from scripts.generate_reze_api import render_outputs  # noqa: E402
from scripts.reze_api_manifest import build_manifest  # noqa: E402


def member_map(items):
    return {item["name"]: item for item in items}


class RezeApiGeneratorTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.manifest = build_manifest(REPO_ROOT)

    def test_output_is_deterministic(self):
        self.assertEqual(render_outputs(REPO_ROOT), render_outputs(REPO_ROOT))
        self.assertEqual(
            set(render_outputs(REPO_ROOT)),
            {"reze-api.json", "REZE_API.md"},
        )

    def test_committed_api_docs_are_current(self):
        result = self._run_generator("--check")
        self.assertEqual(
            result.returncode,
            0,
            f"Committed docs/reze-api.json or docs/REZE_API.md is out of date:\n"
            f"{result.stdout}{result.stderr}",
        )
        self.assertIn("ReZE API reference is current.", result.stdout)

    def test_check_mode_detects_missing_stale_and_current_outputs(self):
        relative_dir = Path("tests") / f".reze-api-check-{os.getpid()}"
        output_dir = REPO_ROOT / relative_dir
        shutil.rmtree(output_dir, ignore_errors=True)
        try:
            initial = self._run_generator("--check", "--output-dir", str(relative_dir))
            self.assertNotEqual(initial.returncode, 0)
            self.assertFalse(output_dir.exists())

            generated = self._run_generator("--output-dir", str(relative_dir))
            self.assertEqual(generated.returncode, 0, generated.stderr)
            current = self._run_generator("--check", "--output-dir", str(relative_dir))
            self.assertEqual(current.returncode, 0, current.stderr)

            with (output_dir / "reze-api.json").open("a", encoding="utf-8") as fh:
                fh.write("\n")
            stale = self._run_generator("--check", "--output-dir", str(relative_dir))
            self.assertNotEqual(stale.returncode, 0)
            self.assertIn("Out of date:", stale.stderr)
        finally:
            shutil.rmtree(output_dir, ignore_errors=True)

    def test_manifest_represents_types_namespaces_and_mutability(self):
        manifest = self.manifest
        self.assertIn("server", manifest["module"]["exports"])
        self.assertIn("Player", {item["name"] for item in manifest["types"]["interfaces"]})

        server = next(
            item for item in manifest["module"]["namespaces"]
            if item["name"] == "server"
        )
        members = member_map(server["members"])
        self.assertTrue(members["version"]["readonly"])
        self.assertEqual(members["changeMap"]["kind"], "method")
        self.assertEqual(members["changeMap"]["returns"], "void")

        player = next(item for item in manifest["handles"] if item["name"] == "Player")
        player_members = member_map(player["members"])
        self.assertTrue(player_members["id"]["readonly"])
        self.assertFalse(player_members["origin"]["readonly"])
        self.assertEqual(player_members["origin"]["type"], "Vec3")

        cs_team = next(
            enum for enum in manifest["module"]["enums"]
            if enum["name"] == "CsTeam"
        )
        values = {item["name"]: item["value"] for item in cs_team["members"]}
        self.assertEqual(values["CT"], 2)
        self.assertEqual(values["Spectator"], 3)

    def test_events_include_cancellation_native_mutation_and_source_gaps(self):
        events = {item["name"]: item for item in self.manifest["events"]}
        damage = events["player_take_damage"]
        self.assertTrue(damage["declarationCancellable"])
        self.assertTrue(damage["nativeCancellable"])
        self.assertEqual(damage["payloadType"], "PlayerTakeDamageEvent")
        self.assertEqual(damage["nativeMutableFields"], ["damage"])

        prepare = events["prepare_reload"]
        self.assertTrue(prepare["typed"])
        self.assertEqual(prepare["handlerType"], "() => void")
        self.assertIn(
            "native/scripts/main.js", prepare["usedBy"]
        )
        gap_codes = {gap["code"] for gap in self.manifest["sourceGaps"]}
        self.assertNotIn("event-missing-from-declaration", gap_codes)
        self.assertNotIn("missing-map-profile-types", gap_codes)

    def test_binding_and_facade_surfaces_are_derived(self):
        coverage = self.manifest["bindingCoverage"]
        self.assertEqual(coverage["nativeOnlyExports"], [])
        self.assertEqual(coverage["declarationOnlyExports"], [])
        for handle in coverage["handles"].values():
            self.assertEqual(handle["nativeOnlyMethods"], [])
            self.assertEqual(handle["declarationOnlyMethods"], [])
            self.assertEqual(handle["nativeOnlyProperties"], [])
            self.assertEqual(handle["declarationOnlyProperties"], [])
            self.assertEqual(handle["mutabilityDrift"], {})

        mapprofile = next(
            facade for facade in self.manifest["facades"]
            if facade["path"] == "native/scripts/modules/mapprofile.js"
        )
        self.assertIn("buildProfile", mapprofile["exports"])
        self.assertEqual(
            mapprofile["import"],
            'import * as mapprofile from "./modules/mapprofile.js";',
        )

        generated = json.loads(render_outputs(REPO_ROOT)["reze-api.json"])
        self.assertEqual(generated["format"], "reze-quickjs-api")

    def _run_generator(self, *args):
        return subprocess.run(
            [sys.executable, str(GENERATOR), *args],
            cwd=REPO_ROOT,
            text=True,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            check=False,
        )


class PreCommitRezeApiHookTest(unittest.TestCase):
    _GIT_ENV_STRIP = (
        "GIT_DIR",
        "GIT_WORK_TREE",
        "GIT_INDEX_FILE",
        "GIT_COMMON_DIR",
    )
    _FIXTURE_FILES = (
        ".githooks/pre-commit",
        "VERSION",
        "scripts/gitops-check.sh",
        "scripts/check_js_modules.py",
        "scripts/check_repo_hygiene.py",
        "scripts/generate_reze_api.py",
        "scripts/reze_api_manifest.py",
        "scripts/reze_api_parser.py",
        "native/src/js_bindings.cpp",
        "native/src/js_host.cpp",
        "native/src/js/events.cpp",
        "docs/reze-api.json",
        "docs/REZE_API.md",
        "README.md",
    )

    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        self.repo = Path(self._tmp.name)
        for rel in self._FIXTURE_FILES:
            src = REPO_ROOT / rel
            dst = self.repo / rel
            dst.parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(src, dst)
        shutil.copytree(REPO_ROOT / "native/scripts", self.repo / "native/scripts")

        self._git("init", check=True)
        self._git("config", "user.name", "ReZE Dev", check=True)
        self._git("config", "user.email", "reze-dev@localhost", check=True)
        self._git("add", "-A", check=True)
        self._git("commit", "-m", "chore: initial fixture", check=True)
        self._git("config", "core.hooksPath", ".githooks", check=True)

    def tearDown(self):
        self._tmp.cleanup()

    def _git(self, *args, check=False):
        env = {k: v for k, v in os.environ.items() if k not in self._GIT_ENV_STRIP}
        return subprocess.run(
            ["git", *args],
            cwd=self.repo,
            env=env,
            text=True,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            check=check,
        )

    def test_regenerates_and_stages_api_docs_on_input_commit(self):
        dts_path = self.repo / "native/scripts/types/reze.d.ts"
        dts_text = dts_path.read_text(encoding="utf-8")
        marker = "/** X coordinate for pre-commit test. */"
        updated = dts_text.replace(
            "  export interface Vec3 {\n    x: number;",
            f"  export interface Vec3 {{\n    {marker}\n    x: number;",
            1,
        )
        self.assertNotEqual(updated, dts_text)
        dts_path.write_text(updated, encoding="utf-8")

        self._git("add", "native/scripts/types/reze.d.ts", check=True)
        commit = self._git("commit", "-m", "test: update dts doc")
        self.assertEqual(commit.returncode, 0, commit.stdout + commit.stderr)

        committed = self._git(
            "show", "--name-only", "--format=", "HEAD", check=True
        ).stdout.splitlines()
        self.assertEqual(
            set(committed),
            {
                "native/scripts/types/reze.d.ts",
                "docs/reze-api.json",
                "docs/REZE_API.md",
            },
        )
        api_json = (self.repo / "docs/reze-api.json").read_text(encoding="utf-8")
        self.assertIn("X coordinate for pre-commit test.", api_json)

        check_res = subprocess.run(
            [
                sys.executable,
                "-B",
                str(self.repo / "scripts/generate_reze_api.py"),
                "--root",
                str(self.repo),
                "--check",
            ],
            cwd=self.repo,
            text=True,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            check=False,
        )
        self.assertEqual(check_res.returncode, 0, check_res.stdout + check_res.stderr)
        status = self._git("status", "--porcelain", check=True).stdout.strip()
        self.assertEqual(status, "")

    def test_blocks_commit_when_unstaged_api_input_changes_exist(self):
        dts_path = self.repo / "native/scripts/types/reze.d.ts"
        dts_path.write_text(
            dts_path.read_text(encoding="utf-8") + "\n// staged comment\n",
            encoding="utf-8",
        )
        self._git("add", "native/scripts/types/reze.d.ts", check=True)

        main_path = self.repo / "native/scripts/main.js"
        main_path.write_text(
            main_path.read_text(encoding="utf-8") + "\n// unstaged comment\n",
            encoding="utf-8",
        )

        commit = self._git("commit", "-m", "test: partial staging")
        self.assertNotEqual(commit.returncode, 0)
        self.assertIn(
            "Unstaged or untracked changes exist in ReZE API inputs",
            commit.stderr,
        )
        self.assertEqual(
            self._git("diff", "--", "docs/reze-api.json", check=True).stdout, ""
        )
        self.assertEqual(
            self._git("diff", "--cached", "--", "docs/reze-api.json", check=True).stdout,
            "",
        )

    def test_skips_api_regeneration_for_unrelated_commits(self):
        main_path = self.repo / "native/scripts/main.js"
        main_path.write_text(
            main_path.read_text(encoding="utf-8") + "\n// unstaged comment\n",
            encoding="utf-8",
        )
        readme_path = self.repo / "README.md"
        readme_path.write_text(
            readme_path.read_text(encoding="utf-8") + "\n<!-- touch -->\n",
            encoding="utf-8",
        )
        self._git("add", "README.md", check=True)
        commit = self._git("commit", "-m", "docs: touch readme")
        self.assertEqual(commit.returncode, 0, commit.stdout + commit.stderr)

        committed = self._git(
            "show", "--name-only", "--format=", "HEAD", check=True
        ).stdout.splitlines()
        self.assertEqual(committed, ["README.md"])


if __name__ == "__main__":
    unittest.main()
