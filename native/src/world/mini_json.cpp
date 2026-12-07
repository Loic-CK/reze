#include "world/mini_json.h"

#include <cctype>
#include <cstdint>
#include <fstream>
#include <sstream>

namespace reze::json {
namespace {

constexpr int kMaxJsonDepth = 64;

unsigned char ToLowerByte(char c) {
    return static_cast<unsigned char>(std::tolower(static_cast<unsigned char>(c)));
}

void AppendUtf8(uint32_t cp, std::string& out) {
    if (cp <= 0x7Fu) {
        out.push_back(static_cast<char>(cp));
    } else if (cp <= 0x7FFu) {
        out.push_back(static_cast<char>(0xC0u | (cp >> 6)));
        out.push_back(static_cast<char>(0x80u | (cp & 0x3Fu)));
    } else if (cp <= 0xFFFFu) {
        out.push_back(static_cast<char>(0xE0u | (cp >> 12)));
        out.push_back(static_cast<char>(0x80u | ((cp >> 6) & 0x3Fu)));
        out.push_back(static_cast<char>(0x80u | (cp & 0x3Fu)));
    } else if (cp <= 0x10FFFFu) {
        out.push_back(static_cast<char>(0xF0u | (cp >> 18)));
        out.push_back(static_cast<char>(0x80u | ((cp >> 12) & 0x3Fu)));
        out.push_back(static_cast<char>(0x80u | ((cp >> 6) & 0x3Fu)));
        out.push_back(static_cast<char>(0x80u | (cp & 0x3Fu)));
    }
}

class JsonParser {
public:
    explicit JsonParser(std::string_view src) : src_(src) {
        if (src_.size() >= 3 &&
            static_cast<unsigned char>(src_[0]) == 0xEF &&
            static_cast<unsigned char>(src_[1]) == 0xBB &&
            static_cast<unsigned char>(src_[2]) == 0xBF) {
            pos_ = 3;
        }
    }

    bool ParseRoot(JsonValue& out, std::string& err) {
        SkipWs();
        if (!ParseValue(out, 0, err)) return false;
        SkipWs();
        return (pos_ == src_.size()) || Fail(err, "trailing characters after JSON root");
    }

private:
    std::string_view src_;
    size_t pos_ = 0;

    static bool Fail(std::string& err, const char* msg) {
        err = msg;
        return false;
    }

    void SkipWs() {
        while (pos_ < src_.size()) {
            const char c = src_[pos_];
            if (c != ' ' && c != '\t' && c != '\r' && c != '\n') break;
            ++pos_;
        }
    }

    bool MatchLiteral(std::string_view lit) {
        if (src_.substr(pos_, lit.size()) != lit) return false;
        pos_ += lit.size();
        return true;
    }

    bool ConsumeDigits() {
        const size_t start = pos_;
        while (pos_ < src_.size() && std::isdigit(static_cast<unsigned char>(src_[pos_]))) {
            ++pos_;
        }
        return pos_ > start;
    }

    bool ParseHex4(uint32_t& out) {
        if (pos_ + 4 > src_.size()) return false;
        uint32_t val = 0;
        for (int i = 0; i < 4; ++i) {
            const char c = src_[pos_++];
            val <<= 4;
            if (c >= '0' && c <= '9') val |= static_cast<uint32_t>(c - '0');
            else if (c >= 'a' && c <= 'f') val |= static_cast<uint32_t>(c - 'a' + 10);
            else if (c >= 'A' && c <= 'F') val |= static_cast<uint32_t>(c - 'A' + 10);
            else return false;
        }
        out = val;
        return true;
    }

    bool ParseString(std::string& out, std::string& err) {
        if (pos_ >= src_.size() || src_[pos_] != '"') return Fail(err, "expected string");
        ++pos_;
        out.clear();
        while (pos_ < src_.size()) {
            const unsigned char uc = static_cast<unsigned char>(src_[pos_++]);
            if (uc == '"') return true;
            if (uc < 0x20u) return Fail(err, "unescaped control char in string");
            if (uc != '\\') {
                out.push_back(static_cast<char>(uc));
                continue;
            }
            if (pos_ >= src_.size()) return Fail(err, "unterminated escape in string");
            const char esc = src_[pos_++];
            switch (esc) {
                case '"': out.push_back('"'); break;
                case '\\': out.push_back('\\'); break;
                case '/': out.push_back('/'); break;
                case 'b': out.push_back('\b'); break;
                case 'f': out.push_back('\f'); break;
                case 'n': out.push_back('\n'); break;
                case 'r': out.push_back('\r'); break;
                case 't': out.push_back('\t'); break;
                case 'u': {
                    uint32_t cp = 0;
                    if (!ParseHex4(cp)) return Fail(err, "invalid \\u escape");
                    if (cp >= 0xD800u && cp <= 0xDBFFu && src_.substr(pos_, 2) == "\\u") {
                        const size_t saved = pos_;
                        pos_ += 2;
                        uint32_t low = 0;
                        if (ParseHex4(low) && low >= 0xDC00u && low <= 0xDFFFu) {
                            cp = 0x10000u + (((cp - 0xD800u) << 10) | (low - 0xDC00u));
                        } else {
                            pos_ = saved;
                        }
                    }
                    AppendUtf8(cp, out);
                    break;
                }
                default: return Fail(err, "unknown escape sequence");
            }
        }
        return Fail(err, "unterminated string");
    }

