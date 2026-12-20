#!/usr/bin/env python3
"""Parse the authoritative TypeScript, C++, and JavaScript API inputs."""

from __future__ import annotations

import re
from pathlib import Path
from typing import Any


ROOT = Path(__file__).resolve().parents[1]
DTS_PATH = Path("native/scripts/types/reze.d.ts")
BINDINGS_PATH = Path("native/src/js_bindings.cpp")
EVENTS_PATH = Path("native/src/js/events.cpp")
HOST_PATH = Path("native/src/js_host.cpp")
MAIN_PATH = Path("native/scripts/main.js")
JSON_NAME = "reze-api.json"
MARKDOWN_NAME = "REZE_API.md"

IDENT = r"[A-Za-z_$][A-Za-z0-9_$]*"


def read(root: Path, rel: Path | str) -> str:
    return (root / rel).read_text(encoding="utf-8")


def masked(src: str, *, preserve_strings: bool = True) -> str:
    out = list(src)
    i = 0
    state = "code"
    quote = ""
    while i < len(src):
        if state == "code":
            if src.startswith("//", i):
                state = "line"
                out[i] = out[i + 1] = " "
                i += 2
                continue
            if src.startswith("/*", i):
                state = "block"
                out[i] = out[i + 1] = " "
                i += 2
                continue
            if src[i] in "'\"`":
                state = "string"
                quote = src[i]
                if not preserve_strings:
                    out[i] = " "
                i += 1
                continue
            i += 1
            continue
        if state == "line":
            if src[i] == "\n":
                state = "code"
            else:
                out[i] = " "
            i += 1
            continue
        if state == "block":
            if src.startswith("*/", i):
                out[i] = out[i + 1] = " "
                i += 2
                state = "code"
            else:
                if src[i] != "\n":
                    out[i] = " "
                i += 1
            continue
        if src[i] == "\\" and i + 1 < len(src):
            if not preserve_strings and src[i] != "\n":
                out[i] = " "
            if not preserve_strings and src[i + 1] != "\n":
                out[i + 1] = " "
            i += 2
            continue
        if src[i] == quote:
            if not preserve_strings:
                out[i] = " "
            i += 1
            state = "code"
            continue
        if not preserve_strings and src[i] != "\n":
            out[i] = " "
        i += 1
    return "".join(out)


def matching_delimiter(src: str, start: int, opening: str = "{",
                       closing: str = "}") -> int:
    scan = masked(src, preserve_strings=False)
    if scan[start] != opening:
        raise ValueError(f"expected {opening!r} at offset {start}")
    depth = 0
    for pos in range(start, len(scan)):
        if scan[pos] == opening:
            depth += 1
        elif scan[pos] == closing:
            depth -= 1
            if depth == 0:
                return pos
    raise ValueError(f"unbalanced {opening}{closing} delimiters")


def clean_doc(text: str) -> str:
    comments = list(re.finditer(r"/\*\*(.*?)\*/", text, re.S))
    if not comments:
        return ""
    body = comments[-1].group(1)
    lines = [re.sub(r"^\s*\*\s?", "", line).rstrip() for line in body.splitlines()]
    while lines and not lines[0]:
        lines.pop(0)
    while lines and not lines[-1]:
        lines.pop()
    return " ".join(line.strip() for line in lines if line.strip())


def leading_doc(src: str, declaration_start: int) -> str:
    match = re.search(r"/\*\*(.*?)\*/\s*$", src[:declaration_start], re.S)
    if not match:
        return ""
    return clean_doc("/**" + match.group(1) + "*/")


def normalize_type(value: str) -> str:
    return re.sub(r"\s+", " ", value.strip().rstrip(";"))


def split_top_level(text: str, delimiter: str) -> list[str]:
    scan = masked(text)
    parts: list[str] = []
    start = 0
    depths = {"(": 0, "[": 0, "{": 0, "<": 0}
    closing = {")": "(", "]": "[", "}": "{", ">": "<"}
    for pos, char in enumerate(scan):
        if char in depths:
            depths[char] += 1
        elif char in closing:
            depths[closing[char]] = max(0, depths[closing[char]] - 1)
        elif char == delimiter and not any(depths.values()):
            parts.append(text[start:pos])
            start = pos + 1
    parts.append(text[start:])
    return [part for part in parts if part.strip()]


