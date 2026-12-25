#include "trace_ring.h"
#include "demo_recorder.h"

#include <bit>
#include <cerrno>
#include <chrono>
#include <condition_variable>
#include <fcntl.h>
#include <memory>
#include <mutex>
#include <sys/stat.h>
#include <thread>
#include <unistd.h>

namespace reze::bot_brain::trace_ring {
namespace {

struct Fd {
    int value = -1;
    ~Fd() { if (value >= 0) ::close(value); }
};

size_t WriteBytes(int fd, const void* data, size_t size) {
    size_t done = 0;
    while (done < size) {
        const auto n = ::write(fd, static_cast<const uint8_t*>(data) + done, size - done);
        if (n < 0 && errno == EINTR) continue;
        if (n <= 0) break;
        done += static_cast<size_t>(n);
    }
    return done;
}

struct WriterState {
    SpscRing<TraceSlot, 65536> ring;
    alignas(64) std::atomic<uint64_t> dropped{0};
    alignas(64) std::atomic<uint64_t> written{0};
    Fd fd;
    std::string path;
    std::mutex mutex;
    std::condition_variable cv;
    std::atomic<bool> stop{false};
    std::thread thread;

    void Drain() {
        TraceSlot batch[256];
        bool failed = false;
        for (;;) {
            // Observe stop BEFORE checking empty so the final pushes are visible.
            const bool finishing = stop.load(std::memory_order_acquire);
            size_t count = 0;
            while (count < std::size(batch) && ring.TryPop(batch[count])) ++count;
            if (count) {
                const size_t bytes = count * sizeof(TraceSlot);
                const size_t done = failed ? 0 : WriteBytes(fd.value, batch, bytes);
                written.fetch_add(done / sizeof(TraceSlot), std::memory_order_relaxed);
                if (done != bytes) {
                    failed = true; // Never append beyond a torn record.
                    dropped.fetch_add(count - done / sizeof(TraceSlot), std::memory_order_relaxed);
                }
                continue;
            }
            if (finishing) break;
            // Poll in batches so the producer never has to wake a sleeper.
            std::unique_lock lock(mutex);
            cv.wait_for(lock, std::chrono::milliseconds(5), [&] { return stop.load(); });
        }
    }

    void Finish() noexcept {
        if (!thread.joinable()) return;
        {
            std::lock_guard lock(mutex);
            stop.store(true, std::memory_order_release);
        }
        cv.notify_one();
        thread.join();
    }

    ~WriterState() noexcept { Finish(); } // PT_NEVER may skip OnMapEnd.
};

std::unique_ptr<WriterState> writer;
std::atomic<bool> active{false};

bool Fail(std::string* err, const char* message) {
    if (err) *err = message;
    return false;
}

bool OpenTrace(int dir, const std::string& name, const std::string& path, const std::string& map,
               uint32_t checksum, uint32_t seed, bool exclusive, std::string* err, uint32_t navHash) {
    if (writer || !demo_recorder::IsSafeMapName(map) || path.find('\0') != path.npos)
        return Fail(err, "invalid trace path, map or session");
    auto state = std::make_unique_for_overwrite<WriterState>();
    state->path = path;
    const int flags = O_WRONLY | O_CREAT | O_TRUNC | O_NOFOLLOW | O_CLOEXEC | O_NONBLOCK;
    state->fd.value = ::openat(dir, name.c_str(), flags | (exclusive ? O_EXCL : 0), 0644);
    struct stat st{};
    if (state->fd.value < 0 || ::fstat(state->fd.value, &st) || !S_ISREG(st.st_mode))
        return Fail(err, "cannot open regular trace file");
    BotTraceFileHeader header;
    header.bspChecksum = checksum;
    header.seed = seed;
    header.navHash = navHash;
    map.copy(header.mapName, sizeof(header.mapName) - 1);
    if (WriteBytes(state->fd.value, &header, sizeof(header)) != sizeof(header))
        return Fail(err, "cannot write trace header");
    try {
        state->thread = std::thread(&WriterState::Drain, state.get());
    } catch (const std::system_error&) {
        return Fail(err, "cannot start trace worker");
    }
    writer = std::move(state);
    active.store(true, std::memory_order_relaxed);
    return true;
}

template<class Record>
bool Push(const Record& record) noexcept {
    if (!writer) return false;
    if (writer->ring.TryPush(std::bit_cast<TraceSlot>(record))) return true;
    writer->dropped.fetch_add(1, std::memory_order_relaxed);
    return false;
}
} // namespace

bool Start(const std::string& root, const std::string& map, uint32_t checksum,
           uint32_t seed, std::string* err, uint32_t navHash) {
    if (writer || root.empty() || root.find('\0') != root.npos || !demo_recorder::IsSafeMapName(map))
        return Fail(err, "invalid trace root, map or session");
    constexpr int flags = O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC;
    Fd dir{::open(root.c_str(), flags)};
    if (dir.value < 0) return Fail(err, "cannot open game directory");
    std::string path = root;
    for (const char* part : {"addons", "reze", "traces"}) {
        if (::mkdirat(dir.value, part, 0755) && errno != EEXIST)
            return Fail(err, "cannot create trace directory");
        Fd next{::openat(dir.value, part, flags)};
        struct stat st{};
        if (next.value < 0 || ::fstat(next.value, &st) || !S_ISDIR(st.st_mode))
            return Fail(err, "unsafe trace directory");
        std::swap(dir.value, next.value);
        path += '/';
        path += part;
    }
    const auto stamp = std::chrono::system_clock::now().time_since_epoch().count();
    const auto name = map + "_" + std::to_string(stamp) + ".rezetrace";
    return OpenTrace(dir.value, name, path + "/" + name, map, checksum, seed, true, err, navHash);
}

bool StartFile(const std::string& path, const std::string& map, uint32_t checksum,
               uint32_t seed, std::string* err, uint32_t navHash) {
    return OpenTrace(AT_FDCWD, path, path, map, checksum, seed, false, err, navHash);
}

bool Stop(std::string* path, uint64_t* written, uint64_t* dropped) {
    if (!writer) return false;
    active.store(false, std::memory_order_relaxed);
    writer->Finish();
    if (path) *path = std::move(writer->path);
    if (written) *written = writer->written.load();
    if (dropped) *dropped = writer->dropped.load();
    writer.reset();
    return true;
}

bool IsActive() noexcept { return active.load(std::memory_order_relaxed); }
bool PushState(const BotStateFrame64& frame) noexcept { return Push(frame); }
bool PushEvent(const BotEventRecord64& event) noexcept { return Push(event); }

Stats GetStats() {
    if (!writer) return {};
    return {true, writer->written.load(std::memory_order_relaxed),
            writer->dropped.load(std::memory_order_relaxed), writer->path};
}
} // namespace reze::bot_brain::trace_ring
