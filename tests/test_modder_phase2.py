#!/usr/bin/env python3
"""Unit & contract tests for Modder QoL Phase 2."""

import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import tempfile
import unittest

REPO_ROOT = Path(__file__).resolve().parents[1]
if str(REPO_ROOT) not in sys.path:
    sys.path.insert(0, str(REPO_ROOT))

from tests.test_modder_phase1 import run_node_with_mock  # noqa: E402


def validate_against_json_schema(instance, schema, path="$"):
    """Minimal Draft-07 JSON Schema validator for generated ReZE schemas."""
    if not schema:
        return []
    errors = []
    expected_type = schema.get("type")
    if expected_type == "object":
        if not isinstance(instance, dict):
            return [f"{path}: expected object, got {type(instance).__name__}"]
        for req in schema.get("required", []):
            if req not in instance:
                errors.append(f"{path}.{req}: missing required key")
        props = schema.get("properties", {})
        addl = schema.get("additionalProperties", True)
        for k, v in instance.items():
            if k in props:
                errors.extend(validate_against_json_schema(v, props[k], f"{path}.{k}"))
            elif addl is False:
                errors.append(f"{path}.{k}: additional property not allowed")
            elif isinstance(addl, dict):
                errors.extend(validate_against_json_schema(v, addl, f"{path}.{k}"))
    elif expected_type == "array":
        if not isinstance(instance, list):
            return [f"{path}: expected array, got {type(instance).__name__}"]
        if "minItems" in schema and len(instance) < schema["minItems"]:
            errors.append(f"{path}: expected at least {schema['minItems']} items")
        if "maxItems" in schema and len(instance) > schema["maxItems"]:
            errors.append(f"{path}: expected at most {schema['maxItems']} items")
        item_schema = schema.get("items")
        if isinstance(item_schema, dict):
            for idx, item in enumerate(instance):
                errors.extend(validate_against_json_schema(item, item_schema, f"{path}[{idx}]"))
    elif expected_type == "integer":
        if not isinstance(instance, int) or isinstance(instance, bool):
            return [f"{path}: expected integer, got {type(instance).__name__}"]
    elif expected_type == "number":
        if not isinstance(instance, (int, float)) or isinstance(instance, bool):
            return [f"{path}: expected number, got {type(instance).__name__}"]
    elif expected_type == "string":
        if not isinstance(instance, str):
            return [f"{path}: expected string, got {type(instance).__name__}"]
        if "minLength" in schema and len(instance) < schema["minLength"]:
            errors.append(f"{path}: string must not be empty")
        if "pattern" in schema and not re.search(schema["pattern"], instance):
            errors.append(f"{path}: {instance!r} does not match {schema['pattern']}")
    elif expected_type == "boolean":
        if not isinstance(instance, bool):
            return [f"{path}: expected boolean, got {type(instance).__name__}"]

    if expected_type in ("integer", "number") and isinstance(instance, (int, float)) and not isinstance(instance, bool):
        if "minimum" in schema and instance < schema["minimum"]:
            errors.append(f"{path}: {instance} < {schema['minimum']}")
        if "exclusiveMinimum" in schema and instance <= schema["exclusiveMinimum"]:
            errors.append(f"{path}: {instance} <= {schema['exclusiveMinimum']}")
        if "maximum" in schema and instance > schema["maximum"]:
            errors.append(f"{path}: {instance} > {schema['maximum']}")

    if "enum" in schema and instance not in schema["enum"]:
        errors.append(f"{path}: {instance!r} not in {schema['enum']}")

    return errors


def parse_sdk_dts_surface(dts_text: str):
    """Extract top-level exports and namespace members from native/scripts/types/reze-sdk.d.ts."""
    m = re.search(r'declare module "reze/sdk" \{', dts_text)
    if not m:
        raise AssertionError('declare module "reze/sdk" not found')
    body = dts_text[m.end():]
    top_exports = set()
    namespaces = {}

    for fn in re.finditer(r"^\s*export function (\w+)\s*\(", body, flags=re.M):
        top_exports.add(fn.group(1))
    for cnst in re.finditer(r"^\s*export const (\w+)\s*:", body, flags=re.M):
        top_exports.add(cnst.group(1))
    for reexp in re.finditer(r"^\s*export \{ ([^}]+) \};", body, flags=re.M):
        for name in reexp.group(1).split(","):
            top_exports.add(name.strip())

    for ns_match in re.finditer(r"^\s*export const (\w+): \{", body, flags=re.M):
        ns_name = ns_match.group(1)
        start = ns_match.end() - 1
        depth = 0
        end = start
        for idx in range(start, len(body)):
            if body[idx] == "{":
                depth += 1
            elif body[idx] == "}":
                depth -= 1
                if depth == 0:
                    end = idx
                    break
        ns_body = body[start + 1:end]
        members = set()
        d = 0
        for line in ns_body.splitlines():
            stripped = line.strip()
            if d == 0 and stripped:
                mm = re.match(r"^(?:readonly\s+)?(\w+)\s*(?:<.*>)?\s*[\(:]", stripped)
                if mm:
                    members.add(mm.group(1))
                else:
                    mg = re.match(r"^(?:readonly\s+)?(\w+)\s*<", stripped)
                    if mg:
                        members.add(mg.group(1))
            d += (
                line.count("{")
                + line.count("(")
                - line.count("}")
                - line.count(")")
            )
        namespaces[ns_name] = members

    return top_exports, namespaces


