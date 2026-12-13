#!/usr/bin/env python3
"""ReZE Modder CLI (`reze-mod`) — scaffold, check, test, list, and watch custom plugins."""

from __future__ import annotations

import argparse
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import time
from typing import Any

SCRIPT_DIR = Path(__file__).resolve().parent
DEFAULT_ROOT = SCRIPT_DIR.parent
if str(SCRIPT_DIR) not in sys.path:
    sys.path.insert(0, str(SCRIPT_DIR))

from check_js_modules import RE_IMPORT_FROM, RE_IMPORT_SIDE, Graph, strip_comments  # noqa: E402
from modder.templates import (  # noqa: E402
    TEMPLATES,
    render_plugin_config_json,
    render_plugin_js,
    render_plugin_test_mjs,
)

SAFE_PLUGIN_ID_RE = re.compile(r"^[a-zA-Z0-9_-]{1,64}$")
BARE_GLOBAL_TIMER_RE = re.compile(
    r"(?<![.\w$])(setTimeout|setInterval|clearTimeout|clearInterval)\s*\("
)
NODE_OR_DOM_TRAP_PATTERNS = (
    (re.compile(r"(?<![.\w$])require\s*\("), "CommonJS require() is not supported in QuickJS ES modules"),
    (re.compile(r"\bprocess\.(?:env|argv|cwd|exit)\b"), "Node process global is unavailable in QuickJS"),
    (re.compile(r"(?<![.\w$])Buffer\s*\."), "Node Buffer is unavailable in QuickJS"),
    (re.compile(r"(?<![.\w$])(?:window|document)\s*\."), "Browser DOM globals (window/document) do not exist in ReZE"),
    (re.compile(r"(?<![.\w$])fetch\s*\("), "fetch() is unavailable in ReZE QuickJS"),
    (re.compile(r"(?<![.\w$])XMLHttpRequest\b"), "XMLHttpRequest is unavailable in ReZE QuickJS"),
)
ENTRY_EXPORT_RE = re.compile(
    r"\b(?:definePlugin|export\s+default\b|export\s+const\s+plugin\b|export\s+(?:async\s+)?function\s+(?:setup|init)\b)"
)


def _json_type_matches(value: Any, expected: str) -> bool:
    if expected == "object":
        return isinstance(value, dict)
    if expected == "array":
        return isinstance(value, list)
    if expected == "string":
        return isinstance(value, str)
    if expected == "boolean":
        return isinstance(value, bool)
    if expected == "integer":
        return isinstance(value, int) and not isinstance(value, bool)
    if expected == "number":
        return isinstance(value, (int, float)) and not isinstance(value, bool)
    if expected == "null":
        return value is None
    return True


