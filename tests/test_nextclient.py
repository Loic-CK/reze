#!/usr/bin/env python3
"""Unit and schema contract tests for the NextClient Progressive UX addon."""

import json
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from tests.test_modder_phase2 import validate_against_json_schema  # noqa: E402


class NextClientTests(unittest.TestCase):
    def test_nextclient_addon_ux_xp_commands_and_sdk(self):
        node = shutil.which("node")
        self.assertIsNotNone(node, "Node.js is required for nextclient tests")
        proc = subprocess.run(
            [node, "--no-warnings", "tests/nextclient_test.mjs"],
            cwd=ROOT,
            capture_output=True,
            text=True,
            timeout=30,
            check=False,
        )
        self.assertEqual(proc.returncode, 0, proc.stdout + proc.stderr)
        self.assertIn("PASS: NextClient Progressive UX, Schemas & SDK", proc.stdout)

    def test_generated_json_schemas_include_nextclient_domain_and_map_overlay(self):
        schemas_dir = ROOT / "configs" / "schemas"
        core_schema = json.loads((schemas_dir / "core.schema.json").read_text(encoding="utf-8"))
        map_schema = json.loads((schemas_dir / "map.schema.json").read_text(encoding="utf-8"))

        self.assertIn("nextclient", core_schema.get("properties", {}))
        self.assertIn("nextclient", map_schema.get("properties", {}))

        valid_payload = {
            "nextclient": {
                "enabled": True,
                "welcome_message": True,
                "bonus_xp_mult": 1.15,
                "cvar_sandbox": {"cl_minmodels": "0"},
                "boss_hud_sprite": {
                    "enabled": True,
                    "channel": 1,
                    "sprite": "sprites/reze_boss_hp.spr",
                    "x": 0.5,
                    "y": 0.12,
                    "scale_x": 1.0,
                    "scale_y": 1.0,
                    "alpha": 230,
                    "render_mode": 5,
                },
                "materia_hud_sprite": {
                    "enabled": True,
                    "channel": 2,
                    "sprite": "sprites/reze_materia_hud.spr",
                    "x": 0.03,
                    "y": 0.32,
                    "scale_x": 0.8,
                    "scale_y": 0.8,
                    "alpha": 210,
                    "render_mode": 5,
                },
                "private_assets": [
                    {
                        "path": "sprites/reze_boss_hp.spr",
                        "ncl_path": "sprites/nextclient/reze_boss_hp_hd.spr",
                        "replace": True,
                    }
                ],
            }
        }
        self.assertEqual(validate_against_json_schema(valid_payload, core_schema, "core"), [])
        self.assertEqual(validate_against_json_schema(valid_payload, map_schema, "map"), [])

        checked_in_path = ROOT / "configs" / "reze" / "nextclient.json"
        self.assertTrue(
            checked_in_path.is_file(),
            "tracked config missing: configs/reze/nextclient.json")
        checked_in = json.loads(checked_in_path.read_text(encoding="utf-8"))
        self.assertEqual(
            validate_against_json_schema({"nextclient": checked_in}, core_schema, "core"),
            [],
        )

        invalid_payload = {
            "nextclient": {
                "bonus_xp_mult": -1,
                "private_assets": [{"path": "", "replace": True}],
            }
        }
        core_errors = validate_against_json_schema(invalid_payload, core_schema, "core")
        self.assertTrue(any("< 0" in err for err in core_errors), core_errors)
        self.assertTrue(any("string must not be empty" in err for err in core_errors), core_errors)
        self.assertTrue(any("ncl_path: missing required key" in err for err in core_errors), core_errors)

    def test_cpp_nextclient_protocol_helpers(self):
        cxx = shutil.which("c++") or shutil.which("g++")
        self.assertIsNotNone(cxx, "C++ compiler is required for NextClient C++ helper tests")

        harness_src = r"""
#include "bridge/nextclient.h"
#include <cassert>
#include <cstdint>
#include <string>

int main() {
    using namespace reze::nextclient;

    int maj = -1, min = -1, pat = -1;
    assert(ParseSemVer("2.4.1", maj, min, pat) && maj == 2 && min == 4 && pat == 1);
    assert(ParseSemVer("2.4.0-rc1", maj, min, pat) && maj == 2 && min == 4 && pat == 0);
    assert(!ParseSemVer("01.2.3", maj, min, pat));
    assert(!ParseSemVer("", maj, min, pat));
    assert(!ParseSemVer("2.4", maj, min, pat));

    reze::engine::NextClientInfo v240{};
    v240.major = 2; v240.minor = 4; v240.patch = 0;
    assert(IsVersionAtLeast(v240, 2, 4, 0));

    reze::engine::NextClientInfo v239{};
    v239.major = 2; v239.minor = 3; v239.patch = 9;
    assert(!IsVersionAtLeast(v239, 2, 4, 0));

    reze::engine::NextClientInfo v300{};
    v300.major = 3; v300.minor = 0; v300.patch = 0;
    assert(IsVersionAtLeast(v300, 2, 4, 0));

    assert(LookupSandboxCvarId("cl_forwardspeed") == 0);
    assert(LookupSandboxCvarId("cl_minmodels") == 5);
    assert(LookupSandboxCvarId("CL_WEATHER") == 25);
    assert(LookupSandboxCvarId("hud_deathnotice_max") == 41);
    assert(LookupSandboxCvarId("unknown") == -1);

    const char digits[] = "123456789";
    const uint32_t crc = ComputeCrc32(reinterpret_cast<const uint8_t*>(digits), 9);
    assert(FormatCrc32Hex(crc) == "cbf43926");

    assert(IsValidRelativeAssetPath("sprites/reze_boss_hp.spr"));
    assert(!IsValidRelativeAssetPath(""));
    assert(!IsValidRelativeAssetPath("/abs"));
    assert(!IsValidRelativeAssetPath("../escape"));
    assert(!IsValidRelativeAssetPath("a\\b"));
    assert(!IsValidRelativeAssetPath("a:b"));

    assert(
        FormatPrivatePrecacheLine(true, "sprites/a.spr", "sprites/b.spr", crc, 9) ==
        "1:sprites/a.spr:sprites/b.spr:cbf43926:9"
    );
    return 0;
}
"""
        with tempfile.TemporaryDirectory() as tmpdir:
            tmp = Path(tmpdir)
            src_path = tmp / "test_nextclient_helpers.cpp"
            bin_path = tmp / "test_nextclient_helpers"
            src_path.write_text(harness_src, encoding="utf-8")

            comp = subprocess.run(
                [cxx, "-std=c++20", "-Wall", "-Wextra", f"-I{ROOT / 'native' / 'src'}", str(src_path), "-o", str(bin_path)],
                cwd=ROOT,
                capture_output=True,
                text=True,
                timeout=30,
                check=False,
            )
            self.assertEqual(comp.returncode, 0, comp.stdout + comp.stderr)

            run = subprocess.run(
                [str(bin_path)],
                cwd=ROOT,
                capture_output=True,
                text=True,
                timeout=10,
                check=False,
            )
            self.assertEqual(run.returncode, 0, run.stdout + run.stderr)


if __name__ == "__main__":
    unittest.main()
