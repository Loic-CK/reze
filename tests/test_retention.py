import json
from pathlib import Path
import shutil
import subprocess
import unittest

ROOT = Path(__file__).resolve().parents[1]


class RetentionTests(unittest.TestCase):
    def test_retention_json_shape_and_starter_pools(self):
        cfg = json.loads((ROOT / "configs/reze/retention.json").read_text(encoding="utf-8"))
        self.assertIsInstance(cfg, dict)
        self.assertEqual(set(cfg.keys()), {"quests", "happy_hour", "discord"})

        quests = cfg["quests"]
        self.assertTrue(quests["enabled"])
        self.assertEqual(quests["daily_count"], 3)
        self.assertEqual(quests["weekly_count"], 2)
        self.assertEqual(len(quests["daily_pool"]), 5)
        self.assertEqual(len(quests["weekly_pool"]), 3)

        daily_metrics = {q["metric"] for q in quests["daily_pool"]}
        self.assertEqual(
            daily_metrics,
            {"escapes", "damage_dealt", "infections", "triggers", "boss_kills"},
        )
        weekly_metrics = {q["metric"] for q in quests["weekly_pool"]}
        self.assertEqual(weekly_metrics, {"escapes", "damage_dealt", "boss_kills"})

        hh = cfg["happy_hour"]
        self.assertTrue(hh["enabled"])
        self.assertEqual(len(hh["windows"]), 2)
        self.assertEqual({w["id"] for w in hh["windows"]}, {"night_free_vip", "weekend_boost"})

    def test_retention_quests_happy_hour_and_dynamic_vip_flags(self):
        node = shutil.which("node")
        self.assertIsNotNone(node, "Node.js is required for retention tests")
        result = subprocess.run(
            [node, "--no-warnings", "tests/retention_test.mjs"],
            cwd=ROOT,
            capture_output=True,
            text=True,
            timeout=30,
        )
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertIn(
            "PASS: Retention Quests, Free-VIP Happy Hour & Dynamic VIP Security",
            result.stdout,
        )


if __name__ == "__main__":
    unittest.main()
