#pragma once

#include <fcntl.h>
#include <sys/stat.h>
#include <unistd.h>

#include <cerrno>
#include <condition_variable>
#include <cstdint>
#include <deque>
#include <exception>
#include <filesystem>
#include <functional>
#include <mutex>
#include <string>
#include <thread>
#include <unordered_map>
#include <utility>

namespace reze::vm_internal {

inline bool IsMissingPathError(const std::error_code& ec) {
    return ec == std::errc::no_such_file_or_directory ||
           ec == std::errc::not_a_directory;
}

inline bool CheckNotSymlinkPath(const std::filesystem::path& path) {
    std::error_code ec;
    const std::filesystem::file_status status = std::filesystem::symlink_status(path, ec);
    if (status.type() == std::filesystem::file_type::symlink) {
        return false;
    }
    if (ec && !IsMissingPathError(ec)) {
        return false;
    }
    return true;
}

inline bool ValidateWriteTargetPaths(const std::filesystem::path& full, bool keepBackup) {
    std::error_code ec;
    if (std::filesystem::is_symlink(full, ec)) return false;
    if (std::filesystem::is_directory(full, ec)) return false;
    if (!CheckNotSymlinkPath(full.string() + ".tmp")) return false;
    if (keepBackup && !CheckNotSymlinkPath(full.string() + ".bak")) return false;
    return true;
}

inline bool WriteFileAtomicDisk(
    const std::filesystem::path& full,
    const std::string& content,
    bool keepBackup,
    std::string& outError,
    const std::function<void(const std::filesystem::path&)>& onBeforeMutate = {}) {
    std::error_code ec;
    if (std::filesystem::is_symlink(full, ec)) {
        outError = "[ReZE-JS ERROR] Refusing to write through symlink: " + full.string() + "\n";
        return false;
    }
    if (std::filesystem::is_directory(full, ec)) {
        outError = "[ReZE-JS ERROR] Refusing to overwrite directory: " + full.string() + "\n";
        return false;
    }
    if (!full.parent_path().empty()) {
        std::filesystem::create_directories(full.parent_path(), ec);
    }

    const std::string tmpPath = full.string() + ".tmp";
    const int fd = ::open(tmpPath.c_str(), O_WRONLY | O_CREAT | O_TRUNC | O_NOFOLLOW, 0600);
    if (fd < 0) {
        outError = "[ReZE-JS ERROR] Failed to open " + tmpPath + " for atomic write\n";
        return false;
    }
    ::fchmod(fd, 0600);

    const char* data = content.data();
    size_t remaining = content.size();
    bool writeOk = true;
    while (remaining > 0) {
        const ssize_t n = ::write(fd, data, remaining);
        if (n < 0) {
            if (errno == EINTR) continue;
            writeOk = false;
            break;
        }
        if (n == 0) {
            writeOk = false;
            break;
        }
        data += n;
        remaining -= static_cast<size_t>(n);
    }
    // Only keepBackup == true callers (profiles, auth, bans) pay for durable
    // file + directory fsync; routine/ephemeral writes skip both fsync calls.
    if (keepBackup && ::fsync(fd) != 0) writeOk = false;
    if (::close(fd) != 0) writeOk = false;
    if (!writeOk) {
        std::error_code uec;
        std::filesystem::remove(tmpPath, uec);
        outError = "[ReZE-JS ERROR] Failed writing atomic temp file: " + tmpPath + "\n";
        return false;
    }

    if (keepBackup) {
        const std::filesystem::path backupPath = full.string() + ".bak";
        // Refuse to write through a symlinked .bak: copy_file would follow the
        // link and clobber its target. Hard stat errors are refused too.
        if (!CheckNotSymlinkPath(backupPath)) {
            std::error_code uec;
            std::filesystem::remove(tmpPath, uec);
            outError = "[ReZE-JS ERROR] Refusing to write through unsafe backup path: " +
                       backupPath.string() + "\n";
            return false;
        }
        std::error_code fec;
        if (std::filesystem::is_regular_file(full, fec) &&
            std::filesystem::file_size(full, fec) > 0) {
            if (onBeforeMutate) {
                onBeforeMutate(backupPath);
            }
            std::filesystem::copy_file(full, backupPath,
                                       std::filesystem::copy_options::overwrite_existing, fec);
            if (fec) {
                std::error_code uec;
                std::filesystem::remove(tmpPath, uec);
                outError = "[ReZE-JS ERROR] Failed copying backup " + backupPath.string() +
                           ": " + fec.message() + "\n";
                return false;
            }
            ::chmod(backupPath.c_str(), 0600);
        }
    }

    // Snapshot pre-write contents immediately before rename (not before temp
    // write / backup checks) so failed preconditions avoid needless file
    // reads while reload-transaction rollback remains exact.
    if (onBeforeMutate) {
        onBeforeMutate(full);
    }
    std::error_code rec;
    std::filesystem::rename(tmpPath, full, rec);
    if (rec) {
        std::error_code uec;
        std::filesystem::remove(tmpPath, uec);
        outError = "[ReZE-JS ERROR] Failed renaming " + tmpPath + " to " + full.string() +
                   ": " + rec.message() + "\n";
        return false;
    }

    if (keepBackup) {
        const std::filesystem::path dirPath =
            full.parent_path().empty() ? std::filesystem::path(".") : full.parent_path();
#ifdef O_DIRECTORY
        const int dfd = ::open(dirPath.c_str(), O_RDONLY | O_DIRECTORY);
#else
        const int dfd = ::open(dirPath.c_str(), O_RDONLY);
#endif
        if (dfd >= 0) {
            ::fsync(dfd);
            ::close(dfd);
        }
    }
    return true;
}

struct FileWriteJob {
    std::string key;
    std::string parentKey;
    std::filesystem::path path;
    std::string payload;
    bool keepBackup = true;
};

// Background writer state for asynchronous atomic file writes. Mirrors
// WriterState / StorageWriterLoop in native/src/js/storage.cpp: the worker
// thread touches only FileWriteJob values, POSIX/filesystem I/O, and the
// mutex-guarded fields below — never JSContext, QuickJS values, or engine::*.
// `thread_` is declared last so it is destroyed first, and ~AsyncFileWriter()
// drains remaining queued writes and joins on process exit even under PT_NEVER.
class AsyncFileWriter {
public:
    AsyncFileWriter() = default;
    AsyncFileWriter(const AsyncFileWriter&) = delete;
    AsyncFileWriter& operator=(const AsyncFileWriter&) = delete;

