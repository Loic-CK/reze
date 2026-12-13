#pragma once

/**
 * Pure C++20 NextClient RSA-2048 Handshake & HWID Signature Verification
 *
 * Zero external crypto library dependencies (no OpenSSL/libcrypto ABI coupling):
 *  - Official CS-NextClient RSA-2048 public keys (`rsa-1`..`rsa-6`) embedded,
 *    plus optional `.pem` reload from `addons/reze/configs/nextclient_pkeys/`.
 *  - EME-PKCS1-v1_5 encryption of 196-byte CSPRNG verification challenges.
 *  - Constant-time challenge verification and RSASSA-PKCS1-v1_5 signature
 *    recovery for 96-byte `hwid_hex[64] || SHA-256(nonce)[32]` HWID payloads.
 *  - Wire-exact `NclmSizeBufWriter` escaping for `SVC_SENDCVARVALUE` (57) S2C frames.
 */

#include <array>
#include <cstddef>
#include <cstdint>
#include <string>
#include <string_view>
#include <unordered_map>
#include <vector>

namespace reze::nextclient {

inline constexpr size_t kRsaKeyBytes = 256u;
inline constexpr size_t kVerifPayloadBytes = 196u;
inline constexpr size_t kVerifPayloadPaddedBytes = 256u;
inline constexpr size_t kVerifEncryptedBytes = 256u;
inline constexpr size_t kHwidHexBytes = 64u;
inline constexpr size_t kHwidNonceHashBytes = 32u;
inline constexpr size_t kHwidSignedMsgBytes = kHwidHexBytes + kHwidNonceHashBytes;
inline constexpr size_t kHwidSignatureBytes = 256u;

inline constexpr uint8_t kSvcNclMessage = 57u; // SVC_SENDCVARVALUE
inline constexpr const char* kServerHelloVersion = "1.6.0";

namespace s2c {
inline constexpr uint8_t kVerificationPayload = 0u;
inline constexpr uint8_t kServerHello = 1u;
} // namespace s2c

struct Rsa2048PublicKey {
    std::array<uint8_t, kRsaKeyBytes> modulus{};
    uint32_t exponent = 0u;
    bool valid = false;
};

struct VerificationChallenge {
    std::string keyVersion;
    std::array<uint8_t, kVerifPayloadBytes> nonce{};
    std::array<uint8_t, kVerifEncryptedBytes> encrypted{};
    bool hasNonce = false;
    bool hasEncrypted = false;
    bool verified = false;
};

bool ConstantTimeEqual(const uint8_t* a, const uint8_t* b, size_t len);
bool FillCsprngBytes(uint8_t* dst, size_t len);
bool IsValidHwidHex(std::string_view hwid);

bool ParseRsaPublicKeyPem(std::string_view pem, Rsa2048PublicKey& outKey);
bool Rsa2048PublicOp(const Rsa2048PublicKey& key, const uint8_t in[kRsaKeyBytes], uint8_t out[kRsaKeyBytes]);

bool EncryptVerificationChallenge(
    const Rsa2048PublicKey& key,
    const uint8_t nonce[kVerifPayloadBytes],
    uint8_t encryptedOut[kVerifEncryptedBytes]);

bool RecoverHwidFromSignature(
    const Rsa2048PublicKey& key,
    const uint8_t signature[kHwidSignatureBytes],
    const uint8_t nonce[kVerifPayloadBytes],
    std::string& hwidOut);

std::vector<uint8_t> EncodeNclmServerPacket(
    uint8_t s2cOp,
    const uint8_t* payload,
    size_t payloadLen);

std::vector<uint8_t> EncodeNclmServerHello(std::string_view version = kServerHelloVersion);

class PublicKeyStore {
public:
    PublicKeyStore();

    void LoadBuiltinKeys();
    int ReloadFromDirectory(const std::string& pkeysDir);
    bool AddKeyFromPem(const std::string& keyVersion, std::string_view pem);
    const Rsa2048PublicKey* Find(std::string_view keyVersion) const;
    size_t Size() const { return keys_.size(); }

    bool CreateChallenge(std::string_view keyVersion, VerificationChallenge& outChallenge) const;
    bool ValidateChallengeResponse(
        const VerificationChallenge& challenge,
        const uint8_t* received,
        size_t receivedLen) const;
    bool RecoverHwid(
        const VerificationChallenge& challenge,
        const uint8_t* signature,
        size_t signatureLen,
        std::string& hwidOut) const;

private:
    std::unordered_map<std::string, Rsa2048PublicKey> keys_;
};

} // namespace reze::nextclient
