#!/usr/bin/env python3
"""Validate AGENTS.md and .agents/skills/*/SKILL.md hygiene.

Checks:
  1. Markdown relative links in AGENTS.md and .agents/skills/*/SKILL.md resolve
     to existing files (fenced code blocks and inline code spans are ignored).
  2. Every .agents/skills/*/SKILL.md begins with valid YAML frontmatter
     containing non-empty `name` and `description` string fields.

Uses Python stdlib only. When PyYAML is installed, frontmatter YAML is also
parsed strictly with yaml.safe_load.

Usage:
  python3 -B scripts/check_agent_docs.py [--root <dir>] [--files <relpath> ...]
"""

from __future__ import annotations

import argparse
import re
import sys
from pathlib import Path
from urllib.parse import unquote

try:
    import yaml  # type: ignore
except ImportError:  # pragma: no cover - optional dependency in ci-lint
    yaml = None

sys.dont_write_bytecode = True

RE_FENCE = re.compile(r"^[ \t]{0,3}(`{3,}|~{3,})")
RE_MD_LINK = re.compile(r"!?\[[^\]]*\]\(([^)\n]+)\)")
RE_EXTERNAL_SCHEME = re.compile(r"^[A-Za-z][A-Za-z0-9+.-]*:")
RE_FM_KEY = re.compile(r"^([A-Za-z_][A-Za-z0-9_-]*):(.*)$")
BLOCK_SCALARS = frozenset({">", ">-", ">+", "|", "|-", "|+"})
MAX_AGENTS_MD_BYTES = 3500


def _strip_inline_code(line: str) -> str:
    """Remove inline backtick code spans in linear time."""
    if "`" not in line:
        return line
    out: list[str] = []
    i = 0
    n = len(line)
    while i < n:
        if line[i] != "`":
            out.append(line[i])
            i += 1
            continue
        run_end = i
        while run_end < n and line[run_end] == "`":
            run_end += 1
        tick_len = run_end - i
        # Find a matching closing run of the exact same backtick length.
        close_idx = -1
        j = run_end
        while j < n:
            pos = line.find("`", j)
            if pos == -1:
                break
            end = pos
            while end < n and line[end] == "`":
                end += 1
            if end - pos == tick_len:
                close_idx = end
                break
            j = end
        if close_idx != -1:
            i = close_idx
        else:
            out.append(line[i:run_end])
            i = run_end
    return "".join(out)


def strip_code_preserving_lines(text: str) -> str:
    """Replace fenced code blocks and inline code spans while preserving newlines."""
    out_lines = []
    fence_char = ""
    fence_len = 0
    for line in text.splitlines():
        m = RE_FENCE.match(line)
        if not fence_char:
            if m:
                fence_char = m.group(1)[0]
                fence_len = len(m.group(1))
                out_lines.append("")
            else:
                out_lines.append(_strip_inline_code(line))
        else:
            stripped = line.lstrip()
            if (
                stripped.startswith(fence_char * fence_len)
                and stripped[fence_len:].strip() == ""
            ):
                fence_char = ""
                fence_len = 0
            out_lines.append("")
    return "\n".join(out_lines)


def _extract_frontmatter(text: str) -> tuple[str | None, str | None]:
    """Return (frontmatter_body, error_message)."""
    lines = text.splitlines()
    if not lines or lines[0].strip() != "---":
        return None, "missing opening '---' YAML frontmatter delimiter"
    for idx in range(1, len(lines)):
        if lines[idx].strip() == "---":
            return "\n".join(lines[1:idx]), None
    return None, "missing closing '---' YAML frontmatter delimiter"


def _parse_frontmatter_stdlib(body: str) -> dict[str, str]:
    """Parse top-level scalar/block-scalar keys without external dependencies."""
    data: dict[str, str] = {}
    lines = body.splitlines()
    i = 0
    while i < len(lines):
        raw = lines[i]
        stripped = raw.strip()
        if not stripped or stripped.startswith("#") or raw[0:1].isspace():
            i += 1
            continue
        m = RE_FM_KEY.match(raw)
        if not m:
            i += 1
            continue
        key, rest = m.group(1), m.group(2).strip()
        if rest in BLOCK_SCALARS:
            chunks = []
            i += 1
            while i < len(lines):
                nxt = lines[i]
                if not nxt.strip() or nxt[0:1].isspace():
                    chunks.append(nxt.strip())
                    i += 1
                else:
                    break
            data[key] = " ".join(c for c in chunks if c)
            continue
        if len(rest) >= 2 and rest[0] == rest[-1] and rest[0] in ("'", '"'):
            rest = rest[1:-1]
        data[key] = rest
        i += 1
    return data


