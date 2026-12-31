# ReZE developer task runner (https://github.com/casey/just)
# Server scenarios always run on isolated port 27099 (NEVER live port 27015).

set shell := ["bash", "-euo", "pipefail", "-c"]

# List available recipes
default:
    @just --list

# Fast GitOps & hygiene checks (no native build)
check:
    ./scripts/gitops-check.sh --skip-build

# Full GitOps, hygiene, and native C++20 build check
check-full:
    ./scripts/gitops-check.sh

# Deploy JS/JSON runtime changes cleanly
deploy:
    ./scripts/deploy.sh --clean

# Rebuild ReZE Native (32-bit) and deploy cleanly
build-native:
    ./scripts/deploy.sh --build-native --clean

# Run Python unit test suite
test:
    python3 -m unittest discover -s tests -p "test_*.py"

# Run a single unittest target (e.g. just test-one tests/test_github_ci.py)
test-one target:
    python3 -m unittest {{target}} -v

# Validate roadmap/roadmap.json and regenerate docs/ROADMAP.md
roadmap:
    python3 -B scripts/generate_roadmap.py

# Sync roadmap to GitHub (defaults to --dry-run)
roadmap-sync *args:
    python3 -B scripts/sync_roadmap_github.py {{ if args == "" { "--dry-run" } else { args } }}

# Generate or verify QuickJS API docs (pass --check to verify)
api-docs *args:
    python3 -B scripts/generate_reze_api.py {{args}}

# Generate or verify config JSON Schemas (pass --check to verify)
schemas *args:
    python3 -B scripts/generate_config_schemas.py {{args}}

# Run isolated port-27099 standalone scenario
scenario-standalone:
    FASTDL=0 ./tests/run_server_test.sh tests/reze_native_standalone.scenario

# Run isolated port-27099 ze_jurassicpark4 scenario
scenario-jp4:
    FASTDL=0 ./tests/run_server_test.sh tests/reze_native_jurassicpark4.scenario

# Run isolated port-27099 phase A scenario
scenario-phase-a:
    FASTDL=0 ./tests/run_server_test.sh tests/reze_native_phase_a.scenario

# Run all three required isolated port-27099 scenarios
scenarios: scenario-standalone scenario-jp4 scenario-phase-a

# Run 0-token architecture fitness checks and ast-grep structural rules
arch-check:
    python3 -B scripts/check_arch_invariants.py
    @if command -v ast-grep >/dev/null 2>&1; then ast-grep scan -c .ast-grep/sgconfig.yml; elif command -v sg >/dev/null 2>&1; then sg scan -c .ast-grep/sgconfig.yml; else echo "[INFO] ast-grep not installed; skipped structural scan"; fi

# Show compact diff summary for the 1-shot fresh-context diff critic
diff-review base="main":
    git diff --stat {{base}}..HEAD
    @echo "---"
    @echo "Feed 'git diff {{base}}..HEAD' to a fresh read-only agent with .agents/skills/reze-diff-critic/SKILL.md."

# Report missing local lint/security tools and exact install commands
setup-lint:
    @for t in ruff mypy yamllint gitleaks shfmt hadolint ast-grep clang-tidy clang-format; do \
        if command -v "$$t" >/dev/null 2>&1; then printf '[OK]      %s -> %s\n' "$$t" "$$(command -v "$$t")"; \
        else printf '[MISSING] %s\n' "$$t"; fi; \
    done
    @echo ""
    @echo "Suggested installs:"
    @echo "  Python linters:  uv tool install ruff && uv tool install mypy && uv tool install yamllint"
    @echo "  AST scan:        npm i -g @ast-grep/cli   (or cargo install ast-grep --locked)"
    @echo "  Secrets/shell:   install gitleaks, shfmt, hadolint via your package manager / GitHub releases"
    @echo "  C++ checks:      apt-get install clang-tidy clang-format   (Debian/Ubuntu)"
    @echo "Opt into hard failures locally/CI with: GITOPS_STRICT_LINT=1 ./scripts/gitops-check.sh --skip-build"