def parse_parameters(text: str) -> list[dict[str, Any]]:
    params = []
    for raw in split_top_level(text, ","):
        raw = normalize_type(raw)
        if not raw:
            continue
        optional = False
        rest = raw.startswith("...")
        if rest:
            raw = raw[3:].strip()
        match = re.match(rf"^({IDENT})(\?)?\s*:\s*(.*)$", raw, re.S)
        if match:
            name, marker, typ = match.groups()
            optional = bool(marker)
        else:
            match = re.match(rf"^({IDENT})(\?)?$", raw)
            if match:
                name, marker = match.groups()
                typ = "unknown"
                optional = bool(marker)
            else:
                name, typ = f"arg{len(params) + 1}", raw
        params.append({
            "name": name,
            "type": normalize_type(typ),
            "optional": optional,
            "rest": rest,
        })
    return params


def split_members(body: str) -> list[str]:
    scan = masked(body)
    parts = []
    start = 0
    stack: list[str] = []
    closing = {")": "(", "]": "[", "}": "{"}
    for pos, char in enumerate(scan):
        if char in "([{":
            stack.append(char)
        elif char in closing and stack and stack[-1] == closing[char]:
            stack.pop()
        elif char == ";" and not stack:
            part = body[start:pos + 1]
            if part.strip():
                parts.append(part)
            start = pos + 1
    tail = body[start:]
    if tail.strip():
        parts.append(tail)
    return parts


def parse_member(raw: str) -> dict[str, Any] | None:
    scan = masked(raw)
    scan = re.sub(r"^\s+", "", scan)
    doc = clean_doc(raw)
    readonly = bool(re.match(r"readonly\s+", scan))
    if readonly:
        scan = re.sub(r"^readonly\s+", "", scan)
    method = re.match(
        rf"^({IDENT})\s*(\?)?\s*(<[^()]*>)?\s*\(([\s\S]*?)\)\s*:\s*([\s\S]*?);?\s*$",
        scan, re.S,
    )
    if method:
        name, optional, generic, params, result = method.groups()
        return {
            "kind": "method",
            "name": name,
            "description": doc,
            "optional": bool(optional),
            "parameters": parse_parameters(params),
            "returns": normalize_type(result),
            "typeParameters": normalize_type(generic or "")[1:-1] if generic else None,
        }
    prop = re.match(
        rf"^({IDENT})\s*(\?)?\s*:\s*([\s\S]*?);?\s*$", scan, re.S,
    )
    if prop:
        name, optional, typ = prop.groups()
        return {
            "kind": "property",
            "name": name,
            "description": doc,
            "readonly": readonly,
            "optional": bool(optional),
            "type": normalize_type(typ),
        }
    return None


def parse_members(body: str) -> list[dict[str, Any]]:
    result = []
    for raw in split_members(body):
        member = parse_member(raw)
        if member:
            result.append(member)
    return result


def parse_dts(root: Path) -> dict[str, Any]:
    src = read(root, DTS_PATH)
    module_match = re.search(
        r'declare\s+module\s+["\']reze["\']\s*\{', src
    )
    if not module_match:
        raise ValueError(f'declare module "reze" not found in {DTS_PATH}')
    open_pos = src.find("{", module_match.start(), module_match.end())
    close_pos = matching_delimiter(src, open_pos)
    module_raw = src[open_pos + 1:close_pos]
    module_scan = masked(module_raw, preserve_strings=False)
    declaration_re = re.compile(
        rf"\bexport\s+(const\s+enum|interface|type|const|function)\s+({IDENT})"
    )
    interfaces = []
    aliases = []
    enums = []
    namespaces = []
    functions = []
    runtime_exports = []
    for match in declaration_re.finditer(module_scan):
        kind, name = match.groups()
        start = match.start()
        if kind in {"interface", "const enum"}:
            opening = module_scan.find("{", match.end())
            if opening < 0:
                continue
            closing = matching_delimiter(module_raw, opening)
            body = module_raw[opening + 1:closing]
            doc = leading_doc(module_raw, start)
            if kind == "interface":
                extends_match = re.search(
                    rf"\binterface\s+{re.escape(name)}\s+extends\s+([^\{{]+)",
                    module_scan[start:opening],
                )
                extends = []
                if extends_match:
                    extends = [
                        item.strip() for item in extends_match.group(1).split(",")
                    ]
                interfaces.append({
                    "name": name,
                    "description": doc,
                    "extends": extends,
                    "members": parse_members(body),
                })
            else:
                members = []
                for raw in split_top_level(body, ","):
                    scan = masked(raw)
                    value_match = re.match(
                        rf"^\s*({IDENT})\s*=\s*(-?\d+)\s*,?\s*$", scan, re.S
                    )
                    if value_match:
                        member_name, value = value_match.groups()
                        members.append({
                            "name": member_name,
                            "value": int(value),
                            "description": clean_doc(raw),
                        })
                enums.append({"name": name, "description": doc, "members": members})
                runtime_exports.append(name)
        elif kind == "type":
            end = module_scan.find(";", match.end())
            if end < 0:
                continue
            equals = module_raw.find("=", match.end())
            aliases.append({
                "name": name,
                "description": leading_doc(module_raw, start),
                "type": normalize_type(module_raw[equals + 1:end]),
            })
        elif kind == "const":
            colon = module_scan.find(":", match.end())
            opening = module_scan.find("{", match.end())
            end = module_scan.find(";", match.end())
            if colon >= 0 and opening >= 0 and (end < 0 or opening < end):
                closing = matching_delimiter(module_raw, opening)
                namespaces.append({
                    "name": name,
                    "description": leading_doc(module_raw, start),
                    "members": parse_members(module_raw[opening + 1:closing]),
                })
                runtime_exports.append(name)
        elif kind == "function":
            open_paren = module_scan.find("(", match.end())
            close_paren = matching_delimiter(module_raw, open_paren, "(", ")")
            end = module_scan.find(";", close_paren)
            signature = module_raw[close_paren + 1:end if end >= 0 else len(module_raw)]
            result = normalize_type(signature.lstrip(":")) or "void"
            generic = module_raw[match.end():open_paren].strip()
            functions.append({
                "name": name,
                "description": leading_doc(module_raw, start),
                "parameters": parse_parameters(module_raw[open_paren + 1:close_paren]),
                "returns": result,
                "typeParameters": (
                    normalize_type(generic)[1:-1]
                    if generic.startswith("<") and generic.endswith(">")
                    else None
                ),
            })
            runtime_exports.append(name)
    return {
        "interfaces": interfaces,
        "aliases": aliases,
        "enums": enums,
        "namespaces": namespaces,
        "functions": functions,
        "runtimeExports": runtime_exports,
    }


