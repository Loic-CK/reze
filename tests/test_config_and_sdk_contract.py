#!/usr/bin/env python3
"""Contract tests for the ReZE runtime: JSON config schemas and the
C++ <-> TypeScript SDK surface parity.

Covers:

  1. Every ``configs/reze/**/*.json`` parses cleanly and is a top-level object.
  2. ``core.json`` / ``classes.json`` / ``items.json`` / ``weapons.json`` schema
     integrity (sections, valid IDs/names, finite numeric stats/costs).
  3. ``rpg.json`` skill-tree graph integrity for both the ``human`` and
     ``zombie`` trees: node fields, single zero-cost hub, acyclic/symmetric
     edges without dangling IDs, full BFS reachability from the hub, feat
     references, STAT_META stat-key coverage, identity + caps sanity.
  4. Parity between the native ``reze`` ES module built in
     ``native/src/js_bindings.cpp`` (``JS_SetModuleExport`` / namespace
     ``SetMethod`` / ``SetGetterSetter`` blocks, ``InstallPlayerPrototype`` /
     ``InstallEntityPrototype``) and the SDK declarations in
     ``native/scripts/types/reze.d.ts``: identical export set, identical
     namespace members (methods vs. properties, setter <-> non-readonly),
     identical enum members/values, and identical Player/Entity prototype
     members.

Run with: ``python3 -m unittest tests/test_config_and_sdk_contract.py -v``
"""

import json
import math
import os
import re
import subprocess
import sys
import unittest
from collections import deque

THIS_DIR = os.path.dirname(os.path.abspath(__file__))
if THIS_DIR not in sys.path:
    sys.path.insert(0, THIS_DIR)

import sdk_dts_contract

REPO_ROOT = os.path.dirname(THIS_DIR)

# native/scripts/core/config_validation.js transitively imports core/utils.js,
# whose top-level `import * as reze from "reze"` only resolves through the
# modder mock loader. Preload the same --import shim scripts/reze_mod.py uses
# so bare-node validator runs can evaluate the native module graph.
NODE_MODULE_RUNNER = [
    "node",
    "--import", os.path.join(REPO_ROOT, "scripts", "modder", "register.mjs"),
    "--input-type=module",
    "-e",
]

CONFIG_DIR = os.path.join(REPO_ROOT, "configs", "reze")
RPG_TREE_JS = os.path.join(REPO_ROOT, "scripts", "web", "rpg_tree.js")
JS_BINDINGS_CPP = os.path.join(REPO_ROOT, "native", "src", "js_bindings.cpp")
REZE_DTS = os.path.join(REPO_ROOT, "native", "scripts", "types", "reze.d.ts")

# Sections that must exist in configs/reze/core.json (verified against the
# actual file). Every top-level section must additionally be a non-empty dict.
EXPECTED_CORE_SECTIONS = [
    "core", "round", "modes", "movement", "infection", "classes",
    "combat", "grenades", "director", "economy", "shop", "hud", "stage_hud",
    "los", "lasers", "bosses", "escalation", "radar_pings", "materia",
    "leader", "admin", "mapvote", "i18n", "ez_compat",
]

NODE_KINDS = {"hub", "core", "notable", "keystone"}

EXPECTED_CAP_KEYS = [
    "human_speed_max", "human_dmg_max", "human_kb_max", "human_hp_max",
    "human_armor_max", "zombie_speed_max", "zombie_hp_max",
    "zombie_kb_resist_max", "zombie_dmg_resist_max", "zombie_gravity_min",
    "ap_mult_max", "xp_mult_max", "boss_dmg_max", "materia_cd_red_max",
    "zombie_regen_max", "zombie_armor_shred_max",
]


def load_json(rel_path):
    with open(os.path.join(REPO_ROOT, rel_path), "r", encoding="utf-8") as fh:
        return json.load(fh)


def is_finite_number(value):
    return isinstance(value, (int, float)) and not isinstance(value, bool) and math.isfinite(value)


def is_nonempty_str(value):
    return isinstance(value, str) and value != ""


def parse_stat_meta_keys():
    """Parse the STAT_META keys out of scripts/web/rpg_tree.js."""
    with open(RPG_TREE_JS, "r", encoding="utf-8") as fh:
        src = fh.read()
    m = re.search(r"var STAT_META = \{", src)
    if not m:
        raise AssertionError("STAT_META not found in scripts/web/rpg_tree.js")
    body = sdk_dts_contract.extract_braced_block(src, m.end() - 1)
    return set(re.findall(r"^\s*(\w+)\s*:", body, flags=re.M))


