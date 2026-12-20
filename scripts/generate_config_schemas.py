#!/usr/bin/env python3
"""Generate Draft-07 JSON Schemas for ReZE configs from core/config_validation.js."""

from __future__ import annotations

import argparse
import difflib
import json
from pathlib import Path
import subprocess
import sys
from typing import Any

REPO_ROOT = Path(__file__).resolve().parents[1]
DEFAULT_OUTPUT_DIR = REPO_ROOT / "configs" / "schemas"
DRAFT_07 = "http://json-schema.org/draft-07/schema#"


def load_validation_schema(repo_root: Path = REPO_ROOT) -> dict[str, Any]:
    """Load the serialized validation schema from native/scripts/core/config_validation.js."""
    program = (
        'import { getConfigSchemaDefinition } from '
        '"./native/scripts/core/config_validation.js"; '
        'process.stdout.write(JSON.stringify(getConfigSchemaDefinition()));'
    )
    # config_validation.js transitively imports core/utils.js, whose top-level
    # `import * as reze from "reze"` only resolves through the modder mock
    # loader, so preload it via the same `--import` shim reze_mod.py uses.
    register_script = repo_root / "scripts" / "modder" / "register.mjs"
    proc = subprocess.run(
        ["node", "--import", str(register_script), "--input-type=module", "-e", program],
        cwd=repo_root,
        text=True,
        capture_output=True,
        check=False,
    )
    if proc.returncode != 0:
        raise RuntimeError(f"Failed to read config schema: {proc.stderr or proc.stdout}")
    return json.loads(proc.stdout)


def convert_rule(rule: dict[str, Any], all_optional: bool = False) -> dict[str, Any]:
    """Convert one ReZE config_validation rule node to Draft-07 JSON Schema."""
    rtype = rule.get("type")
    if rtype == "object":
        node: dict[str, Any] = {"type": "object"}
        props = rule.get("properties")
        if isinstance(props, dict) and props:
            converted_props: dict[str, Any] = {}
            required: list[str] = []
            for key, child in props.items():
                converted_props[key] = convert_rule(child, all_optional=all_optional)
                if not all_optional and child.get("required"):
                    required.append(key)
            node["properties"] = converted_props
            if required:
                node["required"] = required
        values = rule.get("values")
        if isinstance(values, dict):
            node["additionalProperties"] = convert_rule(values, all_optional=all_optional)
        else:
            node["additionalProperties"] = True
        return node

    if rtype == "array":
        node = {"type": "array"}
        items = rule.get("items")
        if isinstance(items, dict):
            node["items"] = convert_rule(items, all_optional=all_optional)
        length = rule.get("length")
        if isinstance(length, int):
            node["minItems"] = length
            node["maxItems"] = length
        return node

    if rtype == "number":
        node = {"type": "integer" if rule.get("integer") else "number"}
        if "min" in rule:
            node["minimum"] = rule["min"]
        if "minExclusive" in rule:
            node["exclusiveMinimum"] = rule["minExclusive"]
        if "max" in rule:
            node["maximum"] = rule["max"]
        if "oneOf" in rule:
            node["enum"] = list(rule["oneOf"])
        return node

    if rtype == "string":
        node = {"type": "string"}
        if rule.get("nonEmpty"):
            node["minLength"] = 1
        if "pattern" in rule:
            node["pattern"] = rule["pattern"]
        if "oneOf" in rule:
            node["enum"] = list(rule["oneOf"])
        return node

    if rtype == "boolean":
        return {"type": "boolean"}

    return {}


def build_plugins_manifest_schema() -> dict[str, Any]:
    """Return the Draft-07 JSON Schema for addons/reze/scripts/custom/plugins.json."""
    return {
        "$schema": DRAFT_07,
        "title": "ReZE Custom Plugins Manifest",
        "type": "object",
        "properties": {
            "autoDiscover": {
                "type": "boolean",
                "description": "Auto-discover custom *.js and */index.js plugins in custom/.",
            },
            "order": {
                "type": "array",
                "items": {"type": "string", "minLength": 1},
                "description": "Preferred load priority order by plugin id or specifier.",
            },
            "disabled": {
                "type": "array",
                "items": {"type": "string", "minLength": 1},
                "description": "Plugin ids or specifiers to skip during startup.",
            },
            "entries": {
                "type": "array",
                "items": {"type": "string", "minLength": 1},
                "description": "Explicit plugin file or directory entries under custom/.",
            },
        },
        "additionalProperties": False,
    }


