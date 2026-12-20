"""Counter-Strike server and administrative configuration."""

from __future__ import annotations

import argparse
import glob
import json
import os
import re
import secrets
import shutil
import socket
from types import ModuleType


def detect_primary_ipv4() -> str:
    """Return the outbound primary IPv4 address without sending packets, or loopback."""
    sock = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    try:
        sock.connect(("1.1.1.1", 80))
        ip = sock.getsockname()[0]
        if ip and not ip.startswith("127."):
            return ip
    except OSError:
        pass
    finally:
        sock.close()
    return "127.0.0.1"


def patch_liblist_gam(liblist_path: str) -> None:
    """Ensure ``liblist.gam`` uses Metamod on Linux and reserves 1800 edicts."""
    lines: list[str] = []
    if os.path.isfile(liblist_path):
        with open(liblist_path, "r", encoding="utf-8", errors="replace") as fh:
            lines = fh.read().splitlines()
    else:
        lines = [
            'game "Counter-Strike"',
            'version "1.6"',
            'type "multiplayer_only"',
            'mpentity "info_player_start"',
            'gamedll "dlls\\mp.dll"',
        ]

    seen_gamedll = False
    seen_edicts = False
    out: list[str] = []
    for line in lines:
        if re.match(r"^\s*gamedll_linux\b", line):
            out.append('gamedll_linux "addons/metamod/metamod_i386.so"')
            seen_gamedll = True
        elif re.match(r"^\s*edicts\b", line):
            out.append('edicts\t"1800"')
            seen_edicts = True
        else:
            out.append(line)
    if not seen_gamedll:
        out.append('gamedll_linux "addons/metamod/metamod_i386.so"')
    if not seen_edicts:
        out.append('edicts\t"1800"')

    with open(liblist_path, "w", encoding="utf-8") as fh:
        fh.write("\n".join(out) + "\n")


def _is_docker_runtime() -> bool:
    """Return True when running inside a Docker container."""
    return os.path.exists("/.dockerenv") or os.environ.get("REZE_DOCKER") == "1"


def ensure_admin_steamid(users_ini: str, steamid: str, steamid_re) -> None:
    """Append a fully privileged admin entry unless the validated SteamID already exists."""
    sid = steamid.strip()
    if not steamid_re.match(sid):
        raise ValueError(
            f"Invalid SteamID {sid!r}; expected format like "
            "STEAM_0:1:12345678 or VALVE_0:0:12345"
        )
    existing = ""
    if os.path.isfile(users_ini):
        with open(users_ini, "r", encoding="utf-8", errors="replace") as fh:
            existing = fh.read()
    for line in existing.splitlines():
        stripped = line.strip()
        if not stripped or stripped.startswith(";") or stripped.startswith("//"):
            continue
        if f'"{sid}"' in stripped:
            os.chmod(users_ini, 0o600)
            return
    fd = os.open(users_ini, os.O_WRONLY | os.O_CREAT | os.O_APPEND, 0o600)
    with os.fdopen(fd, "a", encoding="utf-8") as fh:
        if existing and not existing.endswith("\n"):
            fh.write("\n")
        # Grants core admin flags a-m (including 'e' gate, 'h' config, 'l' RCON super-flag)
        # plus custom/VIP flags n-u (including 't' VIP); docs/FIRST_SERVER.md shows
        # 'abcdefghijklm' when keeping custom/VIP flags separate.
        fh.write(f'"{sid}" "" "abcdefghijklmnopqrstu" "ce"\n')
    os.chmod(users_ini, 0o600)


