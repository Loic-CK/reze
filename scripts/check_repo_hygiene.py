#!/usr/bin/env python3
"""Enforce AGENTS.md §6 repository hygiene invariants.

Checks:
  1. No JS file under native/scripts/ re-declares constants or utility
     functions exported by native/scripts/core/{constants,utils}.js
     (intentional thin wrappers that import the helper from core/utils.js
     are permitted).
  2. Hand-authored implementation, test, and configs/reze/*.json files stay
     within the 1000-line ceiling (701-1000 lines warn on staged --files and
     summarize in full-repo runs).

Usage:
  python3 -B scripts/check_repo_hygiene.py [--root <dir>] [--files <relpath> ...]
"""

from __future__ import annotations

import argparse
import os
import re
import subprocess
import sys
from pathlib import Path

sys.dont_write_bytecode = True
sys.path.insert(0, str(Path(__file__).resolve().parent))

from check_js_modules import RE_IMPORT_FROM, parse_clause_names, strip_comments  # noqa: E402

IDENT = r"[A-Za-z_$][A-Za-z0-9_$]*"
RE_EXPORT_CONST = re.compile(rf"(?m)^\s*export\s+const\s+({IDENT})\s*=")
RE_EXPORT_FN = re.compile(rf"(?m)^\s*export\s+(?:async\s+)?function\s+({IDENT})\s*\(")
RE_LOCAL_CONST = re.compile(rf"(?m)^\s*(?:export\s+)?const\s+({IDENT})\s*=")
RE_LOCAL_FN = re.compile(rf"(?m)^\s*(?:export\s+)?(?:async\s+)?function\s+({IDENT})\s*\(")

CODE_EXTENSIONS = frozenset({
    ".js", ".mjs", ".ts", ".py", ".sh",
    ".cpp", ".cc", ".c", ".h", ".hpp",
    ".css", ".html", ".sma",
})
SIZE_ALLOWLIST = frozenset({
    "configs/reze/rpg.json",
    "native/scripts/types/reze.d.ts",
    "native/src/engine_api.h",
})
SOFT_LIMIT = 700
HARD_LIMIT = 1000


def discover_files(root: Path) -> list[str]:
    """Return sorted tracked files under root via git ls-files (walk fallback)."""
    try:
        out = subprocess.check_output(
            ["git", "-C", str(root), "ls-files", "-z"],
            stderr=subprocess.DEVNULL,
        )
        return sorted(p for p in out.decode("utf-8").split("\x00") if p)
    except (subprocess.CalledProcessError, FileNotFoundError):
        files = []
        for dirpath, dirnames, filenames in os.walk(root):
            dirnames[:] = [d for d in dirnames if d != ".git"]
            for name in filenames:
                rel = (Path(dirpath) / name).relative_to(root).as_posix()
                files.append(rel)
        return sorted(files)


def load_canonical_symbols(root: Path) -> tuple[set[str], set[str]]:
    """Return (exported_constants, exported_utils) from core/{constants,utils}.js."""
    constants: set[str] = set()
    utils: set[str] = set()

    const_path = root / "native/scripts/core/constants.js"
    if const_path.is_file():
        src = strip_comments(const_path.read_text(encoding="utf-8"))
        constants.update(RE_EXPORT_CONST.findall(src))

    utils_path = root / "native/scripts/core/utils.js"
    if utils_path.is_file():
        src = strip_comments(utils_path.read_text(encoding="utf-8"))
        utils.update(RE_EXPORT_FN.findall(src))

    return constants, utils


def imported_utils_names(src: str, file_dir: Path, utils_abs: Path) -> set[str]:
    """Return exported symbol names imported from core/utils.js in stripped JS."""
    imported: set[str] = set()
    for match in RE_IMPORT_FROM.finditer(src):
        clause, spec = match.group(1), match.group(3)
        if not spec.startswith("./") and not spec.startswith("../"):
            continue
        target = Path(os.path.normpath(file_dir / spec))
        if target != utils_abs:
            continue
        try:
            _, named, is_star = parse_clause_names(clause)
        except ValueError:
            continue
        if is_star:
            return {"*"}
        imported.update(named)
    return imported


def is_size_checked_file(rel: str) -> bool:
    """Return True if rel is a hand-authored implementation, test, or config file."""
    if rel in SIZE_ALLOWLIST:
        return False
    ext = Path(rel).suffix.lower()
    if ext in CODE_EXTENSIONS:
        return True
    return rel.startswith("configs/reze/") and ext == ".json"


