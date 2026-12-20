#!/usr/bin/env python3
"""Deterministic ReZE architecture fitness functions (0-token guardrails).

Checks:
  1. cpp-no-nondeterministic-macros: ban __DATE__ / __TIME__ in native C++.
  2. cpp-hot-path-blocking: restrict ::fsync(/fsync( and HashPasswordPbkdf2Hex(
     to explicit background-worker / implementation allowlist files.
  3. py-fastdl-safe-io: ban builtin open() and .read_text()/.read_bytes() in
     scripts/fastdl/*.py (must use fastdl_security.py nofollow helpers).
  4. js-lifecycle-symmetry: every stackLifecycle module in main.js must pair
     snapshot with restore (except allowlisted legacy entry) and modules missing
     cleanup are ratcheted at <= MAX_LIFECYCLE_MISSING_CLEANUP.
  5. js-no-new-raw-client-command: ban new reze.on("client_command", ...) in
     native/scripts/addons/**/*.js outside shrinking legacy allowlist.
  6. ci-release-artifact-liveness: every build/release/<artifact> written in
     cloudbuild.release.yaml must be referenced by an upload/publish step in
     cloudbuild.release.yaml or scripts/ci/release-gitlab.sh.

Uses Python stdlib only. Supports --root and --files for staged/edit-time runs.
"""

from __future__ import annotations

import argparse
import ast
import re
import sys
from pathlib import Path

sys.dont_write_bytecode = True
sys.path.insert(0, str(Path(__file__).resolve().parent))

from check_js_modules import strip_comments  # noqa: E402
from check_repo_hygiene import discover_files  # noqa: E402

CPP_BLOCKING_ALLOWLIST = frozenset({
    "native/src/js/storage.cpp",
    "native/src/js/pbkdf2_worker.cpp",
    "native/src/js_bindings/server.cpp",
    "native/src/js_bindings/internal.h",
})

LIFECYCLE_ASYMMETRY_ALLOWLIST = frozenset({"economy"})
MAX_LIFECYCLE_MISSING_CLEANUP = 18

RAW_CLIENT_COMMAND_ALLOWLIST = frozenset({
    "native/scripts/addons/bosses/runtime.js",
    "native/scripts/addons/custom_weapons/runtime.js",
    "native/scripts/addons/escalation/runtime.js",
    "native/scripts/addons/items.js",
    "native/scripts/addons/leader.js",
    "native/scripts/addons/mapvote.js",
    "native/scripts/addons/materia/commands_events.js",
    "native/scripts/addons/radar_pings/runtime.js",
    "native/scripts/addons/rpg/menu.js",
    "native/scripts/addons/weapons.js",
})

RE_CPP_MACRO = re.compile(r"\b(__DATE__|__TIME__)\b")
RE_CPP_BLOCKING = re.compile(r"(?:::)?\bfsync\s*\(|\bHashPasswordPbkdf2Hex\s*\(")
RE_RAW_CLIENT_CMD = re.compile(r"""\breze\.on\s*\(\s*["']client_command["']""")
RE_RELEASE_ARTIFACT = re.compile(r"""build/release/([A-Za-z0-9._\-${}/]+)""")


def _line_of(text: str, pos: int) -> int:
    return text.count("\n", 0, pos) + 1


def _strip_cpp_comments(src: str) -> str:
    """Reuse JS C-style comment stripper (handles //, /* */, and string literals)."""
    return strip_comments(src)


