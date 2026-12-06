#!/usr/bin/env python3
"""Focused tests for the generated ReZE QuickJS API reference."""

import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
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
        self.assertIn("missing-map-profile-types", gap_codes)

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


if __name__ == "__main__":
    unittest.main()
