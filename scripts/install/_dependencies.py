"""Optional installer dependency, RAR, YaPB, and AMXX helpers."""

from __future__ import annotations

import os
import re
import shutil
import subprocess


def patch_yapb_cfg(cfg_path: str, preserve_quota: bool = False) -> None:
    """Set a fresh YaPB baseline quota; ReZE adjusts bots to keep 15 players total."""
    if not os.path.isfile(cfg_path):
        return
    with open(cfg_path, "r", encoding="utf-8", errors="replace") as fh:
        text = fh.read()
    if not preserve_quota:
        text = re.sub(r'(?m)^yb_quota\s+"[^"]*"', 'yb_quota "15"', text)
        text = re.sub(r'(?m)^yb_join_after_player\s+"[^"]*"', 'yb_join_after_player "0"', text)
    replacements = {
        "yb_user_follow_percent": "0",
        "yb_user_max_followers": "0",
        "yb_preferred_personality": "rusher",
        "yb_difficulty": "3",
        "yb_difficulty_auto": "0",
        "yb_difficulty_lock": "0",
        "yb_dont_shoot": "0",
        "yb_ignore_enemies": "0",
        "yb_ignore_enemies_after_spawn_time": "0",
        "yb_stab_close_enemies": "1",
        "yb_camping_allowed": "0",
        "yb_walking_allowed": "0",
        "yb_has_team_semiclip": "1",
        "yb_think_fps": "60.0",
        "yb_botbuy": "0",
        "yb_economics_rounds": "0",
        "yb_radio_mode": "0",
        "yb_check_darkness": "0",
        "yb_path_astar_post_smooth": "0",
        "yb_breakable_health_limit": "500.0",
        "yb_freeze_bots": "0",
        "yb_show_latency": "1",
        "yb_show_avatars": "0",
    }
    for name, value in replacements.items():
        updated, count = re.subn(
            rf'(?m)^{re.escape(name)}\s+"[^"]*"',
            f'{name} "{value}"',
            text,
        )
        text = updated if count else text.rstrip() + f'\n{name} "{value}"\n'
    with open(cfg_path, "w", encoding="utf-8") as fh:
        fh.write(text)


def _upgrade_yapb_custom_version(text: str) -> str:
    """Bump legacy custom.cfg @version headers below 4.8 so YaPB 4.8 loads them."""
    def replace_version(match: re.Match[str]) -> str:
        major, minor = int(match.group(2)), int(match.group(3))
        if (major, minor) >= (4, 8):
            return match.group(0)
        return f"{match.group(1)}4.8{match.group(4)}"

    return re.sub(
        r"(?mi)^([;/#\s]*@version:\s*)(\d+)\.(\d+)([ \t]*)$",
        replace_version,
        text,
    )


def patch_yapb_custom_cfg(cfg_path: str) -> None:
    """Teach YaPB to detect ReZE's registered zombie-mode cvar."""
    if not os.path.isfile(cfg_path):
        return
    with open(cfg_path, "r", encoding="utf-8", errors="replace") as fh:
        text = fh.read()
    text = _upgrade_yapb_custom_version(text)
    match = re.search(r"(?mi)^([ \t]*)ZMDetectCvar[ \t]*=[ \t]*([^\r\n]*)", text)
    if not match:
        addition = "\nZMDetectCvar = zp_delay,zp_on,reze_native_standalone\n"
        text = text.rstrip() + addition
    else:
        values = [
            value.strip()
            for value in match.group(2).strip().split(",")
            if value.strip()
        ]
        if "reze_native_standalone" not in values:
            values.append("reze_native_standalone")
        replacement = (
            f"{match.group(1)}ZMDetectCvar = " + ",".join(values)
        )
        text = text[: match.start()] + replacement + text[match.end() :]
    text = re.sub(
        r"(?mi)^(\s*)UnlockThinkFPS\s*=\s*\S+\s*$",
        r"\1UnlockThinkFPS = yes",
        text,
    )
    if not re.search(r"(?mi)^\s*UnlockThinkFPS\s*=", text):
        text = text.rstrip() + "\nUnlockThinkFPS = yes\n"
    with open(cfg_path, "w", encoding="utf-8") as fh:
        fh.write(text)


def ensure_amxx_module_enabled(modules_ini: str, module_name: str) -> None:
    """Uncomment or append a module entry in addons/amxmodx/configs/modules.ini."""
    if not os.path.isfile(modules_ini):
        return
    with open(modules_ini, "r", encoding="utf-8", errors="replace") as fh:
        lines = fh.read().splitlines()
    found_active = False
    new_lines: list[str] = []
    pat = re.compile(rf"^\s*;?\s*{re.escape(module_name)}\s*$")
    for line in lines:
        if pat.match(line):
            if not found_active:
                new_lines.append(module_name)
                found_active = True
            continue
        new_lines.append(line)
    if not found_active:
        new_lines.append(module_name)
    with open(modules_ini, "w", encoding="utf-8") as fh:
        fh.write("\n".join(new_lines) + "\n")


def find_rar_extractor() -> tuple[str, list[str]] | None:
    """Return the preferred extractor name and command prefix, or ``None``.

    7-Zip is preferred because older libarchive builds cannot decode every
    valid RAR filter.
    """
    if shutil.which("7z"):
        return ("7z", ["7z", "x", "-y"])
    if shutil.which("7za"):
        return ("7za", ["7za", "x", "-y"])
    if shutil.which("bsdtar"):
        return ("bsdtar", ["bsdtar", "-xf"])
    if shutil.which("unrar"):
        return ("unrar", ["unrar", "x", "-o+"])
    if shutil.which("unar"):
        return ("unar", ["unar", "-force-overwrite", "-no-directory", "-o"])
    return None


def extract_rar_archive(
    extractor: tuple[str, list[str]], archive_path: str, out_dir: str
) -> None:
    """Extract a RAR-like archive, trying supported extractor fallbacks before raising."""
    os.makedirs(out_dir, exist_ok=True)
    kind, _ = extractor

    def command(name: str) -> list[str]:
        if name == "unar":
            return ["unar", "-q", "-force-overwrite", "-o", out_dir, archive_path]
        if name == "bsdtar":
            return ["bsdtar", "-xf", archive_path, "-C", out_dir]
        if name in ("7z", "7za"):
            return [name, "x", "-y", archive_path, f"-o{out_dir}"]
        return ["unrar", "x", "-y", "-o+", archive_path, out_dir + os.sep]

    candidates = [kind]
    if kind in ("7z", "7za", "bsdtar"):
        candidates.extend(
            name
            for name in ("unar", "unrar", "bsdtar", "7z", "7za")
            if name != kind and shutil.which(name)
        )
    failures = []
    for candidate in candidates:
        res = subprocess.run(
            command(candidate), capture_output=True, text=True, check=False
        )
        if res.returncode == 0:
            return
        failures.append(
            f"{candidate} rc={res.returncode}: {res.stderr.strip()}"
        )
    if failures:
        hint = (
            " Install the RAR fallback (Debian/Ubuntu/WSL: "
            "sudo apt-get install -y unar) and rerun the installer."
        )
        raise RuntimeError(
            f"Failed extracting {os.path.basename(archive_path)} with "
            f"{', '.join(failures)}{hint}"
        )
