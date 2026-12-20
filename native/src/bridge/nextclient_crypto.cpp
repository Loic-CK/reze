#include "bridge/nextclient_crypto.h"
#include "crypto_sha256.h"

#include <algorithm>
#include <array>
#include <cctype>
#include <cerrno>
#include <cstring>
#include <fcntl.h>
#include <filesystem>
#include <fstream>
#include <sstream>
#include <system_error>
#include <unistd.h>

namespace reze::nextclient {
namespace {

constexpr size_t kLimbs = 64u; // 64 * 32 = 2048 bits
using BigUint = std::array<uint32_t, kLimbs>;

// Official CS-NextClient/NextClientServerApi RSA-2048 public keys (rsa-1..rsa-6).
struct BuiltinKeyEntry {
    const char* name;
    const char* pem;
};

constexpr BuiltinKeyEntry kBuiltinPublicKeys[] = {
    {
        "rsa-1",
        "-----BEGIN PUBLIC KEY-----\n"
        "MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEA3hcl4hEcY1SgE7Sui8Pu\n"
        "m0bq9phV1p0JHr3BPIaFDwgCbfbSFIh1v5Kn462gyUGj0u7urC2sw3EHWWrO0uar\n"
        "56sMRJNWP2tHRNrvsmmiIORGA93RZvqn88t4x8b6Y9pxoQvcntILepl4IaYKMIz1\n"
        "gyO21hsRi2P6wG2vGx1IXOmxRk5bVe+EfSeo2WuaedmMA/Iq9AtQ4y10gmOeBZTx\n"
        "DlvqWQtIxXBbaJNLSvge67c/+TcQSCsqYzDXfxJGiTSRU6e7Vl+eCTVYfXdKOT2n\n"
        "+vwQVwv4rbgVOFjYftB4fxk9eXPNyZ0bSvMbESm0LucJNpWqrTr5tYAxNfN3tmy3\n"
        "LQIDAQAB\n"
        "-----END PUBLIC KEY-----\n",
    },
    {
        "rsa-2",
        "-----BEGIN PUBLIC KEY-----\n"
        "MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEA3vnaxAdLn09erk3Mgwb3\n"
        "h26GmrRgfI3C5UVFAOfSlrO1LYUAnR+0dQPoqRhahyhZPtkDQW9PSxTbhJH/2867\n"
        "w9Pjx1EEMuvtExbWlvLyQCP9dlCaZmLn3d48klMbxl2Z5pg89Pk1kmhhPnIjJyge\n"
        "nwEJB8gvuhsSTpm4Vrs6XtpQ0cpv7CEXxEEzOpSa+gyz8Gt/0ymjCNRxlVybeuyQ\n"
        "nYfTvZu1wBsWW8xSBQ/NE5ERr06XpqbiQmGVcDHkea3z/0/SKNLhaqyf/uxuJYlh\n"
        "8UCuRx0ehVjv2rh9ft+GFOlQrbM47PamPM0W4wrjNqaaEnVLyHxX9/vFb4Dzom00\n"
        "dwIDAQAB\n"
        "-----END PUBLIC KEY-----\n",
    },
    {
        "rsa-3",
        "-----BEGIN PUBLIC KEY-----\n"
        "MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEA04jpfhnvM37dChFjvBsm\n"
        "Mrv93ayu6fATla5RfYcREzo4IL+horvqcNvn9FF5fAhctGwhjzUfv1ud1El7WgnD\n"
        "6JcN4x6vsqjtcpS+KYgov/snpydcdJeHi+WyCpJ29xaTi845V4iGphgKx4GE+k/X\n"
        "5KKKZh/IaTlkoMK8s9zzbxdp8bZ09E+xTeZRhNWQS4ymON00qDxVbyCIid9DSRKr\n"
        "Na0VU+qFcSVLLihh9snUpU6RjOk9YaFbuoOMwmjePHNDyzLeUwIZL0NWD9Jzk4aC\n"
        "ZH3UMTrjhkuoudoHNpiPVla0bbp9hgxthiWlVK39uQcUD3qjZo5tyg0waol/5Fjk\n"
        "FwIDAQAB\n"
        "-----END PUBLIC KEY-----\n",
    },
    {
        "rsa-4",
        "-----BEGIN PUBLIC KEY-----\n"
        "MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEApgv9kLWpNaccBpZrCOpp\n"
        "L7GAtM0U5njIYsGbgSe82PATsl6DeVX9J88ueBAvpP450HkmAc2Wgs9YGH803DZP\n"
        "YMptVO2nF/7eBZpoTD+aMgVywmIN9oW7ZlWyduHE0D4z6sXQO4Di0ZjaW6yZ0d6F\n"
        "kTtCNbL+rgIAPNJXNNVjCThdpzEKLRdFtEpWQjVK0hFiUCy52xDZLEPfaiVJNxBT\n"
        "x7gfUyAFiYHSVL5lvqfZMTE1c76p8wuMpTcw9LVbZApYh84DDq+JdPNfrHxLvyrh\n"
        "USkyp8vDHrXlBRWRQqd7qC1+IowXf4iYoNhbcY1N2ZfTP3iHd4+nWEzt5ngM7PZg\n"
        "OQIDAQAB\n"
        "-----END PUBLIC KEY-----\n",
    },
    {
        "rsa-5",
        "-----BEGIN PUBLIC KEY-----\n"
        "MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEAnzxaBx+LwM/LGCYzka47\n"
        "FyIVRRCdILjQ3csC/YQha3hcFhZDbmAKHILv2NMbhcmzJAbVMxWKn6e9ePIYZT8d\n"
        "NDZCURtqsBZsfKVZvjZwCQo8iKWr7czI+Rk9Yqoac3K9aIXVxWC2tAM5bxelAN2z\n"
        "xPJaLCEz/LBHn9rEkL5+jQNQjjO8YT7DoXKoE8+7lIgfq9KSUU5nGn1d8Hz4Zg9g\n"
        "Iyy9/copTXoY2sVvicm38tHlzIjDPspxCgc8h+AP7AR9NKSvxsArfH7q/gzbSnep\n"
        "xaWJ2GpWh4t/5WJ2hima79MzLKkTs4ij7x8IDtt47mVhndT0sjobSelADXL+DWZM\n"
        "SQIDAQAB\n"
        "-----END PUBLIC KEY-----\n",
    },
    {
        "rsa-6",
        "-----BEGIN PUBLIC KEY-----\n"
        "MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEAvK54MKJOnYPym88w7xj0\n"
        "hhxEm/ydVYRzBGu9BmBTDxSQTJPMpJXZDua3uFTNB0iSgkBQFS3pB8l9oKlPiJtb\n"
        "mVQO/CesvhTDKZfdEMq64shn1nIO0iBf9s1QFMeaE2pJY8KP9LzufsGIW+3c55wR\n"
        "Yd34Z/ge20InV6+X6ObGSrS1Ea5fyNWF09AHbwDFyUKFqgPEB4SUxMoCqnKQpVXN\n"
        "EtCNG7Joo9wopInoSs9rB6O3JyPnid8B9v60KtPqfRPAZ8oghazrbv2OeQwyhWPN\n"
        "d1fLWPoxL5WjPYrZV4JrYeUOwBk48cYkVPo+wW/+KeqmmMkf79fn7NyTBwC8TYQJ\n"
        "1QIDAQAB\n"
        "-----END PUBLIC KEY-----\n",
    },
};

BigUint FromBigEndian(const uint8_t bytes[kRsaKeyBytes]) {
    BigUint out{};
    for (size_t i = 0; i < kLimbs; ++i) {
        const size_t off = (kLimbs - 1u - i) * 4u;
        out[i] = (static_cast<uint32_t>(bytes[off + 0u]) << 24u) |
                 (static_cast<uint32_t>(bytes[off + 1u]) << 16u) |
                 (static_cast<uint32_t>(bytes[off + 2u]) << 8u) |
                 static_cast<uint32_t>(bytes[off + 3u]);
    }
    return out;
}

void ToBigEndian(const BigUint& v, uint8_t out[kRsaKeyBytes]) {
    for (size_t i = 0; i < kLimbs; ++i) {
        const size_t off = (kLimbs - 1u - i) * 4u;
        out[off + 0u] = static_cast<uint8_t>(v[i] >> 24u);
        out[off + 1u] = static_cast<uint8_t>(v[i] >> 16u);
        out[off + 2u] = static_cast<uint8_t>(v[i] >> 8u);
        out[off + 3u] = static_cast<uint8_t>(v[i]);
    }
}

int CompareBigUint(const BigUint& a, const BigUint& b) {
    for (size_t i = kLimbs; i > 0u; --i) {
        if (a[i - 1u] != b[i - 1u]) {
            return (a[i - 1u] > b[i - 1u]) ? 1 : -1;
        }
    }
    return 0;
}

void SubInPlace(BigUint& a, const BigUint& b) {
    uint64_t borrow = 0u;
    for (size_t i = 0; i < kLimbs; ++i) {
        const uint64_t ai = a[i];
        const uint64_t sub = static_cast<uint64_t>(b[i]) + borrow;
        a[i] = static_cast<uint32_t>(ai - sub);
        borrow = (ai < sub) ? 1u : 0u;
    }
}

uint32_t ComputeN0Inv(uint32_t n0) {
    uint32_t x = 1u;
    for (int i = 0; i < 5; ++i) {
        x *= 2u - n0 * x;
    }
    return static_cast<uint32_t>(0u - x);
}

BigUint ComputeR2ModN(const BigUint& n) {
    BigUint t{};
    t[0] = 1u;
    for (size_t bit = 0; bit < kLimbs * 64u; ++bit) {
        uint32_t carry = 0u;
        for (size_t i = 0; i < kLimbs; ++i) {
            const uint64_t shifted = (static_cast<uint64_t>(t[i]) << 1u) | carry;
            t[i] = static_cast<uint32_t>(shifted);
            carry = static_cast<uint32_t>(shifted >> 32u);
        }
        if (carry != 0u || CompareBigUint(t, n) >= 0) {
            SubInPlace(t, n);
        }
    }
    return t;
}

BigUint MontMul(const BigUint& a, const BigUint& b, const BigUint& n, uint32_t n0inv) {
    std::array<uint32_t, kLimbs + 2u> t{};
    for (size_t i = 0; i < kLimbs; ++i) {
        uint64_t carry = 0u;
        const uint64_t ai = a[i];
        for (size_t j = 0; j < kLimbs; ++j) {
            const uint64_t sum = static_cast<uint64_t>(t[j]) + ai * static_cast<uint64_t>(b[j]) + carry;
            t[j] = static_cast<uint32_t>(sum);
            carry = sum >> 32u;
        }
        const uint64_t s1 = static_cast<uint64_t>(t[kLimbs]) + carry;
        t[kLimbs] = static_cast<uint32_t>(s1);
        t[kLimbs + 1u] = static_cast<uint32_t>(s1 >> 32u);

        const uint64_t m = static_cast<uint32_t>(t[0] * n0inv);
        carry = (static_cast<uint64_t>(t[0]) + m * static_cast<uint64_t>(n[0])) >> 32u;
        for (size_t j = 1; j < kLimbs; ++j) {
            const uint64_t sum = static_cast<uint64_t>(t[j]) + m * static_cast<uint64_t>(n[j]) + carry;
            t[j - 1u] = static_cast<uint32_t>(sum);
            carry = sum >> 32u;
        }
        const uint64_t s2 = static_cast<uint64_t>(t[kLimbs]) + carry;
        t[kLimbs - 1u] = static_cast<uint32_t>(s2);
        t[kLimbs] = t[kLimbs + 1u] + static_cast<uint32_t>(s2 >> 32u);
        t[kLimbs + 1u] = 0u;
    }

    BigUint out{};
    for (size_t i = 0; i < kLimbs; ++i) {
        out[i] = t[i];
    }
    if (t[kLimbs] != 0u || CompareBigUint(out, n) >= 0) {
        SubInPlace(out, n);
    }
    return out;
}

int Base64Value(char c) {
    if (c >= 'A' && c <= 'Z') return c - 'A';
    if (c >= 'a' && c <= 'z') return 26 + (c - 'a');
    if (c >= '0' && c <= '9') return 52 + (c - '0');
    if (c == '+') return 62;
    if (c == '/') return 63;
    return -1;
}

bool DecodePemBody(std::string_view pem, std::vector<uint8_t>& derOut, bool& isSpkiOut) {
    derOut.clear();
    isSpkiOut = true;

    const char* beginMarker = "-----BEGIN PUBLIC KEY-----";
    const char* endMarker = "-----END PUBLIC KEY-----";
    size_t beginPos = pem.find(beginMarker);
    if (beginPos == std::string_view::npos) {
        beginMarker = "-----BEGIN RSA PUBLIC KEY-----";
        endMarker = "-----END RSA PUBLIC KEY-----";
        beginPos = pem.find(beginMarker);
        isSpkiOut = false;
    }
    if (beginPos == std::string_view::npos) return false;
    beginPos += std::strlen(beginMarker);

    const size_t endPos = pem.find(endMarker, beginPos);
    if (endPos == std::string_view::npos) return false;

    const std::string_view body = pem.substr(beginPos, endPos - beginPos);
    uint32_t accum = 0u;
    int bits = 0;
    int padCount = 0;
    for (char c : body) {
        if (std::isspace(static_cast<unsigned char>(c))) continue;
        if (c == '=') {
            if (padCount == 0) {
                if (bits == 2) {
                    if ((accum & 0x03u) != 0u) return false;
                } else if (bits == 4) {
                    if ((accum & 0x0Fu) != 0u) return false;
                } else {
                    return false;
                }
            }
            ++padCount;
            if (padCount > 2) return false;
            continue;
        }
        if (padCount > 0) return false;
        const int v = Base64Value(c);
        if (v < 0) return false;
        accum = (accum << 6u) | static_cast<uint32_t>(v);
        bits += 6;
        if (bits >= 8) {
            bits -= 8;
            derOut.push_back(static_cast<uint8_t>((accum >> bits) & 0xFFu));
        }
    }
    if (padCount == 0 && bits != 0) return false;
    if (padCount == 1 && bits != 2) return false;
    if (padCount == 2 && bits != 4) return false;
    return !derOut.empty();
}

struct DerReader {
    const uint8_t* data = nullptr;
    size_t size = 0u;
    size_t pos = 0u;

