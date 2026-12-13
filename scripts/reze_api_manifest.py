#!/usr/bin/env python3
"""Assemble the source-derived ReZE API manifest."""

from __future__ import annotations

from pathlib import Path
from typing import Any

try:
    from reze_api_parser import (
        BINDINGS_PATH, DTS_PATH, EVENTS_PATH, HOST_PATH, MAIN_PATH, ROOT,
        interface_by_name, member_map, parse_cpp_bindings, parse_cpp_events,
        parse_dts, parse_event_usage, parse_facades, parse_parameters,
        matching_delimiter,
    )
except ModuleNotFoundError:
    from scripts.reze_api_parser import (
        BINDINGS_PATH, DTS_PATH, EVENTS_PATH, HOST_PATH, MAIN_PATH, ROOT,
        interface_by_name, member_map, parse_cpp_bindings, parse_cpp_events,
        parse_dts, parse_event_usage, parse_facades, parse_parameters,
        matching_delimiter,
    )

def build_events(parsed: dict[str, Any], cpp_events: dict[str, Any],
                 usage: dict[str, list[str]]) -> list[dict[str, Any]]:
    interfaces = interface_by_name(parsed)
    event_map = interfaces.get("EventMap")
    if not event_map:
        raise ValueError("EventMap interface not found")
    declaration_events = {}
    for member in event_map["members"]:
        callback = member["type"]
        open_paren = callback.find("(")
        close_paren = matching_delimiter(callback, open_paren, "(", ")")
        parameters = parse_parameters(callback[open_paren + 1:close_paren])
        declaration_events[member["name"]] = {
            "signature": callback,
            "parameters": parameters,
            "typed": True,
            "description": member.get("description", ""),
        }
    events = []
    for name in sorted(set(declaration_events) | set(cpp_events)):
        declaration = declaration_events.get(name, {
            "signature": "() => void",
            "parameters": [],
            "typed": False,
            "description": "",
        })
        source = cpp_events.get(name, {
            "source": None,
            "cancellable": False,
            "nativeMutableFields": [],
        })
        payload = None
        if len(declaration["parameters"]) == 1:
            payload_type = declaration["parameters"][0]["type"]
            if payload_type in interfaces:
                payload = payload_type
        payload_iface = interfaces.get(payload)
        declaration_cancellable = bool(
            payload_iface
            and (
                "CancellableEvent" in payload_iface.get("extends", [])
                or payload == "CancellableEvent"
            )
        )
        writable = []
        if payload_iface:
            writable = [
                item["name"] for item in payload_iface["members"]
                if item["kind"] == "property" and not item.get("readonly", False)
            ]
        events.append({
            "name": name,
            "description": declaration["description"],
            "typed": declaration["typed"],
            "handlerType": declaration["signature"],
            "parameters": declaration["parameters"],
            "payloadType": payload,
            "cancellable": declaration_cancellable or source["cancellable"],
            "declarationCancellable": declaration_cancellable,
            "nativeCancellable": source["cancellable"],
            "declaredWritableFields": sorted(writable),
            "nativeMutableFields": source["nativeMutableFields"],
            "nativeSource": source["source"],
            "usedBy": usage.get(name, []),
        })
    return events