def parse_cpp_bindings(root: Path) -> dict[str, Any]:
    src = read(root, BINDINGS_PATH)
    clean = masked(src)
    export_match = re.search(r"kRezeExports\[\]\s*=\s*\{(.*?)\};", clean, re.S)
    if not export_match:
        raise ValueError(f"kRezeExports not found in {BINDINGS_PATH}")
    exports = re.findall(r'"([^"]+)"', src[export_match.start():export_match.end()])
    objects: dict[str, dict[str, Any]] = {}
    for obj_match in re.finditer(
        r"JSValue\s+(\w+)\s*=\s*JS_NewObject\(ctx\);", clean
    ):
        variable = obj_match.group(1)
        next_object = clean.find("JSValue ", obj_match.end())
        export_match = re.search(
            rf'JS_SetModuleExport\(ctx,\s*m,\s*"(\w+)",\s*{variable}\)', clean[obj_match.end():]
        )
        if not export_match:
            continue
        absolute_start = obj_match.end()
        absolute_end = absolute_start + export_match.start()
        if next_object >= 0 and next_object < absolute_end:
            continue
        # export_match offsets are relative to obj_match.end() == absolute_start,
        # so the absolute body end is absolute_start + export_match.end().
        body = src[absolute_start:absolute_start + export_match.end()]
        export_name = export_match.group(1)
        methods = sorted(set(re.findall(
            rf'SetMethod\(ctx,\s*{variable},\s*"(\w+)"', body
        )))
        props = {
            name: setter != "nullptr"
            for name, setter in re.findall(
                rf'SetGetterSetter\(ctx,\s*{variable},\s*"(\w+)",'
                rf"\s*\w+,\s*(\w+)\)", body
            )
        }
        enum = {
            name: int(value)
            for name, value in re.findall(
                rf'JS_SetPropertyStr\(ctx,\s*{variable},\s*"(\w+)",'
                rf"\s*JS_NewInt32\(ctx,\s*(-?\d+)\)\)", body
            )
        }
        objects[export_name] = {
            "methods": methods,
            "properties": props,
            "enum": enum,
        }
    prototypes = {}
    for function_name, iface in (
        ("InstallPlayerPrototype", "Player"),
        ("InstallEntityPrototype", "Entity"),
    ):
        match = re.search(
            rf"void\s+{function_name}\s*\(JSContext\*\s+ctx\)\s*\{{", clean
        )
        if not match:
            raise ValueError(f"{function_name} not found in {BINDINGS_PATH}")
        opening = clean.find("{", match.start(), match.end())
        closing = matching_delimiter(src, opening)
        body = src[opening + 1:closing]
        prototypes[iface] = {
            "methods": sorted(set(re.findall(
                r'SetMethod\(ctx,\s*proto,\s*"(\w+)"', body
            ))),
            "properties": {
                name: setter != "nullptr"
                for name, setter in re.findall(
                    r'SetGetterSetter\(ctx,\s*proto,\s*"(\w+)",'
                    r"\s*\w+,\s*(\w+)\)", body
                )
            },
        }
    return {"exports": exports, "objects": objects, "prototypes": prototypes}


