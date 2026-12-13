#!/usr/bin/env python3
"""Generate the modder-facing reference for ReZE's embedded QuickJS API."""

from __future__ import annotations

import argparse
import difflib
import json
import sys
from pathlib import Path
from typing import Any

try:
    from reze_api_manifest import build_manifest, member_drift_details
    from reze_api_parser import JSON_NAME, MARKDOWN_NAME, ROOT
except ModuleNotFoundError:
    from scripts.reze_api_manifest import build_manifest, member_drift_details
    from scripts.reze_api_parser import JSON_NAME, MARKDOWN_NAME, ROOT


def code(value: str) -> str:
    return f"`{value.replace('`', '``')}`" if value else ""


def member_summary(member: dict[str, Any]) -> str:
    if member["kind"] == "property":
        prefix = "readonly " if member.get("readonly") else ""
        suffix = "?" if member.get("optional") else ""
        return f"{prefix}{member['name']}{suffix}: {member['type']}"
    params = ", ".join(
        f"{'...' if param['rest'] else ''}{param['name']}"
        f"{'?' if param['optional'] else ''}: {param['type']}"
        for param in member["parameters"]
    )
    generic = (
        f"<{member['typeParameters']}>" if member.get("typeParameters") else ""
    )
    return f"{member['name']}{generic}({params}): {member['returns']}"


def render_member_table(members: list[dict[str, Any]]) -> list[str]:
    has_desc = any((member.get("description") or "").strip() for member in members)
    if has_desc:
        lines = [
            "| Kind | Member | Description |",
            "|---|---|---|",
        ]
        for member in members:
            description = (member.get("description") or "").replace("|", "\\|")
            lines.append(
                f"| {member['kind']} | {code(member_summary(member))} | {description} |"
            )
        return lines

    lines = [
        "| Kind | Member |",
        "|---|---|",
    ]
    for member in members:
        lines.append(f"| {member['kind']} | {code(member_summary(member))} |")
    return lines