def binding_coverage(parsed: dict[str, Any], cpp: dict[str, Any]) -> dict[str, Any]:
    declared = set(parsed["runtimeExports"])
    native = set(cpp["exports"])
    interfaces = interface_by_name(parsed)
    namespace_map = {item["name"]: item for item in parsed["namespaces"]}
    enum_map = {item["name"]: item for item in parsed["enums"]}
    namespace_drift = []
    for name in sorted(native & set(cpp["objects"])):
        native_obj = cpp["objects"][name]
        dts = namespace_map.get(name)
        if name in enum_map:
            declared_enum = {
                item["name"]: item["value"] for item in enum_map[name]["members"]
            }
            namespace_drift.append({
                "name": name,
                "kind": "enum",
                "nativeOnly": sorted(set(native_obj["enum"]) - set(declared_enum)),
                "declarationOnly": sorted(set(declared_enum) - set(native_obj["enum"])),
                "changedValues": {
                    key: {"native": native_obj["enum"][key], "declaration": declared_enum[key]}
                    for key in sorted(set(native_obj["enum"]) & set(declared_enum))
                    if native_obj["enum"][key] != declared_enum[key]
                },
            })
            continue
        if not dts:
            namespace_drift.append({"name": name, "kind": "missingDeclaration"})
            continue
        methods = {
            member["name"] for member in dts["members"] if member["kind"] == "method"
        }
        props = {
            member["name"] for member in dts["members"] if member["kind"] == "property"
        }
        namespace_drift.append({
            "name": name,
            "kind": "namespace",
            "nativeOnlyMethods": sorted(set(native_obj["methods"]) - methods),
            "declarationOnlyMethods": sorted(methods - set(native_obj["methods"])),
            "nativeOnlyProperties": sorted(set(native_obj["properties"]) - props),
            "declarationOnlyProperties": sorted(props - set(native_obj["properties"])),
            "mutabilityDrift": {
                key: {
                    "nativeWritable": native_obj["properties"][key],
                    "declarationWritable": not member_map(dts["members"])[key].get(
                        "readonly", False
                    ),
                }
                for key in sorted(set(native_obj["properties"]) & props)
                if native_obj["properties"][key]
                != (not member_map(dts["members"])[key].get("readonly", False))
            },
        })
    handle_drift = {}
    for name in ("Player", "Entity"):
        members = interfaces[name]["members"]
        methods = {
            member["name"] for member in members if member["kind"] == "method"
        }
        props = {
            member["name"] for member in members if member["kind"] == "property"
        }
        native_proto = cpp["prototypes"][name]
        handle_drift[name] = {
            "nativeOnlyMethods": sorted(set(native_proto["methods"]) - methods),
            "declarationOnlyMethods": sorted(methods - set(native_proto["methods"])),
            "nativeOnlyProperties": sorted(set(native_proto["properties"]) - props),
            "declarationOnlyProperties": sorted(props - set(native_proto["properties"])),
            "mutabilityDrift": {
                key: {
                    "nativeWritable": native_proto["properties"][key],
                    "declarationWritable": not member_map(members)[key].get(
                        "readonly", False
                    ),
                }
                for key in sorted(set(native_proto["properties"]) & props)
                if native_proto["properties"][key]
                != (not member_map(members)[key].get("readonly", False))
            },
        }
    return {
        "nativeExports": sorted(native),
        "declaredRuntimeExports": sorted(declared),
        "nativeOnlyExports": sorted(native - declared),
        "declarationOnlyExports": sorted(declared - native),
        "namespaces": namespace_drift,
        "handles": handle_drift,
    }


_MEMBER_DRIFT_FIELDS = (
    ("nativeOnlyMethods", "native-only methods"),
    ("declarationOnlyMethods", "declaration-only methods"),
    ("nativeOnlyProperties", "native-only properties"),
    ("declarationOnlyProperties", "declaration-only properties"),
)


def member_drift_details(entry: dict[str, Any]) -> list[str]:
    """Human-readable drift descriptions for a namespace/handle drift record."""
    parts = []
    for field, label in _MEMBER_DRIFT_FIELDS:
        if entry.get(field):
            parts.append(f"{label}: {', '.join(entry[field])}")
    if entry.get("mutabilityDrift"):
        parts.append(
            "mutability drift: " + ", ".join(sorted(entry["mutabilityDrift"]))
        )
    return parts


def source_gaps(root: Path, events: list[dict[str, Any]],
                coverage: dict[str, Any]) -> list[dict[str, str]]:
    gaps = []
    for event in events:
        if not event["typed"]:
            gaps.append({
                "code": "event-missing-from-declaration",
                "subject": event["name"],
                "detail": (
                    f'{event["nativeSource"]} dispatches this event, but EventMap '
                    "does not declare its callback signature."
                ),
            })
    referenced = root / "native/scripts/types/mapprofile.d.ts"
    if not referenced.exists():
        gaps.append({
            "code": "missing-map-profile-types",
            "subject": "types/mapprofile.d.ts",
            "detail": (
                "modules/mapprofile.js references this declaration file, but it "
                "is not present; MapProfile facade types are therefore not "
                "available to generated API documentation."
            ),
        })
    if coverage["nativeOnlyExports"] or coverage["declarationOnlyExports"]:
        gaps.append({
            "code": "binding-export-drift",
            "subject": "reze module exports",
            "detail": "Native and TypeScript top-level export sets differ.",
        })
    for entry in coverage["namespaces"]:
        if entry.get("kind") == "missingDeclaration":
            gaps.append({
                "code": "namespace-missing-from-declaration",
                "subject": f"reze.{entry['name']}",
                "detail": (
                    "The native module exports this namespace, but reze.d.ts "
                    "does not declare it."
                ),
            })
            continue
        if entry.get("kind") != "namespace":
            continue
        details = member_drift_details(entry)
        if details:
            gaps.append({
                "code": "namespace-member-drift",
                "subject": f"reze.{entry['name']}",
                "detail": "; ".join(details) + ".",
            })
    for handle_name, drift in sorted(coverage["handles"].items()):
        details = member_drift_details(drift)
        if details:
            gaps.append({
                "code": "handle-member-drift",
                "subject": handle_name,
                "detail": "; ".join(details) + ".",
            })
    return gaps