    bool ReadTlv(uint8_t expectedTag, DerReader& childOut) {
        if (pos >= size || data[pos] != expectedTag) return false;
        ++pos;
        if (pos >= size) return false;
        size_t len = data[pos++];
        if (len & 0x80u) {
            const size_t numOctets = len & 0x7Fu;
            if (numOctets == 0u || numOctets > 4u || numOctets > size - pos) return false;
            if (data[pos] == 0x00u) return false; // non-minimal long-form length (X.690 §10.1)
            len = 0u;
            for (size_t i = 0; i < numOctets; ++i) {
                len = (len << 8u) | static_cast<size_t>(data[pos++]);
            }
            if (len < 128u) return false; // must use short form for lengths < 128
        }
        if (len > size - pos) return false;
        childOut = DerReader{data + pos, len, 0u};
        pos += len;
        return true;
    }
};

// Validates a canonical positive DER INTEGER (X.690 §8.3.2 & §10.1) and
// strips the mandatory leading 0x00 sign byte when the magnitude MSB is set.
bool ReadCanonicalPositiveDerInt(const DerReader& r, const uint8_t*& outPtr, size_t& outLen) {
    if (r.size == 0u || (r.data[0] & 0x80u) != 0u) return false;
    outPtr = r.data;
    outLen = r.size;
    if (outPtr[0] == 0x00u) {
        if (outLen < 2u || (outPtr[1] & 0x80u) == 0u) return false;
        ++outPtr;
        --outLen;
    }
    return true;
}

bool ParsePkcs1RsaKey(DerReader seq, Rsa2048PublicKey& outKey) {
    DerReader modInt{}, expInt{};
    if (!seq.ReadTlv(0x02u, modInt) || !seq.ReadTlv(0x02u, expInt) || seq.pos != seq.size) {
        return false;
    }
    const uint8_t* modPtr = nullptr;
    size_t modLen = 0u;
    if (!ReadCanonicalPositiveDerInt(modInt, modPtr, modLen)) return false;
    if (modLen != kRsaKeyBytes) return false;
    if ((modPtr[0] & 0x80u) == 0u || (modPtr[kRsaKeyBytes - 1u] & 1u) == 0u) return false;

    const uint8_t* expPtr = nullptr;
    size_t expLen = 0u;
    if (!ReadCanonicalPositiveDerInt(expInt, expPtr, expLen)) return false;
    if (expLen == 0u || expLen > 4u) return false;
    uint32_t expVal = 0u;
    for (size_t i = 0; i < expLen; ++i) {
        expVal = (expVal << 8u) | static_cast<uint32_t>(expPtr[i]);
    }
    if (expVal < 3u || (expVal & 1u) == 0u) return false;

    std::memcpy(outKey.modulus.data(), modPtr, kRsaKeyBytes);
    outKey.exponent = expVal;
    outKey.valid = true;
    return true;
}

bool IsSafeKeyVersionName(std::string_view name) {
    if (name.empty() || name.size() > 32u) return false;
    for (char c : name) {
        const unsigned char uc = static_cast<unsigned char>(c);
        if (!std::isalnum(uc) && c != '-' && c != '_' && c != '.') return false;
    }
    return name.find("..") == std::string_view::npos;
}

} // namespace

bool ConstantTimeEqual(const uint8_t* a, const uint8_t* b, size_t len) {
    if (!a || !b) return false;
    uint8_t diff = 0u;
    for (size_t i = 0; i < len; ++i) {
        diff |= static_cast<uint8_t>(a[i] ^ b[i]);
    }
    return diff == 0u;
}

bool FillCsprngBytes(uint8_t* dst, size_t len) {
    if (!dst) return false;
    if (len == 0u) return true;
    const int fd = ::open("/dev/urandom", O_RDONLY);
    if (fd < 0) return false;
    size_t got = 0u;
    while (got < len) {
        const ssize_t n = ::read(fd, dst + got, len - got);
        if (n < 0) {
            if (errno == EINTR) continue;
            ::close(fd);
            return false;
        }
        if (n == 0) {
            ::close(fd);
            return false;
        }
        got += static_cast<size_t>(n);
    }
    ::close(fd);
    return true;
}

bool IsValidHwidHex(std::string_view hwid) {
    if (hwid.size() != kHwidHexBytes) return false;
    for (char c : hwid) {
        const bool isDigit = (c >= '0' && c <= '9');
        const bool isHexLower = (c >= 'a' && c <= 'f');
        if (!isDigit && !isHexLower) return false;
    }
    return true;
}

bool ParseRsaPublicKeyPem(std::string_view pem, Rsa2048PublicKey& outKey) {
    outKey = {};
    std::vector<uint8_t> der;
    bool isSpki = true;
    if (!DecodePemBody(pem, der, isSpki)) return false;

    DerReader root{der.data(), der.size(), 0u};
    DerReader outerSeq{};
    if (!root.ReadTlv(0x30u, outerSeq) || root.pos != root.size) return false;

    if (!isSpki) {
        return ParsePkcs1RsaKey(outerSeq, outKey);
    }

    // SubjectPublicKeyInfo: SEQUENCE { AlgorithmIdentifier, BIT STRING }
    DerReader algSeq{}, bitStr{};
    if (!outerSeq.ReadTlv(0x30u, algSeq) || !outerSeq.ReadTlv(0x03u, bitStr) ||
        outerSeq.pos != outerSeq.size) {
        return false;
    }
    // Check rsaEncryption OID (1.2.840.113549.1.1.1) and required NULL parameters (RFC 3279 §2.3.1).
    static constexpr uint8_t kRsaOid[] = {0x2Au, 0x86u, 0x48u, 0x86u, 0xF7u, 0x0Du, 0x01u, 0x01u, 0x01u};
    DerReader oid{}, algParams{};
    if (!algSeq.ReadTlv(0x06u, oid) || oid.size != sizeof(kRsaOid) ||
        std::memcmp(oid.data, kRsaOid, sizeof(kRsaOid)) != 0 ||
        !algSeq.ReadTlv(0x05u, algParams) || algParams.size != 0u ||
        algSeq.pos != algSeq.size) {
        return false;
    }
    if (bitStr.size < 2u || bitStr.data[0] != 0x00u) return false;

    DerReader inner{bitStr.data + 1u, bitStr.size - 1u, 0u};
    DerReader rsaSeq{};
    if (!inner.ReadTlv(0x30u, rsaSeq) || inner.pos != inner.size) return false;
    return ParsePkcs1RsaKey(rsaSeq, outKey);
}

bool Rsa2048PublicOp(const Rsa2048PublicKey& key, const uint8_t in[kRsaKeyBytes], uint8_t out[kRsaKeyBytes]) {
    if (!key.valid || !in || !out) return false;
    if (key.exponent < 3u || (key.exponent & 1u) == 0u) return false;

    const BigUint n = FromBigEndian(key.modulus.data());
    if ((n[0] & 1u) == 0u || (n[kLimbs - 1u] & 0x80000000u) == 0u) return false;

    const BigUint base = FromBigEndian(in);
    if (CompareBigUint(base, n) >= 0) return false;

    const uint32_t n0inv = ComputeN0Inv(n[0]);
    const BigUint r2 = ComputeR2ModN(n);
    const BigUint baseMont = MontMul(base, r2, n, n0inv);

    BigUint one{};
    one[0] = 1u;
    BigUint acc = MontMul(one, r2, n, n0inv);

    int highestBit = 31;
    while (highestBit > 0 && ((key.exponent >> highestBit) & 1u) == 0u) {
        --highestBit;
    }
    for (int bit = highestBit; bit >= 0; --bit) {
        acc = MontMul(acc, acc, n, n0inv);
        if ((key.exponent >> bit) & 1u) {
            acc = MontMul(acc, baseMont, n, n0inv);
        }
    }

    const BigUint result = MontMul(acc, one, n, n0inv);
    ToBigEndian(result, out);
    return true;
}

bool EncryptVerificationChallenge(
    const Rsa2048PublicKey& key,
    const uint8_t nonce[kVerifPayloadBytes],
    uint8_t encryptedOut[kVerifEncryptedBytes]) {
    if (!key.valid || !nonce || !encryptedOut) return false;

    // EME-PKCS1-v1_5: 0x00 || 0x02 || PS (57 non-zero random bytes) || 0x00 || M (196 bytes)
    constexpr size_t kPsLen = kRsaKeyBytes - 3u - kVerifPayloadBytes; // 57 >= 8
    uint8_t em[kRsaKeyBytes]{};
    em[0] = 0x00u;
    em[1] = 0x02u;

    size_t filled = 0u;
    uint8_t randBuf[64]{};
    while (filled < kPsLen) {
        if (!FillCsprngBytes(randBuf, sizeof(randBuf))) return false;
        for (size_t i = 0; i < sizeof(randBuf) && filled < kPsLen; ++i) {
            if (randBuf[i] != 0x00u) {
                em[2u + filled] = randBuf[i];
                ++filled;
            }
        }
    }
    em[2u + kPsLen] = 0x00u;
    std::memcpy(em + 3u + kPsLen, nonce, kVerifPayloadBytes);

    return Rsa2048PublicOp(key, em, encryptedOut);
}

bool RecoverHwidFromSignature(
    const Rsa2048PublicKey& key,
    const uint8_t signature[kHwidSignatureBytes],
    const uint8_t nonce[kVerifPayloadBytes],
    std::string& hwidOut) {
    hwidOut.clear();
    if (!key.valid || !signature || !nonce) return false;

    uint8_t em[kRsaKeyBytes]{};
    if (!Rsa2048PublicOp(key, signature, em)) return false;

    // Strict PKCS#1 v1.5 block type 1 unpadding for NextClient's raw
    // RSA_private_encrypt HWID payload (NOT RFC 8017 §8.2.2 DigestInfo):
    // 0x00 || 0x01 || 0xFF{>=8} || 0x00 || hwid_hex[64] || SHA-256(nonce)[32].
    // Fixed kHwidSignedMsgBytes (96) forces exactly 157 0xFF bytes and zero slack.
    if (em[0] != 0x00u || em[1] != 0x01u) return false;
    size_t sep = 2u;
    while (sep < kRsaKeyBytes && em[sep] == 0xFFu) {
        ++sep;
    }
    if (sep < 10u || sep >= kRsaKeyBytes || em[sep] != 0x00u) return false;

    const size_t msgOffset = sep + 1u;
    const size_t msgLen = kRsaKeyBytes - msgOffset;
    if (msgLen != kHwidSignedMsgBytes) return false;

    const std::array<uint8_t, 32> nonceHash = reze::crypto::Sha256Raw(nonce, kVerifPayloadBytes);
    if (!ConstantTimeEqual(em + msgOffset + kHwidHexBytes, nonceHash.data(), kHwidNonceHashBytes)) {
        return false;
    }

    std::string candidate(reinterpret_cast<const char*>(em + msgOffset), kHwidHexBytes);
    for (char& c : candidate) {
        c = static_cast<char>(std::tolower(static_cast<unsigned char>(c)));
    }
    if (!IsValidHwidHex(candidate)) return false;

    hwidOut = std::move(candidate);
    return true;
}

std::vector<uint8_t> EncodeNclmServerPacket(
    uint8_t s2cOp,
    const uint8_t* payload,
    size_t payloadLen) {
    // Matches CS-NextClient NclmSizeBufWriter:
    // raw = [SVC_NCL_MESSAGE (57), 'n','c','l','a', s2cOp, payload...]
    // escaped = escape({0x00 -> "^0", 0xFF -> "^m", '^' -> "^^"}) + trailing 0x00.
    std::vector<uint8_t> raw;
    raw.reserve(6u + payloadLen);
    raw.push_back(kSvcNclMessage);
    raw.push_back(static_cast<uint8_t>('n'));
    raw.push_back(static_cast<uint8_t>('c'));
    raw.push_back(static_cast<uint8_t>('l'));
    raw.push_back(static_cast<uint8_t>('a'));
    raw.push_back(s2cOp);
    if (payload && payloadLen > 0u) {
        raw.insert(raw.end(), payload, payload + payloadLen);
    }

    std::vector<uint8_t> escaped;
    escaped.reserve(raw.size() + 32u);
    for (uint8_t b : raw) {
        if (b == 0x00u) {
            escaped.push_back(static_cast<uint8_t>('^'));
            escaped.push_back(static_cast<uint8_t>('0'));
        } else if (b == 0xFFu) {
            escaped.push_back(static_cast<uint8_t>('^'));
            escaped.push_back(static_cast<uint8_t>('m'));
        } else if (b == static_cast<uint8_t>('^')) {
            escaped.push_back(static_cast<uint8_t>('^'));
            escaped.push_back(static_cast<uint8_t>('^'));
        } else {
            escaped.push_back(b);
        }
    }
    escaped.push_back(0x00u);
    return escaped;
}

std::vector<uint8_t> EncodeNclmServerHello(std::string_view version) {
    std::vector<uint8_t> payload(version.begin(), version.end());
    payload.push_back(0x00u); // NUL terminator matching SizeBufWriter::WriteString
    return EncodeNclmServerPacket(s2c::kServerHello, payload.data(), payload.size());
}

PublicKeyStore::PublicKeyStore() {
    LoadBuiltinKeys();
}

void PublicKeyStore::LoadBuiltinKeys() {
    keys_.clear();
    for (const auto& entry : kBuiltinPublicKeys) {
        AddKeyFromPem(entry.name, entry.pem);
    }
}

bool PublicKeyStore::AddKeyFromPem(const std::string& keyVersion, std::string_view pem) {
    if (!IsSafeKeyVersionName(keyVersion)) return false;
    Rsa2048PublicKey key{};
    if (!ParseRsaPublicKeyPem(pem, key)) return false;
    keys_[keyVersion] = key;
    return true;
}

int PublicKeyStore::ReloadFromDirectory(const std::string& pkeysDir) {
    LoadBuiltinKeys();
    if (pkeysDir.empty()) return static_cast<int>(keys_.size());

    std::error_code ec;
    const std::filesystem::path dirPath(pkeysDir);
    if (!std::filesystem::is_directory(dirPath, ec)) {
        return static_cast<int>(keys_.size());
    }

    const std::filesystem::path activeFile = dirPath / "active.txt";
    if (!std::filesystem::is_regular_file(activeFile, ec) ||
        std::filesystem::is_symlink(activeFile, ec)) {
        return static_cast<int>(keys_.size());
    }

    std::ifstream activeIn(activeFile);
    std::string line;
    while (std::getline(activeIn, line)) {
        while (!line.empty() && std::isspace(static_cast<unsigned char>(line.back()))) {
            line.pop_back();
        }
        size_t start = 0u;
        while (start < line.size() && std::isspace(static_cast<unsigned char>(line[start]))) {
            ++start;
        }
        line.erase(0u, start);
        if (line.empty() || line[0] == '#' || !IsSafeKeyVersionName(line)) continue;

        const std::filesystem::path pemPath = dirPath / (line + ".pem");
        if (!std::filesystem::is_regular_file(pemPath, ec) ||
            std::filesystem::is_symlink(pemPath, ec)) {
            continue;
        }
        const auto sz = std::filesystem::file_size(pemPath, ec);
        if (ec || sz == 0u || sz > 8192u) continue;

        std::ifstream pemIn(pemPath, std::ios::binary);
        if (!pemIn.is_open()) continue;
        std::ostringstream ss;
        ss << pemIn.rdbuf();
        AddKeyFromPem(line, ss.str());
    }
    return static_cast<int>(keys_.size());
}

const Rsa2048PublicKey* PublicKeyStore::Find(std::string_view keyVersion) const {
    auto it = keys_.find(std::string(keyVersion));
    if (it == keys_.end() || !it->second.valid) return nullptr;
    return &it->second;
}

bool PublicKeyStore::CreateChallenge(std::string_view keyVersion, VerificationChallenge& outChallenge) const {
    outChallenge = {};
    const Rsa2048PublicKey* key = Find(keyVersion);
    if (!key) return false;

    VerificationChallenge ch{};
    ch.keyVersion.assign(keyVersion.data(), keyVersion.size());
    if (!FillCsprngBytes(ch.nonce.data(), ch.nonce.size())) return false;
    if (!EncryptVerificationChallenge(*key, ch.nonce.data(), ch.encrypted.data())) return false;
    ch.hasNonce = true;
    ch.hasEncrypted = true;
    ch.verified = false;
    outChallenge = std::move(ch);
    return true;
}

bool PublicKeyStore::ValidateChallengeResponse(
    const VerificationChallenge& challenge,
    const uint8_t* received,
    size_t receivedLen) const {
    if (!challenge.hasNonce || !received || receivedLen != kVerifPayloadBytes) return false;
    return ConstantTimeEqual(received, challenge.nonce.data(), kVerifPayloadBytes);
}

bool PublicKeyStore::RecoverHwid(
    const VerificationChallenge& challenge,
    const uint8_t* signature,
    size_t signatureLen,
    std::string& hwidOut) const {
    hwidOut.clear();
    if (!challenge.verified || !challenge.hasNonce || !signature || signatureLen != kHwidSignatureBytes) {
        return false;
    }
    const Rsa2048PublicKey* key = Find(challenge.keyVersion);
    if (!key) return false;
    return RecoverHwidFromSignature(*key, signature, challenge.nonce.data(), hwidOut);
}

} // namespace reze::nextclient