def check_js_duplicates(
    root: Path,
    rel: str,
    canonical_consts: set[str],
    canonical_utils: set[str],
) -> list[str]:
    """Check one native/scripts/*.js file for duplicated canonical symbols."""
    if not rel.startswith("native/scripts/") or not rel.endswith(".js"):
        return []
    if rel in ("native/scripts/core/constants.js", "native/scripts/core/utils.js"):
        return []
    if rel.startswith("native/scripts/types/"):
        return []

    path = root / rel
    raw = path.read_text(encoding="utf-8")
    src = strip_comments(raw)
    errors: list[str] = []

    if canonical_consts:
        for match in RE_LOCAL_CONST.finditer(src):
            name = match.group(1)
            if name in canonical_consts:
                lineno = src.count("\n", 0, match.start()) + 1
                errors.append(
                    f"[FAIL] Duplicate canonical constant '{name}' in {rel}:{lineno} "
                    "(import from native/scripts/core/constants.js)"
                )

    if canonical_utils:
        utils_abs = Path(os.path.normpath(root / "native/scripts/core/utils.js"))
        imported = imported_utils_names(src, path.parent, utils_abs)
        if "*" not in imported:
            for match in RE_LOCAL_FN.finditer(src):
                name = match.group(1)
                if name in canonical_utils and name not in imported:
                    lineno = src.count("\n", 0, match.start()) + 1
                    errors.append(
                        f"[FAIL] Duplicate canonical helper '{name}' in {rel}:{lineno} "
                        "(import from native/scripts/core/utils.js)"
                    )

    return errors


def check_repo_hygiene(root: Path, files: list[str] | None = None) -> tuple[list[str], list[str], int]:
    """Run hygiene checks and return (errors, warnings, checked_count)."""
    staged_mode = files is not None
    candidates = sorted(set(files)) if files is not None else discover_files(root)

    canonical_consts, canonical_utils = load_canonical_symbols(root)
    errors: list[str] = []
    warnings: list[str] = []
    watch_count = 0
    checked_count = 0

    for rel in candidates:
        path = root / rel
        if not path.is_file() or path.is_symlink():
            continue
        checked_count += 1

        errors.extend(check_js_duplicates(root, rel, canonical_consts, canonical_utils))

        if is_size_checked_file(rel):
            try:
                line_count = len(path.read_text(encoding="utf-8").splitlines())
            except UnicodeDecodeError:
                continue
            if line_count > HARD_LIMIT:
                errors.append(
                    f"[FAIL] File exceeds {HARD_LIMIT}-line ceiling ({line_count} lines): {rel} "
                    "(split by cohesive responsibility per AGENTS.md §6)"
                )
            elif line_count > SOFT_LIMIT:
                watch_count += 1
                if staged_mode:
                    warnings.append(
                        f"[WARN] Staged file exceeds {SOFT_LIMIT}-line target ({line_count} lines): {rel} "
                        "(split when safely possible or document why not per AGENTS.md §6)"
                    )

    if not staged_mode and watch_count > 0 and not errors:
        warnings.append(
            f"[INFO] {watch_count} hand-authored file(s) in {SOFT_LIMIT + 1}-{HARD_LIMIT} "
            f"line watch zone (0 above {HARD_LIMIT}-line ceiling)"
        )

    return errors, warnings, checked_count


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Validate AGENTS.md §6 repo hygiene rules.")
    parser.add_argument(
        "--root",
        default=str(Path(__file__).resolve().parent.parent),
        help="Repository root directory",
    )
    parser.add_argument(
        "--files",
        nargs="*",
        default=None,
        help="Relative paths to audit (staged mode)",
    )
    args = parser.parse_args(argv)

    root = Path(args.root).resolve()
    errors, warnings, checked_count = check_repo_hygiene(root, args.files)

    for warn in warnings:
        print(warn)
    for err in errors:
        print(err, file=sys.stderr)

    if errors:
        print(
            f"[check_repo_hygiene] FAILED: {len(errors)} error(s) across {checked_count} file(s)",
            file=sys.stderr,
        )
        return 1

    print(f"[check_repo_hygiene] OK: {checked_count} file(s) checked")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
