#!/usr/bin/env python3
"""Unit and schema contract tests for the NextClient Progressive UX addon."""

import json
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from tests.test_modder_phase2 import validate_against_json_schema  # noqa: E402


class NextClientTests(unittest.TestCase):
    def test_nextclient_addon_ux_xp_commands_and_sdk(self):
        node = shutil.which("node")
        self.assertIsNotNone(node, "Node.js is required for nextclient tests")
        proc = subprocess.run(
            [node, "--no-warnings", "tests/nextclient_test.mjs"],
            cwd=ROOT,
            capture_output=True,
            text=True,
            timeout=30,
            check=False,
        )
        self.assertEqual(proc.returncode, 0, proc.stdout + proc.stderr)
        self.assertIn("PASS: NextClient Progressive UX, Schemas & SDK", proc.stdout)

    def test_nextclient_verified_vip_and_hwid_bans(self):
        node = shutil.which("node")
        self.assertIsNotNone(node, "Node.js is required for nextclient tests")
        proc = subprocess.run(
            [node, "--no-warnings", "tests/nextclient_security_test.mjs"],
            cwd=ROOT,
            capture_output=True,
            text=True,
            timeout=30,
            check=False,
        )
        self.assertEqual(proc.returncode, 0, proc.stdout + proc.stderr)
        self.assertIn("PASS: NextClient Verified Free-VIP & HWID Bans", proc.stdout)

    def test_generated_json_schemas_include_nextclient_domain_and_map_overlay(self):
        schemas_dir = ROOT / "configs" / "schemas"
        core_schema = json.loads((schemas_dir / "core.schema.json").read_text(encoding="utf-8"))
        map_schema = json.loads((schemas_dir / "map.schema.json").read_text(encoding="utf-8"))

        self.assertIn("nextclient", core_schema.get("properties", {}))
        self.assertIn("nextclient", map_schema.get("properties", {}))

        valid_payload = {
            "nextclient": {
                "enabled": True,
                "welcome_message": True,
                "bonus_xp_mult": 1.15,
                "verified_free_vip_flags": "t",
                "hwid_bans_enabled": True,
                "cvar_sandbox": {"cl_minmodels": "0"},
                "boss_hud_sprite": {
                    "enabled": True,
                    "channel": 1,
                    "sprite": "sprites/reze_boss_hp.spr",
                    "x": 0.5,
                    "y": 0.12,
                    "scale_x": 1.0,
                    "scale_y": 1.0,
                    "alpha": 230,
                    "render_mode": 5,
                },
                "materia_hud_sprite": {
                    "enabled": True,
                    "channel": 2,
                    "sprite": "sprites/reze_materia_hud.spr",
                    "x": 0.03,
                    "y": 0.32,
                    "scale_x": 0.8,
                    "scale_y": 0.8,
                    "alpha": 210,
                    "render_mode": 5,
                },
                "private_assets": [
                    {
                        "path": "sprites/reze_boss_hp.spr",
                        "ncl_path": "sprites/nextclient/reze_boss_hp_hd.spr",
                        "replace": True,
                    }
                ],
            }
        }
        self.assertEqual(validate_against_json_schema(valid_payload, core_schema, "core"), [])
        self.assertEqual(validate_against_json_schema(valid_payload, map_schema, "map"), [])

        checked_in_path = ROOT / "configs" / "reze" / "nextclient.json"
        self.assertTrue(
            checked_in_path.is_file(),
            "tracked config missing: configs/reze/nextclient.json")
        checked_in = json.loads(checked_in_path.read_text(encoding="utf-8"))
        self.assertEqual(
            validate_against_json_schema({"nextclient": checked_in}, core_schema, "core"),
            [],
        )

        invalid_payload = {
            "nextclient": {
                "bonus_xp_mult": -1,
                "private_assets": [{"path": "", "replace": True}],
            }
        }
        core_errors = validate_against_json_schema(invalid_payload, core_schema, "core")
        self.assertTrue(any("< 0" in err for err in core_errors), core_errors)
        self.assertTrue(any("string must not be empty" in err for err in core_errors), core_errors)
        self.assertTrue(any("ncl_path: missing required key" in err for err in core_errors), core_errors)

    def test_cpp_nextclient_protocol_helpers(self):
        cxx = shutil.which("c++") or shutil.which("g++")
        self.assertIsNotNone(cxx, "C++ compiler is required for NextClient C++ helper tests")

        harness_src = r"""
#include "bridge/nextclient.h"
#include <cassert>
#include <cstdint>
#include <string>

int main() {
    using namespace reze::nextclient;

    int maj = -1, min = -1, pat = -1;
    assert(ParseSemVer("2.4.1", maj, min, pat) && maj == 2 && min == 4 && pat == 1);
    assert(ParseSemVer("2.4.0-rc1", maj, min, pat) && maj == 2 && min == 4 && pat == 0);
    assert(!ParseSemVer("01.2.3", maj, min, pat));
    assert(!ParseSemVer("", maj, min, pat));
    assert(!ParseSemVer("2.4", maj, min, pat));

    reze::engine::NextClientInfo v240{};
    v240.major = 2; v240.minor = 4; v240.patch = 0;
    assert(IsVersionAtLeast(v240, 2, 4, 0));

    reze::engine::NextClientInfo v239{};
    v239.major = 2; v239.minor = 3; v239.patch = 9;
    assert(!IsVersionAtLeast(v239, 2, 4, 0));

    reze::engine::NextClientInfo v300{};
    v300.major = 3; v300.minor = 0; v300.patch = 0;
    assert(IsVersionAtLeast(v300, 2, 4, 0));

    assert(LookupSandboxCvarId("cl_forwardspeed") == 0);
    assert(LookupSandboxCvarId("cl_minmodels") == 5);
    assert(LookupSandboxCvarId("CL_WEATHER") == 25);
    assert(LookupSandboxCvarId("hud_deathnotice_max") == 41);
    assert(LookupSandboxCvarId("unknown") == -1);

    const char digits[] = "123456789";
    const uint32_t crc = ComputeCrc32(reinterpret_cast<const uint8_t*>(digits), 9);
    assert(FormatCrc32Hex(crc) == "cbf43926");

    assert(IsValidRelativeAssetPath("sprites/reze_boss_hp.spr"));
    assert(!IsValidRelativeAssetPath(""));
    assert(!IsValidRelativeAssetPath("/abs"));
    assert(!IsValidRelativeAssetPath("../escape"));
    assert(!IsValidRelativeAssetPath("a\\b"));
    assert(!IsValidRelativeAssetPath("a:b"));

    assert(
        FormatPrivatePrecacheLine(true, "sprites/a.spr", "sprites/b.spr", crc, 9) ==
        "1:sprites/a.spr:sprites/b.spr:cbf43926:9"
    );
    return 0;
}
"""
        with tempfile.TemporaryDirectory() as tmpdir:
            tmp = Path(tmpdir)
            src_path = tmp / "test_nextclient_helpers.cpp"
            bin_path = tmp / "test_nextclient_helpers"
            src_path.write_text(harness_src, encoding="utf-8")

            comp = subprocess.run(
                [cxx, "-std=c++20", "-Wall", "-Wextra", f"-I{ROOT / 'native' / 'src'}", str(src_path), "-o", str(bin_path)],
                cwd=ROOT,
                capture_output=True,
                text=True,
                timeout=30,
                check=False,
            )
            self.assertEqual(comp.returncode, 0, comp.stdout + comp.stderr)

            run = subprocess.run(
                [str(bin_path)],
                cwd=ROOT,
                capture_output=True,
                text=True,
                timeout=10,
                check=False,
            )
            self.assertEqual(run.returncode, 0, run.stdout + run.stderr)

    def test_cpp_nextclient_rsa_challenge_and_hwid_interop_with_openssl(self):
        cxx = shutil.which("c++") or shutil.which("g++")
        openssl = shutil.which("openssl")
        self.assertIsNotNone(cxx, "C++ compiler is required")
        self.assertIsNotNone(openssl, "openssl CLI is required for RSA interop test")

        harness_src = r"""
#include "bridge/nextclient_crypto.h"
#include <cassert>
#include <cstring>
#include <fstream>
#include <iostream>
#include <string>
#include <vector>

static std::vector<uint8_t> ReadBin(const std::string& p) {
    std::ifstream in(p, std::ios::binary);
    return std::vector<uint8_t>(std::istreambuf_iterator<char>(in), {});
}

static void WriteBin(const std::string& p, const uint8_t* data, size_t len) {
    std::ofstream out(p, std::ios::binary | std::ios::trunc);
    out.write(reinterpret_cast<const char*>(data), static_cast<std::streamsize>(len));
}

int main(int argc, char** argv) {
    using namespace reze::nextclient;
    assert(argc >= 3);
    const std::string mode = argv[1];
    const std::string pkeysDir = argv[2];

    PublicKeyStore store;
    assert(store.Size() == 6);
    for (int i = 1; i <= 6; ++i) {
        assert(store.Find("rsa-" + std::to_string(i)) != nullptr);
    }

    // Verify S2C framing & escaping matches NclmSizeBufWriter
    const std::vector<uint8_t> hello = EncodeNclmServerHello("1.6.0");
    assert(hello.front() == kSvcNclMessage);
    assert(hello.back() == 0x00u);
    const uint8_t sampleRaw[4] = {0x00u, 0xFFu, static_cast<uint8_t>('^'), 0x41u};
    const std::vector<uint8_t> esc = EncodeNclmServerPacket(s2c::kVerificationPayload, sampleRaw, 4);
    assert(esc.front() == kSvcNclMessage);
    assert(esc.back() == 0x00u);
    // Body after [57,'n','c','l','a','^','0'] (since s2cOp==0 escapes to ^0) must contain ^0, ^m, ^^, A
    const std::string escStr(reinterpret_cast<const char*>(esc.data()), esc.size() - 1);
    assert(escStr.find("^0^0^m^^A") != std::string::npos);

    const int loaded = store.ReloadFromDirectory(pkeysDir);
    assert(loaded >= 7);
    assert(store.Find("test-rsa") != nullptr);

    if (mode == "make_challenge") {
        assert(argc == 5);
        VerificationChallenge ch{};
        assert(store.CreateChallenge("test-rsa", ch));
        assert(ch.hasNonce && ch.hasEncrypted && !ch.verified);
        assert(store.ValidateChallengeResponse(ch, ch.nonce.data(), ch.nonce.size()));
        auto bad = ch.nonce;
        bad[0] ^= 0x01u;
        assert(!store.ValidateChallengeResponse(ch, bad.data(), bad.size()));
        WriteBin(argv[3], ch.nonce.data(), ch.nonce.size());
        WriteBin(argv[4], ch.encrypted.data(), ch.encrypted.size());
        return 0;
    }

    if (mode == "verify_hwid") {
        assert(argc == 6);
        const auto nonce = ReadBin(argv[3]);
        const auto sig = ReadBin(argv[4]);
        const std::string expectedHwid = argv[5];
        assert(nonce.size() == kVerifPayloadBytes);
        assert(sig.size() == kHwidSignatureBytes);

        VerificationChallenge ch{};
        ch.keyVersion = "test-rsa";
        std::memcpy(ch.nonce.data(), nonce.data(), kVerifPayloadBytes);
        ch.hasNonce = true;
        ch.verified = false;

        std::string recovered;
        // Must reject before RSA handshake completes
        assert(!store.RecoverHwid(ch, sig.data(), sig.size(), recovered));

        ch.verified = true;
        assert(store.RecoverHwid(ch, sig.data(), sig.size(), recovered));
        assert(recovered == expectedHwid);

        // Tampered signature must fail
        auto badSig = sig;
        badSig[10] ^= 0x80u;
        assert(!store.RecoverHwid(ch, badSig.data(), badSig.size(), recovered));

        // Wrong nonce binding must fail
        ch.nonce[5] ^= 0x01u;
        assert(!store.RecoverHwid(ch, sig.data(), sig.size(), recovered));
        return 0;
    }

    return 2;
}
"""
        import hashlib

        with tempfile.TemporaryDirectory() as tmpdir:
            tmp = Path(tmpdir)
            pkeys = tmp / "pkeys"
            pkeys.mkdir()
            priv_pem = tmp / "priv.pem"
            pub_pem = pkeys / "test-rsa.pem"
            (pkeys / "active.txt").write_text("test-rsa\n", encoding="utf-8")

            subprocess.run(
                [openssl, "genpkey", "-algorithm", "RSA", "-pkeyopt", "rsa_keygen_bits:2048", "-out", str(priv_pem)],
                check=True, capture_output=True, text=True, timeout=30,
            )
            subprocess.run(
                [openssl, "pkey", "-in", str(priv_pem), "-pubout", "-out", str(pub_pem)],
                check=True, capture_output=True, text=True, timeout=15,
            )

            src_path = tmp / "test_ncl_crypto.cpp"
            bin_path = tmp / "test_ncl_crypto"
            src_path.write_text(harness_src, encoding="utf-8")
            comp = subprocess.run(
                [
                    cxx, "-std=c++20", "-Wall", "-Wextra",
                    f"-I{ROOT / 'native' / 'src'}",
                    str(src_path),
                    str(ROOT / "native" / "src" / "bridge" / "nextclient_crypto.cpp"),
                    "-o", str(bin_path),
                ],
                cwd=ROOT, capture_output=True, text=True, timeout=30, check=False,
            )
            self.assertEqual(comp.returncode, 0, comp.stdout + comp.stderr)

            # 1. Server creates RSA-PKCS#1 v1.5 challenge -> OpenSSL client decrypts exact 196-byte nonce
            nonce_file = tmp / "nonce.bin"
            enc_file = tmp / "enc.bin"
            dec_file = tmp / "dec.bin"
            res = subprocess.run(
                [str(bin_path), "make_challenge", str(pkeys), str(nonce_file), str(enc_file)],
                capture_output=True, text=True, timeout=15, check=False,
            )
            self.assertEqual(res.returncode, 0, res.stdout + res.stderr)

            dec = subprocess.run(
                [
                    openssl, "pkeyutl", "-decrypt",
                    "-inkey", str(priv_pem),
                    "-pkeyopt", "rsa_padding_mode:pkcs1",
                    "-in", str(enc_file),
                    "-out", str(dec_file),
                ],
                capture_output=True, text=True, timeout=15, check=False,
            )
            self.assertEqual(dec.returncode, 0, dec.stdout + dec.stderr)
            nonce_bytes = nonce_file.read_bytes()
            self.assertEqual(len(nonce_bytes), 196)
            self.assertEqual(dec_file.read_bytes(), nonce_bytes)

            # 2. Client signs 96-byte (hwid_hex || sha256(nonce)) via OpenSSL RSA_private_encrypt
            #    (Node crypto.privateEncrypt with RSA_PKCS1_PADDING) -> C++ recovers exact HWID
            node = shutil.which("node")
            self.assertIsNotNone(node, "Node.js is required for RSA_private_encrypt interop test")
            expected_hwid = "0123456789abcdef" * 4
            signed_msg = expected_hwid.encode("ascii") + hashlib.sha256(nonce_bytes).digest()
            self.assertEqual(len(signed_msg), 96)
            msg_file = tmp / "hwid_msg.bin"
            sig_file = tmp / "hwid_sig.bin"
            msg_file.write_bytes(signed_msg)

            sign = subprocess.run(
                [
                    node,
                    "-e",
                    (
                        "const fs=require('fs'),c=require('crypto');"
                        "const sig=c.privateEncrypt("
                        "{key:fs.readFileSync(process.argv[1]),padding:c.constants.RSA_PKCS1_PADDING},"
                        "fs.readFileSync(process.argv[2]));"
                        "fs.writeFileSync(process.argv[3],sig);"
                    ),
                    str(priv_pem),
                    str(msg_file),
                    str(sig_file),
                ],
                capture_output=True, text=True, timeout=15, check=False,
            )
            self.assertEqual(sign.returncode, 0, sign.stdout + sign.stderr)

            ver = subprocess.run(
                [str(bin_path), "verify_hwid", str(pkeys), str(nonce_file), str(sig_file), expected_hwid],
                capture_output=True, text=True, timeout=15, check=False,
            )
            self.assertEqual(ver.returncode, 0, ver.stdout + ver.stderr)


if __name__ == "__main__":
    unittest.main()
