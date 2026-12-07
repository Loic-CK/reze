import os
import socket
import subprocess


# Keep paths anchored to scripts/, where the FastDL facade lives.
_SCRIPTS_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
_WEB_DIR = os.path.join(_SCRIPTS_DIR, "web")
web_html_path = os.path.join(_WEB_DIR, "rpg_tree.html")
web_css_path = os.path.join(_WEB_DIR, "rpg_tree.css")
web_js_path = os.path.join(_WEB_DIR, "rpg_tree.js")
web_rpg_dir = os.path.join(_WEB_DIR, "rpg")


def _rpg_bridge_dir(cstrike_dir: str) -> str:
    return os.path.join(cstrike_dir, "addons", "reze", "data", "rpg_bridge")


def _webhook_bridge_dir(cstrike_dir: str) -> str:
    return os.path.join(cstrike_dir, "addons", "reze", "data", "webhook_bridge")


def _secure_dir(path: str) -> None:
    """Best-effort owner-only (0700) permissions on a sensitive bridge directory."""
    try:
        os.chmod(path, 0o700)
    except OSError:
        pass


def _detect_lan_ip() -> str:
    """Return the host's primary outbound LAN IPv4 without sending packets."""
    try:
        sock = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        try:
            sock.connect(("1.1.1.1", 80))
            ip = sock.getsockname()[0]
            if ip and not ip.startswith("127."):
                return ip
        finally:
            sock.close()
    except OSError:
        pass
    return "127.0.0.1"


# Populated by resolve_default_cstrike_dir() so main() can list every location
# that was probed when no cstrike/ directory could be found.
CSTRIKE_DIR_TRIED = []


def resolve_default_cstrike_dir() -> str:
    """Locate the cstrike/ directory.

    Resolution order:
      1. $CSTRIKE_DIR (only honored when it is an existing directory)
      2. $REZE_HLDS_ROOT/hlds/cstrike
      3. <root_dir>/addons/reze exists -> root_dir IS the cstrike dir
         (release tarball extracted into hlds/cstrike/, so fastdl.py lands
         at hlds/cstrike/scripts/fastdl.py and root_dir == hlds/cstrike)
      4. <root_dir>/hlds/cstrike
      5. git common dir of the repo containing root_dir -> <main>/hlds/cstrike

    Falls back to <root_dir>/hlds/cstrike so the caller can print a useful
    error listing every candidate in CSTRIKE_DIR_TRIED.
    """
    del CSTRIKE_DIR_TRIED[:]

    env_cstrike = os.environ.get("CSTRIKE_DIR")
    if env_cstrike:
        CSTRIKE_DIR_TRIED.append(f"$CSTRIKE_DIR = {env_cstrike}")
        if os.path.isdir(env_cstrike):
            return os.path.realpath(env_cstrike)

    script_dir = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
    root_dir = os.path.dirname(script_dir)

    env_root = os.environ.get("REZE_HLDS_ROOT")
    if env_root:
        cand = os.path.join(env_root, "hlds", "cstrike")
        CSTRIKE_DIR_TRIED.append(f"$REZE_HLDS_ROOT/hlds/cstrike = {cand}")
        if os.path.isdir(cand):
            return os.path.realpath(cand)

    # Extracted release tarball layout: the tarball is unpacked into
    # hlds/cstrike/, so this script sits at hlds/cstrike/scripts/fastdl.py
    # and root_dir is already the cstrike directory.
    if os.path.isdir(os.path.join(root_dir, "addons", "reze")):
        CSTRIKE_DIR_TRIED.append(f"{root_dir} (addons/reze present -> tarball layout)")
        return os.path.realpath(root_dir)

    direct = os.path.join(root_dir, "hlds", "cstrike")
    CSTRIKE_DIR_TRIED.append(direct)
    if os.path.isdir(direct):
        return os.path.realpath(direct)

    try:
        git_common = subprocess.check_output(
            ["git", "-C", root_dir, "rev-parse", "--git-common-dir"],
            text=True,
            stderr=subprocess.DEVNULL,
        ).strip()
        if not os.path.isabs(git_common):
            git_common = os.path.join(root_dir, git_common)
        main_root = os.path.dirname(os.path.abspath(git_common))
        candidate = os.path.join(main_root, "hlds", "cstrike")
        CSTRIKE_DIR_TRIED.append(f"{candidate} (git common dir)")
        if os.path.isdir(candidate):
            return os.path.realpath(candidate)
    except Exception:
        pass

    return os.path.realpath(direct)