def write_server_cfg(cfg_path: str, public_ip: str, fastdl_port: int) -> None:
    """Create a mode-0600 ReZE server configuration with a fresh RCON password."""
    if public_ip and (re.search(r"""[\s'"`]""", public_ip) or "://" in public_ip):
        raise ValueError(
            f"Invalid --public-ip {public_ip!r}; expected a bare IPv4 address or "
            "hostname without whitespace, quotes, or a URL scheme"
        )
    if not isinstance(fastdl_port, int) or not 1 <= fastdl_port <= 65535:
        raise ValueError(
            f"Invalid --fastdl-port {fastdl_port!r}; expected an integer between "
            "1 and 65535"
        )
    rcon_pw = secrets.token_urlsafe(18)
    fastdl_comment = (
        "// Leave sv_downloadurl commented until you configure a FastDL URL (or FASTDL_URL):\n"
        if _is_docker_runtime()
        else "// Leave sv_downloadurl commented so start.sh auto-detects the current host IP (or honors FASTDL_URL):\n"
    )
    fastdl_line = (
        f'sv_downloadurl "http://{public_ip}:{fastdl_port}/cstrike/"\n\n'
        if public_ip
        else (
            f"{fastdl_comment}"
            f'// sv_downloadurl "http://YOUR_PUBLIC_IP_OR_HOSTNAME:{fastdl_port}/cstrike/"\n\n'
        )
    )
    content = (
        "// Counter-Strike 1.6 ReHLDS + ReGameDLL_CS + ReZE Server Configuration\n"
        'hostname "ReZE Zombie Escape Server"\n'
        f'rcon_password "{rcon_pw}"\n\n'
        "// Core Performance & Tickrate (paired with -pingboost 3 in start.sh)\n"
        "sys_ticrate 1000\n"
        "fps_max 1000\n"
        "sv_maxrate 100000\n"
        "sv_minrate 25000\n"
        "sv_maxupdaterate 102\n"
        "sv_minupdaterate 30\n"
        "sv_maxcmdrate 102\n"
        "sv_mincmdrate 30\n\n"
        "// ReHLDS Tuning & Anti-Flood\n"
        "sv_rehlds_hull_caching 1\n"
        'sv_rehlds_userinfo_transmitted_fields "\\name\\model\\*sid"\n'
        "sv_rehlds_movecmd_max_rate 400\n"
        "sv_rehlds_stringcmd_max_rate 400\n"
        "sv_rehlds_force_dlmax 1\n"
        "sv_rehlds_send_mapcycle 0\n"
        "sv_rehlds_maxclients_from_single_ip 10\n"
        "sv_filterban 1\n\n"
        "// FastDL HTTP Asset Server (backed by scripts/fastdl.py)\n"
        "sv_allowdownload 1\n"
        "sv_allowupload 0\n"
        f"{fastdl_line}"
        "// ReZE Native Cvars\n"
        'reze_native_standalone "1"\n'
        'reze_enable_selftests "0"\n\n'
        "// Gameplay & Voice\n"
        "// For mixed Steam + Non-Steam lobbies (ReUnion 47/48), pair with ReVoice\n"
        "// (Opus <-> Speex transcoding) so all teammates hear escape callouts.\n"
        "sv_voiceenable 1\n"
        "sv_voicecodec voice_silk\n"
        "sv_voicequality 5\n"
        "sv_aim 0\n"
        "sv_cheats 0\n"
        "sv_lan 0\n"
        "pausable 0\n"
        "mp_timelimit 0\n"
        "mp_freezetime 0\n"
        "mp_buytime -1\n"
        "mp_startmoney 16000\n"
        "mp_autoteambalance 0\n"
        "mp_limitteams 0\n"
        "log on\n"
        'mapchangecfgfile "server.cfg"\n'
        "exec listip.cfg\n"
        "exec banned.cfg\n"
    )
    fd = os.open(cfg_path, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, "w", encoding="utf-8") as fh:
        fh.write(content)


def _merge_metamod_plugins(
    template: str, existing: str, with_yapb: bool
) -> str:
    yapb_entry = "linux addons/yapb/bin/yapb.so"
    base_lines = template.splitlines()
    existing_lines = existing.splitlines()
    output: list[str] = []
    seen: set[str] = set()

    def append(line: str) -> None:
        stripped = line.strip()
        if not stripped or stripped.startswith((";", "//")):
            output.append(line)
            return
        key = " ".join(stripped.lower().split())
        if key not in seen:
            output.append(line)
            seen.add(key)

    for line in base_lines:
        if line.strip() == yapb_entry:
            continue
        append(line)
    for line in existing_lines:
        stripped = line.strip()
        if not stripped or stripped.startswith((";", "//")):
            continue
        if (
            stripped == "linux addons/reze/dlls/reze_mm_i386.so"
            and any(
                candidate.strip() == stripped for candidate in output
            )
        ):
            continue
        append(line)
    if with_yapb:
        append(yapb_entry)
    return "\n".join(output) + "\n"


SUPPORTED_LANGS = ("en", "es", "pt", "tr", "ro", "fr")


def set_default_lang_overlay(reze_cfg_dir: str, lang: str, force: bool = False) -> None:
    """Safely merge ``i18n.default_lang`` into ``core.local.json`` without clobbering user keys."""
    code = lang.strip().lower()
    if code not in SUPPORTED_LANGS:
        raise ValueError(
            f"Unsupported --lang {lang!r}; expected one of {', '.join(SUPPORTED_LANGS)}"
        )
    os.makedirs(reze_cfg_dir, exist_ok=True)
    local_cfg = os.path.join(reze_cfg_dir, "core.local.json")
    data: dict = {}
    if os.path.isfile(local_cfg):
        try:
            with open(local_cfg, "r", encoding="utf-8") as fh:
                loaded = json.load(fh)
            if isinstance(loaded, dict):
                data = loaded
        except (OSError, ValueError):
            if not force:
                raise ValueError(f"Existing {local_cfg} is not valid JSON; refusing to overwrite")
    i18n_block = data.get("i18n")
    if not isinstance(i18n_block, dict):
        i18n_block = {}
    if not force and i18n_block.get("default_lang"):
        return
    i18n_block["default_lang"] = code
    data["i18n"] = i18n_block
    tmp_path = local_cfg + ".tmp"
    with open(tmp_path, "w", encoding="utf-8") as fh:
        json.dump(data, fh, indent=2)
        fh.write("\n")
    os.replace(tmp_path, local_cfg)


