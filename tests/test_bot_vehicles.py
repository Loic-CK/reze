#!/usr/bin/env python3
"""Unit tests for helicopter/vehicle bot combat, settling, and train unblock."""

import os
import shutil
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[1]
NATIVE_SRC = REPO_ROOT / "native" / "src"
TRAIN_UNBLOCK_CPP = NATIVE_SRC / "bridge" / "train_unblock.cpp"
TRAIN_TEST_CPP = REPO_ROOT / "tests" / "train_unblock_host_test.cpp"


def _resolve_sdk_dir() -> Path | None:
    env_sdk = os.environ.get("REZE_SDK_ROOT", "").strip()
    if env_sdk:
        p = Path(env_sdk)
        return p if p.is_dir() else None
    local_sdk = REPO_ROOT / "sdk"
    if local_sdk.is_dir():
        return local_sdk
    try:
        res = subprocess.run(
            ["git", "-C", str(REPO_ROOT), "rev-parse", "--git-common-dir"],
            capture_output=True,
            text=True,
            check=True,
        )
        common = res.stdout.strip()
        common_path = Path(common) if os.path.isabs(common) else (REPO_ROOT / common)
        main_sdk = common_path.resolve().parent / "sdk"
        if main_sdk.is_dir():
            return main_sdk
    except (OSError, subprocess.CalledProcessError):
        pass
    return None


def _m32_supported() -> bool:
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


class BotVehiclesTest(unittest.TestCase):
    def test_js_vehicle_boarding_and_combat(self):
        node = shutil.which("node")
        self.assertIsNotNone(node, "Node.js is required for JS vehicle boarding tests")
        res = subprocess.run(
            [node, "--no-warnings", "--experimental-vm-modules", "tests/yapb_vehicle_boarding_test.mjs"],
            cwd=REPO_ROOT,
            capture_output=True,
            text=True,
            timeout=30,
        )
        self.assertEqual(res.returncode, 0, res.stdout + res.stderr)
        self.assertIn("PASS: YaPB escape vehicle boarding", res.stdout)

    def test_cpp_train_unblock_cabin_nudge_and_semiclip(self):
        """Run C++ host test; REZE_REQUIRE_SDK_TESTS=1 turns missing SDK or g++ -m32 into failures."""
        require_sdk = os.environ.get("REZE_REQUIRE_SDK_TESTS") == "1"

        def _missing(msg: str) -> None:
            if require_sdk:
                self.fail(
                    f"REZE_REQUIRE_SDK_TESTS=1 but {msg} "
                    "(set REZE_SDK_ROOT or install SDK headers and g++ -m32 multilib)"
                )
            self.skipTest(msg)

        if shutil.which("g++") is None:
            _missing("g++ not available")
        sdk_dir = _resolve_sdk_dir()
        if sdk_dir is None or not (sdk_dir / "metamod-r" / "meta_api.h").is_file():
            _missing("HLSDK/Metamod/ReHLDS SDK headers not available")

        m32_ok = _m32_supported()
        if require_sdk and not m32_ok:
            _missing("g++ -m32 32-bit Linux compilation not available")

        rehlds_dir = sdk_dir / "rehlds"
        metamod_dir = sdk_dir / "metamod-r"
        flags = [
            "g++",
            "-std=c++20",
            "-Wall",
            "-Wextra",
            "-Wno-unknown-pragmas",
            "-Wno-unused-parameter",
        ]
        if m32_ok:
            flags.append("-m32")

        includes = [
            "-I",
            str(NATIVE_SRC),
            "-isystem",
            str(metamod_dir),
            "-isystem",
            str(rehlds_dir / "common"),
            "-isystem",
            str(rehlds_dir / "dlls"),
            "-isystem",
            str(rehlds_dir / "engine"),
            "-isystem",
            str(rehlds_dir / "pm_shared"),
            "-isystem",
            str(rehlds_dir / "public" / "rehlds"),
            "-isystem",
            str(rehlds_dir / "public"),
        ]

        with tempfile.TemporaryDirectory() as tmp:
            exe = Path(tmp) / "train_unblock_host_test"
            cmd = (
                flags
                + includes
                + [str(TRAIN_TEST_CPP), str(TRAIN_UNBLOCK_CPP), "-o", str(exe)]
            )
            cc = subprocess.run(cmd, capture_output=True, text=True)
            self.assertEqual(cc.returncode, 0, f"Compile failed:\n{cc.stdout}\n{cc.stderr}")

            run = subprocess.run([str(exe)], capture_output=True, text=True, timeout=30)
            self.assertEqual(run.returncode, 0, f"Test binary failed:\n{run.stdout}\n{run.stderr}")
            self.assertIn("ALL PASS", run.stdout)


if __name__ == "__main__":
    unittest.main()
