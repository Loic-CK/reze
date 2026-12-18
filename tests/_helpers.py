"""Shared helpers for ReZE Python unit tests."""

from __future__ import annotations

import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[1]


def m32_supported() -> bool:
    """Probe whether g++ can build and run 32-bit C++20 binaries on this host."""
    if sys.platform != "linux":
        return False
    probe = '#include <string>\nint main() { std::string s = "x"; return s.size() == 1 ? 0 : 1; }\n'
    try:
        with tempfile.TemporaryDirectory() as tmp:
            src = Path(tmp) / "probe.cpp"
            exe = Path(tmp) / "probe"
            src.write_text(probe, encoding="utf-8")
            cc = subprocess.run(
                ["g++", "-m32", "-std=c++20", str(src), "-o", str(exe)],
                capture_output=True,
                text=True,
            )
            if cc.returncode != 0:
                return False
            return subprocess.run([str(exe)], capture_output=True).returncode == 0
    except OSError:
        return False


def run_node_mjs(
    script_path: str | Path,
    *args: str,
    cwd: str | Path | None = None,
    env: dict[str, str] | None = None,
    timeout: int = 30,
    experimental_vm_modules: bool = True,
) -> subprocess.CompletedProcess[str]:
    """Run a Node.js ES module test script and return the CompletedProcess."""
    node = shutil.which("node")
    if node is None:
        raise AssertionError(f"Node.js is required to run {script_path}")
    cmd = [node, "--no-warnings"]
    if experimental_vm_modules:
        cmd.append("--experimental-vm-modules")
    cmd.append(str(script_path))
    cmd.extend(args)
    return subprocess.run(
        cmd,
        cwd=REPO_ROOT if cwd is None else cwd,
        env=env,
        capture_output=True,
        text=True,
        timeout=timeout,
        check=False,
    )
