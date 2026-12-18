#!/usr/bin/env python3
"""Cross-file JS ES-module import/export graph validator for ReZE JS sources.

Complements single-file `node --check`: for every ES module (.js/.mjs) under
the scanned roots, parse static/dynamic import and export-from statements with
regexes, resolve relative specifiers to real files, and verify that
  (a) the target file exists, and
  (b) every named/default import matches an actual export of the target module.

Bare specifiers (e.g. the native-injected "reze" module) and `node:` built-ins
are skipped. `reze/sdk` resolves to `<sdk_root>/sdk/index.js`.
`export * from "./x.js"` re-exports are followed transitively (cycle-safe).

Usage:
  python3 scripts/check_js_modules.py [root_dir]
  python3 scripts/check_js_modules.py --root <repo_root>

`--root <repo_root>` scans `native/scripts/`, `scripts/modder/`, and
`tests/**/*.mjs` (excluding `tests/.tmp/` and `tests/artifacts/`) in a single
shared graph so cross-directory imports are validated.
Exit code 0 = graph consistent, 1 = errors found.
"""
import argparse
import os
import re
import sys

IDENT = r"[A-Za-z_$][A-Za-z0-9_$]*"

RE_IMPORT_FROM = re.compile(
    r"\bimport\s+(\{[^}]*\}|\*\s+as\s+%s|%s(?:\s*,\s*(?:\{[^}]*\}|\*\s+as\s+%s))?)"
    r"\s+from\s*(['\"])([^'\"]+)\2" % (IDENT, IDENT, IDENT),
    re.S,
)
RE_IMPORT_SIDE = re.compile(r"\bimport\s*(['\"])([^'\"]+)\1")
RE_EXPORT_FROM = re.compile(
    r"\bexport\s+(\*(?:\s+as\s+%s)?|\{[^}]*\})\s+from\s*(['\"])([^'\"]+)\2" % IDENT,
    re.S,
)
RE_EXPORT_DEFAULT = re.compile(r"\bexport\s+default\b")
RE_EXPORT_DECL = re.compile(
    r"\bexport\s+(?:async\s+)?(?:function\s*\*?|class)\s+(%s)" % IDENT)
RE_EXPORT_VAR = re.compile(
    r"\bexport\s+(?:const|let|var)\s+(\S[^;]*);", re.S)
RE_EXPORT_VAR_NOSEMI = re.compile(r"\bexport\s+(?:const|let|var)\s+(%s)" % IDENT)
RE_EXPORT_LIST = re.compile(r"\bexport\s*\{([^}]*)\}", re.S)
RE_DYNAMIC_IMPORT = re.compile(r"\bimport\s*\(\s*(['\"])([^'\"]+)\1\s*\)")


def strip_comments(src):
    """Blank out // and /* */ comments while preserving newlines and strings."""
    out = []
    i, n = 0, len(src)
    NORMAL, LINE, BLOCK, SQ, DQ, TPL = range(6)
    state = NORMAL
    while i < n:
        c = src[i]
        nxt = src[i + 1] if i + 1 < n else ""
        if state == NORMAL:
            if c == "/" and nxt == "/":
                state = LINE
                out.append("  ")
                i += 2
                continue
            if c == "/" and nxt == "*":
                state = BLOCK
                out.append("  ")
                i += 2
                continue
            if c == "'":
                state = SQ
            elif c == '"':
                state = DQ
            elif c == "`":
                state = TPL
            out.append(c)
            i += 1
        elif state == LINE:
            if c == "\n":
                state = NORMAL
                out.append("\n")
            else:
                out.append(" ")
            i += 1
        elif state == BLOCK:
            if c == "*" and nxt == "/":
                state = NORMAL
                out.append("  ")
                i += 2
            else:
                out.append("\n" if c == "\n" else " ")
                i += 1
        else:  # SQ / DQ / TPL string literal
            quote = {SQ: "'", DQ: '"', TPL: "`"}[state]
            if c == "\\" and i + 1 < n:
                out.append("  " if src[i + 1] != "\n" else " \n")
                i += 2
                continue
            if c == quote:
                state = NORMAL
            out.append("\n" if c == "\n" else c)
            i += 1
    return "".join(out)


