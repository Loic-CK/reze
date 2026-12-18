#!/usr/bin/env bash
# Shared safety guard preventing automated tests from touching live port 27015.

# Validate that a port is a base-10 integer in 1..65535 and is not the live
# HLDS server port (27015). Using 10# numeric comparison also rejects
# leading-zero forms such as "027015" that string equality would miss.
assert_safe_test_port() {
    local port="${1:-}"
    local caller="${2:-test}"
    if ! [[ "$port" =~ ^[0-9]{1,10}$ ]] || (( 10#$port < 1 || 10#$port > 65535 )); then
        echo "[$caller] ERROR: invalid port '$port' (expected a base-10 integer in 1..65535)." >&2
        return 2
    fi
    if (( 10#$port == 27015 )); then
        echo "[$caller] ERROR: refusing to run tests on live port 27015 (use an isolated port such as 27099)." >&2
        return 2
    fi
    return 0
}
