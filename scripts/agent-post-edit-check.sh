#!/usr/bin/env bash
# Dual-protocol PostToolUse hook for Antigravity (.agents/hooks.json) and
# Claude Code (.claude/settings.json).
# Runs fast (<250ms) single-file syntax, hygiene, architecture-invariant, and
# ast-grep checks immediately after edit_file / write_file / Edit / Write.
#
# Behavior:
#   - Hard violations (syntax, invariants, ast-grep errors, >1000 LOC):
#       * Antigravity: outputs {"overwriteResult": "..."} JSON (exit 0)
#       * Claude Code: writes diagnostics to stderr (exit 2)
#   - Soft warnings (701-1000 LOC watch zone):
#       * Antigravity: outputs {"overwriteResult": "..."} advisory notice (exit 0)
#       * Claude Code: writes warning to stderr (exit 0)
#   - Clean:
#       * Antigravity: outputs {} (exit 0)
#       * Claude Code: silent (exit 0)
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
RAW_INPUT="$(cat)"

PARSED="$(RAW_INPUT="$RAW_INPUT" python3 -B - <<'PY'
import json, os, sys
raw = os.environ.get("RAW_INPUT", "").strip()
if not raw:
    print("unknown\t")
    raise SystemExit(0)
try:
    data = json.loads(raw)
except Exception:
    print("unknown\t")
    raise SystemExit(0)

if isinstance(data.get("toolCall"), dict):
    proto = "antigravity"
    args = data["toolCall"].get("args") or {}
    path = args.get("Path") or args.get("path") or ""
elif isinstance(data.get("tool_input"), dict):
    proto = "claude"
    ti = data["tool_input"]
    path = ti.get("file_path") or ti.get("filePath") or ""
else:
    proto = "unknown"
    path = ""

print(f"{proto}\t{path}")
PY
)"

PROTO="${PARSED%%$'\t'*}"
TARGET_PATH="${PARSED#*$'\t'}"

emit_clean() {
    if [[ "$PROTO" == "antigravity" ]]; then
        printf '{}\n'
    fi
    exit 0
}

emit_feedback() {
    local is_hard="$1"
    local msg="$2"
    if [[ "$PROTO" == "antigravity" ]]; then
        MSG="$msg" IS_HARD="$is_hard" python3 -B - <<'PY'
import json, os
prefix = (
    "Edit applied, BUT ReZE harness check FAILED — fix before moving on:\n"
    if os.environ.get("IS_HARD") == "1"
    else "Edit applied (advisory warning):\n"
)
print(json.dumps({"overwriteResult": prefix + os.environ["MSG"].strip()}))
PY
        exit 0
    fi
    printf '%s\n' "$msg" >&2
    if [[ "$is_hard" == "1" ]]; then
        exit 2
    fi
    exit 0
}

[[ -n "$TARGET_PATH" ]] || emit_clean
[[ -f "$TARGET_PATH" ]] || emit_clean

ABS_PATH="$(python3 -B -c 'import os,sys; print(os.path.realpath(sys.argv[1]))' "$TARGET_PATH")"
REAL_ROOT="$(python3 -B -c 'import os,sys; print(os.path.realpath(sys.argv[1]))' "$ROOT_DIR")"

case "$ABS_PATH" in
    "$REAL_ROOT/"*) REL_PATH="${ABS_PATH#"$REAL_ROOT/"}" ;;
    *) emit_clean ;;
esac