def build_rpg_override_properties() -> dict[str, Any]:
    """Return Draft-07 schema properties for partial RPG node/feat overrides."""
    return {
        "node_overrides": {
            "type": "object",
            "description": (
                "Partial patches keyed by RPG node ID (human or zombie). "
                "Shallow-merges fields onto the matching node and deep-merges "
                "`stats` without replacing the full trees.* array."
            ),
            "additionalProperties": {
                "type": "object",
                "properties": {
                    "name": {"type": "string", "minLength": 1},
                    "kind": {"type": "string", "enum": ["hub", "core", "notable", "keystone"]},
                    "sector": {"type": "string", "minLength": 1},
                    "x": {"type": "number"},
                    "y": {"type": "number"},
                    "cost": {"type": "number", "minimum": 0},
                    "reqLevel": {"type": "number", "minimum": 1},
                    "reqFeat": {"type": "string"},
                    "perk": {"type": "string"},
                    "desc": {"type": "string"},
                    "edges": {
                        "type": "array",
                        "items": {"type": "string", "minLength": 1},
                    },
                    "stats": {
                        "type": "object",
                        "additionalProperties": {"type": "number"},
                    },
                },
                "additionalProperties": True,
            },
        },
        "feat_overrides": {
            "type": "object",
            "description": (
                "Partial patches keyed by RPG feat ID. Shallow-merges fields "
                "onto the matching feat without replacing the full feats array."
            ),
            "additionalProperties": {
                "type": "object",
                "properties": {
                    "name": {"type": "string", "minLength": 1},
                    "desc": {"type": "string"},
                    "stat": {"type": "string", "minLength": 1},
                    "target": {"type": "number"},
                    "bonusSp": {"type": "number", "minimum": 0},
                    "tree": {"type": "string", "enum": ["human", "zombie", "both"]},
                    "map": {"type": "string"},
                    "preset": {"type": "string"},
                },
                "additionalProperties": True,
            },
        },
    }


def render_schemas(repo_root: Path = REPO_ROOT) -> dict[str, str]:
    """Build deterministic JSON Schema strings keyed by filename."""
    root_rule = load_validation_schema(repo_root)
    props = root_rule.get("properties", {})

    raw_schemas: dict[str, dict[str, Any]] = {
        "core.schema.json": {
            "$schema": DRAFT_07,
            "title": "ReZE Core Configuration",
            **convert_rule(root_rule),
        },
        "map.schema.json": {
            "$schema": DRAFT_07,
            "title": "ReZE Map / Prefix / Local Configuration Overlay",
            **convert_rule(root_rule, all_optional=True),
        },
        "plugins.schema.json": build_plugins_manifest_schema(),
    }

    for domain, title in (
        ("classes", "ReZE Zombie Classes Configuration"),
        ("weapons", "ReZE Weapons Configuration"),
        ("items", "ReZE Shop Items Configuration"),
        ("rpg", "ReZE RPG Skill Tree Configuration"),
        ("bots", "ReZE Bots Configuration"),
        ("precache", "ReZE Asset Precache Configuration"),
        ("stripper", "ReZE Stripper Rules Configuration"),
        ("retention", "ReZE Retention & Discord Configuration"),
        ("nextclient", "ReZE NextClient Configuration"),
    ):
        if domain in props:
            schema_body = convert_rule(props[domain])
            if domain == "rpg":
                schema_body.setdefault("properties", {}).update(build_rpg_override_properties())
            raw_schemas[f"{domain}.schema.json"] = {
                "$schema": DRAFT_07,
                "title": title,
                **schema_body,
            }

    return {
        name: json.dumps(schema_obj, indent=2) + "\n"
        for name, schema_obj in sorted(raw_schemas.items())
    }


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Generate ReZE config JSON Schemas.")
    parser.add_argument("--check", action="store_true", help="Verify schemas are up to date without writing.")
    parser.add_argument("--output-dir", type=Path, default=DEFAULT_OUTPUT_DIR)
    args = parser.parse_args(argv)

    out_dir = args.output_dir if args.output_dir.is_absolute() else (REPO_ROOT / args.output_dir)
    rendered = render_schemas(REPO_ROOT)

    if args.check:
        stale = False
        for filename, expected in rendered.items():
            target = out_dir / filename
            if not target.is_file():
                print(f"Missing: {target}", file=sys.stderr)
                stale = True
                continue
            actual = target.read_text(encoding="utf-8")
            if actual != expected:
                stale = True
                print(f"Out of date: {target}", file=sys.stderr)
                diff = difflib.unified_diff(
                    actual.splitlines(keepends=True),
                    expected.splitlines(keepends=True),
                    fromfile="actual",
                    tofile="expected",
                )
                sys.stderr.writelines(list(diff)[:40])
        if stale:
            print("Run: python3 scripts/generate_config_schemas.py", file=sys.stderr)
            return 1
        print("ReZE config JSON schemas are current.")
        return 0

    out_dir.mkdir(parents=True, exist_ok=True)
    for filename, content in rendered.items():
        target = out_dir / filename
        target.write_text(content, encoding="utf-8")
        print(f"Wrote {target.relative_to(REPO_ROOT) if target.is_relative_to(REPO_ROOT) else target}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