def render_markdown(manifest: dict[str, Any]) -> str:
    lines = [
        "# ReZE Native QuickJS API Reference",
        "",
        "> Generated file. Run `python3 scripts/generate_reze_api.py`; verify with "
        "`python3 scripts/generate_reze_api.py --check`.",
        "",
        'Embedded QuickJS module (`"reze"`). Types: `native/scripts/types/reze.d.ts`; '
        "machine manifest: `docs/reze-api.json`.",
        "",
        "## Import and use",
        "",
        "```js",
        'import * as reze from "reze";',
        "",
        'reze.on("player_spawn", (player) => {',
        '  player.chat("Welcome to ReZE");',
        "});",
        "```",
        "",
        "Call `cancel()` only for cancellable pre-hooks. Writable payload fields "
        "are meaningful to native code only when listed under **native mutable "
        "fields** below; arbitrary JavaScript assignment does not otherwise "
        "change engine state.",
        "",
        "```js",
        'reze.on("player_take_damage", (event) => {',
        "  event.damage *= 0.5;",
        "  if (event.damage <= 0) event.cancel();",
        "});",
        "```",
        "",
        "### Lifecycle constraints",
        "",
    ]
    for item in manifest["lifecycle"]:
        lines.append(f"- **{item['name']}**: {item['detail']}")
    lines.extend([
        "",
        "## Surface summary",
        "",
        f"- Runtime exports: {len(manifest['module']['exports'])}",
        f"- Namespaces: {len(manifest['module']['namespaces'])}",
        f"- Enumerations: {len(manifest['module']['enums'])}",
        f"- Events: {manifest['eventSummary']['total']} "
        f"({manifest['eventSummary']['typed']} typed, "
        f"{manifest['eventSummary']['sourceOnly']} source-only)",
        f"- Interfaces and records: {len(manifest['types']['interfaces'])}",
        "",
        "## Top-level functions",
        "",
    ])
    for item in manifest["module"]["functions"]:
        params = ", ".join(
            f"{'...' if param['rest'] else ''}{param['name']}"
            f"{'?' if param['optional'] else ''}: {param['type']}"
            for param in item["parameters"]
        )
        generic = f"<{item['typeParameters']}>" if item.get("typeParameters") else ""
        signature = f"{item['name']}{generic}({params}): {item['returns']}"
        description = item.get("description", "").strip()
        suffix = f" — {description}" if description else ""
        lines.append(f"- {code(signature)}{suffix}")
    lines.extend(["", "## Namespaces and runtime objects", ""])
    for namespace in manifest["module"]["namespaces"]:
        lines.extend([f"### `reze.{namespace['name']}`", ""])
        desc = (namespace.get("description") or "").strip()
        if desc:
            lines.extend([desc, ""])
        lines.extend(render_member_table(namespace["members"]))
        lines.append("")
    lines.extend(["## Enumerations", ""])
    for enum in manifest["module"]["enums"]:
        values = ", ".join(
            f"{code(member['name'])} = {member['value']}"
            for member in enum["members"]
        )
        lines.append(f"- **{code(enum['name'])}**: {values}")
    lines.extend([
        "",
        "## Player and entity handles",
        "",
        "These are native opaque handles, not serializable records. Identity and "
        "engine-owned fields marked read-only cannot be assigned through the API.",
        "",
    ])
    for interface in manifest["handles"]:
        lines.extend([f"### `{interface['name']}`", ""])
        lines.extend(render_member_table(interface["members"]))
        lines.append("")
    lines.extend(["## Events", ""])
    lines.extend([
        "| Event | Cancellable | Native mutable fields | Handler |",
        "|---|---:|---|---|",
    ])
    for event in manifest["events"]:
        mutable = ", ".join(code(name) for name in event["nativeMutableFields"]) or "—"
        cancellable = "yes" if event["cancellable"] else "no"
        lines.append(
            f"| {code(event['name'])} | {cancellable} | {mutable} | "
            f"{code(event['handlerType'])} |"
        )
    lines.extend(["", "### Event payload definitions", ""])
    interfaces = {item["name"]: item for item in manifest["types"]["interfaces"]}
    for event in manifest["events"]:
        payload = interfaces.get(event["payloadType"])
        if not payload or payload["name"] in {"Player", "Entity"}:
            continue
        lines.extend([
            f"#### `{event['name']}` → `{payload['name']}`",
            "",
            f"Cancellable: **{'yes' if event['cancellable'] else 'no'}**. "
            f"Native mutable fields: "
            f"{', '.join(code(x) for x in event['nativeMutableFields']) or 'none'}.",
            "",
        ])
        lines.extend(render_member_table(payload["members"]))
        lines.append("")
    lines.extend(["## Type catalog", ""])
    for alias in manifest["types"]["aliases"]:
        lines.append(
            f"- **type {code(alias['name'])}** = {code(alias['type'])}"
            + (f" — {alias['description']}" if alias["description"] else "")
        )
    lines.append("")
    handle_names = {"Player", "Entity"}
    for interface in manifest["types"]["interfaces"]:
        if interface["name"] in handle_names or interface["name"] == "EventMap":
            continue
        if interface["name"] in {
            event["payloadType"] for event in manifest["events"]
        }:
            continue
        lines.extend([f"### `{interface['name']}`", ""])
        if interface["extends"]:
            lines.append(f"Extends: {', '.join(code(x) for x in interface['extends'])}.")
            lines.append("")
        lines.extend(render_member_table(interface["members"]))
        lines.append("")
    lines.extend([
        "## JS facade modules loaded by the entrypoint",
        "",
        "Gameplay facades loaded by `main.js` (relative ES modules, distinct from built-in `\"reze\"`):",
        "",
    ])
    for facade in manifest["facades"]:
        exports = ", ".join(code(name) for name in facade["exports"]) or "none"
        lines.append(
            f"- {code(facade['path'])} — {code(facade['import'])} (exports: {exports})"
        )
    lines.extend(["", "## Binding consistency and source gaps", ""])
    lines.append(
        "Binding coverage compares the C++ export/member declarations with the "
        "TypeScript contract at generation time."
    )
    lines.extend([
        "",
        f"- Native-only exports: "
        f"{', '.join(code(x) for x in manifest['bindingCoverage']['nativeOnlyExports']) or 'none'}",
        f"- Declaration-only exports: "
        f"{', '.join(code(x) for x in manifest['bindingCoverage']['declarationOnlyExports']) or 'none'}",
        "",
    ])
    for entry in manifest["bindingCoverage"]["namespaces"]:
        if entry.get("kind") == "missingDeclaration":
            lines.append(
                f"- Namespace {code('reze.' + entry['name'])}: exported natively "
                "but missing from the TypeScript declaration."
            )
            continue
        if entry.get("kind") != "namespace":
            continue
        details = member_drift_details(entry)
        if details:
            lines.append(
                f"- Namespace {code('reze.' + entry['name'])}: "
                + "; ".join(details) + "."
            )
    for handle_name, drift in sorted(manifest["bindingCoverage"]["handles"].items()):
        details = member_drift_details(drift)
        if details:
            lines.append(f"- Handle {code(handle_name)}: " + "; ".join(details) + ".")
    if manifest["sourceGaps"]:
        for gap in manifest["sourceGaps"]:
            lines.append(
                f"- **{gap['code']}** ({code(gap['subject'])}): {gap['detail']}"
            )
    else:
        lines.append("- No known source gaps were detected.")
    return "\n".join(lines) + "\n"