def check_skill_frontmatter(path: Path, rel: str, text: str) -> list[str]:
    """Validate YAML frontmatter and required name/description fields."""
    errors: list[str] = []
    body, fm_err = _extract_frontmatter(text)
    if fm_err is not None or body is None:
        return [f"{rel}:1: {fm_err}"]

    parsed: dict[str, object]
    if yaml is not None:
        try:
            loaded = yaml.safe_load(body)
        except Exception as exc:
            return [f"{rel}:1: invalid YAML frontmatter: {exc}"]
        if not isinstance(loaded, dict):
            return [f"{rel}:1: YAML frontmatter must be a mapping"]
        parsed = loaded
    else:
        parsed = _parse_frontmatter_stdlib(body)

    for key in ("name", "description"):
        val = parsed.get(key)
        if not isinstance(val, str) or not val.strip():
            errors.append(f"{rel}:1: frontmatter missing non-empty '{key}'")
    return errors


def _normalize_link_target(raw_dest: str) -> str:
    dest = raw_dest.strip()
    if dest.startswith("<"):
        end = dest.find(">")
        if end != -1:
            dest = dest[1:end].strip()
    else:
        # Strip optional markdown link title: path "title" or path 'title'
        dest = dest.split(None, 1)[0]
    return dest


def check_relative_links(path: Path, rel: str, text: str) -> list[str]:
    """Verify every relative markdown link target resolves to an existing path."""
    errors: list[str] = []
    cleaned = strip_code_preserving_lines(text)
    for lineno, line in enumerate(cleaned.splitlines(), start=1):
        for m in RE_MD_LINK.finditer(line):
            dest = _normalize_link_target(m.group(1))
            if not dest or dest.startswith("#") or RE_EXTERNAL_SCHEME.match(dest):
                continue
            target_part = dest.split("#", 1)[0].split("?", 1)[0]
            if not target_part:
                continue
            target_rel = unquote(target_part)
            resolved = path.parent / target_rel
            if not resolved.exists():
                errors.append(f"{rel}:{lineno}: broken relative link '{dest}'")
    return errors


def discover_agent_docs(root: Path, only_files: list[str] | None) -> list[Path]:
    """Return sorted AGENTS.md, CLAUDE.md, and .agents/skills/*/SKILL.md paths to check."""
    candidates: list[Path] = []
    for name in ("AGENTS.md", "CLAUDE.md"):
        doc = root / name
        if doc.is_file():
            candidates.append(doc)
    skills_dir = root / ".agents" / "skills"
    if skills_dir.is_dir():
        candidates.extend(sorted(skills_dir.glob("*/SKILL.md")))

    if only_files is None:
        return candidates

    allowed = {Path(p).as_posix() for p in only_files}
    return [p for p in candidates if p.relative_to(root).as_posix() in allowed]


def check_agents_md_budget(rel: str, raw_bytes: int) -> list[str]:
    """Keep root AGENTS.md a lean routing table (prevent prompt accretion)."""
    if rel == "AGENTS.md" and raw_bytes > MAX_AGENTS_MD_BYTES:
        return [
            f"{rel}:1: exceeds {MAX_AGENTS_MD_BYTES}-byte lean routing budget "
            f"({raw_bytes} bytes). Move domain details into .agents/skills/<name>/SKILL.md or docs/."
        ]
    return []


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--root",
        type=Path,
        default=Path(__file__).resolve().parents[1],
        help="Repository root directory",
    )
    parser.add_argument(
        "--files",
        nargs="*",
        default=None,
        help="Optional repo-relative paths to scope checks to",
    )
    args = parser.parse_args()
    root = args.root.resolve()

    docs = discover_agent_docs(root, args.files)
    if not docs:
        return 0

    errors: list[str] = []
    for path in docs:
        rel = path.relative_to(root).as_posix()
        try:
            raw_bytes = path.read_bytes()
            text = raw_bytes.decode("utf-8")
        except Exception as exc:
            errors.append(f"{rel}: failed to read file: {exc}")
            continue
        errors.extend(check_agents_md_budget(rel, len(raw_bytes)))
        if path.name == "SKILL.md" and ".agents/skills/" in rel:
            errors.extend(check_skill_frontmatter(path, rel, text))
        errors.extend(check_relative_links(path, rel, text))

    for err in errors:
        print(f"[FAIL] {err}", file=sys.stderr)
    return 1 if errors else 0


if __name__ == "__main__":
    sys.exit(main())