def validate_against_schema(value: Any, schema: dict[str, Any], path_str: str = "$") -> list[str]:
    """Minimal Draft-07 subset validator matching generated `configs/schemas/*.schema.json`."""
    errors: list[str] = []
    if not isinstance(schema, dict):
        return errors

    if "anyOf" in schema and isinstance(schema["anyOf"], list):
        branch_ok = any(not validate_against_schema(value, sub, path_str) for sub in schema["anyOf"])
        if not branch_ok:
            errors.append(f"{path_str}: value does not match any allowed schema branch")
        return errors

    if "oneOf" in schema and isinstance(schema["oneOf"], list):
        matches = sum(1 for sub in schema["oneOf"] if not validate_against_schema(value, sub, path_str))
        if matches != 1:
            errors.append(f"{path_str}: value must match exactly one schema branch (matched {matches})")
        return errors

    expected_type = schema.get("type")
    if isinstance(expected_type, str) and not _json_type_matches(value, expected_type):
        errors.append(f"{path_str}: expected {expected_type}, got {type(value).__name__}")
        return errors
    if isinstance(expected_type, list) and not any(_json_type_matches(value, t) for t in expected_type):
        errors.append(f"{path_str}: expected one of {expected_type}, got {type(value).__name__}")
        return errors

    if "enum" in schema and value not in schema["enum"]:
        errors.append(f"{path_str}: value {value!r} not in enum {schema['enum']!r}")

    if isinstance(value, str):
        if "minLength" in schema and len(value) < schema["minLength"]:
            errors.append(f"{path_str}: string shorter than minLength={schema['minLength']}")
        if "maxLength" in schema and len(value) > schema["maxLength"]:
            errors.append(f"{path_str}: string longer than maxLength={schema['maxLength']}")
        if "pattern" in schema and not re.search(schema["pattern"], value):
            errors.append(f"{path_str}: string {value!r} does not match pattern {schema['pattern']!r}")

    if isinstance(value, (int, float)) and not isinstance(value, bool):
        if "minimum" in schema and value < schema["minimum"]:
            errors.append(f"{path_str}: value {value} < minimum {schema['minimum']}")
        if "exclusiveMinimum" in schema and value <= schema["exclusiveMinimum"]:
            errors.append(f"{path_str}: value {value} <= exclusiveMinimum {schema['exclusiveMinimum']}")
        if "maximum" in schema and value > schema["maximum"]:
            errors.append(f"{path_str}: value {value} > maximum {schema['maximum']}")

    if isinstance(value, list):
        if "minItems" in schema and len(value) < schema["minItems"]:
            errors.append(f"{path_str}: array shorter than minItems={schema['minItems']}")
        if "maxItems" in schema and len(value) > schema["maxItems"]:
            errors.append(f"{path_str}: array longer than maxItems={schema['maxItems']}")
        if "items" in schema and isinstance(schema["items"], dict):
            for idx, item in enumerate(value):
                errors.extend(validate_against_schema(item, schema["items"], f"{path_str}[{idx}]"))

    if isinstance(value, dict):
        for req in schema.get("required", []):
            if req not in value:
                errors.append(f"{path_str}: missing required property '{req}'")
        props = schema.get("properties", {})
        add_props = schema.get("additionalProperties", True)
        for key, item in value.items():
            if key in props:
                errors.extend(validate_against_schema(item, props[key], f"{path_str}.{key}"))
            elif add_props is False:
                errors.append(f"{path_str}: unknown property '{key}' (additionalProperties=false)")
            elif isinstance(add_props, dict):
                errors.extend(validate_against_schema(item, add_props, f"{path_str}.{key}"))

    return errors


def _rel(root: Path, path: Path) -> str:
    try:
        return str(path.resolve().relative_to(root.resolve()))
    except ValueError:
        return str(path)


def scan_js_traps(file_path: Path, root: Path, *, is_entrypoint: bool = False) -> tuple[list[str], list[str]]:
    """Inspect a JS module for QuickJS/ReZE compatibility traps."""
    errors: list[str] = []
    warnings: list[str] = []
    src = file_path.read_text(encoding="utf-8")
    clean = strip_comments(src)
    label = _rel(root, file_path)

    for match in list(RE_IMPORT_FROM.finditer(clean)) + list(RE_IMPORT_SIDE.finditer(clean)):
        spec = match.group(match.lastindex)
        if spec.startswith("node:"):
            errors.append(f"{label}: forbidden Node builtin import {spec!r} (QuickJS has no node:* modules)")
        elif not spec.startswith("./") and not spec.startswith("../") and spec not in ("reze", "reze/sdk"):
            errors.append(f"{label}: bare specifier {spec!r} is not supported (use 'reze/sdk', 'reze', or relative './')")

    for pattern, msg in NODE_OR_DOM_TRAP_PATTERNS:
        if pattern.search(clean):
            errors.append(f"{label}: {msg}")

    imports_timer_from_reze = bool(
        re.search(r"""\bimport\b[^;]*\b(?:setTimeout|setInterval)\b[^;]*['"]reze['"]""", clean)
    )
    for m in BARE_GLOBAL_TIMER_RE.finditer(clean):
        fn_name = m.group(1)
        prefix = clean[max(0, m.start() - 16):m.start()]
        if re.search(r"\bfunction\s+$", prefix):
            continue
        if fn_name in ("setTimeout", "setInterval") and imports_timer_from_reze:
            continue
        if fn_name in ("clearTimeout", "clearInterval"):
            errors.append(
                f"{label}: bare global {fn_name}() is unavailable in QuickJS (use ctx.clearTimer or reze.clearTimer)"
            )
        else:
            errors.append(
                f"{label}: bare global {fn_name}() is unavailable in QuickJS (use ctx.{fn_name} or reze.{fn_name})"
            )

    if is_entrypoint and not ENTRY_EXPORT_RE.search(clean):
        errors.append(
            f"{label}: plugin entrypoint must export default definePlugin(...), export const plugin, or setup(ctx)"
        )

    if "definePlugin" in clean:
        if re.search(r"\breze\.(?:on|setInterval|setTimeout)\s*\(", clean):
            warnings.append(
                f"{label}: prefers ctx.on / ctx.setTimeout / ctx.setInterval inside definePlugin for reload auto-cleanup"
            )

    return errors, warnings