    bool ParseNumber(std::string& err) {
        if (pos_ < src_.size() && src_[pos_] == '-') ++pos_;
        if (pos_ >= src_.size()) return Fail(err, "invalid number");
        if (src_[pos_] == '0') {
            ++pos_;
        } else if (src_[pos_] >= '1' && src_[pos_] <= '9') {
            ConsumeDigits();
        } else {
            return Fail(err, "invalid number");
        }
        if (pos_ < src_.size() && src_[pos_] == '.') {
            ++pos_;
            if (!ConsumeDigits()) return Fail(err, "invalid fraction in number");
        }
        if (pos_ < src_.size() && (src_[pos_] == 'e' || src_[pos_] == 'E')) {
            ++pos_;
            if (pos_ < src_.size() && (src_[pos_] == '+' || src_[pos_] == '-')) ++pos_;
            if (!ConsumeDigits()) return Fail(err, "invalid exponent in number");
        }
        return true;
    }

    bool ParseArray(JsonValue& out, int depth, std::string& err) {
        if (depth >= kMaxJsonDepth) return Fail(err, "JSON max nesting depth exceeded");
        ++pos_;
        out.type = JsonType::Array;
        out.arrVal.clear();
        SkipWs();
        if (pos_ < src_.size() && src_[pos_] == ']') { ++pos_; return true; }
        while (pos_ < src_.size()) {
            JsonValue elem;
            if (!ParseValue(elem, depth + 1, err)) return false;
            out.arrVal.push_back(std::move(elem));
            SkipWs();
            if (pos_ < src_.size() && src_[pos_] == ',') { ++pos_; SkipWs(); continue; }
            if (pos_ < src_.size() && src_[pos_] == ']') { ++pos_; return true; }
            return Fail(err, "expected ',' or ']' in array");
        }
        return Fail(err, "unterminated array");
    }

    bool ParseObject(JsonValue& out, int depth, std::string& err) {
        if (depth >= kMaxJsonDepth) return Fail(err, "JSON max nesting depth exceeded");
        ++pos_;
        out.type = JsonType::Object;
        out.objVal.clear();
        SkipWs();
        if (pos_ < src_.size() && src_[pos_] == '}') { ++pos_; return true; }
        while (pos_ < src_.size()) {
            std::string key;
            if (!ParseString(key, err)) return false;
            SkipWs();
            if (pos_ >= src_.size() || src_[pos_] != ':') return Fail(err, "expected ':' after object key");
            ++pos_;
            JsonValue val;
            if (!ParseValue(val, depth + 1, err)) return false;
            out.objVal.emplace_back(std::move(key), std::move(val));
            SkipWs();
            if (pos_ < src_.size() && src_[pos_] == ',') { ++pos_; SkipWs(); continue; }
            if (pos_ < src_.size() && src_[pos_] == '}') { ++pos_; return true; }
            return Fail(err, "expected ',' or '}' in object");
        }
        return Fail(err, "unterminated object");
    }

