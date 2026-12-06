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
import unittest
from collections import deque

REPO_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))

CONFIG_DIR = os.path.join(REPO_ROOT, "configs", "reze")
RPG_TREE_JS = os.path.join(REPO_ROOT, "scripts", "web", "rpg_tree.js")
JS_BINDINGS_CPP = os.path.join(REPO_ROOT, "native", "src", "js_bindings.cpp")
REZE_DTS = os.path.join(REPO_ROOT, "native", "scripts", "types", "reze.d.ts")

# Sections that must exist in configs/reze/core.json (verified against the
# actual file). Every top-level section must additionally be a non-empty dict.
EXPECTED_CORE_SECTIONS = [
    "core", "round", "modes", "movement", "infection", "weapons", "classes",
    "combat", "grenades", "director", "economy", "shop", "hud", "stage_hud",
    "los", "lasers", "bosses", "escalation", "radar_pings", "materia",
    "leader", "admin", "mapvote", "ez_compat",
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


def extract_braced_block(text, open_brace_idx):
    """Return the body of the ``{ ... }`` block starting at ``open_brace_idx``."""
    if text[open_brace_idx] != "{":
        raise ValueError("expected '{' at index %d" % open_brace_idx)
    depth = 0
    for i in range(open_brace_idx, len(text)):
        if text[i] == "{":
            depth += 1
        elif text[i] == "}":
            depth -= 1
            if depth == 0:
                return text[open_brace_idx + 1:i]
    raise ValueError("unbalanced braces")


def strip_comments(text):
    """Remove // and /* */ comments only (string literals must survive:
    C++ export/member names live inside "..." literals)."""
    text = re.sub(r"/\*.*?\*/", "", text, flags=re.S)
    text = re.sub(r"//[^\n]*", "", text)
    return text


def strip_js_comments_and_strings(text):
    text = strip_comments(text)
    text = re.sub(r'"(?:[^"\\]|\\.)*"', '""', text)
    text = re.sub(r"'(?:[^'\\]|\\.)*'", "''", text)
    return text


def parse_stat_meta_keys():
    """Parse the STAT_META keys out of scripts/web/rpg_tree.js."""
    with open(RPG_TREE_JS, "r", encoding="utf-8") as fh:
        src = fh.read()
    m = re.search(r"var STAT_META = \{", src)
    if not m:
        raise AssertionError("STAT_META not found in scripts/web/rpg_tree.js")
    body = extract_braced_block(src, m.end() - 1)
    return set(re.findall(r"^\s*(\w+)\s*:", body, flags=re.M))


# ---------------------------------------------------------------------------
# C++ side parsing (native/src/js_bindings.cpp)
# ---------------------------------------------------------------------------

def parse_cpp_module(cpp_path):
    """Parse js_bindings.cpp into (kreze_exports, module_exports, namespaces,
    protos).

    namespaces: export name -> {"methods": set, "props": {name: has_setter},
                                "enum": {member: int}} (enum objects included)
    protos: {"InstallPlayerPrototype": {...}, "InstallEntityPrototype": {...}}
    """
    with open(cpp_path, "r", encoding="utf-8") as fh:
        src = strip_comments(fh.read())

    m = re.search(r"kRezeExports\[\]\s*=\s*\{(.*?)\};", src, flags=re.S)
    if not m:
        raise AssertionError("kRezeExports[] not found in js_bindings.cpp")
    kreze_exports = re.findall(r'"(\w+)"', m.group(1))

    module_exports = re.findall(r'JS_SetModuleExport\(ctx, m, "(\w+)"', src)

    mi = re.search(r"int InitRezeModule\(JSContext\* ctx, JSModuleDef\* m\)\s*\{", src)
    if not mi:
        raise AssertionError("InitRezeModule not found in js_bindings.cpp")
    body = extract_braced_block(src, mi.end() - 1)

    namespaces = {}
    cur_var = None
    cur = None
    for line in body.splitlines():
        line = line.strip()
        mv = re.match(r"JSValue (\w+) = JS_NewObject\(ctx\);", line)
        if mv:
            cur_var = mv.group(1)
            cur = {
                "methods": set(), "method_arities": {},
                "method_callbacks": {}, "props": {}, "prop_callbacks": {},
                "enum": {},
            }
            continue
        if cur_var is None:
            continue
        mm = re.match(
            r"SetMethod\(ctx, %s, \"(\w+)\",\s*(\w+),\s*(-?\d+)\)" % cur_var,
            line,
        )
        if mm:
            cur["methods"].add(mm.group(1))
            cur["method_callbacks"][mm.group(1)] = mm.group(2)
            cur["method_arities"][mm.group(1)] = int(mm.group(3))
            continue
        mg = re.match(
            r"SetGetterSetter\(ctx, %s, \"(\w+)\",\s*(\w+),\s*(\w+)\)" % cur_var, line)
        if mg:
            cur["props"][mg.group(1)] = mg.group(3) != "nullptr"
            cur["prop_callbacks"][mg.group(1)] = mg.group(2)
            continue
        me = re.match(
            r"JS_SetPropertyStr\(ctx, %s, \"(\w+)\",\s*JS_NewInt32\(ctx, (-?\d+)\)\)" % cur_var,
            line)
        if me:
            cur["enum"][me.group(1)] = int(me.group(2))
            continue
        mx = re.match(r"JS_SetModuleExport\(ctx, m, \"(\w+)\",\s*%s\)" % cur_var, line)
        if mx:
            namespaces[mx.group(1)] = cur
            cur_var = None
            cur = None

    protos = {}
    for fn in ("InstallPlayerPrototype", "InstallEntityPrototype"):
        mi = re.search(r"void %s\(JSContext\* ctx\)\s*\{" % fn, src)
        if not mi:
            raise AssertionError("%s not found in js_bindings.cpp" % fn)
        pbody = extract_braced_block(src, mi.end() - 1)
        methods, props = set(), {}
        method_arities, method_callbacks, prop_callbacks = {}, {}, {}
        for line in pbody.splitlines():
            line = line.strip()
            mm = re.match(r"SetMethod\(ctx, proto, \"(\w+)\",\s*(\w+),\s*(-?\d+)\)", line)
            if mm:
                methods.add(mm.group(1))
                method_callbacks[mm.group(1)] = mm.group(2)
                method_arities[mm.group(1)] = int(mm.group(3))
                continue
            mg = re.match(r"SetGetterSetter\(ctx, proto, \"(\w+)\",\s*(\w+),\s*(\w+)\)", line)
            if mg:
                props[mg.group(1)] = mg.group(3) != "nullptr"
                prop_callbacks[mg.group(1)] = mg.group(2)
        protos[fn] = {
            "methods": methods, "props": props,
            "method_arities": method_arities,
            "method_callbacks": method_callbacks,
            "prop_callbacks": prop_callbacks,
        }

    return kreze_exports, module_exports, namespaces, protos


# ---------------------------------------------------------------------------
# TypeScript side parsing (native/scripts/types/reze.d.ts)
# ---------------------------------------------------------------------------

def parse_ts_members(block_body):
    """Parse depth-0 members of a TS object-type/interface body.

    Returns (methods, props) where props maps name -> readonly flag.
    """
    methods, props = set(), {}
    depth = 0
    for line in block_body.splitlines():
        stripped = line.strip()
        if depth == 0 and stripped:
            mm = re.match(r"(\w+)\s*(?:<[^>]*>)?\s*\(", stripped)
            if mm:
                methods.add(mm.group(1))
            else:
                mp = re.match(r"(readonly\s+)?(\w+)\s*:", stripped)
                if mp:
                    props[mp.group(2)] = bool(mp.group(1))
        depth += line.count("{") - line.count("}")
    return methods, props


def split_top_level_csv(text):
    """Split a parameter list without splitting callback/object parameter types."""
    if not text.strip():
        return []
    parts, start, depth = [], 0, 0
    for idx, char in enumerate(text):
        if char in "({[<":
            depth += 1
        elif char in ")}]>":
            depth = max(0, depth - 1)
        elif char == "," and depth == 0:
            parts.append(text[start:idx].strip())
            start = idx + 1
    parts.append(text[start:].strip())
    return [part for part in parts if part]


def parse_ts_signatures(block_body):
    """Return method -> {arity, required, return_type} for depth-0 methods."""
    methods = {}
    pattern = re.compile(
        r"(?m)^\s*(\w+)\s*(?:<[^>]*>)?\s*\((.*?)\)\s*:\s*([^;\n]+);",
        flags=re.S,
    )
    for match in pattern.finditer(block_body):
        params = split_top_level_csv(match.group(2))
        methods[match.group(1)] = {
            "arity": len(params),
            "required": sum(
                1 for param in params
                if "?" not in param.split(":", 1)[0] and
                not param.lstrip().startswith("...")
            ),
            "return_type": match.group(3).strip(),
        }
    return methods


def parse_dts_module(dts_path):
    """Parse reze.d.ts into (runtime_exports, const_namespaces, enums,
    player_entity_ifaces).

    runtime_exports: names of `export function` + `export const` + `export const enum`
    const_namespaces: name -> (methods, props) for `export const name: { ... }`
    enums: name -> {member: int} for `export const enum name { ... }`
    player_entity_ifaces: "Player"/"Entity" -> (methods, props)
    """
    with open(dts_path, "r", encoding="utf-8") as fh:
        src = strip_js_comments_and_strings(fh.read())

    mi = re.search(r'declare module "" \{', src)
    if not mi:
        raise AssertionError('declare module "reze" not found in reze.d.ts')
    body = extract_braced_block(src, mi.end() - 1)

    functions = set(re.findall(r"export function (\w+)", body))

    const_namespaces = {}
    for m in re.finditer(r"export const (\w+): \{", body):
        blk = extract_braced_block(body, m.end() - 1)
        const_namespaces[m.group(1)] = parse_ts_members(blk)

    enums = {}
    for m in re.finditer(r"export const enum (\w+) \{", body):
        blk = extract_braced_block(body, m.end() - 1)
        enums[m.group(1)] = {
            mm.group(1): int(mm.group(2))
            for mm in re.finditer(r"(\w+)\s*=\s*(-?\d+)", blk)
        }

    ifaces = {}
    for m in re.finditer(r"export interface (Player|Entity) \{", body):
        blk = extract_braced_block(body, m.end() - 1)
        ifaces[m.group(1)] = parse_ts_members(blk)

    runtime_exports = functions | set(const_namespaces) | set(enums)
    return runtime_exports, const_namespaces, enums, ifaces


def parse_dts_contracts(dts_path):
    """Parse arity and return types for functions, namespaces, and interfaces."""
    with open(dts_path, "r", encoding="utf-8") as fh:
        raw = fh.read()
    src = strip_comments(raw)
    module = extract_braced_block(src, re.search(r'declare module "reze" \{', src).end() - 1)

    contracts = {}
    for match in re.finditer(
        r"export function (\w+)\s*(?:<[^>]*>)?\s*\(([^;]*)\)\s*:\s*([^;]+);",
        module,
    ):
        params = split_top_level_csv(match.group(2))
        contracts[("module", match.group(1))] = {
            "arity": len(params),
            "required": sum(
                1 for param in params
                if "?" not in param.split(":", 1)[0] and
                not param.lstrip().startswith("...")
            ),
            "return_type": match.group(3).strip(),
        }

    for match in re.finditer(r"export const (\w+): \{", module):
        for method, signature in parse_ts_signatures(
            extract_braced_block(module, match.end() - 1)
        ).items():
            contracts[(match.group(1), method)] = signature
    for owner in ("Player", "Entity"):
        match = re.search(r"export interface %s \{" % owner, module)
        for method, signature in parse_ts_signatures(
            extract_braced_block(module, match.end() - 1)
        ).items():
            contracts[(owner, method)] = signature
    return contracts


def parse_cpp_callback_types():
    """Infer primitive return categories from directly returning JS callbacks."""
    sources = []
    bindings_dir = os.path.join(REPO_ROOT, "native", "src", "js_bindings")
    for filename in sorted(os.listdir(bindings_dir)):
        if filename.endswith(".cpp"):
            with open(os.path.join(bindings_dir, filename), "r", encoding="utf-8") as fh:
                sources.append(strip_comments(fh.read()))

    result = {}
    for source in sources:
        for match in re.finditer(r"\bJSValue\s+(\w+)\s*\(", source):
            try:
                body = extract_braced_block(source, source.find("{", match.end()))
            except ValueError:
                continue
            categories = set()
            if re.search(r"\breturn\b[^;]*\bJS_NewString(?:Len)?\s*\(", body):
                categories.add("string")
            if re.search(
                r"\breturn\b[^;]*\bJS_New(?:Int(?:8|16|32)|Uint32|Float64)\s*\(",
                body,
            ):
                categories.add("number")
            if re.search(
                r"\breturn\b[^;]*(?:\bJS_NewBool\s*\(|\bJS_TRUE\b|\bJS_FALSE\b)",
                body,
            ):
                categories.add("boolean")
            if re.search(r"\breturn\s+JS_UNDEFINED\b", body):
                categories.add("void")
            if categories:
                result[match.group(1)] = categories
    return result


def member_drift(cpp_side, dts_side):
    """Compare {'methods': set, 'props': {name: has_setter}} against a d.ts
    (methods, props-with-readonly) tuple. Returns a list of drift strings."""
    cpp_methods, cpp_props = cpp_side["methods"], cpp_side["props"]
    dts_methods, dts_props = dts_side
    drift = []
    if cpp_methods != dts_methods:
        drift.append(
            "methods only in C++: %s; only in d.ts: %s"
            % (sorted(cpp_methods - dts_methods), sorted(dts_methods - cpp_methods)))
    if set(cpp_props) != set(dts_props):
        drift.append(
            "properties only in C++: %s; only in d.ts: %s"
            % (sorted(set(cpp_props) - set(dts_props)), sorted(set(dts_props) - set(cpp_props))))
    for name in set(cpp_props) & set(dts_props):
        # C++ setter present <=> d.ts member is NOT readonly
        if cpp_props[name] != (not dts_props[name]):
            drift.append(
                "property %r setter mismatch: C++ has_setter=%s, d.ts readonly=%s"
                % (name, cpp_props[name], dts_props[name]))
    return drift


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
            ["node", "--input-type=module", "-e", program],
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
            ["node", "--input-type=module", "-e", program],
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
        kreze, cpp_exports, cpp_namespaces, cpp_protos = parse_cpp_module(JS_BINDINGS_CPP)
        dts_exports, dts_namespaces, dts_enums, dts_ifaces = parse_dts_module(REZE_DTS)

        # Internal C++ consistency: kRezeExports[] must match the actual
        # JS_SetModuleExport calls (RegisterRezeModule relies on this list).
        self.assertEqual(
            sorted(kreze), sorted(set(cpp_exports)),
            "kRezeExports[] drift vs JS_SetModuleExport calls: only-in-list=%s only-in-calls=%s"
            % (sorted(set(kreze) - set(cpp_exports)), sorted(set(cpp_exports) - set(kreze))))

        # Top-level export parity.
        self.assertEqual(
            set(cpp_exports), dts_exports,
            "module export drift: only in C++ = %s; only in reze.d.ts = %s"
            % (sorted(set(cpp_exports) - dts_exports), sorted(dts_exports - set(cpp_exports))))

        # Every namespace / enum declared in C++ must exist in the d.ts with
        # identical members; and vice versa.
        all_names = set(cpp_namespaces) | set(dts_namespaces) | set(dts_enums)
        for name in sorted(all_names):
            with self.subTest(export=name):
                cpp_side = cpp_namespaces.get(name)
                if cpp_side is None:
                    self.fail("export %r declared in reze.d.ts but missing from js_bindings.cpp" % name)
                if cpp_side["enum"]:
                    self.assertIn(name, dts_enums,
                                  "enum %r missing from reze.d.ts" % name)
                    self.assertEqual(
                        cpp_side["enum"], dts_enums[name],
                        "enum %r member/value drift: C++=%s d.ts=%s"
                        % (name, cpp_side["enum"], dts_enums[name]))
                    continue
                self.assertIn(name, dts_namespaces,
                              "namespace %r missing from reze.d.ts" % name)
                drift = member_drift(cpp_side, dts_namespaces[name])
                self.assertEqual(drift, [], "namespace reze.%s drift: %s" % (name, drift))

        # Player / Entity prototype parity.
        self.assertIn("Player", dts_ifaces)
        self.assertIn("Entity", dts_ifaces)
        drift = member_drift(cpp_protos["InstallPlayerPrototype"], dts_ifaces["Player"])
        self.assertEqual(drift, [], "Player prototype drift: %s" % drift)
        drift = member_drift(cpp_protos["InstallEntityPrototype"], dts_ifaces["Entity"])
        self.assertEqual(drift, [], "Entity prototype drift: %s" % drift)

        # BSP causal map and external YaPB bot declarations in reze.d.ts
        with open(REZE_DTS, "r", encoding="utf-8") as fh:
            dts_raw = fh.read()
        for expected in (
            "getCausalGraph", "backend():", "available():", "setQuota",
            "setGoal", "setDifficulty", "setPersonality",
        ):
            self.assertIn(expected, dts_raw, "reze.d.ts missing bot/backend symbol %s" % expected)

    def test_cpp_native_arity_and_primitive_returns_match_dts(self):
        _kreze, _exports, namespaces, protos = parse_cpp_module(JS_BINDINGS_CPP)
        contracts = parse_dts_contracts(REZE_DTS)
        cpp_callback_types = parse_cpp_callback_types()

        owners = {
            name: namespace
            for name, namespace in namespaces.items()
            if not namespace["enum"]
        }
        owners["Player"] = protos["InstallPlayerPrototype"]
        owners["Entity"] = protos["InstallEntityPrototype"]
        enum_type_names = {
            "CsTeam", "ArmorType", "GiveType", "WinStatus", "GrenadeSlot",
        }
        string_aliases = {"SemiclipMode", "HideMode"}

        for owner, cpp_side in sorted(owners.items()):
            for method, cpp_arity in sorted(cpp_side["method_arities"].items()):
                with self.subTest(owner=owner, method=method, contract="arity"):
                    signature = contracts.get((owner, method))
                    self.assertIsNotNone(signature, "missing TypeScript signature")
                if signature is None:
                    continue
                with self.subTest(owner=owner, method=method, contract="arity-values"):
                    self.assertLessEqual(
                        signature["required"], cpp_arity,
                        "C++ advertised arity is too small for required TS parameters",
                    )
                    self.assertLessEqual(
                        cpp_arity, signature["arity"],
                        "C++ advertised arity exceeds declared TS parameters",
                    )

                callback = cpp_side["method_callbacks"][method]
                inferred = cpp_callback_types.get(callback)
                if not inferred or len(inferred) != 1:
                    continue
                signature_return = signature["return_type"].replace(" ", "")
                dts_types = set(signature_return.split("|"))
                dts_types.discard("null")
                dts_types.discard("undefined")
                dts_types = {
                    (
                        "number" if type_name in enum_type_names
                        else "string" if (
                            type_name in string_aliases or
                            type_name.startswith('"') or type_name.startswith("'")
                        )
                        else type_name
                    )
                    for type_name in dts_types
                }
                if not dts_types & {"void", "boolean", "number", "string"}:
                    continue
                with self.subTest(owner=owner, method=method, contract="return"):
                    self.assertIn(
                        inferred.pop(),
                        dts_types,
                        "C++ callback %s has a primitive return type absent from %s"
                        % (callback, signature["return_type"]),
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
