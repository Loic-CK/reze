// Dual-mode fuzz harness for native/src/bridge/nextclient_crypto.{h,cpp} and
// native/src/crypto_sha256.h.
//
// Standalone build (single line):
//   g++ -std=c++20 -O2 -Wall -Wextra -fsanitize=address,undefined -I native/src tests/fuzz/fuzz_nextclient_crypto.cpp native/src/bridge/nextclient_crypto.cpp -o build/fuzz_nextclient_crypto
//   ./build/fuzz_nextclient_crypto [input_file ...]   # reads stdin if no args
//
// libFuzzer build (single line):
//   clang++ -std=c++20 -O2 -DREZE_LIBFUZZER -fsanitize=fuzzer,address,undefined -I native/src tests/fuzz/fuzz_nextclient_crypto.cpp native/src/bridge/nextclient_crypto.cpp -o build/fuzz_nextclient_crypto

#include "bridge/nextclient_crypto.h"
#include "crypto_sha256.h"

#include <algorithm>
#include <array>
#include <cstddef>
#include <cstdint>
#include <cstdio>
#include <cstring>
#include <fstream>
#include <iostream>
#include <iterator>
#include <string>
#include <string_view>
#include <vector>

extern "C" int LLVMFuzzerTestOneInput(const uint8_t* data, size_t size) {
    constexpr size_t kMaxInputBytes = 256u * 1024u;
    if (size > kMaxInputBytes) {
        return 0;
    }

    static reze::nextclient::PublicKeyStore store;
    const uint8_t* safeData = (data && size > 0u) ? data : reinterpret_cast<const uint8_t*>("");
    const char* safeChars = reinterpret_cast<const char*>(safeData);
    const std::string_view sv(safeChars, size);

    // 1. SHA-256 over arbitrary bytes.
    const auto digest = reze::crypto::Sha256Raw(data, size);
    volatile uint8_t digestSink = digest[0];
    (void)digestSink;

    // 2. Constant-time comparison and HWID hex validation.
    const size_t half = size / 2u;
    (void)reze::nextclient::ConstantTimeEqual(safeData, safeData + half, half);
    (void)reze::nextclient::IsValidHwidHex(sv.substr(0u, std::min<size_t>(size, 128u)));

    // 3. PEM parser and key-version validation (cap PEM slice to keep fuzzing snappy).
    const std::string_view pemSlice = sv.substr(0u, std::min<size_t>(size, 8192u));
    reze::nextclient::Rsa2048PublicKey parsedKey{};
    (void)reze::nextclient::ParseRsaPublicKeyPem(pemSlice, parsedKey);
    // Use a fixed slot name so the static key store cannot grow unboundedly under libFuzzer.
    (void)store.AddKeyFromPem("fuzz-1", pemSlice);
    if (size > 0u && size <= 64u) {
        reze::nextclient::PublicKeyStore tmpStore;
        (void)tmpStore.AddKeyFromPem(std::string(sv), pemSlice);
    }

    // 4. Wire packet escaping / server hello encoding.
    const uint8_t s2cOp = (size > 0u && data) ? data[0] : 0u;
    const size_t wireLen = std::min<size_t>(size, 4096u);
    (void)reze::nextclient::EncodeNclmServerPacket(s2cOp, data, wireLen);
    (void)reze::nextclient::EncodeNclmServerHello(sv.substr(0u, std::min<size_t>(size, 128u)));

    // 5. Challenge response + RSA-2048 public op + HWID signature recovery.
    reze::nextclient::VerificationChallenge ch{};
    ch.keyVersion = "rsa-1";
    if (size > 0u && data) {
        const size_t copyLen = std::min<size_t>(size, reze::nextclient::kVerifPayloadBytes);
        std::memcpy(ch.nonce.data(), data, copyLen);
    }
    ch.hasNonce = true;
    ch.verified = true;
    (void)store.ValidateChallengeResponse(ch, data, size);

    std::string hwidOut;
    (void)store.RecoverHwid(ch, data, size, hwidOut);

    if (const reze::nextclient::Rsa2048PublicKey* key = store.Find("rsa-1")) {
        std::array<uint8_t, reze::nextclient::kRsaKeyBytes> rsaIn{};
        std::array<uint8_t, reze::nextclient::kRsaKeyBytes> rsaOut{};
        if (size > 0u && data) {
            const size_t n = std::min<size_t>(size, rsaIn.size());
            std::memcpy(rsaIn.data(), data, n);
        }
        (void)reze::nextclient::Rsa2048PublicOp(*key, rsaIn.data(), rsaOut.data());
        (void)reze::nextclient::RecoverHwidFromSignature(*key, rsaIn.data(), ch.nonce.data(), hwidOut);
    }

    return 0;
}

#ifndef REZE_LIBFUZZER
namespace {

bool ReadStream(std::istream& in, std::vector<uint8_t>& out) {
    out.clear();
    std::string buf((std::istreambuf_iterator<char>(in)), std::istreambuf_iterator<char>());
    out.assign(buf.begin(), buf.end());
    return !in.bad();
}

} // namespace

int main(int argc, char** argv) {
    std::vector<uint8_t> buf;
    if (argc <= 1) {
        if (!ReadStream(std::cin, buf)) {
            std::fprintf(stderr, "fuzz_nextclient_crypto: failed reading stdin\n");
            return 1;
        }
        return LLVMFuzzerTestOneInput(buf.data(), buf.size());
    }
    for (int i = 1; i < argc; ++i) {
        std::ifstream fh(argv[i], std::ios::binary);
        if (!fh.is_open() || !ReadStream(fh, buf)) {
            std::fprintf(stderr, "fuzz_nextclient_crypto: failed reading '%s'\n", argv[i]);
            return 1;
        }
        (void)LLVMFuzzerTestOneInput(buf.data(), buf.size());
    }
    return 0;
}
#endif
