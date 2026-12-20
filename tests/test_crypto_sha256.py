#!/usr/bin/env python3
"""Standalone NIST FIPS 180-4 SHA-256 Known Answer Tests for crypto_sha256.h."""

import hashlib
from pathlib import Path
import shutil
import subprocess
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[1]

KAT_HARNESS = r"""
#include "crypto_sha256.h"

#include <array>
#include <cassert>
#include <cstdint>
#include <iomanip>
#include <sstream>
#include <string>
#include <string_view>

static std::string Hex(const std::array<uint8_t, 32>& d) {
    std::ostringstream oss;
    oss << std::hex << std::setfill('0');
    for (uint8_t b : d) {
        oss << std::setw(2) << static_cast<unsigned>(b);
    }
    return oss.str();
}

static void Check(std::string_view msg, const char* expected) {
    const std::string got = Hex(reze::crypto::Sha256Raw(msg));
    assert(got == expected);
}

int main() {
    // 1. Empty string
    Check("", "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855");
    // 2. "abc" (FIPS 180-4 B.1)
    Check("abc", "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
    // 3. 55-byte boundary (single block, 0 zero-padding bytes)
    Check(std::string(55, 'a'),
          "9f4390f8d30c2dd92ec9f095b65e2b9ae9b0a925a5258e241c9f1e910f734318");
    // 4. 56-byte / 448-bit boundary (forces second padding block)
    Check(std::string(56, 'a'),
          "b35439a4ac6f0948b6d6f9e3c6af0f5f590ce20f1bde7090ef7970686ec6738a");
    // 5. 63, 64, 128-byte block boundaries
    Check(std::string(63, 'b'),
          "94e419fabac7f930810f9636354042f8c1426d2f834d4ab65c93dc1e69326b13");
    Check(std::string(64, 'b'),
          "a0fab1377f49a759b57f63318262ebe89fabfc990e8e93ceac2984561482b9d4");
    Check(std::string(128, 'c'),
          "e5dc28d67309c1f3b41b160e5e06c7881007cde8f74949c9cf6c890ad1bdd032");
    // 6. 896-bit two-block vector (FIPS 180-4 B.2)
    Check("abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq",
          "248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1");
    // 7. 1,000,000 x 'a' (FIPS 180-4 B.3)
    Check(std::string(1000000u, 'a'),
          "cdc76e5c9914fb9281a1c7e284d73e67f1809a48a497200e046d39ccc7112cd0");

    // 8. Null pointer handling (must never dereference or hash nonzero bitLen)
    assert(Hex(reze::crypto::Sha256Raw(nullptr, 0u)) ==
           "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855");
    assert(Hex(reze::crypto::Sha256Raw(nullptr, 16u)) ==
           "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855");

    // 9. Boundary shift counts on Sha256Rotr must be UB-free
    assert(reze::crypto::Sha256Rotr(0x12345678u, 0u) == 0x12345678u);
    assert(reze::crypto::Sha256Rotr(0x12345678u, 32u) == 0x12345678u);
    assert(reze::crypto::Sha256Rotr(0x00000001u, 1u) == 0x80000000u);
    return 0;
}
"""


class CryptoSha256KatTests(unittest.TestCase):
    def test_expected_boundary_digests_match_python_hashlib(self):
        self.assertEqual(
            hashlib.sha256(b"a" * 55).hexdigest(),
            "9f4390f8d30c2dd92ec9f095b65e2b9ae9b0a925a5258e241c9f1e910f734318",
        )
        self.assertEqual(
            hashlib.sha256(b"a" * 56).hexdigest(),
            "b35439a4ac6f0948b6d6f9e3c6af0f5f590ce20f1bde7090ef7970686ec6738a",
        )
        self.assertEqual(
            hashlib.sha256(b"b" * 63).hexdigest(),
            "94e419fabac7f930810f9636354042f8c1426d2f834d4ab65c93dc1e69326b13",
        )
        self.assertEqual(
            hashlib.sha256(b"b" * 64).hexdigest(),
            "a0fab1377f49a759b57f63318262ebe89fabfc990e8e93ceac2984561482b9d4",
        )
        self.assertEqual(
            hashlib.sha256(b"c" * 128).hexdigest(),
            "e5dc28d67309c1f3b41b160e5e06c7881007cde8f74949c9cf6c890ad1bdd032",
        )

    def _compile_and_run(self, extra_flags):
        cxx = shutil.which("g++") or shutil.which("c++")
        self.assertIsNotNone(cxx, "C++ compiler is required for SHA-256 KAT tests")
        with tempfile.TemporaryDirectory() as tmpdir:
            tmp = Path(tmpdir)
            src = tmp / "sha256_kat.cpp"
            exe = tmp / "sha256_kat"
            src.write_text(KAT_HARNESS, encoding="utf-8")
            cmd = [
                cxx,
                "-std=c++20",
                "-Wall",
                "-Wextra",
                "-Wpedantic",
                "-Werror",
                f"-I{ROOT / 'native' / 'src'}",
                *extra_flags,
                str(src),
                "-o",
                str(exe),
            ]
            comp = subprocess.run(cmd, cwd=ROOT, capture_output=True, text=True, timeout=30, check=False)
            self.assertEqual(comp.returncode, 0, comp.stdout + comp.stderr)
            run = subprocess.run([str(exe)], cwd=ROOT, capture_output=True, text=True, timeout=30, check=False)
            self.assertEqual(run.returncode, 0, run.stdout + run.stderr)

    def test_fips_180_4_kat_native_with_sanitizers(self):
        self._compile_and_run(["-fsanitize=address,undefined", "-fno-omit-frame-pointer"])

    def test_fips_180_4_kat_i386(self):
        cxx = shutil.which("g++") or shutil.which("c++")
        self.assertIsNotNone(cxx)
        probe = subprocess.run(
            [cxx, "-m32", "-x", "c++", "-", "-o", "/dev/null"],
            input="int main(){return 0;}",
            capture_output=True,
            text=True,
            timeout=10,
            check=False,
        )
        if probe.returncode != 0:
            self.skipTest("32-bit (-m32) toolchain not available")
        self._compile_and_run(["-m32"])


if __name__ == "__main__":
    unittest.main()