def _check_cpp_file(root: Path, rel: str) -> list[str]:
    if not rel.startswith(("native/src/", "native/ez_compat/")):
        return []
    if Path(rel).suffix.lower() not in {".cpp", ".cc", ".c", ".h", ".hpp"}:
        return []
    raw = (root / rel).read_text(encoding="utf-8")
    cleaned = _strip_cpp_comments(raw)
    errors: list[str] = []

    for m in RE_CPP_MACRO.finditer(cleaned):
        ln = _line_of(cleaned, m.start())
        errors.append(
            f"[FAIL] [cpp-no-nondeterministic-macros] {rel}:{ln}: forbidden {m.group(1)} macro "
            "(Fix: use a deterministic constant string for reproducible builds)"
        )

    if rel not in CPP_BLOCKING_ALLOWLIST:
        for m in RE_CPP_BLOCKING.finditer(cleaned):
            ln = _line_of(cleaned, m.start())
            tok = m.group(0).strip()
            errors.append(
                f"[FAIL] [cpp-hot-path-blocking] {rel}:{ln}: disallowed '{tok}' outside worker allowlist "
                "(Fix: offload disk I/O to storage.cpp worker or password hashing to hashPasswordPbkdf2Async)"
            )
    return errors


def _check_fastdl_py_file(root: Path, rel: str) -> list[str]:
    if not rel.startswith("scripts/fastdl/") or not rel.endswith(".py"):
        return []
    raw = (root / rel).read_text(encoding="utf-8")
    try:
        tree = ast.parse(raw, filename=rel)
    except SyntaxError:
        return []
    errors: list[str] = []
    for node in ast.walk(tree):
        if not isinstance(node, ast.Call):
            continue
        func = node.func
        if isinstance(func, ast.Name) and func.id == "open":
            errors.append(
                f"[FAIL] [py-fastdl-safe-io] {rel}:{node.lineno}: raw builtin open() forbidden in scripts/fastdl/ "
                "(Fix: use open_regular_file_nofollow / read_text_file_nofollow / read_json_file_nofollow from fastdl_security.py)"
            )
        elif isinstance(func, ast.Attribute) and func.attr in {"read_text", "read_bytes"}:
            errors.append(
                f"[FAIL] [py-fastdl-safe-io] {rel}:{node.lineno}: .{func.attr}() forbidden in scripts/fastdl/ "
                "(Fix: use read_text_file_nofollow / read_json_file_nofollow from fastdl_security.py)"
            )
    return errors


def _parse_lifecycle_modules(main_js_src: str) -> list[tuple[str, int, set[str]]]:
    """Extract (id, lineno, keys) from `const lifecycleModules = [ ... ];` in main.js."""
    cleaned = strip_comments(main_js_src)
    start_m = re.search(r"const\s+lifecycleModules\s*=\s*\[", cleaned)
    if not start_m:
        return []
    arr_start = start_m.end() - 1
    depth = 0
    arr_end = -1
    for idx in range(arr_start, len(cleaned)):
        ch = cleaned[idx]
        if ch == "[":
            depth += 1
        elif ch == "]":
            depth -= 1
            if depth == 0:
                arr_end = idx
                break
    if arr_end == -1:
        return []

    modules: list[tuple[str, int, set[str]]] = []
    i = arr_start + 1
    while i < arr_end:
        if cleaned[i] != "{":
            i += 1
            continue
        obj_start = i
        bdepth = 0
        obj_end = -1
        for j in range(i, arr_end):
            if cleaned[j] == "{":
                bdepth += 1
            elif cleaned[j] == "}":
                bdepth -= 1
                if bdepth == 0:
                    obj_end = j
                    break
        if obj_end == -1:
            break
        block = cleaned[obj_start : obj_end + 1]
        id_m = re.search(r"""\bid\s*:\s*["']([^"']+)["']""", block)
        if id_m:
            keys: set[str] = set()
            for key in ("snapshot", "restore", "cleanup"):
                if re.search(rf"""\b{key}\s*:""", block):
                    keys.add(key)
            modules.append((id_m.group(1), _line_of(cleaned, obj_start), keys))
        i = obj_end + 1
    return modules