def _discover_plugin_entries(custom_scripts_dir: Path) -> list[tuple[str, Path]]:
    entries: list[tuple[str, Path]] = []
    if not custom_scripts_dir.is_dir():
        return entries
    for item in sorted(custom_scripts_dir.iterdir(), key=lambda p: p.name):
        name = item.name
        if name.startswith(".") or name.startswith("_"):
            continue
        if name in ("plugins.json", "AGENTS.md") or name.endswith(".test.js"):
            continue
        if item.is_file() and name.endswith(".js"):
            pid = name[:-3]
            if SAFE_PLUGIN_ID_RE.match(pid):
                entries.append((pid, item))
        elif item.is_dir() and SAFE_PLUGIN_ID_RE.match(name):
            idx = item / "index.js"
            if idx.is_file():
                entries.append((name, idx))
    return entries


def run_check(root: Path, target_path: Path | None = None) -> dict[str, Any]:
    errors: list[str] = []
    warnings: list[str] = []
    checked = {"js_syntax": 0, "js_graph": 0, "json_files": 0, "schema_files": 0}

    node_bin = shutil.which("node")
    custom_scripts_dir = root / "native" / "scripts" / "custom"
    custom_tests_dir = root / "tests" / "custom"
    schemas_dir = root / "configs" / "schemas"
    configs_dir = root / "configs" / "reze"

    entry_paths = {p.resolve() for _, p in _discover_plugin_entries(custom_scripts_dir)}

    js_targets: list[Path] = []
    mjs_targets: list[Path] = []
    if target_path is not None:
        resolved = target_path if target_path.is_absolute() else (root / target_path)
        if not resolved.exists():
            errors.append(f"Target path not found: {target_path}")
        elif resolved.is_file():
            if resolved.suffix == ".mjs":
                mjs_targets.append(resolved)
            else:
                js_targets.append(resolved)
        else:
            js_targets.extend(sorted(resolved.rglob("*.js")))
            mjs_targets.extend(sorted(resolved.rglob("*.mjs")))
    else:
        if custom_scripts_dir.is_dir():
            js_targets.extend(sorted(custom_scripts_dir.rglob("*.js")))
        if custom_tests_dir.is_dir():
            mjs_targets.extend(sorted(custom_tests_dir.rglob("*.mjs")))

    for jf in js_targets:
        if node_bin:
            with jf.open("rb") as fh:
                proc = subprocess.run(
                    [node_bin, "--input-type=module", "--check"],
                    stdin=fh,
                    capture_output=True,
                    check=False,
                )
            checked["js_syntax"] += 1
            if proc.returncode != 0:
                stderr = proc.stderr.decode("utf-8", errors="replace").strip()
                errors.append(f"{_rel(root, jf)}: JS syntax error: {stderr}")
                continue
        file_errs, file_warns = scan_js_traps(
            jf, root, is_entrypoint=(jf.resolve() in entry_paths)
        )
        errors.extend(file_errs)
        warnings.extend(file_warns)

    for mf in mjs_targets:
        if node_bin:
            with mf.open("rb") as fh:
                proc = subprocess.run(
                    [node_bin, "--input-type=module", "--check"],
                    stdin=fh,
                    capture_output=True,
                    check=False,
                )
            checked["js_syntax"] += 1
            if proc.returncode != 0:
                errors.append(f"{_rel(root, mf)}: test syntax error: {proc.stderr.decode('utf-8', errors='replace').strip()}")

    native_scripts_dir = root / "native" / "scripts"
    if (native_scripts_dir / "sdk" / "index.js").is_file():
        graph = Graph(str(native_scripts_dir))
        graph_errors, _ = graph.check()
        checked["js_graph"] = len(graph.modules)
        for err in graph_errors:
            errors.append(f"native/scripts/{err}")

    json_candidates: list[Path] = []
    if configs_dir.is_dir():
        json_candidates.extend(sorted(configs_dir.rglob("*.json")))
    manifest_path = custom_scripts_dir / "plugins.json"
    if manifest_path.is_file():
        json_candidates.append(manifest_path)

    for jpath in json_candidates:
        checked["json_files"] += 1
        try:
            data = json.loads(jpath.read_text(encoding="utf-8"))
        except Exception as exc:
            errors.append(f"{_rel(root, jpath)}: invalid JSON: {exc}")
            continue

        schema_file: Path | None = None
        if jpath.resolve() == manifest_path.resolve():
            schema_file = schemas_dir / "plugins.schema.json"
        elif jpath.is_relative_to(configs_dir / "maps") and not jpath.name.endswith(".local.json"):
            # Map / prefix overlays share one schema (all-optional root rule).
            cand = schemas_dir / "map.schema.json"
            if cand.is_file():
                schema_file = cand
        elif jpath.parent.resolve() == configs_dir.resolve() and not jpath.name.endswith(".local.json"):
            cand = schemas_dir / f"{jpath.stem}.schema.json"
            if cand.is_file():
                schema_file = cand

        if schema_file and schema_file.is_file():
            checked["schema_files"] += 1
            schema = json.loads(schema_file.read_text(encoding="utf-8"))
            schema_errs = validate_against_schema(data, schema, jpath.name)
            for se in schema_errs:
                errors.append(f"{_rel(root, jpath)}: {se}")

    return {
        "ok": len(errors) == 0,
        "errors": errors,
        "warnings": warnings,
        "checked": checked,
    }