class ConfigAndSdkContractTests(unittest.TestCase):

    # ------------------------------------------------------------------
    # 1. All config JSONs parse as top-level objects
    # ------------------------------------------------------------------
    def test_all_config_jsons_parse_as_objects(self):
        json_files = []
        for dirpath, _dirnames, filenames in os.walk(CONFIG_DIR):
            for fn in filenames:
                if fn.endswith(".json"):
                    json_files.append(os.path.join(dirpath, fn))
        json_files.sort()
        self.assertGreaterEqual(
            len(json_files), 7,
            "expected at least the 7 known config files under configs/reze, found %d"
            % len(json_files))
        for path in json_files:
            rel = os.path.relpath(path, REPO_ROOT)
            with self.subTest(config=rel):
                with open(path, "r", encoding="utf-8") as fh:
                    data = json.load(fh)  # must parse cleanly
                self.assertIsInstance(
                    data, dict,
                    "%s: top-level JSON value must be an object, got %s"
                    % (rel, type(data).__name__))

    def test_effective_config_validation_uses_overlays_and_preserves_extensions(self):
        """The validator must inspect the final layered value, not each file."""
        layers = [
            {"core": {"min_players": 2}},
            {"core": {"min_players": 4}},
            {"core": {"min_players": 6}},
            {"core": {"min_players": 8}},
            {"core": {"min_players": "invalid"}},
        ]
        effective = {}
        origins = {}

        def merge(target, source, origin, path=""):
            for key, value in source.items():
                setting = "%s.%s" % (path, key) if path else key
                if isinstance(value, dict) and isinstance(target.get(key), dict):
                    merge(target[key], value, origin, setting)
                else:
                    target[key] = json.loads(json.dumps(value))
                    origins[setting] = origin

        for index, layer in enumerate(layers):
            merge(
                effective, layer,
                ("base", "domain", "prefix", "map", "local")[index],
            )
        effective["plugin_extension"] = {"custom_limit": "unbounded"}

        program = r"""
          import { validateEffectiveConfig } from
            "./native/scripts/core/config_validation.js";
          let input = "";
          for await (const chunk of process.stdin) input += chunk;
          const payload = JSON.parse(input);
          const result = validateEffectiveConfig(payload.config, payload.origins);
          process.stdout.write(JSON.stringify(result));
        """
        completed = subprocess.run(
            NODE_MODULE_RUNNER + [program],
            cwd=REPO_ROOT,
            input=json.dumps({"config": effective, "origins": origins}),
            text=True,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            check=False,
        )
        self.assertEqual(completed.returncode, 0, completed.stderr)
        result = json.loads(completed.stdout)
        self.assertEqual(
            result["config"]["plugin_extension"],
            {"custom_limit": "unbounded"},
            "unknown extension-owned keys must survive validation",
        )
        self.assertNotIn(
            "min_players", result["config"]["core"],
            "an invalid final value must be removed so typed consumers use fallback",
        )
        matching = [
            diagnostic for diagnostic in result["diagnostics"]
            if diagnostic["path"] == "core.min_players"
        ]
        self.assertEqual(len(matching), 1)
        self.assertEqual(matching[0]["file"], "local")

    def test_checked_in_config_is_valid_as_effective_configuration(self):
        core = load_json("configs/reze/core.json")
        origins = {}
        for domain in ("classes", "weapons", "items", "rpg", "bots"):
            core[domain] = load_json("configs/reze/%s.json" % domain)
            origins[domain] = "configs/reze/%s.json" % domain
        for opt_domain in ("precache", "stripper", "retention", "nextclient"):
            opt_path = os.path.join(REPO_ROOT, "configs", "reze", "%s.json" % opt_domain)
            self.assertTrue(
                os.path.isfile(opt_path),
                "tracked domain config missing: configs/reze/%s.json" % opt_domain)
            core[opt_domain] = load_json("configs/reze/%s.json" % opt_domain)
            origins[opt_domain] = "configs/reze/%s.json" % opt_domain
        program = r"""
          import { validateEffectiveConfig } from
            "./native/scripts/core/config_validation.js";
          let input = "";
          for await (const chunk of process.stdin) input += chunk;
          const payload = JSON.parse(input);
          process.stdout.write(JSON.stringify(
            validateEffectiveConfig(payload.config, payload.origins).diagnostics
          ));
        """
        completed = subprocess.run(
            NODE_MODULE_RUNNER + [program],
            cwd=REPO_ROOT,
            input=json.dumps({"config": core, "origins": origins}),
            text=True,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            check=False,
        )
        self.assertEqual(completed.returncode, 0, completed.stderr)
        self.assertEqual(json.loads(completed.stdout), [])

    def test_runtime_config_load_validates_after_all_layers(self):
        config_js = os.path.join(
            REPO_ROOT, "native", "scripts", "core", "config.js"
        )
        with open(config_js, "r", encoding="utf-8") as fh:
            source = fh.read()
        validation_call = source.index(
            "validateEffectiveConfig(mergedRoot, origins)"
        )
        prefix_layer = source.index("maps/prefixes/${prefix}.json")
        map_layer = source.index("maps/${mapName}.json")
        local_layer = source.index("maps/${mapName}.local.json")
        self.assertLess(prefix_layer, map_layer)
        self.assertLess(map_layer, local_layer)
        self.assertLess(local_layer, validation_call,
                        "effective validation must run after prefix/map/local overlays")

    # ------------------------------------------------------------------
    # 2. core / classes / items / weapons schema
    # ------------------------------------------------------------------
    def test_core_classes_items_weapons_schema(self):
        core = load_json("configs/reze/core.json")
        for section in EXPECTED_CORE_SECTIONS:
            with self.subTest(section=section):
                self.assertIn(section, core, "core.json missing section %r" % section)
                self.assertIsInstance(core[section], dict)
                self.assertGreater(len(core[section]), 0, "core.json section %r is empty" % section)
        for key, value in core.items():
            with self.subTest(core_key=key):
                self.assertIsInstance(value, dict, "core.json[%r] must be an object" % key)
                self.assertGreater(len(value), 0, "core.json[%r] must be non-empty" % key)

        classes = load_json("configs/reze/classes.json")
        self.assertIsInstance(classes.get("model_batch_per_tick"), int)
        self.assertGreater(classes["model_batch_per_tick"], 0)
        stat_fields = ("health", "armor", "speed", "gravity", "knockback_res", "damage_mult")
        for group, team in (("humans", "human"), ("zombies", "zombie")):
            entries = classes.get(group)
            with self.subTest(group=group):
                self.assertIsInstance(entries, list)
                # Human classes were removed; "humans" may be an empty list, but
                # any entries still present must be valid. "zombies" must be non-empty.
                if group == "zombies":
                    self.assertGreater(len(entries), 0, "classes.json %r is empty" % group)
            seen_keys = set()
            for entry in entries:
                with self.subTest(class_key=entry.get("key")):
                    self.assertIsInstance(entry, dict)
                    key = entry.get("key")
                    self.assertTrue(is_nonempty_str(key), "class key must be a non-empty string")
                    self.assertNotIn(key, seen_keys, "duplicate class key %r" % key)
                    seen_keys.add(key)
                    self.assertTrue(is_nonempty_str(entry.get("name")))
                    self.assertEqual(entry.get("team"), team)
                    self.assertTrue(is_nonempty_str(entry.get("role")))
                    self.assertTrue(is_nonempty_str(entry.get("model")))
                    for field in stat_fields:
                        self.assertTrue(
                            is_finite_number(entry.get(field)),
                            "class %r field %r must be a finite number, got %r"
                            % (key, field, entry.get(field)))
                    self.assertGreater(entry["health"], 0)
                    self.assertGreater(entry["speed"], 0)

        items = load_json("configs/reze/items.json")
        overrides = items.get("overrides")
        self.assertIsInstance(overrides, dict)
        self.assertGreater(len(overrides), 0, "items.json overrides is empty")
        for item_id, spec in overrides.items():
            with self.subTest(item=item_id):
                self.assertIsInstance(spec, dict)
                self.assertIsInstance(spec.get("enabled"), bool)
                self.assertTrue(is_finite_number(spec.get("cost")) and spec["cost"] >= 0,
                                "item %r cost must be a finite number >= 0" % item_id)
                self.assertTrue(is_finite_number(spec.get("cooldown")) and spec["cooldown"] >= 0,
                                "item %r cooldown must be a finite number >= 0" % item_id)
                for limit in ("limit_per_round", "limit_per_map", "limit_global_round"):
                    val = spec.get(limit)
                    self.assertIsInstance(val, int)
                    self.assertNotIsInstance(val, bool)
                    self.assertGreaterEqual(val, 0,
                        "item %r %s must be an int >= 0, got %r" % (item_id, limit, val))

        weapons = load_json("configs/reze/weapons.json")
        for flag in ("infinite_clip", "infinite_bpammo", "auto_open_menu"):
            with self.subTest(flag=flag):
                self.assertIsInstance(weapons.get(flag), bool)
        kb_map = weapons.get("knockback")
        self.assertIsInstance(kb_map, dict)
        self.assertGreater(len(kb_map), 0)
        for weapon_name, kb in kb_map.items():
            with self.subTest(knockback=weapon_name):
                self.assertTrue(weapon_name.startswith("weapon_"))
                self.assertTrue(is_finite_number(kb) and kb > 0,
                                "knockback[%r] must be a finite number > 0, got %r" % (weapon_name, kb))
        entries = []
        for slot in ("primary", "secondary"):
            bucket = weapons.get(slot)
            with self.subTest(slot=slot):
                self.assertIsInstance(bucket, list)
                self.assertGreater(len(bucket), 0, "weapons.json %r is empty" % slot)
            entries.extend(bucket)
        seen_keys, seen_weapons = set(), set()
        for entry in entries:
            with self.subTest(weapon_key=entry.get("key")):
                self.assertIsInstance(entry, dict)
                key = entry.get("key")
                self.assertTrue(is_nonempty_str(key))
                self.assertNotIn(key, seen_keys, "duplicate weapon key %r" % key)
                seen_keys.add(key)
                self.assertTrue(is_nonempty_str(entry.get("name")))
                weapon = entry.get("weapon")
                self.assertTrue(is_nonempty_str(weapon) and weapon.startswith("weapon_"),
                                "weapon entry %r must reference a weapon_* classname" % key)
                self.assertNotIn(weapon, seen_weapons, "duplicate weapon classname %r" % weapon)
                seen_weapons.add(weapon)
                bpammo = entry.get("bpammo")
                self.assertIsInstance(bpammo, int)
                self.assertNotIsInstance(bpammo, bool)
                self.assertGreater(bpammo, 0,
                    "weapon %r bpammo must be a positive int, got %r" % (key, bpammo))
                self.assertTrue(is_finite_number(entry.get("knockback")) and entry["knockback"] > 0,
                                "weapon %r knockback must be a finite number > 0" % key)
                self.assertIn(weapon, kb_map,
                              "weapon %r (%s) missing from weapons.json knockback map" % (key, weapon))

        custom_weapons = weapons.get("custom_weapons")
        self.assertIsInstance(custom_weapons, list)
        self.assertGreaterEqual(len(custom_weapons), 3, "weapons.json custom_weapons must include presets")
        seen_cw_keys = set()
        for cw in custom_weapons:
            with self.subTest(custom_weapon=cw.get("key")):
                self.assertIsInstance(cw, dict)
                key = cw.get("key")
                self.assertTrue(is_nonempty_str(key))
                self.assertNotIn(key, seen_cw_keys, "duplicate custom_weapon key %r" % key)
                seen_cw_keys.add(key)
                self.assertTrue(is_nonempty_str(cw.get("name")))
                base_wpn = cw.get("base_weapon")
                self.assertTrue(is_nonempty_str(base_wpn) and base_wpn.startswith("weapon_"),
                                "custom_weapon %r base_weapon must start with weapon_" % key)
                self.assertTrue(is_finite_number(cw.get("damage_mult")) and cw["damage_mult"] > 0)
                self.assertTrue(is_finite_number(cw.get("knockback_mult")) and cw["knockback_mult"] >= 0)
                self.assertIsInstance(cw.get("bpammo"), int)
                self.assertNotIsInstance(cw.get("bpammo"), bool)
                self.assertGreaterEqual(cw["bpammo"], 0)
                self.assertTrue(is_finite_number(cw.get("cost")) and cw["cost"] >= 0)
                self.assertIsInstance(cw.get("alt_fire"), str)
                self.assertTrue(is_finite_number(cw.get("alt_cooldown")) and cw["alt_cooldown"] >= 0)
                self.assertIsInstance(cw.get("enabled"), bool)
                self.assertIsInstance(cw.get("view_model"), str)
                self.assertIsInstance(cw.get("world_model"), str)
                self.assertIsInstance(cw.get("view_body"), int)
                self.assertGreaterEqual(cw["view_body"], 0)
                self.assertIsInstance(cw.get("skin"), int)
                self.assertGreaterEqual(cw["skin"], 0)

        skins = weapons.get("skins")
        self.assertIsInstance(skins, list)
        self.assertGreaterEqual(len(skins), 1, "weapons.json skins must include starter entry")
        seen_skin_keys = set()
        for sk in skins:
            with self.subTest(skin=sk.get("key")):
                self.assertIsInstance(sk, dict)
                key = sk.get("key")
                self.assertTrue(is_nonempty_str(key))
                self.assertNotIn(key, seen_skin_keys, "duplicate skin key %r" % key)
                seen_skin_keys.add(key)
                self.assertTrue(is_nonempty_str(sk.get("name")))
                wpn = sk.get("weapon")
                self.assertTrue(is_nonempty_str(wpn) and wpn.startswith("weapon_"))
                self.assertIsInstance(sk.get("view_model"), str)
                self.assertIsInstance(sk.get("world_model"), str)
                self.assertIsInstance(sk.get("view_body"), int)
                self.assertGreaterEqual(sk["view_body"], 0)
                self.assertIsInstance(sk.get("skin"), int)
                self.assertGreaterEqual(sk["skin"], 0)
                self.assertIsInstance(sk.get("vip_only"), bool)
                self.assertIsInstance(sk.get("min_level"), int)
                self.assertGreaterEqual(sk["min_level"], 0)
                self.assertIsInstance(sk.get("enabled"), bool)

    def _validate_ok_and_bad(self, payload):
        program = r"""
          import { validateEffectiveConfig } from
            "./native/scripts/core/config_validation.js";
          let input = "";
          for await (const chunk of process.stdin) input += chunk;
          const payload = JSON.parse(input);
          const ok = validateEffectiveConfig(payload.valid, {});
          const bad = validateEffectiveConfig(payload.invalid, {});
          process.stdout.write(JSON.stringify({ ok, bad }));
        """
        completed = subprocess.run(
            NODE_MODULE_RUNNER + [program],
            cwd=REPO_ROOT,
            input=json.dumps(payload),
            text=True,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            check=False,
        )
        self.assertEqual(completed.returncode, 0, completed.stderr)
        return json.loads(completed.stdout)

    def test_precache_domain_validation_contract(self):
        payload = {
            "valid": {
                "precache": {
                    "enabled": True,
                    "log_actions": False,
                    "block_models": ["models/unused.mdl"],
                    "block_sounds": [],
                    "block_generic": [],
                    "replace_models": {"models/a.mdl": "models/b.mdl"},
                    "replace_sounds": {},
                    "replace_generic": {},
                }
            },
            "invalid": {
                "precache": {
                    "enabled": "yes",
                    "block_models": [123],
                    "replace_models": {"models/a.mdl": 42},
                }
            },
        }
        res = self._validate_ok_and_bad(payload)
        self.assertEqual(res["ok"]["diagnostics"], [])
        self.assertEqual(res["ok"]["config"]["precache"]["enabled"], True)
        self.assertEqual(res["ok"]["config"]["precache"]["block_models"], ["models/unused.mdl"])
        paths = {d["path"] for d in res["bad"]["diagnostics"]}
        self.assertIn("precache.enabled", paths)
        self.assertIn("precache.block_models.0", paths)
        self.assertIn("precache.replace_models.models/a.mdl", paths)

    def test_stripper_domain_validation_contract(self):
        stripper_path = os.path.join(REPO_ROOT, "configs", "reze", "stripper.json")
        self.assertTrue(
            os.path.isfile(stripper_path),
            "tracked config missing: configs/reze/stripper.json")
        checked_in = load_json("configs/reze/stripper.json")
        self.assertIsInstance(checked_in.get("enabled"), bool)
        self.assertIsInstance(checked_in.get("log_actions"), bool)
        for key in ("filter", "modify", "add"):
            self.assertIsInstance(checked_in.get(key), list)

        payload = {
            "valid": {
                "stripper": {
                    "enabled": True,
                    "log_actions": False,
                    "filter": [{"classname": "env_beam", "targetname": "old_beam"}],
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
            },
            "invalid": {
                "stripper": {
                    "enabled": "yes",
                    "filter": [{"classname": 123}],
                    "modify": [
                        {"replace": {"wait": "5"}},
                        {"match": {"classname": "func_door"}, "delete": [""]},
                    ],
                    "add": [{"origin": 42}],
                }
            },
        }
        res = self._validate_ok_and_bad(payload)
        self.assertEqual(res["ok"]["diagnostics"], [])
        self.assertEqual(res["ok"]["config"]["stripper"]["enabled"], True)
        self.assertEqual(
            res["ok"]["config"]["stripper"]["filter"],
            [{"classname": "env_beam", "targetname": "old_beam"}],
        )
        paths = {d["path"] for d in res["bad"]["diagnostics"]}
        self.assertIn("stripper.enabled", paths)
        self.assertIn("stripper.filter.0.classname", paths)
        self.assertIn("stripper.modify.0.match", paths)
        self.assertIn("stripper.modify.1.delete.0", paths)
        self.assertIn("stripper.add.0.origin", paths)

    def test_retention_domain_validation_contract(self):
        retention_path = os.path.join(REPO_ROOT, "configs", "reze", "retention.json")
        self.assertTrue(
            os.path.isfile(retention_path),
            "tracked config missing: configs/reze/retention.json")
        checked_in = load_json("configs/reze/retention.json")
        self.assertIn("quests", checked_in)
        self.assertIn("happy_hour", checked_in)
        self.assertIn("discord", checked_in)

        payload = {
            "valid": {
                "retention": {
                    "quests": {
                        "enabled": True, "daily_count": 3, "weekly_count": 2, "notify_progress": True,
                        "daily_pool": [{"id": "q1", "name": "Q1", "metric": "escapes", "target": 2, "reward_ap": 10, "reward_xp": 20}],
                        "weekly_pool": [],
                    },
                    "happy_hour": {
                        "enabled": True, "timezone_offset_hours": 0, "announce": True,
                        "windows": [{"id": "w1", "name": "W1", "days": [0, 6], "start_hour": 0, "end_hour": 24, "free_vip_flags": "t", "xp_mult": 1.5, "ap_mult": 1.25}],
                    },
                    "discord": {
                        "enabled": False, "server_name": "ReZE ZE",
                        "events": {"map_start": True, "escape_win": True, "boss_kill": True, "happy_hour": True, "admin_alert": True},
                        "cooldown_seconds": 5, "max_queue_files": 200,
                    },
                }
            },
            "invalid": {
                "retention": {
                    "quests": {"enabled": "yes", "daily_pool": [{"name": "missing id"}]},
                    "happy_hour": {"timezone_offset_hours": 99, "windows": [{"id": "w1", "name": "W1", "days": [9]}]},
                    "discord": {"enabled": "no", "events": {"map_start": 1}, "cooldown_seconds": -5, "max_queue_files": 0},
                }
            },
        }
        res = self._validate_ok_and_bad(payload)
        self.assertEqual(res["ok"]["diagnostics"], [])
        paths = {d["path"] for d in res["bad"]["diagnostics"]}
        self.assertIn("retention.quests.enabled", paths)
        self.assertIn("retention.happy_hour.timezone_offset_hours", paths)
        self.assertIn("retention.discord.enabled", paths)
        self.assertIn("retention.discord.events.map_start", paths)
        self.assertIn("retention.discord.cooldown_seconds", paths)
        self.assertIn("retention.discord.max_queue_files", paths)

    def test_nextclient_domain_validation_contract(self):
        nextclient_path = os.path.join(REPO_ROOT, "configs", "reze", "nextclient.json")
        self.assertTrue(
            os.path.isfile(nextclient_path),
            "tracked config missing: configs/reze/nextclient.json")
        checked_in = load_json("configs/reze/nextclient.json")
        self.assertIsInstance(checked_in.get("enabled"), bool)
        self.assertIsInstance(checked_in.get("welcome_message"), bool)
        self.assertTrue(is_finite_number(checked_in.get("bonus_xp_mult")) and checked_in["bonus_xp_mult"] >= 0)
        self.assertIsInstance(checked_in.get("cvar_sandbox"), dict)
        self.assertIsInstance(checked_in.get("boss_hud_sprite"), dict)
        self.assertIsInstance(checked_in.get("materia_hud_sprite"), dict)
        self.assertIsInstance(checked_in.get("private_assets"), list)

        payload = {
            "valid": {
                "nextclient": {
                    "enabled": True,
                    "welcome_message": True,
                    "bonus_xp_mult": 1.15,
                    "cvar_sandbox": {"cl_minmodels": "0"},
                    "boss_hud_sprite": {
                        "enabled": True, "channel": 1, "sprite": "sprites/reze_boss_hp.spr",
                        "x": 0.5, "y": 0.12, "scale_x": 1.0, "scale_y": 1.0, "alpha": 230, "render_mode": 5,
                    },
                    "materia_hud_sprite": {
                        "enabled": False, "channel": 2, "sprite": "sprites/reze_materia_hud.spr",
                        "x": 0.03, "y": 0.32, "scale_x": 0.8, "scale_y": 0.8, "alpha": 210, "render_mode": 5,
                    },
                    "private_assets": [
                        {"path": "sprites/reze_boss_hp.spr", "ncl_path": "sprites/nextclient/hp.spr", "replace": True},
                    ],
                }
            },
            "invalid": {
                "nextclient": {
                    "enabled": "yes",
                    "bonus_xp_mult": -0.5,
                    "cvar_sandbox": {"cl_minmodels": 0},
                    "boss_hud_sprite": {"channel": -1, "alpha": 300, "render_mode": 9},
                    "private_assets": [{"path": "", "replace": True}],
                }
            },
        }
        res = self._validate_ok_and_bad(payload)
        self.assertEqual(res["ok"]["diagnostics"], [])
        paths = {d["path"] for d in res["bad"]["diagnostics"]}
        self.assertIn("nextclient.enabled", paths)
        self.assertIn("nextclient.bonus_xp_mult", paths)
        self.assertIn("nextclient.cvar_sandbox.cl_minmodels", paths)
        self.assertIn("nextclient.boss_hud_sprite.channel", paths)
        self.assertIn("nextclient.boss_hud_sprite.alpha", paths)
        self.assertIn("nextclient.boss_hud_sprite.render_mode", paths)
        self.assertIn("nextclient.private_assets.0.path", paths)
        self.assertIn("nextclient.private_assets.0.ncl_path", paths)

    # ------------------------------------------------------------------
    # 3. rpg.json skill-tree graph + caps integrity
    # ------------------------------------------------------------------
    def test_rpg_skill_trees_graph_and_caps_integrity(self):
        rpg = load_json("configs/reze/rpg.json")
        trees = rpg.get("trees")
        self.assertIsInstance(trees, dict)
        self.assertIn("human", trees)
        self.assertIn("zombie", trees)

        stat_meta = parse_stat_meta_keys()
        self.assertGreater(len(stat_meta), 0, "STAT_META parsed from rpg_tree.js is empty")

        feat_ids = set()
        feats = rpg.get("feats")
        self.assertIsInstance(feats, list)
        self.assertGreater(len(feats), 0)
        for feat in feats:
            self.assertTrue(is_nonempty_str(feat.get("id")), "feat id must be a non-empty string")
            feat_ids.add(feat["id"])
        self.assertEqual(len(feat_ids), len(feats), "duplicate feat ids in rpg.json")

        for tree_name in ("human", "zombie"):
            with self.subTest(tree=tree_name):
                nodes = trees[tree_name]
                self.assertIsInstance(nodes, list)
                self.assertGreater(len(nodes), 0)

                by_id = {}
                hubs = []
                for node in nodes:
                    nid = node.get("id")
                    self.assertTrue(is_nonempty_str(nid), "node id must be a non-empty string")
                    self.assertNotIn(nid, by_id, "duplicate node id %r in tree %r" % (nid, tree_name))
                    by_id[nid] = node
                    self.assertIn(node.get("kind"), NODE_KINDS,
                                  "node %r has invalid kind %r" % (nid, node.get("kind")))
                    for coord in ("x", "y"):
                        self.assertTrue(is_finite_number(node.get(coord)),
                                        "node %r %s must be a finite number" % (nid, coord))
                    cost = node.get("cost")
                    self.assertTrue(is_finite_number(cost) and cost >= 0,
                                    "node %r cost must be a finite number >= 0" % nid)
                    # reqLevel is optional in the real schema; the runtime
                    # (native/scripts/addons/rpg.js) defaults it to 1 via
                    # num(node.reqLevel, 1), so a present value must be >= 1.
                    if "reqLevel" in node:
                        rl = node["reqLevel"]
                        self.assertTrue(is_finite_number(rl) and rl >= 1,
                                        "node %r reqLevel must be a finite number >= 1, got %r"
                                        % (nid, rl))
                    self.assertGreaterEqual(node.get("reqLevel", 1), 1)
                    edges = node.get("edges")
                    self.assertIsInstance(edges, list, "node %r edges must be a list" % nid)
                    for edge in edges:
                        self.assertTrue(is_nonempty_str(edge))
                    stats = node.get("stats", {})
                    self.assertIsInstance(stats, dict)
                    for stat_key, stat_val in stats.items():
                        self.assertTrue(is_finite_number(stat_val),
                                        "node %r stat %r must be a finite number" % (nid, stat_key))
                        self.assertIn(stat_key, stat_meta,
                                      "node %r uses stat %r not present in STAT_META (rpg_tree.js)"
                                      % (nid, stat_key))
                    req_feat = node.get("reqFeat")
                    if req_feat:
                        self.assertIn(req_feat, feat_ids,
                                      "node %r reqFeat %r is not a valid feat id" % (nid, req_feat))
                    if node["kind"] == "hub":
                        hubs.append(node)

                self.assertEqual(len(hubs), 1,
                                 "tree %r must have exactly 1 hub node, found %d"
                                 % (tree_name, len(hubs)))
                self.assertEqual(hubs[0]["cost"], 0, "hub node must have cost == 0")

                # Edge integrity: no dangling IDs, no self-loops, symmetry.
                for node in nodes:
                    nid = node["id"]
                    for edge in node["edges"]:
                        self.assertNotEqual(edge, nid, "self-loop on node %r" % nid)
                        self.assertIn(edge, by_id,
                                      "dangling edge %r -> %r in tree %r" % (nid, edge, tree_name))
                        self.assertIn(nid, by_id[edge]["edges"],
                                      "asymmetric edge %r -> %r (missing back-edge) in tree %r"
                                      % (nid, edge, tree_name))

                # Full reachability: BFS from the hub must visit every node.
                hub = hubs[0]
                seen = {hub["id"]}
                queue = deque([hub["id"]])
                while queue:
                    current = queue.popleft()
                    for edge in by_id[current]["edges"]:
                        if edge not in seen:
                            seen.add(edge)
                            queue.append(edge)
                self.assertEqual(len(seen), len(nodes),
                                 "tree %r: BFS from hub %r reached %d/%d nodes"
                                 % (tree_name, hub["id"], len(seen), len(nodes)))

        identity = rpg.get("identity")
        self.assertIsInstance(identity, dict)
        min_pw = identity.get("min_password_len")
        self.assertTrue(isinstance(min_pw, int) and not isinstance(min_pw, bool))
        self.assertGreaterEqual(min_pw, 6, "identity.min_password_len must be >= 6")

        caps = rpg.get("caps")
        self.assertIsInstance(caps, dict)
        for cap_key in EXPECTED_CAP_KEYS:
            with self.subTest(cap=cap_key):
                self.assertIn(cap_key, caps, "rpg.json caps missing %r" % cap_key)
                self.assertTrue(is_finite_number(caps[cap_key]),
                                "caps[%r] must be a finite number, got %r" % (cap_key, caps[cap_key]))
        self.assertEqual(len(caps), len(EXPECTED_CAP_KEYS),
                         "rpg.json caps must contain exactly the %d expected keys, got %d"
                         % (len(EXPECTED_CAP_KEYS), len(caps)))

    # ------------------------------------------------------------------
    # 4. C++ reze module exports <-> reze.d.ts parity
    # ------------------------------------------------------------------
    def test_cpp_reze_exports_match_dts(self):
        sdk_dts_contract.assert_cpp_reze_exports_match_dts(
            self, JS_BINDINGS_CPP, REZE_DTS,
        )

    def test_cpp_native_arity_and_primitive_returns_match_dts(self):
        sdk_dts_contract.assert_cpp_native_arity_and_primitive_returns_match_dts(
            self, REPO_ROOT, JS_BINDINGS_CPP, REZE_DTS,
        )

    # ------------------------------------------------------------------
    # 5. bots.json schema integrity
    # ------------------------------------------------------------------
    def test_bots_config_schema(self):
        bots = load_json("configs/reze/bots.json")
        self.assertEqual(bots.get("backend"), "yapb")
        self.assertIsInstance(bots.get("target_total"), int)
        self.assertGreaterEqual(bots["target_total"], 0)
        self.assertLessEqual(bots["target_total"], 32)
        behavior = bots.get("behavior")
        self.assertIsInstance(behavior, dict)
        self.assertGreaterEqual(behavior.get("difficulty"), 0)
        self.assertLessEqual(behavior.get("difficulty"), 4)
        self.assertGreater(behavior.get("human_speed_multiplier"), 1.0)
        self.assertTrue(behavior.get("press_escape_buttons"))


if __name__ == "__main__":
    unittest.main()
