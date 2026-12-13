#!/usr/bin/env python3
"""C++ js_bindings <-> TypeScript reze.d.ts parity helpers for contract tests."""

import os
import re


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
    """Remove comments and quoted literals before structural TS parsing."""
    text = strip_comments(text)
    text = re.sub(r'"(?:[^"\\]|\\.)*"', '""', text)
    text = re.sub(r"'(?:[^'\\]|\\.)*'", "''", text)
    return text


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


def parse_cpp_callback_types(repo_root):
    """Infer primitive return categories from directly returning JS callbacks."""
    sources = []
    bindings_dir = os.path.join(repo_root, "native", "src", "js_bindings")
    for filename in sorted(os.listdir(bindings_dir)):
        if filename.endswith(".cpp"):
            with open(os.path.join(bindings_dir, filename), "r", encoding="utf-8") as fh:
                sources.append(strip_comments(fh.read()))
    # The monolithic js_bindings.cpp also defines JSValue callbacks; scan it
    # too so every callback referenced by SetMethod registrations is covered.
    bindings_cpp = os.path.join(repo_root, "native", "src", "js_bindings.cpp")
    if os.path.isfile(bindings_cpp):
        with open(bindings_cpp, "r", encoding="utf-8") as fh:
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


def assert_cpp_reze_exports_match_dts(test_case, cpp_path, dts_path):
    """Verify kRezeExports[], JS_SetModuleExport, namespaces, and prototypes match reze.d.ts."""
    kreze, cpp_exports, cpp_namespaces, cpp_protos = parse_cpp_module(cpp_path)
    dts_exports, dts_namespaces, dts_enums, dts_ifaces = parse_dts_module(dts_path)

    test_case.assertEqual(
        sorted(kreze), sorted(set(cpp_exports)),
        "kRezeExports[] drift vs JS_SetModuleExport calls: only-in-list=%s only-in-calls=%s"
        % (sorted(set(kreze) - set(cpp_exports)), sorted(set(cpp_exports) - set(kreze))))

    test_case.assertEqual(
        set(cpp_exports), dts_exports,
        "module export drift: only in C++ = %s; only in reze.d.ts = %s"
        % (sorted(set(cpp_exports) - dts_exports), sorted(dts_exports - set(cpp_exports))))

    all_names = set(cpp_namespaces) | set(dts_namespaces) | set(dts_enums)
    for name in sorted(all_names):
        with test_case.subTest(export=name):
            cpp_side = cpp_namespaces.get(name)
            if cpp_side is None:
                test_case.fail("export %r declared in reze.d.ts but missing from js_bindings.cpp" % name)
            if cpp_side["enum"]:
                test_case.assertIn(name, dts_enums, "enum %r missing from reze.d.ts" % name)
                test_case.assertEqual(
                    cpp_side["enum"], dts_enums[name],
                    "enum %r member/value drift: C++=%s d.ts=%s"
                    % (name, cpp_side["enum"], dts_enums[name]))
                continue
            test_case.assertIn(name, dts_namespaces, "namespace %r missing from reze.d.ts" % name)
            drift = member_drift(cpp_side, dts_namespaces[name])
            test_case.assertEqual(drift, [], "namespace reze.%s drift: %s" % (name, drift))

    test_case.assertIn("Player", dts_ifaces)
    test_case.assertIn("Entity", dts_ifaces)
    drift = member_drift(cpp_protos["InstallPlayerPrototype"], dts_ifaces["Player"])
    test_case.assertEqual(drift, [], "Player prototype drift: %s" % drift)
    drift = member_drift(cpp_protos["InstallEntityPrototype"], dts_ifaces["Entity"])
    test_case.assertEqual(drift, [], "Entity prototype drift: %s" % drift)

    with open(dts_path, "r", encoding="utf-8") as fh:
        dts_raw = fh.read()
    for expected in (
        "getCausalGraph", "backend():", "available():", "setQuota",
        "setGoal", "setDifficulty", "setPersonality",
    ):
        test_case.assertIn(expected, dts_raw, "reze.d.ts missing bot/backend symbol %s" % expected)


def assert_cpp_native_arity_and_primitive_returns_match_dts(test_case, repo_root, cpp_path, dts_path):
    """Verify native callback arity and primitive return types match reze.d.ts."""
    _kreze, _exports, namespaces, protos = parse_cpp_module(cpp_path)
    contracts = parse_dts_contracts(dts_path)
    cpp_callback_types = parse_cpp_callback_types(repo_root)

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
            with test_case.subTest(owner=owner, method=method, contract="arity"):
                signature = contracts.get((owner, method))
                test_case.assertIsNotNone(signature, "missing TypeScript signature")
            if signature is None:
                continue
            with test_case.subTest(owner=owner, method=method, contract="arity-values"):
                test_case.assertLessEqual(
                    signature["required"], cpp_arity,
                    "C++ advertised arity is too small for required TS parameters",
                )
                test_case.assertLessEqual(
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
            with test_case.subTest(owner=owner, method=method, contract="return"):
                # next(iter(...)) instead of pop(): the inferred set is cached
                # in cpp_callback_types and must not be mutated in place.
                test_case.assertIn(
                    next(iter(inferred)),
                    dts_types,
                    "C++ callback %s has a primitive return type absent from %s"
                    % (callback, signature["return_type"]),
                )
