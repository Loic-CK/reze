#pragma once

/**
 * Pure C++20 SHA-256 (FIPS 180-4) shared across ReZE Native subsystems
 * (JS password/hash bindings and NextClient RSA HWID nonce verification).
 */

#include <array>
#include <bit>
#include <cstddef>
#include <cstdint>
#include <cstring>
#include <string_view>

namespace reze::crypto {

using Sha256State = std::array<uint32_t, 8>;

inline constexpr Sha256State kSha256InitialState{
    0x6a09e667u, 0xbb67ae85u, 0x3c6ef372u, 0xa54ff53au,
    0x510e527fu, 0x9b05688cu, 0x1f83d9abu, 0x5be0cd19u,
};

inline constexpr uint32_t Sha256Rotr(uint32_t x, uint32_t n) {
    return std::rotr(x, static_cast<int>(n & 31u));
}

inline void Sha256Transform(Sha256State& h, const uint8_t* block) {
    static constexpr std::array<uint32_t, 64> k{
        0x428a2f98u, 0x71374491u, 0xb5c0fbcfu, 0xe9b5dba5u, 0x3956c25bu, 0x59f111f1u, 0x923f82a4u, 0xab1c5ed5u,
        0xd807aa98u, 0x12835b01u, 0x243185beu, 0x550c7dc3u, 0x72be5d74u, 0x80deb1feu, 0x9bdc06a7u, 0xc19bf174u,
        0xe49b69c1u, 0xefbe4786u, 0x0fc19dc6u, 0x240ca1ccu, 0x2de92c6fu, 0x4a7484aau, 0x5cb0a9dcu, 0x76f988dau,
        0x983e5152u, 0xa831c66du, 0xb00327c8u, 0xbf597fc7u, 0xc6e00bf3u, 0xd5a79147u, 0x06ca6351u, 0x14292967u,
        0x27b70a85u, 0x2e1b2138u, 0x4d2c6dfcu, 0x53380d13u, 0x650a7354u, 0x766a0abbu, 0x81c2c92eu, 0x92722c85u,
        0xa2bfe8a1u, 0xa81a664bu, 0xc24b8b70u, 0xc76c51a3u, 0xd192e819u, 0xd6990624u, 0xf40e3585u, 0x106aa070u,
        0x19a4c116u, 0x1e376c08u, 0x2748774cu, 0x34b0bcb5u, 0x391c0cb3u, 0x4ed8aa4au, 0x5b9cca4fu, 0x682e6ff3u,
        0x748f82eeu, 0x78a5636fu, 0x84c87814u, 0x8cc70208u, 0x90befffau, 0xa4506cebu, 0xbef9a3f7u, 0xc67178f2u,
    };
    uint32_t w[64];
    for (int i = 0; i < 16; ++i) {
        const size_t base = static_cast<size_t>(i) * 4u;
        w[i] = (static_cast<uint32_t>(block[base + 0u]) << 24u) |
               (static_cast<uint32_t>(block[base + 1u]) << 16u) |
               (static_cast<uint32_t>(block[base + 2u]) << 8u) |
               static_cast<uint32_t>(block[base + 3u]);
    }
    for (int i = 16; i < 64; ++i) {
        const uint32_t s0 = Sha256Rotr(w[i - 15], 7u) ^ Sha256Rotr(w[i - 15], 18u) ^ (w[i - 15] >> 3u);
        const uint32_t s1 = Sha256Rotr(w[i - 2], 17u) ^ Sha256Rotr(w[i - 2], 19u) ^ (w[i - 2] >> 10u);
        w[i] = w[i - 16] + s0 + w[i - 7] + s1;
    }
    uint32_t a = h[0], b = h[1], c = h[2], d = h[3];
    uint32_t e = h[4], f = h[5], g = h[6], hh = h[7];
    for (int i = 0; i < 64; ++i) {
        const uint32_t s1 = Sha256Rotr(e, 6u) ^ Sha256Rotr(e, 11u) ^ Sha256Rotr(e, 25u);
        const uint32_t ch = (e & f) ^ (~e & g);
        const uint32_t t1 = hh + s1 + ch + k[i] + w[i];
        const uint32_t s0 = Sha256Rotr(a, 2u) ^ Sha256Rotr(a, 13u) ^ Sha256Rotr(a, 22u);
        const uint32_t maj = (a & b) ^ (a & c) ^ (b & c);
        const uint32_t t2 = s0 + maj;
        hh = g; g = f; f = e; e = d + t1;
        d = c; c = b; b = a; a = t1 + t2;
    }
    h[0] += a; h[1] += b; h[2] += c; h[3] += d;
    h[4] += e; h[5] += f; h[6] += g; h[7] += hh;
}

inline std::array<uint8_t, 32> Sha256Digest(const Sha256State& h) {
    std::array<uint8_t, 32> out{};
    for (int i = 0; i < 8; ++i) {
        const size_t base = static_cast<size_t>(i) * 4u;
        out[base + 0u] = static_cast<uint8_t>(h[i] >> 24u);
        out[base + 1u] = static_cast<uint8_t>(h[i] >> 16u);
        out[base + 2u] = static_cast<uint8_t>(h[i] >> 8u);
        out[base + 3u] = static_cast<uint8_t>(h[i]);
    }
    return out;
}

inline std::array<uint8_t, 32> Sha256Raw(const uint8_t* data, size_t len) {
    Sha256State h = kSha256InitialState;

    // Stream full 64-byte blocks directly to avoid heap allocation and
    // size_t overflow in (len + 9 + 63) on 32-bit targets.
    const size_t safeLen = data ? len : 0u;
    size_t off = 0u;
    while (safeLen - off >= 64u) {
        Sha256Transform(h, data + off);
        off += 64u;
    }

    uint8_t tail[64]{};
    const size_t rem = safeLen - off;
    if (rem > 0u) {
        std::memcpy(tail, data + off, rem);
    }
    tail[rem] = 0x80u;
    if (rem >= 56u) {
        Sha256Transform(h, tail);
        std::memset(tail, 0, sizeof(tail));
    }

    const uint64_t bitLen = static_cast<uint64_t>(safeLen) * 8ULL;
    for (int i = 0; i < 8; ++i) {
        tail[56 + i] = static_cast<uint8_t>((bitLen >> ((7 - i) * 8)) & 0xFFULL);
    }
    Sha256Transform(h, tail);
    return Sha256Digest(h);
}

inline std::array<uint8_t, 32> Sha256Raw(std::string_view input) {
    return Sha256Raw(reinterpret_cast<const uint8_t*>(input.data()), input.size());
}

} // namespace reze::crypto
