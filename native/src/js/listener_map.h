#pragma once

#include <map>
#include <string>
#include <string_view>
#include <unordered_map>

namespace reze::js_host {

#if defined(__cpp_lib_generic_unordered_lookup) && __cpp_lib_generic_unordered_lookup >= 201811L
struct TransparentStringHash {
    using is_transparent = void;

    size_t operator()(std::string_view sv) const noexcept {
        return std::hash<std::string_view>{}(sv);
    }
    size_t operator()(const std::string& s) const noexcept {
        return std::hash<std::string_view>{}(s);
    }
    size_t operator()(const char* s) const noexcept {
        return std::hash<std::string_view>{}(s ? std::string_view(s) : std::string_view{});
    }
};

template<class T>
using ListenerMap = std::unordered_map<std::string, T, TransparentStringHash, std::equal_to<>>;
#else
// Bullseye's libstdc++ lacks heterogeneous unordered lookup. Keep dispatch allocation-free.
template<class T>
using ListenerMap = std::map<std::string, T, std::less<>>;
#endif

} // namespace reze::js_host
