#!/usr/bin/env python3
"""Tests for RPG node_overrides / feat_overrides (TRYHARD-01) and schema validation."""

import json
import os
from pathlib import Path
import shutil
import subprocess
import unittest

REPO_ROOT = Path(__file__).resolve().parents[1]
REGISTER_MJS = REPO_ROOT / "scripts" / "modder" / "register.mjs"
RPG_JSON = REPO_ROOT / "configs" / "reze" / "rpg.json"
RPG_SCHEMA_JSON = REPO_ROOT / "configs" / "schemas" / "rpg.schema.json"
RPG_CONFIG_JS = REPO_ROOT / "native" / "scripts" / "addons" / "rpg" / "config.js"
RPG_CSS_FILES = [
    REPO_ROOT / "scripts" / "web" / "rpg_tree.css",
    REPO_ROOT / "scripts" / "web" / "rpg" / "chrome.css",
    REPO_ROOT / "scripts" / "web" / "rpg" / "panels.css",
    REPO_ROOT / "scripts" / "web" / "rpg" / "skill-tree.css",
    REPO_ROOT / "scripts" / "web" / "rpg" / "responsive.css",
]


def _run_node_esm(script: str) -> dict:
    node = shutil.which("node")
    if not node:
        raise RuntimeError("node is required for RPG config override tests")
    proc = subprocess.run(
        [node, "--import", str(REGISTER_MJS), "--input-type=module", "-e", script],
        cwd=REPO_ROOT,
        text=True,
        capture_output=True,
        timeout=30,
        check=False,
    )
    if proc.returncode != 0:
        raise AssertionError(f"node failed (exit {proc.returncode}):\nSTDOUT:\n{proc.stdout}\nSTDERR:\n{proc.stderr}")
    return json.loads(proc.stdout)