def cmd_new(args: argparse.Namespace, root: Path) -> int:
    plugin_id = args.name.strip()
    if not SAFE_PLUGIN_ID_RE.match(plugin_id):
        print(f"[reze-mod] ERROR: plugin name '{plugin_id}' must match {SAFE_PLUGIN_ID_RE.pattern}", file=sys.stderr)
        return 1

    js_path = root / "native" / "scripts" / "custom" / f"{plugin_id}.js"
    cfg_path = root / "configs" / "reze" / "custom" / f"{plugin_id}.json"
    test_path = root / "tests" / "custom" / f"{plugin_id}.test.mjs"

    targets = [js_path, cfg_path]
    if not args.no_test:
        targets.append(test_path)

    if not args.force:
        existing = [p for p in targets if p.exists()]
        if existing:
            for p in existing:
                print(f"[reze-mod] ERROR: already exists: {_rel(root, p)} (pass --force to overwrite)", file=sys.stderr)
            return 1

    js_path.parent.mkdir(parents=True, exist_ok=True)
    cfg_path.parent.mkdir(parents=True, exist_ok=True)
    js_path.write_text(render_plugin_js(plugin_id, args.template), encoding="utf-8")
    cfg_path.write_text(render_plugin_config_json(plugin_id, args.template), encoding="utf-8")

    created = [_rel(root, js_path), _rel(root, cfg_path)]
    if not args.no_test:
        test_path.parent.mkdir(parents=True, exist_ok=True)
        local_testing = root / "scripts" / "modder" / "testing.mjs"
        testing_target = local_testing if local_testing.exists() else (SCRIPT_DIR / "modder" / "testing.mjs")
        rel_import = os.path.relpath(str(testing_target), str(test_path.parent)).replace(os.sep, "/")
        if not rel_import.startswith("."):
            rel_import = f"./{rel_import}"
        test_path.write_text(render_plugin_test_mjs(plugin_id, args.template, rel_import), encoding="utf-8")
        created.append(_rel(root, test_path))

    print(f"[reze-mod] Created plugin '{plugin_id}' (template={args.template}):")
    for item in created:
        print(f"  - {item}")
    print("[reze-mod] Next: ./scripts/reze-mod.sh check && ./scripts/reze-mod.sh test")
    return 0


