"""Optional installer dependency, RAR, YaPB, and AMXX helpers."""

from __future__ import annotations

import os
import re
import shutil
import subprocess


def patch_yapb_cfg(cfg_path: str) -> None:
    """Keep fresh YaPB idle on boot so ReZE native bots or manual yb add control population."""
    if not os.path.isfile(cfg_path):
        return
    with open(cfg_path, "r", encoding="utf-8", errors="replace") as fh:
        text = fh.read()
    text = re.sub(r'(?m)^yb_quota\s+"[^"]*"', 'yb_quota "0"', text)
    text = re.sub(r'(?m)^yb_join_after_player\s+"[^"]*"', 'yb_join_after_player "0"', text)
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
    """Prefer libarchive: unar cannot decode some checksum-verified model archives."""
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
    os.makedirs(out_dir, exist_ok=True)
    kind, _ = extractor
    if kind == "unar":
        cmd = ["unar", "-q", "-force-overwrite", "-o", out_dir, archive_path]
    elif kind == "bsdtar":
        cmd = ["bsdtar", "-xf", archive_path, "-C", out_dir]
    else:
        cmd = ["unrar", "x", "-y", "-o+", archive_path, out_dir + os.sep]
    res = subprocess.run(cmd, capture_output=True, text=True, check=False)
    if res.returncode != 0:
        hint = (
            " Install bsdtar (Debian/Ubuntu/WSL: sudo apt-get install libarchive-tools) "
            "and rerun the installer; unar cannot decode some valid RAR archives."
            if kind == "unar" else ""
        )
        raise RuntimeError(
            f"{kind} failed extracting {os.path.basename(archive_path)} (rc={res.returncode}): "
            f"{res.stderr.strip()}{hint}"
        )