def line_of(src, pos):
    """Return the one-based line number containing the source offset ``pos``."""
    return src.count("\n", 0, pos) + 1


def parse_clause_names(clause):
    """Parse an import/export clause -> (default_name, [imported_names], is_star)."""
    clause = clause.strip()
    if clause.startswith("*"):
        return None, [], True
    default_name = None
    named = []
    if clause.startswith("{"):
        named_part = clause
    else:
        head, _, rest = clause.partition(",")
        default_name = head.strip() or None
        named_part = rest.strip()
    if named_part.startswith("{"):
        inner = named_part.strip().strip("{}").strip()
        if inner:
            for item in inner.split(","):
                item = item.strip()
                if not item:
                    continue
                # "x as y": for imports the LOCAL name is y but the IMPORTED
                # (exported-at-target) name is x; for export-lists it is the
                # reverse. Callers pass already-normalized "imported" names.
                m = re.match(r"^(%s)(?:\s+as\s+(%s))?$" % (IDENT, IDENT), item)
                if not m:
                    raise ValueError("bad specifier item: %r" % item)
                named.append(m.group(1))
    return default_name, named, False


def parse_export_list_names(inner):
    """`export { a, b as c }` -> exported names are a and c."""
    names = []
    for item in inner.split(","):
        item = item.strip()
        if not item:
            continue
        m = re.match(r"^(%s)(?:\s+as\s+(%s))?$" % (IDENT, IDENT), item)
        if not m:
            raise ValueError("bad export item: %r" % item)
        names.append(m.group(2) or m.group(1))
    return names


class Module:
    def __init__(self, path):
        self.path = path
        with open(path, "r", encoding="utf-8") as fh:
            self.src = strip_comments(fh.read())
        self.imports = []       # (lineno, specifier, default_name, [named], is_star)
        self.reexports = []     # (lineno, specifier, [exported names], is_star)
        self.star_from = []     # specifiers re-exported via `export * from`
        self.exports = set()
        self.has_default = False
        self._parse()

    def _parse(self):
        src = self.src
        for m in RE_IMPORT_FROM.finditer(src):
            clause, spec = m.group(1), m.group(3)
            try:
                default_name, named, is_star = parse_clause_names(clause)
            except ValueError as exc:
                self.imports.append((line_of(src, m.start()), spec, None, [str(exc)], False))
                continue
            self.imports.append((line_of(src, m.start()), spec, default_name, named, is_star))
        for m in RE_IMPORT_SIDE.finditer(src):
            self.imports.append((line_of(src, m.start()), m.group(2), None, [], False))
        for m in RE_DYNAMIC_IMPORT.finditer(src):
            self.imports.append((line_of(src, m.start()), m.group(2), None, [], False))
        for m in RE_EXPORT_FROM.finditer(src):
            clause, spec = m.group(1).strip(), m.group(3)
            if clause.startswith("*"):
                self.star_from.append(spec)
                self.reexports.append((line_of(src, m.start()), spec, [], True))
            else:
                try:
                    _, named, _ = parse_clause_names(clause)
                except ValueError:
                    named = []
                # exported name at THIS module is the alias (y in `x as y`)
                exported = []
                inner = clause.strip().strip("{}").strip()
                if inner:
                    for item in inner.split(","):
                        item = item.strip()
                        if not item:
                            continue
                        mm = re.match(r"^(%s)(?:\s+as\s+(%s))?$" % (IDENT, IDENT), item)
                        if mm:
                            exported.append(mm.group(2) or mm.group(1))
                self.exports.update(exported)
                self.reexports.append((line_of(src, m.start()), spec, named, False))
        if RE_EXPORT_DEFAULT.search(src):
            self.has_default = True
        for m in RE_EXPORT_DECL.finditer(src):
            self.exports.add(m.group(1))
        for m in RE_EXPORT_VAR.finditer(src):
            decls = m.group(1)
            for part in split_top_level_commas(decls):
                mm = re.match(r"\s*(%s)" % IDENT, part)
                if mm:
                    self.exports.add(mm.group(1))
        for m in RE_EXPORT_VAR_NOSEMI.finditer(src):
            self.exports.add(m.group(1))
        for m in RE_EXPORT_LIST.finditer(src):
            # skip export-lists that are actually `export {...} from` (handled above)
            tail = src[m.end():m.end() + 20].lstrip()
            if tail.startswith("from"):
                continue
            try:
                self.exports.update(parse_export_list_names(m.group(1)))
            except ValueError:
                pass