def cmd_configure_cstrike(args: argparse.Namespace, api: ModuleType) -> int:
    """Idempotently configure a Counter-Strike tree and return zero on completion."""
    repo_root = os.path.abspath(args.repo_root)
    hlds_dir = os.path.abspath(args.hlds_dir)
    cstrike_dir = os.path.join(hlds_dir, "cstrike")
    os.makedirs(cstrike_dir, exist_ok=True)

    appid_path = os.path.join(hlds_dir, "steam_appid.txt")
    current_appid = ""
    if os.path.isfile(appid_path):
        with open(appid_path, "r", encoding="utf-8", errors="ignore") as fh:
            current_appid = fh.read().strip()
    if current_appid != "10":
        with open(appid_path, "w", encoding="utf-8") as fh:
            fh.write("10\n")

    api.patch_liblist_gam(os.path.join(cstrike_dir, "liblist.gam"))

    meta_dir = os.path.join(cstrike_dir, "addons/metamod")
    os.makedirs(meta_dir, exist_ok=True)
    plugins_ini = os.path.join(meta_dir, "plugins.ini")
    tpl_name = (
        "plugins-metamod-native.ini"
        if args.no_amxx
        else "plugins-metamod-coexistence.ini"
    )
    tpl_path = os.path.join(repo_root, "configs", tpl_name)
    with open(tpl_path, "r", encoding="utf-8") as fh:
        template = fh.read()
    existing = ""
    if os.path.isfile(plugins_ini):
        with open(plugins_ini, "r", encoding="utf-8", errors="replace") as fh:
            existing = fh.read()
    if args.force_configs or not existing:
        with open(plugins_ini, "w", encoding="utf-8") as fh:
            fh.write(_merge_metamod_plugins(template, existing, args.with_yapb))
    else:
        merged = _merge_metamod_plugins(existing, "", args.with_yapb)
        if merged != existing:
            with open(plugins_ini, "w", encoding="utf-8") as fh:
                fh.write(merged)
        else:
            api.log("Preserving existing Metamod plugins.ini.")

    server_cfg = os.path.join(cstrike_dir, "server.cfg")
    if args.force_configs or not os.path.isfile(server_cfg):
        public_ip = args.public_ip.strip() if args.public_ip else ""
        api.write_server_cfg(server_cfg, public_ip, args.fastdl_port)
        if public_ip:
            api.log(
                f"Generated server.cfg (FastDL=http://{public_ip}:"
                f"{args.fastdl_port}/cstrike/, chmod 0600)"
            )
        elif _is_docker_runtime():
            api.log(
                "Generated server.cfg (chmod 0600; configure sv_downloadurl for FastDL)"
            )
        else:
            api.log(
                f"Generated server.cfg (FastDL=auto via start.sh on port "
                f"{args.fastdl_port}, chmod 0600)"
            )

    reze_cfg_dir = os.path.join(cstrike_dir, "addons/reze/configs")
    os.makedirs(reze_cfg_dir, exist_ok=True)
    users_ini = os.path.join(reze_cfg_dir, "users.ini")
    users_example = os.path.join(repo_root, "configs/users.ini.example")
    if (args.force_configs or not os.path.isfile(users_ini)) and os.path.isfile(
        users_example
    ):
        shutil.copy2(users_example, users_ini)
    if args.admin_steamid:
        api.ensure_admin_steamid(users_ini, args.admin_steamid)
        api.log(
            f"Registered admin SteamID in {users_ini}: {args.admin_steamid}"
        )
    if os.path.isfile(users_ini):
        os.chmod(users_ini, 0o600)

    default_lang = getattr(args, "lang", "") or ""
    if default_lang.strip():
        set_default_lang_overlay(reze_cfg_dir, default_lang, force=bool(args.force_configs))
        api.log(f"Configured i18n.default_lang={default_lang.strip().lower()} in {os.path.join(reze_cfg_dir, 'core.local.json')}")

    installed_maps = sorted(
        os.path.splitext(os.path.basename(path))[0]
        for path in glob.glob(os.path.join(cstrike_dir, "maps/ze_*.bsp"))
    )
    if installed_maps:
        mapcycle = os.path.join(cstrike_dir, "mapcycle.txt")
        lines: list[str] = []
        if os.path.isfile(mapcycle):
            with open(mapcycle, "r", encoding="utf-8", errors="replace") as fh:
                lines = [ln.strip() for ln in fh.read().splitlines() if ln.strip()]
        changed = False
        for map_name in installed_maps:
            if map_name not in lines:
                lines.append(map_name)
                changed = True
        if changed:
            with open(mapcycle, "w", encoding="utf-8") as fh:
                fh.write("\n".join(lines) + "\n")

    return 0