    ~AsyncFileWriter() noexcept {
        Shutdown();
    }

    bool Enqueue(std::filesystem::path full, std::string payload, bool keepBackup,
                 std::string& outSpawnError) {
        const std::string key = NormalizeKey(full);
        const std::string parentKey = NormalizeKey(full.parent_path());
        {
            std::lock_guard<std::mutex> lock(mutex_);
            if (!thread_.joinable()) {
                stop_ = false;
                try {
                    thread_ = std::thread([this] { WriterLoop(); });
                } catch (const std::exception& e) {
                    outSpawnError =
                        std::string("[ReZE-JS ERROR] Failed to start file writer thread: ") +
                        e.what() + "\n";
                    return false;
                }
            }
            auto it = pendingByKey_.find(key);
            if (it != pendingByKey_.end()) {
                it->second.path = std::move(full);
                it->second.payload = std::move(payload);
                it->second.keepBackup = it->second.keepBackup || keepBackup;
            } else {
                pendingOrder_.push_back(key);
                pendingByKey_.emplace(
                    key, FileWriteJob{key, parentKey, std::move(full), std::move(payload), keepBackup});
            }
        }
        cv_.notify_one();
        return true;
    }

    void DrainPath(const std::filesystem::path& full) {
        const std::string key = NormalizeKey(full);
        std::string baseKey;
        std::string bakKey;
        std::string tmpKey;
        if (key.size() > 4 &&
            (key.compare(key.size() - 4, 4, ".bak") == 0 ||
             key.compare(key.size() - 4, 4, ".tmp") == 0)) {
            baseKey = key.substr(0, key.size() - 4);
        } else {
            bakKey = key + ".bak";
            tmpKey = key + ".tmp";
        }
        std::unique_lock<std::mutex> lock(mutex_);
        cv_.wait(lock, [this, &key, &baseKey, &bakKey, &tmpKey] {
            return !IsKeyBusyLocked(key) &&
                   (baseKey.empty() || !IsKeyBusyLocked(baseKey)) &&
                   (bakKey.empty() || !IsKeyBusyLocked(bakKey)) &&
                   (tmpKey.empty() || !IsKeyBusyLocked(tmpKey));
        });
    }