def render_outputs(root: Path = ROOT) -> dict[str, str]:
    manifest = build_manifest(root)
    return {
        JSON_NAME: json.dumps(manifest, indent=2, ensure_ascii=False) + "\n",
        MARKDOWN_NAME: render_markdown(manifest),
    }


def stale_diff(current: str, expected: str) -> str:
    diff = difflib.unified_diff(
        current.splitlines(), expected.splitlines(),
        fromfile="generated", tofile="expected", lineterm="",
    )
    return "\n".join(list(diff)[:80])


def run(root: Path, output_dir: Path, check: bool) -> int:
    expected = render_outputs(root)
    stale = []
    for name, content in expected.items():
        path = output_dir / name
        if not path.exists() or path.read_text(encoding="utf-8") != content:
            stale.append((name, path, content))
    if check:
        if not stale:
            print("ReZE API reference is current.")
            return 0
        for name, path, content in stale:
            print(f"Out of date: {path}", file=sys.stderr)
            if path.exists():
                current = path.read_text(encoding="utf-8")
                print(stale_diff(current, content), file=sys.stderr)
        print(
            "Run: python3 scripts/generate_reze_api.py", file=sys.stderr
        )
        return 1
    output_dir.mkdir(parents=True, exist_ok=True)
    for _, path, content in stale:
        path.write_text(content, encoding="utf-8")
        print(f"Wrote {path.relative_to(root) if path.is_relative_to(root) else path}")
    if not stale:
        print("ReZE API reference already current.")
    return 0


def main() -> int:
    parser = argparse.ArgumentParser(
        description="Generate the ReZE QuickJS modder API reference."
    )
    parser.add_argument(
        "--check", action="store_true",
        help="exit non-zero if generated docs differ; do not write files",
    )
    parser.add_argument(
        "--root", type=Path, default=ROOT,
        help=argparse.SUPPRESS,
    )
    parser.add_argument(
        "--output-dir", type=Path, default=Path("docs"),
        help="output directory relative to --root",
    )
    args = parser.parse_args()
    root = args.root.resolve()
    output_dir = args.output_dir
    if not output_dir.is_absolute():
        output_dir = root / output_dir
    return run(root, output_dir, args.check)


if __name__ == "__main__":
    raise SystemExit(main())
