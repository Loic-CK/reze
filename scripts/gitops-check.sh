#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
STAGED_ONLY=0
SKIP_BUILD=0
MAX_FILE_BYTES="${GITOPS_MAX_FILE_BYTES:-524288}" # 512 KiB

usage() {
    cat <<'EOF'
Usage: scripts/gitops-check.sh [OPTIONS]

Validates ReZE repository hygiene and GitOps invariants:
  1. No tracked (or staged) binary/runtime/oversized files
  2. Valid JSON syntax in configs/**/*.json, roadmap/**/*.json, and jsconfig.json
  2b. Valid YAML syntax in .github/workflows/*.{yml,yaml} and .github/dependabot.yml
      (when PyYAML is installed), plus advisory yamllint when installed
  3. Shell syntax check (bash -n, plus shellcheck if installed, plus advisory shfmt -d)
     across scripts/**/*.sh, tests/**/*.sh (including tests/lib/), .githooks/*, start.sh, update.sh
  3b. Advisory Dockerfile lint in scripts/docker/*Dockerfile (when hadolint is installed)
  4. JS syntax check: ES modules in native/scripts/**/*.js, scripts/**/*.mjs,
     scripts/modder/**/*.{js,mjs}, and tests/**/*.{js,mjs}, plus plain scripts in
     scripts/web/*.js (node --check)
  4b. Cross-file JS ES-module import/export graph validation (scripts/check_js_modules.py --root .):
     every relative import/export specifier in native/scripts/, scripts/modder/, and tests/**/*.mjs
     must resolve to a real file and every named/default import must match an actual export
  5. Python syntax check recursively in scripts/ and tests/ (ast.parse, no __pycache__ side effects),
     plus advisory ruff and mypy when installed
  5b. Repo hygiene check (scripts/check_repo_hygiene.py): canonical JS helper/constant
      deduplication and AGENTS.md §6 file-size limits (1000-line ceiling, 700-line watch)
  5c. Roadmap schema, JIT spec contract, and docs/ROADMAP.md parity (scripts/generate_roadmap.py --check)
  5d. Generated ReZE API docs & config JSON schema parity
      (scripts/generate_reze_api.py --check, scripts/generate_config_schemas.py --check)
  5e. Agent docs markdown relative links, AGENTS.md budget & SKILL.md frontmatter
      (scripts/check_agent_docs.py)
  5f. C++20 fuzz harness syntax check (tests/fuzz/*.cpp via g++ -fsyntax-only when installed)
  5g. Architecture fitness functions (scripts/check_arch_invariants.py)
  6. Stable or beta/rc SemVer validation on VERSION file
  7. Clean build: scripts/build-native.sh (ReZE Native C++20 / QuickJS-ng, when SDK is present)

Options:
  --staged      Audit staged files instead of full git ls-files (for pre-commit)
  --skip-build  Skip running scripts/build-native.sh
  -h, --help    Show this help message
EOF
}

while [[ $# -gt 0 ]]; do
    case "$1" in
        --staged)
            STAGED_ONLY=1
            shift
            ;;
        --skip-build)
            SKIP_BUILD=1
            shift
            ;;
        -h|--help)
            usage
            exit 0
            ;;
        *)
            echo "[gitops-check] ERROR: Unknown option: $1" >&2
            usage >&2
            exit 2
            ;;
    esac
done

cd "$ROOT_DIR"

FAILURES=0
pass() { echo "[PASS] $*"; }
fail() { echo "[FAIL] $*" >&2; FAILURES=$((FAILURES + 1)); }
warn() { echo "[WARN] $*"; }
info() { echo "[INFO] $*"; }
STRICT_LINT="${GITOPS_STRICT_LINT:-0}"
advisory_or_fail() {
    if [[ "$STRICT_LINT" == "1" ]]; then
        fail "$*"
    else
        warn "$* (advisory; set GITOPS_STRICT_LINT=1 to enforce)"
    fi
}

# ------------------------------------------------------------------------------
# 1. No tracked/staged binaries, forbidden paths, or oversized files
# ------------------------------------------------------------------------------
FILES_TO_AUDIT=()
if [[ "$STAGED_ONLY" -eq 1 ]]; then
    while IFS= read -r -d '' f; do
        FILES_TO_AUDIT+=("$f")
    done < <(git diff --cached --name-only --diff-filter=ACMR -z)
else
    while IFS= read -r -d '' f; do
        FILES_TO_AUDIT+=("$f")
    done < <(git ls-files -z)
fi

BINARY_ERRORS=0
for f in "${FILES_TO_AUDIT[@]}"; do
    # Forbidden runtime/vendor prefixes
    if [[ "$f" =~ ^(hlds|steamcmd|sdk|build)/ ]]; then
        fail "Forbidden runtime/vendor path tracked in Git: $f"
        BINARY_ERRORS=$((BINARY_ERRORS + 1))
        continue
    fi

    # Forbidden binary/asset/runtime extensions
    if [[ "$f" =~ \.(amxx|amx|so|dll|exe|o|a|bsp|wad|mdl|spr|wav|mp3|tga|bmp|dem|ztmp|nav|pwf|log|vault|journal|dat|db|sqlite|sqlite3|zip|tar|gz|tgz|bz2|xz|7z|rar)$ ]]; then
        fail "Forbidden binary/runtime extension tracked in Git: $f"
        BINARY_ERRORS=$((BINARY_ERRORS + 1))
        continue
    fi
done

if [[ ${#FILES_TO_AUDIT[@]} -gt 0 ]]; then
    if ! python3 - "$MAX_FILE_BYTES" "${FILES_TO_AUDIT[@]}" <<'PY'
import os, sys

max_bytes = int(sys.argv[1])
paths = sys.argv[2:]
bad = 0

for p in paths:
    if not os.path.exists(p) or os.path.islink(p) or os.path.isdir(p):
        continue
    size = os.path.getsize(p)
    if size > max_bytes:
        print(f"[FAIL] File exceeds {max_bytes} bytes ({size} bytes): {p}", file=sys.stderr)
        bad += 1
        continue
    with open(p, "rb") as fh:
        chunk = fh.read(8192)
    if b"\x00" in chunk:
        print(f"[FAIL] Binary content (NUL bytes) detected in tracked file: {p}", file=sys.stderr)
        bad += 1

sys.exit(1 if bad else 0)
PY
    then
        BINARY_ERRORS=$((BINARY_ERRORS + 1))
    fi
fi

if [[ "$BINARY_ERRORS" -eq 0 ]]; then
    pass "Binary/hygiene audit (${#FILES_TO_AUDIT[@]} file(s) checked)"
else
    FAILURES=$((FAILURES + 1))
fi

# ------------------------------------------------------------------------------
# 2. Validate JSON files in configs/, roadmap/, and root jsconfig.json
# ------------------------------------------------------------------------------
JSON_FILES=()
if [[ -d "$ROOT_DIR/configs" ]]; then
    while IFS= read -r jf; do
        JSON_FILES+=("$jf")
    done < <(find "$ROOT_DIR/configs" -type f -name '*.json' | LC_ALL=C sort)
fi
if [[ -d "$ROOT_DIR/roadmap" ]]; then
    while IFS= read -r jf; do
        JSON_FILES+=("$jf")
    done < <(find "$ROOT_DIR/roadmap" -type f -name '*.json' | LC_ALL=C sort)
fi
if [[ -f "$ROOT_DIR/jsconfig.json" ]]; then
    JSON_FILES+=("$ROOT_DIR/jsconfig.json")
fi
for aj in "$ROOT_DIR/.agents/hooks.json" "$ROOT_DIR/.claude/settings.json"; do
    [[ -f "$aj" ]] && JSON_FILES+=("$aj")
done

if [[ ${#JSON_FILES[@]} -eq 0 ]]; then
    pass "JSON validation (no .json files found)"
else
    if python3 - "${JSON_FILES[@]}" <<'PY'
import json, sys

bad = 0
for path in sys.argv[1:]:
    try:
        with open(path, "r", encoding="utf-8") as fh:
            json.load(fh)
    except Exception as exc:
        print(f"[FAIL] Invalid JSON in {path}: {exc}", file=sys.stderr)
        bad += 1

sys.exit(1 if bad else 0)
PY
    then
        pass "JSON validation (${#JSON_FILES[@]} file(s) valid)"
    else
        FAILURES=$((FAILURES + 1))
    fi
fi

# ------------------------------------------------------------------------------
# 2b. Validate YAML files (.github/workflows/*, .github/actions/*, .github/dependabot.yml)
# ------------------------------------------------------------------------------
shopt -s nullglob
YAML_FILES=()
for yf in \
    "$ROOT_DIR"/.github/workflows/*.yml \
    "$ROOT_DIR"/.github/workflows/*.yaml \
    "$ROOT_DIR"/.github/actions/*/action.yml \
    "$ROOT_DIR"/.github/actions/*/action.yaml; do
    [[ -f "$yf" ]] && YAML_FILES+=("$yf")
done
[[ -f "$ROOT_DIR/.github/dependabot.yml" ]] && YAML_FILES+=("$ROOT_DIR/.github/dependabot.yml")

if [[ ${#YAML_FILES[@]} -eq 0 ]]; then
    pass "YAML validation (no CI YAML files found)"
elif ! python3 -c "import yaml" >/dev/null 2>&1; then
    info "PyYAML not installed; skipped YAML syntax check (${#YAML_FILES[@]} file(s))"
else
    if python3 - "${YAML_FILES[@]}" <<'PY'
import sys, yaml

bad = 0
for path in sys.argv[1:]:
    try:
        with open(path, "r", encoding="utf-8") as fh:
            list(yaml.safe_load_all(fh))
    except Exception as exc:
        print(f"[FAIL] Invalid YAML in {path}: {exc}", file=sys.stderr)
        bad += 1

sys.exit(1 if bad else 0)
PY
    then
        pass "YAML validation (${#YAML_FILES[@]} file(s) valid)"
    else
        FAILURES=$((FAILURES + 1))
    fi
fi

if [[ ${#YAML_FILES[@]} -gt 0 ]]; then
    if command -v yamllint >/dev/null 2>&1; then
        if yamllint -c "$ROOT_DIR/.yamllint.yml" "${YAML_FILES[@]}"; then
            pass "yamllint (${#YAML_FILES[@]} file(s))"
        else
            advisory_or_fail "yamllint reported issues"
        fi
    else
        info "yamllint not installed; skipped YAML style lint (${#YAML_FILES[@]} file(s))"
    fi
fi

# ------------------------------------------------------------------------------
# 3. Shell script syntax & lint check (includes scripts/** and tests/** incl. tests/lib/)
# ------------------------------------------------------------------------------
SHELL_SCRIPTS=()
while IFS= read -r s; do
    [[ -f "$s" ]] && SHELL_SCRIPTS+=("$s")
done < <(
    {
        [[ -d "$ROOT_DIR/scripts" ]] && find "$ROOT_DIR/scripts" -type f -name '*.sh'
        [[ -d "$ROOT_DIR/tests" ]] && find "$ROOT_DIR/tests" -type f -name '*.sh' ! -path "$ROOT_DIR/tests/.tmp/*" ! -path "$ROOT_DIR/tests/artifacts/*"
        for extra in "$ROOT_DIR"/.githooks/* "$ROOT_DIR"/start.sh "$ROOT_DIR"/update.sh; do
            [[ -f "$extra" ]] && printf '%s\n' "$extra"
        done
    } | LC_ALL=C sort -u
)

SHELL_ERRORS=0
for s in "${SHELL_SCRIPTS[@]}"; do
    if ! bash -n "$s"; then
        fail "bash -n syntax error in ${s#"$ROOT_DIR/"}"
        SHELL_ERRORS=$((SHELL_ERRORS + 1))
    fi
done

if [[ "$SHELL_ERRORS" -eq 0 ]]; then
    pass "Shell syntax check via bash -n (${#SHELL_SCRIPTS[@]} script(s))"
fi

if command -v shellcheck >/dev/null 2>&1; then
    if [[ ${#SHELL_SCRIPTS[@]} -gt 0 ]]; then
        if shellcheck -S warning "${SHELL_SCRIPTS[@]}"; then
            pass "shellcheck lint (${#SHELL_SCRIPTS[@]} script(s))"
        else
            fail "shellcheck reported warnings/errors"
        fi
    fi
else
    info "shellcheck not installed; skipped static shell lint (bash -n passed)"
fi

if command -v shfmt >/dev/null 2>&1; then
    if [[ ${#SHELL_SCRIPTS[@]} -gt 0 ]]; then
        if shfmt -d "${SHELL_SCRIPTS[@]}"; then
            pass "shfmt formatting check (${#SHELL_SCRIPTS[@]} script(s))"
        else
            advisory_or_fail "shfmt reported formatting diffs"
        fi
    fi
else
    info "shfmt not installed; skipped shell format check (${#SHELL_SCRIPTS[@]} script(s))"
fi

# ------------------------------------------------------------------------------
# 3b. Advisory Dockerfile lint (hadolint, when installed)
# ------------------------------------------------------------------------------
DOCKERFILES=()
for df in "$ROOT_DIR"/scripts/docker/Dockerfile "$ROOT_DIR"/scripts/docker/*.Dockerfile; do
    [[ -f "$df" ]] && DOCKERFILES+=("$df")
done
if [[ ${#DOCKERFILES[@]} -gt 0 ]]; then
    if command -v hadolint >/dev/null 2>&1; then
        if hadolint --config "$ROOT_DIR/.hadolint.yaml" "${DOCKERFILES[@]}"; then
            pass "hadolint (${#DOCKERFILES[@]} Dockerfile(s))"
        else
            advisory_or_fail "hadolint reported issues"
        fi
    else
        info "hadolint not installed; skipped Dockerfile lint (${#DOCKERFILES[@]} file(s))"
    fi
fi

# ------------------------------------------------------------------------------
# 4. JS syntax check: ES modules (native/scripts/**/*.js, scripts/**/*.mjs
#    including scripts/web/, scripts/**/*.js outside scripts/web/,
#    tests/**/*.{js,mjs}) plus FastDL web UI plain scripts
#    (scripts/web/**/*.js). Discovery is recursive so new scripts/ subdirs are
#    covered automatically; scripts/web/**/*.mjs stays in the ES-module set so
#    full-repo mode matches --staged mode.
# ------------------------------------------------------------------------------
JS_FILES=()
WEB_JS_FILES=()
if [[ "$STAGED_ONLY" -eq 1 ]]; then
    for f in "${FILES_TO_AUDIT[@]}"; do
        if [[ "$f" =~ ^native/scripts/.*\.js$ ]] || [[ "$f" =~ ^scripts/.*\.mjs$ ]] || { [[ "$f" =~ ^scripts/.*\.js$ ]] && [[ ! "$f" =~ ^scripts/web/ ]]; } || { [[ "$f" =~ ^tests/.*\.m?js$ ]] && [[ ! "$f" =~ ^tests/(\.tmp|artifacts)/ ]]; }; then
            JS_FILES+=("$f")
        elif [[ "$f" =~ ^scripts/web/.*\.js$ ]]; then
            WEB_JS_FILES+=("$f")
        fi
    done
else
    while IFS= read -r jf; do
        JS_FILES+=("$jf")
    done < <(
        {
            [[ -d "$ROOT_DIR/native/scripts" ]] && find "$ROOT_DIR/native/scripts" -type f -name '*.js'
            [[ -d "$ROOT_DIR/scripts" ]] && find "$ROOT_DIR/scripts" -type f \( -name '*.mjs' -o -name '*.js' \) ! -path "$ROOT_DIR/scripts/web/*"
            [[ -d "$ROOT_DIR/scripts/web" ]] && find "$ROOT_DIR/scripts/web" -type f -name '*.mjs'
            [[ -d "$ROOT_DIR/tests" ]] && find "$ROOT_DIR/tests" -type f \( -name '*.js' -o -name '*.mjs' \) ! -path "$ROOT_DIR/tests/.tmp/*" ! -path "$ROOT_DIR/tests/artifacts/*"
        } | LC_ALL=C sort -u
    )
    if [[ -d "$ROOT_DIR/scripts/web" ]]; then
        while IFS= read -r wjf; do
            WEB_JS_FILES+=("$wjf")
        done < <(find "$ROOT_DIR/scripts/web" -type f -name '*.js' | LC_ALL=C sort)
    fi
fi

if command -v node >/dev/null 2>&1; then
    TOTAL_JS=$(( ${#JS_FILES[@]} + ${#WEB_JS_FILES[@]} ))
    if [[ "$TOTAL_JS" -eq 0 ]]; then
        pass "JS syntax check (no .js/.mjs files found)"
    else
        JS_ERRORS=0
        if [[ ${#JS_FILES[@]} -gt 0 ]]; then
            for jf in "${JS_FILES[@]}"; do
                # NOTE: stdin redirect is required on Node v24 (--check reads the
                # module from stdin together with --input-type=module).
                if ! node --input-type=module --check < "$jf"; then
                    JS_ERRORS=$((JS_ERRORS + 1))
                fi
            done
        fi
        if [[ ${#WEB_JS_FILES[@]} -gt 0 ]]; then
            for wjf in "${WEB_JS_FILES[@]}"; do
                if ! node --check "$wjf"; then
                    JS_ERRORS=$((JS_ERRORS + 1))
                fi
            done
        fi
        if [[ "$JS_ERRORS" -eq 0 ]]; then
            pass "JS syntax check ($TOTAL_JS file(s) valid: ES modules in native/scripts/, scripts/, tests/ + scripts/web/ scripts)"
        else
            fail "JS syntax check ($JS_ERRORS of $TOTAL_JS file(s) invalid)"
        fi
    fi
else
    info "node not installed; skipped JS syntax check for native/scripts/ and scripts/web/"
fi

# ------------------------------------------------------------------------------
# 4b. Cross-file JS ES-module import/export graph validation
#     Covers native/scripts/, scripts/modder/, and tests/**/*.mjs in one graph
#     so cross-directory imports resolve and named/default imports match exports.
# ------------------------------------------------------------------------------
if [[ -d "$ROOT_DIR/native/scripts" || -d "$ROOT_DIR/scripts/modder" || -d "$ROOT_DIR/tests" ]]; then
    if python3 -B "$ROOT_DIR/scripts/check_js_modules.py" --root "$ROOT_DIR"; then
        pass "JS ES-module import/export graph validation (native/scripts, scripts/modder, tests/*.mjs)"
    else
        fail "JS ES-module import/export graph validation failed (see [FAIL] lines above)"
    fi
fi

# ------------------------------------------------------------------------------
# 5. Python syntax check recursively in scripts/ + tests/ via ast.parse
#    (never py_compile, so no untracked __pycache__/*.pyc artifacts are created)
# ------------------------------------------------------------------------------
PY_FILES=()
if [[ "$STAGED_ONLY" -eq 1 ]]; then
    for f in "${FILES_TO_AUDIT[@]}"; do
        if [[ "$f" =~ \.py$ ]]; then
            PY_FILES+=("$f")
        fi
    done
else
    while IFS= read -r pf; do
        PY_FILES+=("$pf")
    done < <(
        {
            [[ -d "$ROOT_DIR/scripts" ]] && find "$ROOT_DIR/scripts" -type f -name '*.py' ! -path '*/__pycache__/*'
            [[ -d "$ROOT_DIR/tests" ]] && find "$ROOT_DIR/tests" -type f -name '*.py' ! -path "$ROOT_DIR/tests/.tmp/*" ! -path "$ROOT_DIR/tests/artifacts/*" ! -path '*/__pycache__/*'
        } | LC_ALL=C sort -u
    )
fi

if [[ ${#PY_FILES[@]} -eq 0 ]]; then
    pass "Python syntax check (no .py files found)"
else
    if python3 - "${PY_FILES[@]}" <<'PY'
import ast
import sys

bad = 0
for path in sys.argv[1:]:
    try:
        with open(path, "r", encoding="utf-8") as fh:
            ast.parse(fh.read(), filename=path)
    except Exception as exc:
        print(f"[FAIL] Python syntax error in {path}: {exc}", file=sys.stderr)
        bad += 1

sys.exit(1 if bad else 0)
PY
    then
        pass "Python syntax check (${#PY_FILES[@]} file(s) valid)"
    else
        fail "Python syntax check (invalid .py file(s), see above)"
    fi
fi

# Advisory Python static analysis (ruff / mypy, when installed)
if [[ ${#PY_FILES[@]} -gt 0 ]]; then
    if command -v ruff >/dev/null 2>&1; then
        if ruff check --config "$ROOT_DIR/pyproject.toml" "${PY_FILES[@]}"; then
            pass "ruff lint (${#PY_FILES[@]} file(s))"
        else
            advisory_or_fail "ruff reported issues"
        fi
    else
        info "ruff not installed; skipped Python lint (${#PY_FILES[@]} file(s))"
    fi
    if command -v mypy >/dev/null 2>&1; then
        if mypy --config-file "$ROOT_DIR/pyproject.toml"; then
            pass "mypy type check (scripts/)"
        else
            advisory_or_fail "mypy reported issues"
        fi
    else
        info "mypy not installed; skipped Python type check (scripts/)"
    fi
fi

# ------------------------------------------------------------------------------
# 5b. Repository hygiene check (AGENTS.md §6: canonical JS symbols & file size)
# ------------------------------------------------------------------------------
if [[ -f "$ROOT_DIR/scripts/check_repo_hygiene.py" ]]; then
    if [[ "$STAGED_ONLY" -eq 1 ]]; then
        if [[ ${#FILES_TO_AUDIT[@]} -eq 0 ]]; then
            pass "Repository hygiene check (no staged files)"
        elif python3 -B "$ROOT_DIR/scripts/check_repo_hygiene.py" --root "$ROOT_DIR" --files "${FILES_TO_AUDIT[@]}"; then
            pass "Repository hygiene check (${#FILES_TO_AUDIT[@]} staged file(s))"
        else
            fail "Repository hygiene check failed (see [FAIL] lines above)"
        fi
    else
        if python3 -B "$ROOT_DIR/scripts/check_repo_hygiene.py" --root "$ROOT_DIR"; then
            pass "Repository hygiene check"
        else
            fail "Repository hygiene check failed (see [FAIL] lines above)"
        fi
    fi
fi

# ------------------------------------------------------------------------------
# 5c. Roadmap schema, JIT spec contract, and docs/ROADMAP.md parity check
# ------------------------------------------------------------------------------
if [[ -f "$ROOT_DIR/roadmap/roadmap.json" && -f "$ROOT_DIR/scripts/generate_roadmap.py" ]]; then
    if python3 -B "$ROOT_DIR/scripts/generate_roadmap.py" --root "$ROOT_DIR" --check; then
        pass "Roadmap validation & docs/ROADMAP.md parity"
    else
        fail "Roadmap validation or docs/ROADMAP.md parity failed (run python3 -B scripts/generate_roadmap.py)"
    fi
fi

# ------------------------------------------------------------------------------
# 5d. Generated ReZE API docs & config JSON schema parity checks
# ------------------------------------------------------------------------------
if [[ -f "$ROOT_DIR/scripts/generate_reze_api.py" ]]; then
    if python3 -B "$ROOT_DIR/scripts/generate_reze_api.py" --check; then
        pass "ReZE API docs parity (scripts/generate_reze_api.py --check)"
    else
        fail "ReZE API docs out of date (run python3 -B scripts/generate_reze_api.py)"
    fi
fi
if [[ -f "$ROOT_DIR/scripts/generate_config_schemas.py" ]]; then
    if python3 -B "$ROOT_DIR/scripts/generate_config_schemas.py" --check; then
        pass "Config JSON schema parity (scripts/generate_config_schemas.py --check)"
    else
        fail "Config JSON schemas out of date (run python3 -B scripts/generate_config_schemas.py)"
    fi
fi

# ------------------------------------------------------------------------------
# 5e. Agent docs markdown relative links & SKILL.md YAML frontmatter check
# ------------------------------------------------------------------------------
if [[ -f "$ROOT_DIR/scripts/check_agent_docs.py" ]]; then
    if python3 -B "$ROOT_DIR/scripts/check_agent_docs.py" --root "$ROOT_DIR"; then
        pass "Agent docs & SKILL.md frontmatter check"
    else
        fail "Agent docs check failed (see [FAIL] lines above)"
    fi
fi

# ------------------------------------------------------------------------------
# 5f. C++20 fuzz harness syntax check (covers tests/fuzz/ per AGENTS.md §6)
# ------------------------------------------------------------------------------
FUZZ_FILES=()
if [[ -d "$ROOT_DIR/tests/fuzz" ]]; then
    while IFS= read -r fz; do
        FUZZ_FILES+=("$fz")
    done < <(find "$ROOT_DIR/tests/fuzz" -type f -name '*.cpp' | LC_ALL=C sort)
fi
if [[ ${#FUZZ_FILES[@]} -gt 0 ]]; then
    if command -v g++ >/dev/null 2>&1; then
        FUZZ_ERRORS=0
        for fz in "${FUZZ_FILES[@]}"; do
            if ! g++ -std=c++20 -Wall -Wextra -fsyntax-only -I "$ROOT_DIR/native/src" "$fz"; then
                fail "Fuzz harness syntax check failed: ${fz#"$ROOT_DIR/"}"
                FUZZ_ERRORS=$((FUZZ_ERRORS + 1))
            fi
        done
        if [[ "$FUZZ_ERRORS" -eq 0 ]]; then
            pass "Fuzz harness syntax check (${#FUZZ_FILES[@]} file(s) in tests/fuzz/)"
        fi
    else
        info "g++ not installed; skipped tests/fuzz/ syntax check (${#FUZZ_FILES[@]} file(s))"
    fi
fi

# ------------------------------------------------------------------------------
# 5g. Architecture fitness functions (0-token AST / ratchet guardrails)
# ------------------------------------------------------------------------------
if [[ -f "$ROOT_DIR/scripts/check_arch_invariants.py" ]]; then
    if [[ "$STAGED_ONLY" -eq 1 ]]; then
        if [[ ${#FILES_TO_AUDIT[@]} -eq 0 ]]; then
            pass "Architecture invariants (no staged files)"
        elif python3 -B "$ROOT_DIR/scripts/check_arch_invariants.py" --root "$ROOT_DIR" --files "${FILES_TO_AUDIT[@]}"; then
            pass "Architecture invariants (${#FILES_TO_AUDIT[@]} staged file(s))"
        else
            fail "Architecture invariants failed (see [FAIL] lines above)"
        fi
    else
        if python3 -B "$ROOT_DIR/scripts/check_arch_invariants.py" --root "$ROOT_DIR"; then
            pass "Architecture invariants"
        else
            fail "Architecture invariants failed (see [FAIL] lines above)"
        fi
    fi
fi

# ------------------------------------------------------------------------------
# 6. Stable or beta/rc SemVer validation on VERSION file
# ------------------------------------------------------------------------------
VERSION_FILE="$ROOT_DIR/VERSION"
if [[ ! -f "$VERSION_FILE" ]]; then
    fail "Missing VERSION file at repo root (expected SemVer X.Y.Z[-beta.N|-rc.N])"
else
    VERSION_VAL="$(tr -d ' \t\r\n' < "$VERSION_FILE")"
    if [[ "$VERSION_VAL" =~ ^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)(-(beta|rc)\.(0|[1-9][0-9]*))?$ ]] && [[ "$(wc -l < "$VERSION_FILE" | tr -d ' ')" -le 1 ]]; then
        pass "SemVer check (VERSION=$VERSION_VAL)"
    else
        fail "VERSION must contain one X.Y.Z, X.Y.Z-beta.N, or X.Y.Z-rc.N SemVer line (got '$VERSION_VAL')"
    fi
fi

# ------------------------------------------------------------------------------
# 7. Clean build check: ReZE Native C++20 (scripts/build-native.sh)
# ------------------------------------------------------------------------------
if [[ "$SKIP_BUILD" -eq 1 ]]; then
    info "Skipped build checks (--skip-build)"
else
    if [[ -f "$ROOT_DIR/native/CMakeLists.txt" ]]; then
        # shellcheck source=scripts/lib/paths.sh
        source "$ROOT_DIR/scripts/lib/paths.sh"
        NATIVE_SDK_ROOT="$(resolve_sdk_root)"
        if [[ -n "$NATIVE_SDK_ROOT" && -f "$NATIVE_SDK_ROOT/quickjs-ng/quickjs.c" ]]; then
            if "$ROOT_DIR/scripts/build-native.sh"; then
                pass "ReZE Native C++20 build check"
            else
                fail "ReZE Native C++20 build check failed"
            fi
        else
            info "SDK headers (quickjs-ng/quickjs.c) not found; skipped ReZE Native C++20 build check"
        fi
    fi
fi

if [[ "$FAILURES" -gt 0 ]]; then
    echo "[gitops-check] FAILED with $FAILURES error(s)." >&2
    exit 1
fi

echo "[gitops-check] ALL CHECKS PASSED."
