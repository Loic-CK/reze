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

    def test_cpp_nextclient_der_and_pkcs1_negative_edge_cases(self):
        import base64
        import hashlib

        cxx = shutil.which("c++") or shutil.which("g++")
        openssl = shutil.which("openssl")
        node = shutil.which("node")
        self.assertIsNotNone(cxx, "C++ compiler is required")
        self.assertIsNotNone(openssl, "openssl CLI is required")
        self.assertIsNotNone(node, "Node.js is required")

        def der_len(n: int) -> bytes:
            if n < 128:
                return bytes([n])
            b = n.to_bytes((n.bit_length() + 7) // 8, "big")
            return bytes([0x80 | len(b)]) + b

        def tlv(tag: int, body: bytes, length_bytes: bytes | None = None) -> bytes:
            return bytes([tag]) + (der_len(len(body)) if length_bytes is None else length_bytes) + body

        def to_pem(der: bytes, label: str = "RSA PUBLIC KEY") -> str:
            b64 = base64.b64encode(der).decode("ascii")
            return f"-----BEGIN {label}-----\n{b64}\n-----END {label}-----\n"

        rsa_oid = tlv(0x06, bytes.fromhex("2a864886f70d010101"))
        good_mod = b"\x00" + bytes([0x85]) + (b"\x11" * 254) + bytes([0x01])
        good_exp = bytes.fromhex("010001")
        good_pkcs1 = tlv(0x30, tlv(0x02, good_mod) + tlv(0x02, good_exp))
        good_spki = tlv(0x30, tlv(0x30, rsa_oid + b"\x05\x00") + tlv(0x03, b"\x00" + good_pkcs1))

        # Construct malformed DER / Base64 / RSA PEM cases: (name, pem, expect_valid)
        b64_spki = base64.b64encode(good_spki).decode("ascii")
        cases: list[tuple[str, str, bool]] = [
            ("valid_spki", to_pem(good_spki, "PUBLIC KEY"), True),
            ("valid_pkcs1", to_pem(good_pkcs1, "RSA PUBLIC KEY"), True),
            ("valid_high_bit_exp", to_pem(tlv(0x30, tlv(0x02, good_mod) + tlv(0x02, b"\x00\x80\x00\x00\x01"))), True),
            # Truncated DER
            ("truncated_outer", to_pem(good_spki[:40], "PUBLIC KEY"), False),
            ("truncated_mod", to_pem(tlv(0x30, tlv(0x02, good_mod[:100]) + tlv(0x02, good_exp))), False),
            ("truncated_exp", to_pem(tlv(0x30, tlv(0x02, good_mod) + b"\x02\x03\x01\x00")), False),
            # Non-minimal / invalid DER lengths
            ("nonmin_short_len_exp", to_pem(tlv(0x30, tlv(0x02, good_mod) + tlv(0x02, good_exp, b"\x81\x03"))), False),
            ("nonmin_leading_zero_len", to_pem(tlv(0x30, tlv(0x02, good_mod, b"\x83\x00\x01\x01") + tlv(0x02, good_exp))), False),
            ("indefinite_len", to_pem(b"\x30\x80" + tlv(0x02, good_mod) + tlv(0x02, good_exp) + b"\x00\x00"), False),
            ("len_octets_gt4", to_pem(b"\x30\x85\x00\x00\x00\x01\x00"), False),
            # Trailing bytes & AlgorithmIdentifier strictness
            ("trailing_after_spki", to_pem(good_spki + b"\x00", "PUBLIC KEY"), False),
            ("trailing_inside_algid", to_pem(tlv(0x30, tlv(0x30, rsa_oid + b"\x05\x00\x00") + tlv(0x03, b"\x00" + good_pkcs1)), "PUBLIC KEY"), False),
            ("missing_algid_null", to_pem(tlv(0x30, tlv(0x30, rsa_oid) + tlv(0x03, b"\x00" + good_pkcs1)), "PUBLIC KEY"), False),
            ("trailing_inside_bitstr", to_pem(tlv(0x30, tlv(0x30, rsa_oid + b"\x05\x00") + tlv(0x03, b"\x00" + good_pkcs1 + b"\x00")), "PUBLIC KEY"), False),
            ("nonzero_unused_bits", to_pem(tlv(0x30, tlv(0x30, rsa_oid + b"\x05\x00") + tlv(0x03, b"\x01" + good_pkcs1)), "PUBLIC KEY"), False),
            ("trailing_inside_pkcs1", to_pem(tlv(0x30, tlv(0x02, good_mod) + tlv(0x02, good_exp) + b"\x00")), False),
            # Negative / non-canonical ASN.1 INTEGERs & bad modulus/exponent
            ("negative_mod_no_00", to_pem(tlv(0x30, tlv(0x02, good_mod[1:]) + tlv(0x02, good_exp))), False),
            ("double_00_mod", to_pem(tlv(0x30, tlv(0x02, b"\x00" + good_mod) + tlv(0x02, good_exp))), False),
            ("zero_mod", to_pem(tlv(0x30, tlv(0x02, b"\x00") + tlv(0x02, good_exp))), False),
            ("even_mod", to_pem(tlv(0x30, tlv(0x02, good_mod[:-1] + b"\x00") + tlv(0x02, good_exp))), False),
            ("short_mod_255", to_pem(tlv(0x30, tlv(0x02, b"\x00" + good_mod[2:]) + tlv(0x02, good_exp))), False),
            ("negative_exp_no_00", to_pem(tlv(0x30, tlv(0x02, good_mod) + tlv(0x02, b"\x80\x00\x00\x01"))), False),
            ("nonmin_00_exp", to_pem(tlv(0x30, tlv(0x02, good_mod) + tlv(0x02, b"\x00\x01\x00\x01"))), False),
            ("double_00_exp", to_pem(tlv(0x30, tlv(0x02, good_mod) + tlv(0x02, b"\x00\x00\x03"))), False),
            ("even_exp_2", to_pem(tlv(0x30, tlv(0x02, good_mod) + tlv(0x02, b"\x02"))), False),
            ("exp_1", to_pem(tlv(0x30, tlv(0x02, good_mod) + tlv(0x02, b"\x01"))), False),
            ("empty_exp", to_pem(tlv(0x30, tlv(0x02, good_mod) + tlv(0x02, b""))), False),
            # Base64 / PEM framing strictness
            ("b64_garbage_after_pad", f"-----BEGIN PUBLIC KEY-----\n{b64_spki}!\n-----END PUBLIC KEY-----\n", False),
            ("b64_extra_pad", f"-----BEGIN PUBLIC KEY-----\n{b64_spki}=\n-----END PUBLIC KEY-----\n", False),
            ("b64_truncated_group", f"-----BEGIN PUBLIC KEY-----\n{b64_spki[:-1]}\n-----END PUBLIC KEY-----\n", False),
            ("missing_end_marker", f"-----BEGIN PUBLIC KEY-----\n{b64_spki}\n", False),
        ]
        # Verify nonzero unused base64 pad bits are rejected when length % 3 != 0
        # len(good_spki) == 294 (divisible by 3); append 1 byte -> 295 bytes -> '==' padding
        b64_295 = base64.b64encode(good_spki + b"\x00").decode("ascii")
        assert b64_295.endswith("==")
        bad_pad_char = "B" if b64_295[-3] == "A" else "A"
        b64_bad_bits = b64_295[:-3] + bad_pad_char + "=="
        cases.append(("b64_nonzero_pad_bits", f"-----BEGIN PUBLIC KEY-----\n{b64_bad_bits}\n-----END PUBLIC KEY-----\n", False))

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

static std::string ReadText(const std::string& p) {
    std::ifstream in(p);
    return std::string(std::istreambuf_iterator<char>(in), {});
}

int main(int argc, char** argv) {
    using namespace reze::nextclient;
    assert(argc == 4);
    const std::string mode = argv[1];

    if (mode == "pem") {
        const std::string pem = ReadText(argv[2]);
        const bool expectValid = (std::string(argv[3]) == "1");
        Rsa2048PublicKey key{};
        const bool got = ParseRsaPublicKeyPem(pem, key);
        if (got != expectValid) {
            std::cerr << "PEM mismatch: expected " << expectValid << " got " << got << "\n";
            return 1;
        }
        return 0;
    }

    if (mode == "rsa_op") {
        // Test Rsa2048PublicOp rejects invalid modulus/exponent and input >= modulus
        const std::string pem = ReadText(argv[2]);
        Rsa2048PublicKey key{};
        assert(ParseRsaPublicKeyPem(pem, key));
        uint8_t out[kRsaKeyBytes]{};
        assert(!Rsa2048PublicOp(key, key.modulus.data(), out)); // input == modulus
        auto gt = key.modulus;
        gt[kRsaKeyBytes - 1u] |= 1u;
        if (gt == key.modulus) gt[kRsaKeyBytes - 2u] += 1u;
        assert(!Rsa2048PublicOp(key, gt.data(), out)); // input > modulus

        uint8_t zeroIn[kRsaKeyBytes]{};
        Rsa2048PublicKey bad = key;
        bad.modulus.fill(0u);
        assert(!Rsa2048PublicOp(bad, zeroIn, out)); // zero modulus
        bad = key;
        bad.modulus[kRsaKeyBytes - 1u] &= 0xFEu;
        assert(!Rsa2048PublicOp(bad, zeroIn, out)); // even modulus
        bad = key;
        bad.modulus[0] &= 0x7Fu;
        assert(!Rsa2048PublicOp(bad, zeroIn, out)); // short modulus (< 2^2047)
        bad = key;
        bad.exponent = 2u;
        assert(!Rsa2048PublicOp(bad, zeroIn, out)); // even exponent
        bad = key;
        bad.exponent = 1u;
        assert(!Rsa2048PublicOp(bad, zeroIn, out)); // exponent < 3
        return 0;
    }

    if (mode == "sig") {
        const auto pubPem = ReadText(argv[2]);
        const auto blob = ReadBin(argv[3]); // nonce[196] || sig[N] || expect[1]
        assert(blob.size() >= kVerifPayloadBytes + 1u);
        const bool expectValid = (blob.back() == 1u);
        const uint8_t* nonce = blob.data();
        const uint8_t* sig = blob.data() + kVerifPayloadBytes;
        const size_t sigLen = blob.size() - kVerifPayloadBytes - 1u;

        PublicKeyStore store;
        assert(store.AddKeyFromPem("neg-test", pubPem));
        VerificationChallenge ch{};
        ch.keyVersion = "neg-test";
        std::memcpy(ch.nonce.data(), nonce, kVerifPayloadBytes);
        ch.hasNonce = true;
        ch.verified = true;

        std::string hwid;
        const bool got = store.RecoverHwid(ch, sig, sigLen, hwid);
        if (got != expectValid) {
            std::cerr << "SIG mismatch: expected " << expectValid << " got " << got << "\n";
            return 1;
        }
        if (expectValid) assert(IsValidHwidHex(hwid));
        return 0;
    }
    return 2;
}
"""
        with tempfile.TemporaryDirectory() as tmpdir:
            tmp = Path(tmpdir)
            src = tmp / "neg_test.cpp"
            exe = tmp / "neg_test"
            src.write_text(harness_src, encoding="utf-8")
            comp = subprocess.run(
                [
                    cxx, "-std=c++20", "-Wall", "-Wextra", "-Wpedantic", "-Werror",
                    "-fsanitize=address,undefined", "-fno-omit-frame-pointer",
                    f"-I{ROOT / 'native' / 'src'}",
                    str(src),
                    str(ROOT / "native" / "src" / "bridge" / "nextclient_crypto.cpp"),
                    "-o", str(exe),
                ],
                cwd=ROOT, capture_output=True, text=True, timeout=30, check=False,
            )
            self.assertEqual(comp.returncode, 0, comp.stdout + comp.stderr)

            for name, pem, expect_valid in cases:
                pem_path = tmp / f"{name}.pem"
                pem_path.write_text(pem, encoding="utf-8")
                res = subprocess.run(
                    [str(exe), "pem", str(pem_path), "1" if expect_valid else "0"],
                    capture_output=True, text=True, timeout=10, check=False,
                )
                self.assertEqual(res.returncode, 0, f"{name}: {res.stdout}{res.stderr}")

            # Generate real RSA-2048 keypair to test raw PKCS#1 v1.5 type-1 negative cases
            priv_pem = tmp / "priv.pem"
            pub_pem = tmp / "pub.pem"
            subprocess.run(
                [openssl, "genpkey", "-algorithm", "RSA", "-pkeyopt", "rsa_keygen_bits:2048", "-out", str(priv_pem)],
                check=True, capture_output=True, text=True, timeout=30,
            )
            subprocess.run(
                [openssl, "pkey", "-in", str(priv_pem), "-pubout", "-out", str(pub_pem)],
                check=True, capture_output=True, text=True, timeout=15,
            )
            res = subprocess.run([str(exe), "rsa_op", str(pub_pem), "0"], capture_output=True, text=True, timeout=10, check=False)
            self.assertEqual(res.returncode, 0, res.stdout + res.stderr)

            nonce = bytes(range(196))
            digest = hashlib.sha256(nonce).digest()
            hwid_lower = ("0123456789abcdef" * 4).encode("ascii")
            hwid_upper = ("0123456789ABCDEF" * 4).encode("ascii")
            payload = hwid_lower + digest  # 96 bytes
            good_em = b"\x00\x01" + (b"\xFF" * 157) + b"\x00" + payload
            assert len(good_em) == 256

            em_cases: list[tuple[str, bytes, bool]] = [
                ("valid", good_em, True),
                ("valid_upper_hwid", b"\x00\x01" + (b"\xFF" * 157) + b"\x00" + hwid_upper + digest, True),
                ("wrong_block_type_02", b"\x00\x02" + (b"\xFF" * 157) + b"\x00" + payload, False),
                ("wrong_block_type_00", b"\x00\x00" + (b"\xFF" * 157) + b"\x00" + payload, False),
                ("bad_leading_byte", b"\x01\x01" + (b"\xFF" * 157) + b"\x00" + payload, False),
                ("fewer_than_8_ff", b"\x00\x01" + (b"\xFF" * 7) + b"\x00" + (b"\x00" * 150) + payload, False),
                ("non_ff_pad_byte", b"\x00\x01" + (b"\xFF" * 10) + b"\xFE" + (b"\xFF" * 146) + b"\x00" + payload, False),
                ("zero_in_pad", b"\x00\x01" + (b"\xFF" * 10) + b"\x00" + (b"\xFF" * 146) + b"\x00" + payload, False),
                ("missing_sep", b"\x00\x01" + (b"\xFF" * 158) + payload, False),
                ("trailing_extra_byte", b"\x00\x01" + (b"\xFF" * 156) + b"\x00" + payload + b"\x00", False),
                ("short_payload_95", b"\x00\x01" + (b"\xFF" * 158) + b"\x00" + payload[1:], False),
                ("bad_digest", b"\x00\x01" + (b"\xFF" * 157) + b"\x00" + hwid_lower + bytes([digest[0] ^ 1]) + digest[1:], False),
                ("non_hex_hwid", b"\x00\x01" + (b"\xFF" * 157) + b"\x00" + (b"z" * 64) + digest, False),
            ]

            for name, em, expect_valid in em_cases:
                em_path = tmp / f"em_{name}.bin"
                em_path.write_bytes(em)
                sign = subprocess.run(
                    [
                        node, "-e",
                        (
                            "const fs=require('fs'),c=require('crypto');"
                            "const sig=c.privateEncrypt("
                            "{key:fs.readFileSync(process.argv[1]),padding:c.constants.RSA_NO_PADDING},"
                            "fs.readFileSync(process.argv[2]));"
                            "process.stdout.write(sig);"
                        ),
                        str(priv_pem), str(em_path),
                    ],
                    check=True, capture_output=True, timeout=15,
                )
                blob_path = tmp / f"sig_{name}.bin"
                blob_path.write_bytes(nonce + sign.stdout + (b"\x01" if expect_valid else b"\x00"))
                res = subprocess.run([str(exe), "sig", str(pub_pem), str(blob_path)], capture_output=True, text=True, timeout=10, check=False)
                self.assertEqual(res.returncode, 0, f"{name}: {res.stdout}{res.stderr}")

            # Wrong signature lengths (255, 257)
            for bad_len in (255, 257):
                blob_path = tmp / f"sig_len_{bad_len}.bin"
                blob_path.write_bytes(nonce + (b"\x01" * bad_len) + b"\x00")
                res = subprocess.run([str(exe), "sig", str(pub_pem), str(blob_path)], capture_output=True, text=True, timeout=10, check=False)
                self.assertEqual(res.returncode, 0, f"len={bad_len}: {res.stdout}{res.stderr}")


if __name__ == "__main__":
    unittest.main()