def split_top_level_commas(text):
    """Split comma-separated declarations without splitting nested delimiters."""
    parts, depth, cur = [], 0, []
    for ch in text:
        if ch in "([{":
            depth += 1
        elif ch in ")]}":
            depth -= 1
        if ch == "," and depth == 0:
            parts.append("".join(cur))
            cur = []
        else:
            cur.append(ch)
    if cur:
        parts.append("".join(cur))
    return parts


def resolve_specifier(spec, from_dir, sdk_root=None):
    """Resolve a relative specifier or `reze/sdk` to a file path, or None for bare/node: specifiers."""
    if spec.startswith("node:"):
        return None
    if spec == "reze/sdk" and sdk_root:
        return os.path.normpath(os.path.join(sdk_root, "sdk", "index.js"))
    if not spec.startswith("./") and not spec.startswith("../"):
        return None
    base = os.path.normpath(os.path.join(from_dir, spec))
    if base.endswith((".js", ".mjs")):
        candidates = [base]
    else:
        candidates = [base + ".js", base + ".mjs", base]
    candidates.extend([os.path.join(base, "index.js"), os.path.join(base, "index.mjs")])
    for cand in candidates:
        if os.path.isfile(cand):
            return os.path.normpath(cand)
    return base if base.endswith((".js", ".mjs")) else base + ".js"  # for the error message


def _iter_js_files(root, extensions=(".js", ".mjs"), skip_dirs=()):
    """Yield sorted file paths under ``root`` matching ``extensions``."""
    root = os.path.abspath(root)
    if not os.path.isdir(root):
        return
    skip_norm = {os.path.normpath(os.path.join(root, d)) for d in skip_dirs}
    for dirpath, dirnames, filenames in os.walk(root, followlinks=True):
        dirnames[:] = sorted(
            d for d in dirnames
            if os.path.normpath(os.path.join(dirpath, d)) not in skip_norm
        )
        for fn in sorted(filenames):
            if fn.endswith(extensions):
                yield os.path.normpath(os.path.join(dirpath, fn))