    bool ParseValue(JsonValue& out, int depth, std::string& err) {
        SkipWs();
        if (pos_ >= src_.size()) return Fail(err, "unexpected end of JSON");
        const char c = src_[pos_];
        if (c == '{') return ParseObject(out, depth, err);
        if (c == '[') return ParseArray(out, depth, err);
        if (c == '"') { out.type = JsonType::String; return ParseString(out.strVal, err); }
        if (MatchLiteral("true")) { out.type = JsonType::Bool; out.boolVal = true; return true; }
        if (MatchLiteral("false")) { out.type = JsonType::Bool; out.boolVal = false; return true; }
        if (MatchLiteral("null")) { out.type = JsonType::Null; return true; }
        if (c == '-' || (c >= '0' && c <= '9')) { out.type = JsonType::Number; return ParseNumber(err); }
        return Fail(err, "unexpected token in JSON");
    }
};

template <bool CaseInsensitive>
bool GlobMatchImpl(std::string_view pat, std::string_view str) {
    size_t p = 0;
    size_t s = 0;
    size_t starIdx = std::string_view::npos;
    size_t matchIdx = 0;
    auto charsEqual = [](char a, char b) -> bool {
        if constexpr (CaseInsensitive) {
            return ToLowerByte(a) == ToLowerByte(b);
        } else {
            return a == b;
        }
    };
    while (s < str.size()) {
        if (p < pat.size() && pat[p] != '*' && charsEqual(pat[p], str[s])) {
            ++p;
            ++s;
        } else if (p < pat.size() && pat[p] == '*') {
            starIdx = p++;
            matchIdx = s;
        } else if (starIdx != std::string_view::npos) {
            p = starIdx + 1;
            s = ++matchIdx;
        } else {
            return false;
        }
    }
    while (p < pat.size() && pat[p] == '*') ++p;
    return p == pat.size();
}

} // namespace

const JsonValue* JsonValue::Find(std::string_view key) const {
    for (auto it = objVal.rbegin(); it != objVal.rend(); ++it) {
        if (it->first == key) return &it->second;
    }
    return nullptr;
}

bool ParseJson(std::string_view src, JsonValue& out, std::string& err) {
    out = JsonValue{};
    err.clear();
    JsonParser parser(src);
    return parser.ParseRoot(out, err);
}

std::string ToLowerAscii(std::string_view s) {
    std::string out;
    out.reserve(s.size());
    for (unsigned char c : s) {
        out.push_back(static_cast<char>(std::tolower(c)));
    }
    return out;
}

bool EqualsIgnoreCaseAscii(std::string_view a, std::string_view b) {
    if (a.size() != b.size()) return false;
    for (size_t i = 0; i < a.size(); ++i) {
        if (ToLowerByte(a[i]) != ToLowerByte(b[i])) return false;
    }
    return true;
}

std::string NormalizeSlashes(std::string_view raw, bool lowercase) {
    std::string out;
    out.reserve(raw.size());
    for (unsigned char c : raw) {
        if (c == '\\') out.push_back('/');
        else out.push_back(lowercase ? static_cast<char>(std::tolower(c)) : static_cast<char>(c));
    }
    while (out.size() >= 2 && out[0] == '.' && out[1] == '/') out.erase(0, 2);
    return out;
}

bool GlobMatch(std::string_view pattern, std::string_view text) {
    return GlobMatchImpl<false>(pattern, text);
}

bool GlobMatchCaseInsensitive(std::string_view pattern, std::string_view text) {
    return GlobMatchImpl<true>(pattern, text);
}

bool ReadFileText(const std::filesystem::path& filePath, std::string& outText) {
    outText.clear();
    std::error_code ec;
    if (!std::filesystem::is_regular_file(filePath, ec)) return false;
    std::ifstream in(filePath, std::ios::binary);
    if (!in.is_open()) return false;
    std::ostringstream ss;
    ss << in.rdbuf();
    outText = ss.str();
    return true;
}

bool LoadJsonObjectFile(const std::filesystem::path& filePath,
                        JsonValue& outRoot,
                        bool& outPresent,
                        std::string& outErr) {
    outRoot = JsonValue{};
    outPresent = false;
    outErr.clear();

    std::string raw;
    if (!ReadFileText(filePath, raw)) return true;
    if (raw.find_first_not_of(" \t\r\n") == std::string::npos) return true;

    if (!ParseJson(raw, outRoot, outErr)) {
        return false;
    }
    if (outRoot.type != JsonType::Object) {
        outErr = "top-level JSON must be an object";
        return false;
    }
    outPresent = true;
    return true;
}

std::string ExtractMapPrefix(std::string_view mapName) {
    const std::string lower = ToLowerAscii(mapName);
    const size_t underPos = lower.find('_');
    if (underPos == std::string::npos || underPos == 0) return {};
    return lower.substr(0, underPos);
}

std::array<std::filesystem::path, 2> GetConfigDirs(const std::filesystem::path& cstrikeDir) {
    return {
        cstrikeDir / "addons" / "amxmodx" / "configs" / "reze",
        cstrikeDir / "addons" / "reze" / "configs",
    };
}

bool ForEachConfigLayer(
    const std::string& cstrikeDir,
    std::string_view domain,
    std::string_view mapName,
    const std::function<bool(const std::filesystem::path& filePath, bool nestedDomainKey)>& visitor) {
    if (cstrikeDir.empty() || !visitor) return true;

    const std::array<std::filesystem::path, 2> cfgDirs = GetConfigDirs(std::filesystem::path(cstrikeDir));
    const std::string domStr(domain);
    bool allOk = true;

    for (const auto& dir : cfgDirs) {
        allOk = visitor(dir / (domStr + ".json"), false) && allOk;
    }
    for (const auto& dir : cfgDirs) {
        allOk = visitor(dir / (domStr + ".local.json"), false) && allOk;
    }

    const std::string prefix = ExtractMapPrefix(mapName);
    if (!prefix.empty()) {
        for (const auto& dir : cfgDirs) {
            allOk = visitor(dir / "maps" / "prefixes" / (prefix + ".json"), true) && allOk;
        }
        for (const auto& dir : cfgDirs) {
            allOk = visitor(dir / "maps" / "prefixes" / (prefix + "_.json"), true) && allOk;
        }
    }

    const std::string mapLower = ToLowerAscii(mapName);
    if (!mapLower.empty()) {
        for (const auto& dir : cfgDirs) {
            allOk = visitor(dir / "maps" / (mapLower + ".json"), true) && allOk;
        }
        for (const auto& dir : cfgDirs) {
            allOk = visitor(dir / "maps" / (mapLower + ".local.json"), true) && allOk;
        }
    }

    return allOk;
}

} // namespace reze::json