    void DrainDir(const std::filesystem::path& dir) {
        const std::string dirKey = NormalizeKey(dir);
        std::unique_lock<std::mutex> lock(mutex_);
        cv_.wait(lock, [this, &dirKey] {
            if (inFlight_ && IsParentWithinDir(inFlightParentKey_, dirKey)) {
                return false;
            }
            for (const auto& [k, job] : pendingByKey_) {
                if (IsParentWithinDir(job.parentKey, dirKey)) {
                    return false;
                }
            }
            return true;
        });
    }

    void DrainAll() {
        std::unique_lock<std::mutex> lock(mutex_);
        cv_.wait(lock, [this] { return !inFlight_ && pendingOrder_.empty(); });
    }

    std::string TakePendingError() {
        std::lock_guard<std::mutex> lock(mutex_);
        std::string err = std::move(pendingWorkerError_);
        pendingWorkerError_.clear();
        return err;
    }

    uint64_t CompletedWrites() const {
        std::lock_guard<std::mutex> lock(mutex_);
        return completedWrites_;
    }

    void Shutdown() noexcept {
        std::thread toJoin;
        {
            std::lock_guard<std::mutex> lock(mutex_);
            stop_ = true;
            cv_.notify_all();
            if (thread_.joinable()) {
                toJoin = std::move(thread_);
            }
        }
        if (toJoin.joinable()) {
            toJoin.join();
        }
    }

private:
    static bool IsParentWithinDir(const std::string& parentKey, const std::string& dirKey) {
        if (parentKey == dirKey) {
            return true;
        }
        if (dirKey == "/") {
            return !parentKey.empty() && parentKey[0] == '/';
        }
        return parentKey.size() > dirKey.size() &&
               parentKey.compare(0, dirKey.size(), dirKey) == 0 &&
               parentKey[dirKey.size()] == '/';
    }

    static std::string NormalizeKey(const std::filesystem::path& p) {
        std::string s = p.lexically_normal().string();
        while (s.size() > 1 && s.back() == '/') {
            s.pop_back();
        }
        return s;
    }

    bool IsKeyBusyLocked(const std::string& key) const {
        if (inFlight_ && inFlightKey_ == key) {
            return true;
        }
        return pendingByKey_.find(key) != pendingByKey_.end();
    }

    void RecordWorkerErrorLocked(const std::string& msg) {
        if (msg.empty()) return;
        if (pendingWorkerError_.empty()) {
            pendingWorkerError_ = msg;
        } else if (pendingWorkerError_.size() < 2048) {
            pendingWorkerError_ += msg;
        }
    }

    void WriterLoop() {
        for (;;) {
            FileWriteJob job;
            {
                std::unique_lock<std::mutex> lock(mutex_);
                cv_.wait(lock, [this] { return stop_ || !pendingOrder_.empty(); });
                if (pendingOrder_.empty()) {
                    return;
                }
                const std::string nextKey = std::move(pendingOrder_.front());
                pendingOrder_.pop_front();
                auto it = pendingByKey_.find(nextKey);
                if (it == pendingByKey_.end()) {
                    continue;
                }
                job = std::move(it->second);
                pendingByKey_.erase(it);
                inFlight_ = true;
                inFlightKey_ = job.key;
                inFlightParentKey_ = job.parentKey;
            }

            std::string err;
            bool ok = false;
            try {
                ok = WriteFileAtomicDisk(job.path, job.payload, job.keepBackup, err);
            } catch (const std::exception& e) {
                ok = false;
                err = std::string("[ReZE-JS ERROR] Background file write threw: ") + e.what() + "\n";
            } catch (...) {
                ok = false;
                err = "[ReZE-JS ERROR] Background file write threw unknown exception\n";
            }

            {
                std::lock_guard<std::mutex> lock(mutex_);
                if (ok) {
                    ++completedWrites_;
                } else {
                    RecordWorkerErrorLocked(err);
                }
                inFlight_ = false;
                inFlightKey_.clear();
                inFlightParentKey_.clear();
            }
            cv_.notify_all();
        }
    }

    mutable std::mutex mutex_;
    std::condition_variable cv_;
    std::deque<std::string> pendingOrder_;
    std::unordered_map<std::string, FileWriteJob> pendingByKey_;
    bool stop_ = false;
    bool inFlight_ = false;
    std::string inFlightKey_;
    std::string inFlightParentKey_;
    uint64_t completedWrites_ = 0;
    std::string pendingWorkerError_;
    std::thread thread_;
};

} // namespace reze::vm_internal
