# shellcheck shell=bash
# Dependency probes and package-manager provisioning. Definitions only.

run_as_root() {
    if [[ "${EUID:-$(id -u)}" -eq 0 ]]; then
        "$@"
    elif command -v sudo >/dev/null 2>&1; then
        sudo "$@"
    else
        echo "[install] ERROR: Root privileges or 'sudo' required to run: $*" >&2
        return 1
    fi
}

has_32bit_loader() {
    [[ -e /lib/ld-linux.so.2 || -e /lib32/ld-linux.so.2 || -e /lib/i386-linux-gnu/ld-linux.so.2 ]]
}

has_multilib_cxx() {
    command -v g++ >/dev/null 2>&1 || return 1
    command -v cmake >/dev/null 2>&1 || return 1
    g++ -m32 -x c++ -c -o /dev/null - <<<'int main() { return 0; }' >/dev/null 2>&1
}