class ModderPhase2Tests(unittest.TestCase):
    def test_assets_helper_precache_fallback_defer_and_status(self):
        res = run_node_with_mock(r"""
const commands = await import("./native/scripts/core/commands.js");
const assets = await import("./native/scripts/core/assets.js");

let precacheOpen = true;
const precachedModels = new Map();
const precachedSounds = new Map();
const precachedGeneric = new Map();
let nextIdx = 10;
let lateBlocked = 0;

mock._files.set("sound/fallback.wav", "ok");
mock.server.isPrecacheOpen = () => precacheOpen;
mock.server.precacheModel = (p) => {
  if (precachedModels.has(p)) return precachedModels.get(p);
  if (!precacheOpen) { lateBlocked++; return 0; }
  const id = nextIdx++;
  precachedModels.set(p, id);
  return id;
};
mock.server.precacheSound = (p) => {
  if (precachedSounds.has(p)) return precachedSounds.get(p);
  if (!precacheOpen) { lateBlocked++; return 0; }
  const id = nextIdx++;
  precachedSounds.set(p, id);
  return id;
};
mock.server.precacheGeneric = (p) => {
  if (precachedGeneric.has(p)) return precachedGeneric.get(p);
  if (!precacheOpen) { lateBlocked++; return 0; }
  const id = nextIdx++;
  precachedGeneric.set(p, id);
  return id;
};
mock.server.precacheStats = () => ({
  open: precacheOpen,
  models: precachedModels.size,
  sounds: precachedSounds.size,
  generic: precachedGeneric.size,
  maxModels: 512,
  maxSounds: 512,
  maxGeneric: 512,
  lateBlocked,
});

commands.initCommands();
assets.initAssets();

// Open precache window + fallback when file missing
const r1 = assets.declareAssets({
  models: ["sprites/laserbeam.spr"],
  sounds: [{ path: "sound/missing_custom.wav", fallback: "sound/fallback.wav" }],
  generic: ["gfx/env/spacebk.tga"],
});
assert.equal(r1.models[0].index > 0, true);
assert.equal(r1.sounds[0].usedFallback, true);
assert.equal(r1.sounds[0].path, "sound/fallback.wav");
assert.equal(r1.generic[0].index > 0, true);
assert.equal(r1.deferred.length, 0);

// Close precache window (simulating mid-map hot-reload)
precacheOpen = false;
const r2 = assets.declareAssets({
  models: ["models/late_custom.mdl"],
  sounds: ["sound/late_custom.wav"],
  generic: ["media/late.mp3"],
});
assert.equal(r2.deferred.length, 3);
assert.equal(assets.getPendingAssets().length, 3);
assert.equal(assets.getPrecacheStats().lateBlocked, 3);

// Console status command prints deferred entries
mock._prints.length = 0;
mock.runServerCommand("reze_precache_status", []);
const statusOut = mock._prints.join("");
assert.match(statusOut, /Window\s+: CLOSED/);
assert.match(statusOut, /Late blocked : 3 \| Pending next map: 3/);
assert.match(statusOut, /\[deferred model\] models\/late_custom\.mdl/);

// Next map_start re-opens window and resolves deferred assets
precacheOpen = true;
mock.emit("map_start", "ze_next");
assert.equal(assets.getPendingAssets().length, 0);
assert.equal(precachedModels.has("models/late_custom.mdl"), true);
assert.equal(precachedSounds.has("sound/late_custom.wav"), true);
assert.equal(precachedGeneric.has("media/late.mp3"), true);

assets.cleanupAssets();
commands.cleanupCommands();
""")
        self.assertEqual(res.returncode, 0, res.stderr + res.stdout)

    def test_reze_sdk_imports_and_dts_parity(self):
        dts_path = REPO_ROOT / "native/scripts/types/reze-sdk.d.ts"
        dts_top, dts_ns = parse_sdk_dts_surface(dts_path.read_text(encoding="utf-8"))

        res = run_node_with_mock(r"""
const sdk = await import("./native/scripts/sdk/index.js");
const summary = {
  top: Object.keys(sdk).sort(),
  namespaces: {},
};
for (const [k, v] of Object.entries(sdk)) {
  if (k === "reze" || k === "SDK_VERSION") continue;
  if (v && typeof v === "object") {
    summary.namespaces[k] = Object.keys(v).sort();
  }
}
process.stdout.write(JSON.stringify(summary));
""")
        self.assertEqual(res.returncode, 0, res.stderr + res.stdout)
        runtime = json.loads(res.stdout)
        self.assertEqual(set(runtime["top"]), dts_top)
        for ns_name, keys in runtime["namespaces"].items():
            self.assertIn(ns_name, dts_ns, f"Namespace {ns_name} missing in reze-sdk.d.ts")
            self.assertEqual(
                set(keys),
                dts_ns[ns_name],
                f"SDK namespace '{ns_name}' drift vs reze-sdk.d.ts",
            )

    def test_check_js_modules_validates_reze_sdk_imports(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            (root / "sdk").mkdir()
            (root / "custom").mkdir()
            (root / "sdk" / "index.js").write_text(
                'export const SDK_VERSION = "1.0.0";\nexport function definePlugin(d) { return d; }\n',
                encoding="utf-8",
            )
            good = root / "custom" / "good.js"
            good.write_text(
                'import { definePlugin, SDK_VERSION } from "reze/sdk";\nexport default definePlugin({ id: "good", version: SDK_VERSION, setup() {} });\n',
                encoding="utf-8",
            )
            ok_proc = subprocess.run(
                [sys.executable, str(REPO_ROOT / "scripts/check_js_modules.py"), str(root)],
                cwd=REPO_ROOT,
                text=True,
                capture_output=True,
                check=False,
            )
            self.assertEqual(ok_proc.returncode, 0, ok_proc.stdout + ok_proc.stderr)

            bad = root / "custom" / "bad.js"
            bad.write_text(
                'import { definitelyMissing } from "reze/sdk";\n',
                encoding="utf-8",
            )
            bad_proc = subprocess.run(
                [sys.executable, str(REPO_ROOT / "scripts/check_js_modules.py"), str(root)],
                cwd=REPO_ROOT,
                text=True,
                capture_output=True,
                check=False,
            )
            self.assertNotEqual(bad_proc.returncode, 0)
            self.assertIn("definitelyMissing", bad_proc.stderr)

    def test_config_schemas_current_and_configs_validate(self):
        proc = subprocess.run(
            [sys.executable, str(REPO_ROOT / "scripts/generate_config_schemas.py"), "--check"],
            cwd=REPO_ROOT,
            text=True,
            capture_output=True,
            check=False,
        )
        self.assertEqual(proc.returncode, 0, proc.stdout + proc.stderr)

        schemas_dir = REPO_ROOT / "configs/schemas"
        checks = [
            ("configs/reze/core.json", "core.schema.json"),
            ("configs/reze/classes.json", "classes.schema.json"),
            ("configs/reze/weapons.json", "weapons.schema.json"),
            ("configs/reze/items.json", "items.schema.json"),
            ("configs/reze/rpg.json", "rpg.schema.json"),
            ("configs/reze/bots.json", "bots.schema.json"),
            ("configs/reze/precache.json", "precache.schema.json"),
            ("configs/reze/stripper.json", "stripper.schema.json"),
            ("configs/reze/retention.json", "retention.schema.json"),
            ("configs/reze/nextclient.json", "nextclient.schema.json"),
            ("configs/reze/maps/as_oilrig.json", "map.schema.json"),
            ("configs/reze/maps/prefixes/ze_.json", "map.schema.json"),
        ]
        for cfg_rel, schema_name in checks:
            cfg_data = json.loads((REPO_ROOT / cfg_rel).read_text(encoding="utf-8"))
            schema_data = json.loads((schemas_dir / schema_name).read_text(encoding="utf-8"))
            errs = validate_against_json_schema(cfg_data, schema_data, cfg_rel)
            self.assertEqual(errs, [], f"Schema errors for {cfg_rel}: {errs}")

    def test_jsconfig_paths_exist(self):
        jsconfig = json.loads((REPO_ROOT / "jsconfig.json").read_text(encoding="utf-8"))
        paths = jsconfig.get("compilerOptions", {}).get("paths", {})
        self.assertIn("reze", paths)
        self.assertIn("reze/sdk", paths)
        for target in paths["reze"] + paths["reze/sdk"]:
            self.assertTrue((REPO_ROOT / target).is_file(), f"Missing path in jsconfig.json: {target}")


if __name__ == "__main__":
    unittest.main()