class RpgConfigOverridesTest(unittest.TestCase):
    def test_rpg_json_declares_override_maps_and_doc(self):
        rpg = json.loads(RPG_JSON.read_text(encoding="utf-8"))
        self.assertEqual(rpg.get("node_overrides"), {})
        self.assertEqual(rpg.get("feat_overrides"), {})
        self.assertIn("node_overrides", rpg.get("_doc_node_overrides", ""))

    def test_rpg_schema_validates_overrides_and_base_config(self):
        try:
            import jsonschema  # type: ignore
        except ImportError:
            self.skipTest("jsonschema not installed")

        schema = json.loads(RPG_SCHEMA_JSON.read_text(encoding="utf-8"))
        base = json.loads(RPG_JSON.read_text(encoding="utf-8"))
        jsonschema.validate(instance=base, schema=schema)

        overlay = {
            "node_overrides": {
                "h_ks_glass_cannon": {"cost": 6, "stats": {"dmg_mult": 0.35}},
                "z_juggernaut_r1_0": {"cost": 2},
            },
            "feat_overrides": {
                "feat_escape_10": {"target": 15, "bonusSp": 3},
            },
        }
        jsonschema.validate(instance=overlay, schema=schema)

    def test_node_and_feat_overrides_preserve_full_arrays(self):
        script = r'''
import fs from "node:fs";
import * as cfg from "./native/scripts/core/config.js";

const logs = [];
const virtualFiles = new Map();
globalThis.__REZE_MOCK__.server.log = (msg) => logs.push(String(msg));
globalThis.__REZE_MOCK__.server.error = (msg) => logs.push(`ERROR: ${String(msg)}`);
globalThis.__REZE_MOCK__.server.fileExists = (p) => virtualFiles.has(p);
globalThis.__REZE_MOCK__.server.readFile = (p) => (virtualFiles.has(p) ? virtualFiles.get(p) : null);
globalThis.__REZE_MOCK__.server.listDir = () => [];

const baseRpg = JSON.parse(fs.readFileSync("configs/reze/rpg.json", "utf8"));
const humanCount = baseRpg.trees.human.length;
const zombieCount = baseRpg.trees.zombie.length;
const featCount = baseRpg.feats.length;

const origGlass = baseRpg.trees.human.find((n) => n.id === "h_ks_glass_cannon");
const origDmgTaken = origGlass.stats.dmg_taken;
const origZombieNode = baseRpg.trees.zombie.find((n) => n.kind !== "hub");
const origFeat = baseRpg.feats.find((f) => f.id === "feat_escape_10");

// Test real core/config.js cascade: rpg.json + single-perk rpg.local.json.
virtualFiles.set("addons/reze/configs/rpg.json", JSON.stringify(baseRpg));
virtualFiles.set("addons/reze/configs/rpg.local.json", JSON.stringify({
  node_overrides: {
    h_ks_glass_cannon: { cost: 6, stats: { dmg_mult: 0.35 }, id: "ignored_id_change" },
    [origZombieNode.id]: { cost: 4, name: "Custom Zombie Perk" },
    nonexistent_node_id: { cost: 9 },
    __proto__: { cost: 99 },
  },
  feat_overrides: {
    feat_escape_10: { target: 15, bonusSp: 3, id: "ignored_feat_id" },
    nonexistent_feat_id: { target: 99 },
  },
}));
cfg.loadConfig({ mapName: "ze_test" });

const rpgMod = await import("./native/scripts/addons/rpg/config.js");
logs.length = 0;
const loaded = rpgMod.reloadRpgConfig();
const overrideLogs = [...logs];
const hGlass = loaded.trees.human.find((n) => n.id === "h_ks_glass_cannon");
const hHub = loaded.trees.human.find((n) => n.id === "h_start");
const zPatched = loaded.trees.zombie.find((n) => n.id === origZombieNode.id);
const fPatched = loaded.feats.find((f) => f.id === "feat_escape_10");

// Also verify custom tree missing hub logs a warning and falls back safely.
virtualFiles.set("addons/reze/configs/rpg.local.json", JSON.stringify({
  trees: {
    human: [{ id: "custom_first", name: "First", kind: "core", x: 0, y: 0, edges: [], cost: 1, stats: {} }],
    zombie: [{ id: "z_custom", name: "ZFirst", kind: "hub", x: 0, y: 0, edges: [], cost: 0, stats: {} }],
  },
}));
logs.length = 0;
cfg.loadConfig({ mapName: "ze_test" });
rpgMod.reloadRpgConfig();
const hubFallbackId = rpgMod.getTree("human").hubId;
const hubFallbackLogs = [...logs];

process.stdout.write(JSON.stringify({
  humanCount,
  zombieCount,
  featCount,
  loadedHumanCount: loaded.trees.human.length,
  loadedZombieCount: loaded.trees.zombie.length,
  loadedFeatCount: loaded.feats.length,
  hasHub: Boolean(hHub),
  glassCost: hGlass.cost,
  glassDmgMult: hGlass.stats.dmg_mult,
  glassDmgTaken: hGlass.stats.dmg_taken,
  origDmgTaken,
  zombieName: zPatched.name,
  zombieCost: zPatched.cost,
  featTarget: fPatched.target,
  featBonusSp: fPatched.bonusSp,
  featNameUnchanged: fPatched.name === origFeat.name,
  hubFallbackId,
  hubFallbackLogs,
  overrideLogs,
  polluted: ({}).cost !== undefined,
}));
'''
        res = _run_node_esm(script)
        self.assertEqual(res["loadedHumanCount"], res["humanCount"])
        self.assertEqual(res["humanCount"], 52)
        self.assertEqual(res["loadedZombieCount"], res["zombieCount"])
        self.assertEqual(res["zombieCount"], 52)
        self.assertEqual(res["loadedFeatCount"], res["featCount"])
        self.assertEqual(res["featCount"], 18)
        self.assertTrue(res["hasHub"])
        self.assertEqual(res["glassCost"], 6)
        self.assertEqual(res["glassDmgMult"], 0.35)
        self.assertEqual(res["glassDmgTaken"], res["origDmgTaken"])
        self.assertEqual(res["zombieName"], "Custom Zombie Perk")
        self.assertEqual(res["zombieCost"], 4)
        self.assertEqual(res["featTarget"], 15)
        self.assertEqual(res["featBonusSp"], 3)
        self.assertTrue(res["featNameUnchanged"])
        self.assertFalse(res["polluted"])
        self.assertEqual(res["hubFallbackId"], "custom_first")
        self.assertTrue(
            any("missing a hub node" in line for line in res["hubFallbackLogs"]),
            res["hubFallbackLogs"],
        )
        self.assertTrue(
            any("nonexistent_node_id" in line for line in res["overrideLogs"]),
            res["overrideLogs"],
        )
        self.assertTrue(
            any("nonexistent_feat_id" in line for line in res["overrideLogs"]),
            res["overrideLogs"],
        )

    def test_rpg_css_uses_sticker_drop_palette_without_legacy_tokens(self):
        legacy_tokens = (
            "#16110c",
            "#5c4527",
            "#f2c96b",
            "#e8b45a",
            "#d9a54c",
            "#6b502c",
            "#3c2f1f",
            "#0d0a08",
            "#0e0b08",
            "#a69478",
            "#a8987e",
            "#f0e6cc",
            "Georgia",
            "Palatino",
            "Times New Roman",
        )
        for path in RPG_CSS_FILES:
            css = path.read_text(encoding="utf-8")
            for token in legacy_tokens:
                self.assertNotIn(token, css, f"legacy token {token!r} left in {path.name}")


if __name__ == "__main__":
    unittest.main()