def cmd_check(args: argparse.Namespace, root: Path) -> int:
    target = Path(args.path) if args.path else None
    result = run_check(root, target)
    if args.json:
        print(json.dumps(result, indent=2))
        return 0 if result["ok"] else 1

    for w in result["warnings"]:
        print(f"[WARN] {w}")
    for e in result["errors"]:
        print(f"[FAIL] {e}", file=sys.stderr)
    chk = result["checked"]
    status = "OK" if result["ok"] else "FAILED"
    print(
        f"[reze-mod] check {status}: js_syntax={chk['js_syntax']} js_graph={chk['js_graph']} "
        f"json={chk['json_files']} schemas={chk['schema_files']} "
        f"errors={len(result['errors'])} warnings={len(result['warnings'])}"
    )
    return 0 if result["ok"] else 1


def cmd_test(args: argparse.Namespace, root: Path) -> int:
    node_bin = shutil.which("node")
    if not node_bin:
        print("[reze-mod] ERROR: node executable not found in PATH", file=sys.stderr)
        return 1

    test_files: list[Path] = []
    if args.paths:
        for raw in args.paths:
            p = Path(raw)
            resolved = p if p.is_absolute() else (root / p)
            if resolved.is_dir():
                test_files.extend(sorted(resolved.rglob("*.test.mjs")))
            elif resolved.exists():
                test_files.append(resolved)
            else:
                print(f"[reze-mod] ERROR: test file not found: {raw}", file=sys.stderr)
                return 1
    else:
        custom_tests_dir = root / "tests" / "custom"
        if custom_tests_dir.is_dir():
            test_files.extend(sorted(custom_tests_dir.glob("*.test.mjs")))

    if not test_files:
        print("[reze-mod] No custom tests found under tests/custom/*.test.mjs")
        return 0

    reg_script = root / "scripts" / "modder" / "register.mjs"
    if not reg_script.exists():
        reg_script = SCRIPT_DIR / "modder" / "register.mjs"

    cmd = [node_bin, "--import", str(reg_script), "--test", *[str(p) for p in test_files]]
    proc = subprocess.run(cmd, cwd=str(root), check=False)
    return proc.returncode


def cmd_list(_args: argparse.Namespace, root: Path) -> int:
    custom_scripts_dir = root / "native" / "scripts" / "custom"
    custom_configs_dir = root / "configs" / "reze" / "custom"
    custom_tests_dir = root / "tests" / "custom"

    disabled: set[str] = set()
    manifest_path = custom_scripts_dir / "plugins.json"
    if manifest_path.is_file():
        try:
            manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
            if isinstance(manifest, dict) and isinstance(manifest.get("disabled"), list):
                disabled = {str(x).strip() for x in manifest["disabled"]}
        except Exception:
            pass

    entries = _discover_plugin_entries(custom_scripts_dir)
    if not entries:
        print("[reze-mod] No custom plugins found under native/scripts/custom/.")
        return 0

    for pid, path in entries:
        state = "disabled" if pid in disabled else "enabled"
        has_cfg = (custom_configs_dir / f"{pid}.json").is_file()
        has_test = (custom_tests_dir / f"{pid}.test.mjs").is_file()
        print(
            f"- {pid} [{state}] script={_rel(root, path)} "
            f"config={'yes' if has_cfg else 'no'} test={'yes' if has_test else 'no'}"
        )
    return 0