def _check_js_lifecycle(root: Path, full_mode: bool) -> tuple[list[str], list[str]]:
    rel = "native/scripts/main.js"
    path = root / rel
    if not path.is_file():
        return [], []
    modules = _parse_lifecycle_modules(path.read_text(encoding="utf-8"))
    if not modules:
        return [], []

    errors: list[str] = []
    warnings: list[str] = []
    missing_cleanup: list[str] = []
    asymmetric_seen: set[str] = set()

    for mod_id, lineno, keys in modules:
        has_snap = "snapshot" in keys
        has_rest = "restore" in keys
        if has_snap != has_rest:
            asymmetric_seen.add(mod_id)
            if mod_id not in LIFECYCLE_ASYMMETRY_ALLOWLIST:
                missing = "restore" if has_snap else "snapshot"
                errors.append(
                    f"[FAIL] [js-lifecycle-symmetry] {rel}:{lineno}: module '{mod_id}' has "
                    f"{'snapshot' if has_snap else 'restore'} without {missing} "
                    f"(Fix: add paired {missing} hook mirroring addons/retention.js)"
                )
        if "cleanup" not in keys:
            missing_cleanup.append(mod_id)

    if len(missing_cleanup) > MAX_LIFECYCLE_MISSING_CLEANUP:
        errors.append(
            f"[FAIL] [js-lifecycle-symmetry] {rel}: {len(missing_cleanup)} module(s) lack cleanup "
            f"(ratchet ceiling is {MAX_LIFECYCLE_MISSING_CLEANUP}: {', '.join(missing_cleanup)}) "
            "(Fix: export cleanup() unsubscribing listeners/timers matching addons/retention.js)"
        )
    elif full_mode and len(modules) >= 20 and len(missing_cleanup) < MAX_LIFECYCLE_MISSING_CLEANUP:
        errors.append(
            f"[FAIL] [js-lifecycle-symmetry] {rel}: only {len(missing_cleanup)} module(s) lack cleanup "
            f"(below ceiling {MAX_LIFECYCLE_MISSING_CLEANUP}) "
            f"(Fix: lower MAX_LIFECYCLE_MISSING_CLEANUP to {len(missing_cleanup)} in scripts/check_arch_invariants.py so the ratchet tightens automatically)"
        )

    if full_mode:
        seen_ids = {mod_id for mod_id, _, _ in modules}
        for legacy in sorted(LIFECYCLE_ASYMMETRY_ALLOWLIST):
            if legacy in seen_ids and legacy not in asymmetric_seen:
                errors.append(
                    f"[FAIL] [js-lifecycle-symmetry] {rel}: allowlist entry '{legacy}' is now symmetric "
                    f"(Fix: remove '{legacy}' from LIFECYCLE_ASYMMETRY_ALLOWLIST in scripts/check_arch_invariants.py so the ratchet tightens automatically)"
                )
    return errors, warnings


def _check_addon_client_command(root: Path, rel: str) -> tuple[list[str], bool]:
    if not rel.startswith("native/scripts/addons/") or not rel.endswith(".js"):
        return [], False
    cleaned = strip_comments((root / rel).read_text(encoding="utf-8"))
    match = RE_RAW_CLIENT_CMD.search(cleaned)
    if not match:
        return [], False
    if rel in RAW_CLIENT_COMMAND_ALLOWLIST:
        return [], True
    ln = _line_of(cleaned, match.start())
    return [
        f"[FAIL] [js-no-new-raw-client-command] {rel}:{ln}: raw reze.on(\"client_command\") forbidden in new addon code "
        "(Fix: register player/admin commands via commands.registerCommand({...}))"
    ], True


def _normalize_artifact_name(raw: str) -> str:
    """Normalize $${TAG_NAME} / ${TAG_NAME} / ${tag} templates for cross-file matching."""
    out = raw.strip().rstrip("/")
    out = out.replace("$${TAG_NAME}", "${TAG}").replace("${TAG_NAME}", "${TAG}")
    out = re.sub(r"\$\{[^}]+\}", "${TAG}", out)
    return out