class Graph:
    def __init__(self, root, extra_scans=None, sdk_root=None):
        """Build a module graph from ``root`` or explicit ``(dir, exts, skip_dirs)`` scans."""
        self.root = os.path.abspath(root)
        self.sdk_root = os.path.abspath(sdk_root) if sdk_root else self.root
        self.modules = {}
        scans = extra_scans if extra_scans is not None else [(self.root, (".js", ".mjs"), ())]
        for scan_dir, exts, skip_dirs in scans:
            for path in _iter_js_files(scan_dir, extensions=exts, skip_dirs=skip_dirs):
                self.modules[path] = Module(path)
        self._export_cache = {}
        self._visiting = set()

    def exports_of(self, path):
        """All export names of a module, following `export * from` (cycle-safe)."""
        path = os.path.normpath(path)
        if path in self._export_cache:
            return self._export_cache[path]
        if path in self._visiting:
            return set()
        mod = self.modules.get(path)
        if mod is None:
            return None
        self._visiting.add(path)
        names = set(mod.exports)
        for spec in mod.star_from:
            target = resolve_specifier(spec, os.path.dirname(path), self.sdk_root)
            if target and target in self.modules:
                sub = self.exports_of(target)
                if sub:
                    names |= sub
        self._visiting.discard(path)
        self._export_cache[path] = names
        return names

    def has_default_of(self, path):
        path = os.path.normpath(path)
        mod = self.modules.get(path)
        if mod is None:
            return None
        if mod.has_default:
            return True
        return False

    def check(self):
        errors = []
        total_imports = 0
        for path in sorted(self.modules):
            mod = self.modules[path]
            rel = os.path.relpath(path, self.root)
            from_dir = os.path.dirname(path)
            for lineno, spec, default_name, named, is_star in mod.imports:
                total_imports += 1
                target = resolve_specifier(spec, from_dir, self.sdk_root)
                if target is None:
                    continue  # bare specifier (e.g. native "reze" or node:* module)
                if target not in self.modules:
                    errors.append("%s:%d: import specifier %r does not resolve to a tracked ES module (expected %s)"
                                  % (rel, lineno, spec, target))
                    continue
                if is_star:
                    continue  # namespace import: only existence matters
                exports = self.exports_of(target)
                if default_name and not self.has_default_of(target):
                    errors.append("%s:%d: default import from %r but %s has no `export default`"
                                  % (rel, lineno, spec, os.path.relpath(target, self.root)))
                for name in named:
                    if exports is not None and name not in exports:
                        errors.append("%s:%d: named import {%s} from %r but %s does not export it (exports: %s)"
                                      % (rel, lineno, name, spec, os.path.relpath(target, self.root),
                                         ", ".join(sorted(exports))[:200] or "<none>"))
            for lineno, spec, named, is_star in mod.reexports:
                target = resolve_specifier(spec, from_dir, self.sdk_root)
                if target is None:
                    continue
                if target not in self.modules:
                    errors.append("%s:%d: re-export specifier %r does not resolve to a file" % (rel, lineno, spec))
                    continue
                if not is_star:
                    exports = self.exports_of(target)
                    for name in named:
                        if exports is not None and name not in exports:
                            errors.append("%s:%d: re-export {%s} from %r but target does not export it"
                                          % (rel, lineno, name, spec))
        return errors, total_imports


def _build_repo_graph(repo_root):
    """Build a combined module graph for native/scripts/, scripts/modder/, and tests/**/*.mjs."""
    repo_root = os.path.abspath(repo_root)
    native_scripts = os.path.join(repo_root, "native", "scripts")
    scans = [
        (native_scripts, (".js", ".mjs"), ()),
        (os.path.join(repo_root, "scripts", "modder"), (".js", ".mjs"), ()),
        (os.path.join(repo_root, "tests"), (".mjs",), (".tmp", "artifacts")),
    ]
    return Graph(repo_root, extra_scans=scans, sdk_root=native_scripts)


def main(argv):
    """Validate ES-module import/export graphs and return a CLI status code."""
    parser = argparse.ArgumentParser(
        description="Validate cross-file ES-module import/export graphs for ReZE JS sources."
    )
    parser.add_argument(
        "--root",
        metavar="REPO_ROOT",
        help="Scan <REPO_ROOT>/{native/scripts, scripts/modder, tests/**/*.mjs} as one graph.",
    )
    parser.add_argument(
        "root_dir",
        nargs="?",
        help="Single module root directory (default: <repo>/native/scripts).",
    )
    args = parser.parse_args(argv[1:])

    if args.root and args.root_dir:
        parser.error("use either --root or a positional root_dir, not both")

    if args.root:
        repo_root = args.root
        if not os.path.isdir(repo_root):
            print("[check_js_modules] ERROR: repo root not found: %s" % repo_root, file=sys.stderr)
            return 1
        graph = _build_repo_graph(repo_root)
    else:
        root = args.root_dir if args.root_dir else os.path.join(
            os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "native", "scripts")
        if not os.path.isdir(root):
            print("[check_js_modules] ERROR: root dir not found: %s" % root, file=sys.stderr)
            return 1
        graph = Graph(root)

    errors, total_imports = graph.check()
    for err in errors:
        print("[FAIL] %s" % err, file=sys.stderr)
    if errors:
        print("[check_js_modules] FAILED: %d error(s) across %d file(s), %d import/re-export statement(s) checked"
              % (len(errors), len(graph.modules), total_imports), file=sys.stderr)
        return 1
    print("[check_js_modules] OK: %d file(s), %d import/re-export statement(s) checked; all relative specifiers resolve and named imports match exports"
          % (len(graph.modules), total_imports))
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