case "$REL_PATH" in
    hlds/*|build/*|sdk/*|steamcmd/*|.git/*) emit_clean ;;
esac

HARD_ERRS=""
SOFT_WARNS=""
add_err() { HARD_ERRS+="${HARD_ERRS:+$'\n'}$1"; }
add_warn() { SOFT_WARNS+="${SOFT_WARNS:+$'\n'}$1"; }

run_ast_grep() {
    local bin=""
    if command -v ast-grep >/dev/null 2>&1; then
        bin="ast-grep"
    elif command -v sg >/dev/null 2>&1; then
        bin="sg"
    fi
    [[ -n "$bin" && -f "$ROOT_DIR/.ast-grep/sgconfig.yml" ]] || return 0
    local out
    if ! out="$("$bin" scan -c "$ROOT_DIR/.ast-grep/sgconfig.yml" "$ABS_PATH" 2>&1)"; then
        add_err "$out"
    fi
}

run_hygiene_and_arch() {
    local out
    if [[ -f "$ROOT_DIR/scripts/check_repo_hygiene.py" ]]; then
        if ! out="$(python3 -B "$ROOT_DIR/scripts/check_repo_hygiene.py" --root "$ROOT_DIR" --files "$REL_PATH" 2>&1)"; then
            add_err "$out"
        elif grep -q '^\[WARN\]' <<< "$out"; then
            add_warn "$(grep '^\[WARN\]' <<< "$out")"
        fi
    fi
    if [[ -f "$ROOT_DIR/scripts/check_arch_invariants.py" ]]; then
        if ! out="$(python3 -B "$ROOT_DIR/scripts/check_arch_invariants.py" --root "$ROOT_DIR" --files "$REL_PATH" 2>&1)"; then
            add_err "$out"
        fi
    fi
}

case "$REL_PATH" in
    *.py)
        if ! out="$(python3 -B -c 'import ast,sys; ast.parse(open(sys.argv[1], encoding="utf-8").read(), sys.argv[1])' "$ABS_PATH" 2>&1)"; then
            add_err "[FAIL] Python syntax error in $REL_PATH: $out"
        fi
        if command -v ruff >/dev/null 2>&1 && [[ -f "$ROOT_DIR/pyproject.toml" ]]; then
            if ! out="$(ruff check --config "$ROOT_DIR/pyproject.toml" "$ABS_PATH" 2>&1)"; then
                add_err "$out"
            fi
        fi
        run_hygiene_and_arch
        run_ast_grep
        ;;
    *.js|*.mjs)
        if command -v node >/dev/null 2>&1; then
            if [[ "$REL_PATH" =~ ^scripts/web/.*\.js$ ]]; then
                if ! out="$(node --check "$ABS_PATH" 2>&1)"; then
                    add_err "[FAIL] JS syntax error in $REL_PATH: $out"
                fi
            else
                if ! out="$(node --input-type=module --check < "$ABS_PATH" 2>&1)"; then
                    add_err "[FAIL] JS syntax error in $REL_PATH: $out"
                fi
            fi
        fi
        run_hygiene_and_arch
        run_ast_grep
        ;;
    *.sh)
        if ! out="$(bash -n "$ABS_PATH" 2>&1)"; then
            add_err "[FAIL] bash -n error in $REL_PATH: $out"
        elif command -v shellcheck >/dev/null 2>&1; then
            if ! out="$(shellcheck -S warning "$ABS_PATH" 2>&1)"; then
                add_err "$out"
            fi
        fi
        run_hygiene_and_arch
        ;;
    *.cpp|*.cc|*.c|*.h|*.hpp)
        run_hygiene_and_arch
        run_ast_grep
        ;;
    AGENTS.md|CLAUDE.md|.agents/skills/*/SKILL.md)
        if [[ -f "$ROOT_DIR/scripts/check_agent_docs.py" ]]; then
            if ! out="$(python3 -B "$ROOT_DIR/scripts/check_agent_docs.py" --root "$ROOT_DIR" --files "$REL_PATH" 2>&1)"; then
                add_err "$out"
            fi
        fi
        ;;
esac

if [[ -n "$HARD_ERRS" ]]; then
    if [[ -n "$SOFT_WARNS" ]]; then
        emit_feedback 1 "${HARD_ERRS}"$'\n'"${SOFT_WARNS}"
    fi
    emit_feedback 1 "$HARD_ERRS"
fi
if [[ -n "$SOFT_WARNS" ]]; then
    emit_feedback 0 "$SOFT_WARNS"
fi
emit_clean