def build_manifest(root: Path = ROOT) -> dict[str, Any]:
    parsed = parse_dts(root)
    cpp = parse_cpp_bindings(root)
    cpp_events = parse_cpp_events(root)
    usage = parse_event_usage(root)
    events = build_events(parsed, cpp_events, usage)
    coverage = binding_coverage(parsed, cpp)
    events_typed = sum(1 for event in events if event["typed"])
    return {
        "format": "reze-quickjs-api",
        "formatVersion": "1.0",
        "name": "reze",
        "title": "ReZE Native QuickJS modding API",
        "description": (
            "Authoritative reference for the built-in, in-process QuickJS "
            "module used by ReZE scripts. This is not an HTTP or REST API."
        ),
        "sources": {
            "declarations": str(DTS_PATH),
            "bindings": str(BINDINGS_PATH),
            "events": [str(EVENTS_PATH), str(HOST_PATH)],
            "entrypoint": str(MAIN_PATH),
        },
        "module": {
            "kind": "quickjs-es-module",
            "import": 'import * as reze from "reze";',
            "runtime": "ReZE Native / QuickJS-ng ES2023",
            "exports": sorted(parsed["runtimeExports"]),
            "functions": sorted(parsed["functions"], key=lambda item: item["name"]),
            "namespaces": sorted(parsed["namespaces"], key=lambda item: item["name"]),
            "enums": sorted(parsed["enums"], key=lambda item: item["name"]),
        },
        "examples": [
            {
                "name": "subscribe-to-spawn",
                "code": (
                    'import * as reze from "reze";\n\n'
                    'reze.on("player_spawn", (player) => {\n'
                    '  player.chat("Welcome to ReZE");\n'
                    '});'
                ),
            },
            {
                "name": "mutate-and-cancel-damage",
                "code": (
                    'import * as reze from "reze";\n\n'
                    'reze.on("player_take_damage", (event) => {\n'
                    '  event.damage *= 0.5;\n'
                    '  if (event.damage <= 0) event.cancel();\n'
                    '});'
                ),
            },
            {
                "name": "preserve-reload-state",
                "code": (
                    'import * as reze from "reze";\n\n'
                    'const bootCount = reze.state.get("mod.bootCount") ?? 0;\n'
                    'reze.state.set("mod.bootCount", bootCount + 1);'
                ),
            },
        ],
        "types": {
            "interfaces": sorted(parsed["interfaces"], key=lambda item: item["name"]),
            "aliases": sorted(parsed["aliases"], key=lambda item: item["name"]),
        },
        "handles": [
            next(item for item in parsed["interfaces"] if item["name"] == "Player"),
            next(item for item in parsed["interfaces"] if item["name"] == "Entity"),
        ],
        "events": events,
        "eventSummary": {
            "total": len(events),
            "typed": events_typed,
            "sourceOnly": len(events) - events_typed,
        },
        "facades": parse_facades(root),
        "lifecycle": [
            {
                "name": "entrypoint",
                "detail": "The native host evaluates native/scripts/main.js in a fresh QuickJS context.",
            },
            {
                "name": "listeners-and-timers",
                "detail": "Listeners and timers belong to the active context and are not retained by JavaScript objects after reload.",
            },
            {
                "name": "prepare_reload",
                "detail": "Dispatched on the old context before the replacement context is evaluated.",
            },
            {
                "name": "before_reload",
                "detail": "Dispatched on the old context after the replacement context has initialized successfully, immediately before the context swap.",
            },
            {
                "name": "after_reload",
                "detail": "Dispatched on the new context after activation and receives its reload count.",
            },
            {
                "name": "persistent-state",
                "detail": "Use reze.state for JSON-compatible in-memory hot-reload state and reze.storage for disk-backed data.",
            },
            {
                "name": "watchdog",
                "detail": "Event callbacks execute in-process; keep synchronous handlers short to avoid the native VM watchdog.",
            },
        ],
        "bindingCoverage": coverage,
        "sourceGaps": source_gaps(root, events, coverage),
    }
