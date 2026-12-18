from pathlib import Path
import json
import shutil
import subprocess
import unittest

ROOT = Path(__file__).resolve().parents[1]


class BotMapHazardsTest(unittest.TestCase):
    def test_yapb_map_hazards_contract(self):
        node = shutil.which("node")
        self.assertIsNotNone(node, "Node.js is required for YaPB map hazard tests")
        result = subprocess.run(
            [node, "--no-warnings", "--experimental-vm-modules", "tests/yapb_map_hazards_test.mjs"],
            cwd=ROOT,
            capture_output=True,
            text=True,
            timeout=30,
        )
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertIn("PASS: YaPB map hazards", result.stdout)

    def test_parkour_map_override_is_valid_against_schema(self):
        parkour_cfg = json.loads(
            (ROOT / "configs/reze/maps/ze_parkour_fabi.json").read_text(encoding="utf-8")
        )
        self.assertEqual(
            parkour_cfg.get("bots", {}).get("behavior", {}).get("human_speed_multiplier"),
            1.0,
        )
        node = shutil.which("node")
        self.assertIsNotNone(node, "Node.js is required for config validation")
        bots_base = json.loads((ROOT / "configs/reze/bots.json").read_text(encoding="utf-8"))
        core_base = json.loads((ROOT / "configs/reze/core.json").read_text(encoding="utf-8"))
        core_base["bots"] = bots_base
        core_base["bots"]["behavior"]["human_speed_multiplier"] = 1.0
        program = """
          import { validateEffectiveConfig } from "./native/scripts/core/config_validation.js";
          let input = "";
          for await (const chunk of process.stdin) input += chunk;
          const result = validateEffectiveConfig(JSON.parse(input), {});
          process.stdout.write(JSON.stringify(result.diagnostics));
        """
        res = subprocess.run(
            [
                node,
                "--import", str(ROOT / "scripts/modder/register.mjs"),
                "--input-type=module",
                "-e", program,
            ],
            cwd=ROOT,
            input=json.dumps(core_base),
            capture_output=True,
            text=True,
            timeout=30,
        )
        self.assertEqual(res.returncode, 0, res.stderr)
        self.assertEqual(json.loads(res.stdout), [])


if __name__ == "__main__":
    unittest.main()
