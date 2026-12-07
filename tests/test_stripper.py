import json
from pathlib import Path
import shutil
import subprocess
import sys
import unittest

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from tests.test_modder_phase2 import validate_against_json_schema  # noqa: E402


class StripperTests(unittest.TestCase):
    def test_stripper_addon_commands_config_and_sdk(self):
        node = shutil.which("node")
        self.assertIsNotNone(node, "Node.js is required for stripper tests")
        result = subprocess.run(
            [node, "--no-warnings", "tests/stripper_test.mjs"],
            cwd=ROOT,
            capture_output=True,
            text=True,
            timeout=30,
        )
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertIn("PASS: Native Stripper Tools, Config Schemas & SDK", result.stdout)

    def test_generated_json_schemas_include_stripper_domain_and_map_overlay(self):
        schemas_dir = ROOT / "configs" / "schemas"
        core_schema = json.loads((schemas_dir / "core.schema.json").read_text(encoding="utf-8"))
        map_schema = json.loads((schemas_dir / "map.schema.json").read_text(encoding="utf-8"))

        self.assertIn("stripper", core_schema.get("properties", {}))
        self.assertIn("stripper", map_schema.get("properties", {}))

        valid_payload = {
            "stripper": {
                "enabled": True,
                "log_actions": False,
                "filter": [{"classname": "func_door", "model": "*14"}],
                "modify": [
                    {
                        "match": {"classname": "func_button", "targetname": "btn_gate"},
                        "delete": ["message"],
                        "replace": {"wait": "10"},
                        "insert": {"delay": "2"},
                    }
                ],
                "add": [{"classname": "info_player_start", "origin": "0 0 64"}],
            }
        }
        self.assertEqual(validate_against_json_schema(valid_payload, core_schema, "core"), [])
        self.assertEqual(validate_against_json_schema(valid_payload, map_schema, "map"), [])

        invalid_payload = {
            "stripper": {
                "modify": [
                    {"replace": {"wait": "10"}, "delete": [""]},
                ]
            }
        }
        core_errors = validate_against_json_schema(invalid_payload, core_schema, "core")
        self.assertTrue(any("match: missing required key" in err for err in core_errors), core_errors)
        self.assertTrue(any("string must not be empty" in err for err in core_errors), core_errors)


if __name__ == "__main__":
    unittest.main()
