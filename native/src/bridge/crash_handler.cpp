#include "bridge/crash_handler.h"

#include <csignal>
#include <cstddef>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <cerrno>
#include <execinfo.h>
#include <fcntl.h>
#include <unistd.h>

namespace reze::plugin_bridge {

namespace {

constexpr int kCrashSignals[] = {SIGSEGV, SIGABRT, SIGBUS, SIGFPE};
constexpr size_t kNumCrashSignals = sizeof(kCrashSignals) / sizeof(kCrashSignals[0]);
constexpr size_t kMapBufSize = 64;
constexpr size_t kEventBufSize = 96;
constexpr size_t kLogPathBufSize = 512;
constexpr int kMaxBacktraceFrames = 32;

char g_mapName[kMapBufSize] = "unknown";
char g_lastEvent[kEventBufSize] = "none";
char g_crashLogPath[kLogPathBufSize] = {};
bool g_hasCrashLogPath = false;

struct sigaction g_prevActions[kNumCrashSignals]{};
bool g_installed = false;
volatile sig_atomic_t g_inCrashHandler = 0;

void CopyBounded(char* dst, size_t dstSize, const char* src) {
    if (!dst || dstSize == 0 || !src) return;
    size_t i = 0;
    for (; i + 1 < dstSize && src[i] != '\0'; ++i) {
        dst[i] = src[i];
    }
    dst[i] = '\0';
}

void UpdateCrashLogPath(const char* logDir) {
    if (!logDir || logDir[0] == '\0') {
        g_crashLogPath[0] = '\0';
        g_hasCrashLogPath = false;
        return;
    }
    const size_t dirLen = std::strlen(logDir);
    const bool hasSlash = (logDir[dirLen - 1] == '/');
    const int written = std::snprintf(
        g_crashLogPath, sizeof(g_crashLogPath),
        hasSlash ? "%scrash.log" : "%s/crash.log", logDir);
    if (written > 0 && static_cast<size_t>(written) < sizeof(g_crashLogPath)) {
        g_hasCrashLogPath = true;
    } else {
        g_crashLogPath[0] = '\0';
        g_hasCrashLogPath = false;
    }
}

void WriteAll(int fd, const char* buf, size_t len) {
    size_t off = 0;
    while (off < len) {
        const ssize_t n = ::write(fd, buf + off, len - off);
        if (n > 0) {
            off += static_cast<size_t>(n);
            continue;
        }
        if (n < 0 && errno == EINTR) {
            continue;
        }
        break;
    }
}

void WriteBounded(int fd, const char* s, size_t maxLen) {
    if (!s) return;
    size_t len = 0;
    while (len < maxLen && s[len] != '\0') {
        ++len;
    }
    WriteAll(fd, s, len);
}

void WriteLiteral(int fd, const char* s) {
    if (!s) return;
    size_t len = 0;
    while (s[len] != '\0') {
        ++len;
    }
    WriteAll(fd, s, len);
}

void WriteInt(int fd, int value) {
    char buf[16];
    size_t pos = sizeof(buf);
    unsigned int mag = 0;
    bool neg = false;
    if (value < 0) {
        neg = true;
        mag = static_cast<unsigned int>(-(value + 1)) + 1u;
    } else {
        mag = static_cast<unsigned int>(value);
    }
    if (mag == 0) {
        buf[--pos] = '0';
    } else {
        while (mag > 0 && pos > 0) {
            buf[--pos] = static_cast<char>('0' + (mag % 10u));
            mag /= 10u;
        }
    }
    if (neg && pos > 0) {
        buf[--pos] = '-';
    }
    WriteAll(fd, buf + pos, sizeof(buf) - pos);
}

const char* SignalName(int sig) {
    switch (sig) {
        case SIGSEGV: return "SIGSEGV";
        case SIGABRT: return "SIGABRT";
        case SIGBUS: return "SIGBUS";
        case SIGFPE: return "SIGFPE";
        default: return "UNKNOWN";
    }
}

void RestorePriorAction(int sig) {
    for (size_t i = 0; i < kNumCrashSignals; ++i) {
        if (kCrashSignals[i] == sig) {
            ::sigaction(sig, &g_prevActions[i], nullptr);
            return;
        }
    }
    struct sigaction dfl{};
    dfl.sa_handler = SIG_DFL;
    sigemptyset(&dfl.sa_mask);
    ::sigaction(sig, &dfl, nullptr);
}

void DumpCrashReport(int fd, int sig, void* const* frames, int frameCount) {
    WriteLiteral(fd, "\n[ReZE Native CRASH] signal=");
    WriteLiteral(fd, SignalName(sig));
    WriteLiteral(fd, " (");
    WriteInt(fd, sig);
    WriteLiteral(fd, ") map=");
    WriteBounded(fd, g_mapName, kMapBufSize - 1);
    WriteLiteral(fd, " last_event=");
    WriteBounded(fd, g_lastEvent, kEventBufSize - 1);
    WriteLiteral(fd, "\n[ReZE Native CRASH] backtrace:\n");
    if (frameCount > 0) {
        ::backtrace_symbols_fd(frames, frameCount, fd);
    } else {
        WriteLiteral(fd, "  (unavailable)\n");
    }
}

void CrashSignalHandler(int sig) {
    if (g_inCrashHandler != 0) {
        struct sigaction dfl{};
        dfl.sa_handler = SIG_DFL;
        sigemptyset(&dfl.sa_mask);
        ::sigaction(sig, &dfl, nullptr);
        ::raise(sig);
        ::_exit(128 + sig);
    }
    g_inCrashHandler = 1;

    void* frames[kMaxBacktraceFrames];
    const int frameCount = ::backtrace(frames, kMaxBacktraceFrames);

    DumpCrashReport(STDERR_FILENO, sig, frames, frameCount);

    if (g_hasCrashLogPath) {
        const int logFd = ::open(g_crashLogPath, O_WRONLY | O_CREAT | O_APPEND | O_NOFOLLOW, 0600);
        if (logFd >= 0) {
            DumpCrashReport(logFd, sig, frames, frameCount);
            ::close(logFd);
        }
    }

    RestorePriorAction(sig);
    ::raise(sig);
}

} // namespace

void CrashHandlerInstall(const char* logDir) {
    UpdateCrashLogPath(logDir);

    if (const char* env = std::getenv("REZE_CRASH_HANDLER")) {
        if (env[0] == '0' && env[1] == '\0') {
            return;
        }
    }
    if (g_installed) {
        return;
    }

    // Warm up libgcc unwinding tables outside signal context so backtrace()
    // inside CrashSignalHandler() does not trigger lazy dlopen/allocation.
    void* warmup[1];
    (void)::backtrace(warmup, 1);

    struct sigaction sa{};
    sa.sa_handler = &CrashSignalHandler;
    sigemptyset(&sa.sa_mask);
    sa.sa_flags = 0;

    for (size_t i = 0; i < kNumCrashSignals; ++i) {
        ::sigaction(kCrashSignals[i], &sa, &g_prevActions[i]);
    }
    g_inCrashHandler = 0;
    g_installed = true;
}

void CrashHandlerUninstall() {
    if (!g_installed) {
        return;
    }
    for (size_t i = 0; i < kNumCrashSignals; ++i) {
        ::sigaction(kCrashSignals[i], &g_prevActions[i], nullptr);
    }
    g_installed = false;
    g_inCrashHandler = 0;
}

void CrashHandlerSetContext(const char* mapName, const char* lastEvent) {
    if (mapName) {
        CopyBounded(g_mapName, sizeof(g_mapName), mapName);
    }
    if (lastEvent) {
        CopyBounded(g_lastEvent, sizeof(g_lastEvent), lastEvent);
    }
}

} // namespace reze::plugin_bridge