def _check_ci_release_artifacts(root: Path) -> list[str]:
    cb_path = root / "cloudbuild.release.yaml"
    rel_script = root / "scripts/ci/release-gitlab.sh"
    if not cb_path.is_file() or not rel_script.is_file():
        return []
    cb_text = cb_path.read_text(encoding="utf-8")
    script_text = rel_script.read_text(encoding="utf-8")
    script_norm = _normalize_artifact_name(script_text)

    errors: list[str] = []
    seen: set[str] = set()
    for lineno, line in enumerate(cb_text.splitlines(), start=1):
        # Detect generated artifacts redirected or written directly into build/release/
        if line.lstrip().startswith("#"):
            continue
        if ">" not in line and "cp " not in line:
            continue
        for m in RE_RELEASE_ARTIFACT.finditer(line):
            art = m.group(1)
            if not art or art.startswith("docker") or art.endswith(".md"):
                continue
            norm = _normalize_artifact_name(art)
            if norm in seen:
                continue
            seen.add(norm)
            # An uploaded artifact must appear in release-gitlab.sh (upload-file or asset link)
            stem = art.split("$", 1)[0].split("{", 1)[0]
            script_has = (
                (norm in script_norm)
                or (len(stem) >= 6 and stem in script_text)
                or (art in script_text)
            )
            if not script_has and "upload-file" not in line:
                errors.append(
                    f"[FAIL] [ci-release-artifact-liveness] cloudbuild.release.yaml:{lineno}: "
                    f"generated artifact 'build/release/{art}' is never referenced in scripts/ci/release-gitlab.sh "
                    "(Fix: upload it in an upload-* step and link it in create-release, or remove the dead generation step)"
                )
    return errors


def check_arch_invariants(
    root: Path,
    files: list[str] | None = None,
) -> tuple[list[str], list[str], int]:
    """Run all architecture fitness functions and return (errors, warnings, checked)."""
    full_mode = files is None
    candidates = sorted(set(files)) if files is not None else discover_files(root)
    errors: list[str] = []
    warnings: list[str] = []
    checked = 0
    seen_raw_cmd_allowlist: set[str] = set()

    for rel in candidates:
        path = root / rel
        if not path.is_file() or path.is_symlink():
            continue
        checked += 1
        errors.extend(_check_cpp_file(root, rel))
        errors.extend(_check_fastdl_py_file(root, rel))
        cmd_errs, has_raw_cmd = _check_addon_client_command(root, rel)
        errors.extend(cmd_errs)
        if has_raw_cmd and rel in RAW_CLIENT_COMMAND_ALLOWLIST:
            seen_raw_cmd_allowlist.add(rel)

    if full_mode or "native/scripts/main.js" in candidates:
        lc_errs, lc_warns = _check_js_lifecycle(root, full_mode=full_mode)
        errors.extend(lc_errs)
        warnings.extend(lc_warns)

    if full_mode or any(
        f in ("cloudbuild.release.yaml", "scripts/ci/release-gitlab.sh") for f in candidates
    ):
        errors.extend(_check_ci_release_artifacts(root))

    if full_mode:
        for stale in sorted(RAW_CLIENT_COMMAND_ALLOWLIST - seen_raw_cmd_allowlist):
            if (root / stale).is_file():
                errors.append(
                    f"[FAIL] [js-no-new-raw-client-command] {stale}: allowlisted file no longer uses raw reze.on(\"client_command\") "
                    f"(Fix: remove '{stale}' from RAW_CLIENT_COMMAND_ALLOWLIST in scripts/check_arch_invariants.py so the ratchet tightens automatically)"
                )

    return errors, warnings, checked


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Validate ReZE architecture fitness functions.")
    parser.add_argument(
        "--root",
        default=str(Path(__file__).resolve().parent.parent),
        help="Repository root directory",
    )
    parser.add_argument(
        "--files",
        nargs="*",
        default=None,
        help="Optional repo-relative paths to scope checks to",
    )
    args = parser.parse_args(argv)
    root = Path(args.root).resolve()
    errors, warnings, checked = check_arch_invariants(root, args.files)

    for w in warnings:
        print(w)
    for e in errors:
        print(e, file=sys.stderr)

    if errors:
        print(
            f"[check_arch_invariants] FAILED: {len(errors)} violation(s) across {checked} file(s)",
            file=sys.stderr,
        )
        return 1
    print(f"[check_arch_invariants] OK: {checked} file(s) checked")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
