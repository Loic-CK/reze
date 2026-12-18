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

# Run a single unittest target (e.g. just test-one tests/test_gcp_ci.py)
test-one target:
    python3 -m unittest {{target}} -v

# Validate roadmap/roadmap.json and regenerate docs/ROADMAP.md
roadmap:
    python3 -B scripts/generate_roadmap.py

# Sync roadmap to GitLab (defaults to --dry-run)
roadmap-sync *args:
    python3 -B scripts/sync_roadmap_gitlab.py {{ if args == "" { "--dry-run" } else { args } }}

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