def enclosing_cpp_body(src: str, event_pos: int) -> str:
    scan = masked(src, preserve_strings=False)
    pairs: list[tuple[int, int]] = []
    stack = []
    for pos, char in enumerate(scan):
        if char == "{":
            stack.append(pos)
        elif char == "}" and stack:
            opening = stack.pop()
            pairs.append((opening, pos))
    candidates = [
        (start, end) for start, end in pairs if start < event_pos < end
    ]
    candidates.sort(key=lambda pair: pair[1] - pair[0])
    for start, end in candidates:
        before = scan[max(0, start - 2400):start]
        if re.search(r"\bOn\w+\s*\([^{};]*\)\s*$", before, re.S):
            return src[start + 1:end]
    return src[max(0, event_pos - 2500):event_pos + 1200]


def parse_cpp_events(root: Path) -> dict[str, dict[str, Any]]:
    records: dict[str, dict[str, Any]] = {}
    for rel in (EVENTS_PATH, HOST_PATH):
        src = read(root, rel)
        for match in re.finditer(r'Dispatch(?:Raw|Resolved)\([^,]+,\s*"([^"]+)"', src):
            body = enclosing_cpp_body(src, match.start())
            mutable = re.findall(
                r'Read(?:Bool|Int|Float|String)Prop\(\s*ctx,\s*ev,\s*"([^"]+)"',
                body,
            )
            if "ReadVec3Object" in body:
                vec_vars = re.findall(
                    r'JS_GetPropertyStr\(\s*ctx,\s*ev,\s*"([^"]+)"', body
                )
                mutable.extend(vec_vars)
            name = match.group(1)
            records[name] = {
                "source": str(rel),
                "cancellable": "MakeCancellableObject" in body
                and "ReadCancelledResult" in body,
                "nativeMutableFields": sorted(set(mutable)),
            }
    return records


def parse_facades(root: Path) -> list[dict[str, Any]]:
    src = read(root, MAIN_PATH)
    imports = re.findall(
        rf"import\s+\*\s+as\s+({IDENT})\s+from\s+['\"](\./[^'\"]+)['\"]",
        masked(src), re.S,
    )
    facades = []
    for alias, specifier in imports:
        rel = (MAIN_PATH.parent / specifier).as_posix()
        rel_path = Path(rel)
        facade_src = read(root, rel_path)
        clean = masked(facade_src)
        exports = set(re.findall(
            rf"\bexport\s+(?:async\s+)?(?:function\s*\*?|class)\s+({IDENT})",
            clean,
        ))
        exports.update(re.findall(
            rf"\bexport\s+(?:const|let|var)\s+({IDENT})", clean
        ))
        for inner in re.findall(r"\bexport\s*\{([^}]*)\}", clean, re.S):
            for item in inner.split(","):
                item = item.strip()
                match = re.match(rf"^({IDENT})(?:\s+as\s+({IDENT}))?$", item)
                if match:
                    exports.add(match.group(2) or match.group(1))
        exports.update(re.findall(
            rf"\bexport\s+default\s+(?:function|class)\s+({IDENT})", clean
        ))
        facades.append({
            "importAlias": alias,
            "path": rel,
            "import": f'import * as {alias} from "{specifier}";',
            "exports": sorted(exports),
            "description": clean_doc(facade_src[:1200]),
        })
    return sorted(facades, key=lambda item: item["path"])


def parse_event_usage(root: Path) -> dict[str, list[str]]:
    usage: dict[str, list[str]] = {}
    scripts = root / "native/scripts"
    for path in sorted(scripts.rglob("*.js")):
        src = masked(read(root, path.relative_to(root)))
        for name in re.findall(r"\breze\.on\s*\(\s*['\"]([^'\"]+)['\"]", src):
            usage.setdefault(name, []).append(path.relative_to(root).as_posix())
    return usage


def member_map(members: list[dict[str, Any]]) -> dict[str, dict[str, Any]]:
    return {member["name"]: member for member in members}


def interface_by_name(parsed: dict[str, Any]) -> dict[str, dict[str, Any]]:
    return {item["name"]: item for item in parsed["interfaces"]}