def _snapshot_mtimes(root: Path) -> dict[Path, int]:
    snap: dict[Path, int] = {}
    for base in (root / "native" / "scripts" / "custom", root / "configs" / "reze" / "custom"):
        if not base.is_dir():
            continue
        for p in sorted(base.rglob("*")):
            if p.is_file():
                try:
                    snap[p] = p.stat().st_mtime_ns
                except OSError:
                    pass
    return snap


def cmd_watch(args: argparse.Namespace, root: Path) -> int:
    interval = max(0.1, float(args.interval))

    def run_cycle() -> int:
        res = run_check(root)
        for w in res["warnings"]:
            print(f"[WARN] {w}")
        for e in res["errors"]:
            print(f"[FAIL] {e}", file=sys.stderr)
        if not res["ok"]:
            print(f"[reze-mod] watch: check failed ({len(res['errors'])} error(s))", file=sys.stderr)
            return 1
        print(f"[reze-mod] watch: checks OK (js={res['checked']['js_syntax']}, json={res['checked']['json_files']})")
        if args.deploy:
            deploy_sh = root / "scripts" / "deploy.sh"
            if deploy_sh.is_file():
                proc = subprocess.run([str(deploy_sh)], cwd=str(root), check=False)
                if proc.returncode != 0:
                    print("[reze-mod] watch: deploy.sh failed", file=sys.stderr)
                    return proc.returncode
                print("[reze-mod] watch: synced to hlds/ — run `reze_js_reload` / `reze_reload` in console.")
        return 0

    rc = run_cycle()
    if args.once:
        return rc

    prev = _snapshot_mtimes(root)
    print(f"[reze-mod] Watching custom/ scripts & configs every {interval}s (Ctrl+C to stop)...")
    try:
        while True:
            time.sleep(interval)
            curr = _snapshot_mtimes(root)
            if curr != prev:
                prev = curr
                run_cycle()
    except KeyboardInterrupt:
        print("\n[reze-mod] Watch stopped.")
        return 0


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(prog="reze-mod", description="ReZE Custom Modder CLI")
    parser.add_argument("--root", default=str(DEFAULT_ROOT), help="Workspace root directory")
    sub = parser.add_subparsers(dest="command", required=True)

    p_new = sub.add_parser("new", help="Scaffold a new custom plugin, config, and test")
    p_new.add_argument("name", help="Plugin ID (alphanumeric, _ or -)")
    p_new.add_argument("--template", choices=TEMPLATES, default="basic")
    p_new.add_argument("--no-test", action="store_true", help="Skip creating tests/custom/<name>.test.mjs")
    p_new.add_argument("--force", action="store_true", help="Overwrite existing files")

    p_check = sub.add_parser("check", help="Validate syntax, QuickJS traps, ES module graph, and JSON schemas")
    p_check.add_argument("--path", default="", help="Optional specific JS file or directory to inspect")
    p_check.add_argument("--json", action="store_true", help="Print JSON summary")

    p_test = sub.add_parser("test", help="Run offline Node.js plugin tests without HLDS")
    p_test.add_argument("paths", nargs="*", help="Optional test files/directories (defaults to tests/custom/*.test.mjs)")

    sub.add_parser("list", help="List custom plugins under native/scripts/custom/")

    p_watch = sub.add_parser("watch", help="Watch custom scripts/configs and run check on edits")
    p_watch.add_argument("--deploy", action="store_true", help="Run ./scripts/deploy.sh after passing check")
    p_watch.add_argument("--interval", type=float, default=0.5, help="Poll interval in seconds")
    p_watch.add_argument("--once", action="store_true", help="Run one check cycle and exit")

    return parser


def main(argv: list[str] | None = None) -> int:
    parser = build_parser()
    args = parser.parse_args(argv)
    root = Path(args.root).resolve()

    if args.command == "new":
        return cmd_new(args, root)
    if args.command == "check":
        return cmd_check(args, root)
    if args.command == "test":
        return cmd_test(args, root)
    if args.command == "list":
        return cmd_list(args, root)
    if args.command == "watch":
        return cmd_watch(args, root)
    return 1


if __name__ == "__main__":
    sys.exit(main())
