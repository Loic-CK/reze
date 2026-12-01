#include "js/host_internal.h"

#include <algorithm>
#include <array>
#include <cctype>
#include <chrono>
#include <cmath>
#include <cstdio>
#include <string>
#include <unordered_map>
#include <vector>

namespace reze::js_host::profiler {

struct ActiveSample {
    std::string label;
    double startMs = 0.0;
};


template <size_t N>
struct SampleRing {
    std::array<double, N> buf{};
    size_t count = 0;
    size_t idx = 0;
    void push(double v) {
        buf[idx] = v;
        idx = (idx + 1) % N;
        if (count < N) ++count;
    }
    void reset() { count = 0; idx = 0; }
    double percentile(double p) const {
        if (count == 0) return 0.0;
        std::vector<double> sorted;
        sorted.reserve(count);
        for (size_t i = 0; i < count; ++i) sorted.push_back(buf[i]);
        std::sort(sorted.begin(), sorted.end());
        const size_t pos = static_cast<size_t>(std::min(static_cast<double>(count - 1), std::max(0.0, p * static_cast<double>(count - 1))));
        return sorted[pos];
    }
};

// Per-event dispatch stats (wall time of DispatchRaw per event name).
struct EventPerfState {
    uint64_t calls = 0;
    double totalMs = 0.0;
    double maxMs = 0.0;
    size_t lastListeners = 0;
    SampleRing<512> samples;
};


// Rolling per-frame telemetry window (finalized one frame behind in BeginFrame).
struct FramePerfState {
    double windowStartSec = 0.0;
    double prevFrameStartSec = 0.0;
    bool hasPrevFrame = false;
    uint64_t totalFrames = 0;
    double totalWallMs = 0.0;
    double totalJsMs = 0.0;
    double totalStartFrameMs = 0.0;
    double totalLasersMs = 0.0;
    double maxWallMs = 0.0;
    double maxJsMs = 0.0;
    double maxStartFrameMs = 0.0;
    double maxLasersMs = 0.0;
    // Current (in-progress) frame accumulators
    double curFrameJsMs = 0.0;
    uint32_t curFrameJsCalls = 0;
    double curStartFrameMs = 0.0;
    double curLasersMs = 0.0;
    // Spike buckets
    uint64_t wallOver1_5ms = 0;
    uint64_t wallOver2ms = 0;
    uint64_t wallOver5ms = 0;
    uint64_t wallOver10ms = 0;
    uint64_t wallOver16_6ms = 0;
    uint64_t jsOver0_25ms = 0;
    uint64_t jsOver0_5ms = 0;
    uint64_t jsOver1ms = 0;
    uint64_t jsOver2ms = 0;
    uint64_t jsOver5ms = 0;
    uint64_t jsOver10ms = 0;
    // Rolling per-frame samples
    SampleRing<4096> wallSamples;
    SampleRing<4096> jsSamples;
    SampleRing<4096> startFrameSamples;
    SampleRing<4096> lasersSamples;
};


// `reze.perf.begin/end` probe samples (label -> ring)



std::string EscapeJsonKey(const std::string& s) {
    std::string out;
    out.reserve(s.size() + 4);
    for (unsigned char c : s) {
        switch (c) {
            case '"': out += "\\\""; break;
            case '\\': out += "\\\\"; break;
            case '\n': out += "\\n"; break;
            case '\r': out += "\\r"; break;
            case '\t': out += "\\t"; break;
            default:
                if (c < 0x20) {
                    char buf[8];
                    std::snprintf(buf, sizeof(buf), "\\u%04x", static_cast<unsigned>(c));
                    out += buf;
                } else {
                    out.push_back(static_cast<char>(c));
                }
                break;
        }
    }
    return out;
}


struct ProfilerState {
    int nextPerfToken = 1;
    std::unordered_map<int, ActiveSample> activeSamples;
    std::unordered_map<std::string, vm_internal::PerfEntry> perfStats;
    std::unordered_map<std::string, EventPerfState> eventPerf;
    FramePerfState framePerf;
    std::unordered_map<std::string, SampleRing<512>> perfSamples;
};

ProfilerState& State() {
    static ProfilerState state;
    return state;
}

void RecordEvent(const char* eventName, double elapsedMs, size_t listenerCount,
                 bool attributeToFrame, bool countAsFrameCall) {
    auto& event = State().eventPerf[eventName];
    ++event.calls;
    event.totalMs += elapsedMs;
    if (elapsedMs > event.maxMs) event.maxMs = elapsedMs;
    event.lastListeners = listenerCount;
    event.samples.push(elapsedMs);
    if (attributeToFrame) {
        State().framePerf.curFrameJsMs += elapsedMs;
        if (countAsFrameCall) ++State().framePerf.curFrameJsCalls;
    }
}

void ClearForShutdown() {
    State().activeSamples.clear();
    State().perfStats.clear();
    State().perfSamples.clear();
    State().eventPerf.clear();
    State().framePerf = FramePerfState{};
}

} // namespace reze::js_host::profiler

namespace reze::vm_internal {

using js_host::NowMonotonicSec;
using js_host::profiler::ActiveSample;
using js_host::profiler::EscapeJsonKey;
using js_host::profiler::EventPerfState;
using js_host::profiler::FramePerfState;

double PerfNowMs() {
    return NowMonotonicSec() * 1000.0;
}

int PerfBegin(const std::string& label) {
    const int tok = js_host::profiler::State().nextPerfToken++;
    js_host::profiler::State().activeSamples[tok] = ActiveSample{label, PerfNowMs()};
    return tok;
}

double PerfEnd(int token) {
    auto it = js_host::profiler::State().activeSamples.find(token);
    if (it == js_host::profiler::State().activeSamples.end()) return 0.0;
    const double elapsed = PerfNowMs() - it->second.startMs;
    auto& entry = js_host::profiler::State().perfStats[it->second.label];
    ++entry.calls;
    entry.totalMs += elapsed;
    if (elapsed > entry.maxMs) entry.maxMs = elapsed;
    js_host::profiler::State().perfSamples[it->second.label].push(elapsed);
    js_host::profiler::State().activeSamples.erase(it);
    return elapsed;
}

std::unordered_map<std::string, PerfEntry> SnapshotWithPercentiles() {
    auto snap = js_host::profiler::State().perfStats;
    for (auto& [label, entry] : snap) {
        auto it = js_host::profiler::State().perfSamples.find(label);
        if (it != js_host::profiler::State().perfSamples.end()) {
            entry.p95Ms = it->second.percentile(0.95);
            entry.p99Ms = it->second.percentile(0.99);
        }
    }
    return snap;
}

std::unordered_map<std::string, PerfEntry> PerfSnapshot() {
    return SnapshotWithPercentiles();
}

void PerfReset() {
    js_host::profiler::State().framePerf = FramePerfState{};
    js_host::profiler::State().framePerf.windowStartSec = NowMonotonicSec();
    js_host::profiler::State().framePerf.hasPrevFrame = false;
    js_host::profiler::State().eventPerf.clear();
    js_host::profiler::State().perfStats.clear();
    js_host::profiler::State().perfSamples.clear();
    js_host::profiler::State().activeSamples.clear();
    js_host::ResetDispatchPeak();
}

// ============================================================================
// Perf Report JSON Builders
// ============================================================================

double PerfWindowSec() {
    return std::max(0.0, NowMonotonicSec() - js_host::profiler::State().framePerf.windowStartSec);
}

// Compact JSON number: up to 4 decimals, trailing zeros trimmed, bare ints.
std::string FmtNum(double v) {
    if (!std::isfinite(v)) v = 0.0;
    char buf[48];
    std::snprintf(buf, sizeof(buf), "%.4f", v);
    std::string s(buf);
    if (s.find('.') != std::string::npos) {
        while (!s.empty() && s.back() == '0') s.pop_back();
        if (!s.empty() && s.back() == '.') s.pop_back();
    }
    if (s.empty() || s == "-0") s = "0";
    return s;
}

std::string FmtU64(uint64_t v) {
    return std::to_string(v);
}

std::string BucketsJson() {
    std::string s = "{";
    s += "\"wallOver1_5ms\":" + FmtU64(js_host::profiler::State().framePerf.wallOver1_5ms);
    s += ",\"wallOver2ms\":" + FmtU64(js_host::profiler::State().framePerf.wallOver2ms);
    s += ",\"wallOver5ms\":" + FmtU64(js_host::profiler::State().framePerf.wallOver5ms);
    s += ",\"wallOver10ms\":" + FmtU64(js_host::profiler::State().framePerf.wallOver10ms);
    s += ",\"wallOver16_6ms\":" + FmtU64(js_host::profiler::State().framePerf.wallOver16_6ms);
    s += ",\"jsOver0_25ms\":" + FmtU64(js_host::profiler::State().framePerf.jsOver0_25ms);
    s += ",\"jsOver0_5ms\":" + FmtU64(js_host::profiler::State().framePerf.jsOver0_5ms);
    s += ",\"jsOver1ms\":" + FmtU64(js_host::profiler::State().framePerf.jsOver1ms);
    s += ",\"jsOver2ms\":" + FmtU64(js_host::profiler::State().framePerf.jsOver2ms);
    s += ",\"jsOver5ms\":" + FmtU64(js_host::profiler::State().framePerf.jsOver5ms);
    s += ",\"jsOver10ms\":" + FmtU64(js_host::profiler::State().framePerf.jsOver10ms);
    s += "}";
    return s;
}

// `withBuckets=false` is used for the console SUMMARY marker so the whole
// REZE_PERF_SUMMARY line stays <= 700 bytes (ReHLDS pfnServerPrint limit);
// spike buckets get their own REZE_PERF_BUCKETS marker line and are always
// present in the full report JSON returned by BuildPerfReportJson().
std::string FramesJson(bool withBuckets) {
    const uint64_t frames = js_host::profiler::State().framePerf.totalFrames;
    const double framesD = static_cast<double>(frames);
    const double wallAvg = frames > 0 ? js_host::profiler::State().framePerf.totalWallMs / framesD : 0.0;
    const double jsAvg = frames > 0 ? js_host::profiler::State().framePerf.totalJsMs / framesD : 0.0;
    const double sfAvg = frames > 0 ? js_host::profiler::State().framePerf.totalStartFrameMs / framesD : 0.0;
    const double lzAvg = frames > 0 ? js_host::profiler::State().framePerf.totalLasersMs / framesD : 0.0;
    const double avgFps = PerfWindowSec() > 0.0 ? framesD / PerfWindowSec() : 0.0;
    const double jsSharePct = wallAvg > 0.0 ? (jsAvg / wallAvg) * 100.0 : 0.0;
    std::string s = "{";
    s += "\"count\":" + FmtU64(frames);
    s += ",\"avgFps\":" + FmtNum(avgFps);
    s += ",\"wallAvgMs\":" + FmtNum(wallAvg);
    s += ",\"wallP50Ms\":" + FmtNum(js_host::profiler::State().framePerf.wallSamples.percentile(0.50));
    s += ",\"wallP95Ms\":" + FmtNum(js_host::profiler::State().framePerf.wallSamples.percentile(0.95));
    s += ",\"wallP99Ms\":" + FmtNum(js_host::profiler::State().framePerf.wallSamples.percentile(0.99));
    s += ",\"wallMaxMs\":" + FmtNum(js_host::profiler::State().framePerf.maxWallMs);
    s += ",\"jsAvgMs\":" + FmtNum(jsAvg);
    s += ",\"jsP50Ms\":" + FmtNum(js_host::profiler::State().framePerf.jsSamples.percentile(0.50));
    s += ",\"jsP95Ms\":" + FmtNum(js_host::profiler::State().framePerf.jsSamples.percentile(0.95));
    s += ",\"jsP99Ms\":" + FmtNum(js_host::profiler::State().framePerf.jsSamples.percentile(0.99));
    s += ",\"jsMaxMs\":" + FmtNum(js_host::profiler::State().framePerf.maxJsMs);
    s += ",\"jsSharePct\":" + FmtNum(jsSharePct);
    s += ",\"startFrameAvgMs\":" + FmtNum(sfAvg);
    s += ",\"startFrameP99Ms\":" + FmtNum(js_host::profiler::State().framePerf.startFrameSamples.percentile(0.99));
    s += ",\"lasersAvgMs\":" + FmtNum(lzAvg);
    s += ",\"lasersP99Ms\":" + FmtNum(js_host::profiler::State().framePerf.lasersSamples.percentile(0.99));
    s += ",\"lasersMaxMs\":" + FmtNum(js_host::profiler::State().framePerf.maxLasersMs);
    if (withBuckets) {
        s += ",\"buckets\":" + BucketsJson();
    }
    s += "}";
    return s;
}

std::string MemoryJson() {
    JSMemoryUsage mem{};
    if (auto* rt = js_host::ActiveRuntime()) JS_ComputeMemoryUsage(rt, &mem);
    std::string s = "{";
    s += "\"mallocBytes\":" + FmtNum(static_cast<double>(mem.malloc_size));
    s += ",\"mallocCount\":" + FmtNum(static_cast<double>(mem.malloc_count));
    s += ",\"usedBytes\":" + FmtNum(static_cast<double>(mem.memory_used_size));
    s += ",\"objCount\":" + FmtNum(static_cast<double>(mem.obj_count));
    s += ",\"strCount\":" + FmtNum(static_cast<double>(mem.str_count));
    s += ",\"atomCount\":" + FmtNum(static_cast<double>(mem.atom_count));
    s += "}";
    return s;
}

std::string VmJson() {
    const vm::VmStats stats = vm::GetStats();
    const uint64_t activeTimers = stats.activeTimers;
    std::string s = "{";
    s += "\"eventsDispatched\":" + FmtU64(stats.eventsDispatched);
    s += ",\"exceptionsCaught\":" + FmtU64(stats.exceptionsCaught);
    s += ",\"watchdogTrips\":" + FmtU64(stats.watchdogTrips);
    s += ",\"activeTimers\":" + FmtU64(activeTimers);
    s += ",\"reloadCount\":" + FmtU64(stats.reloadCount);
    s += ",\"lastReloadMs\":" + FmtNum(stats.lastReloadMs);
    s += ",\"peakEventMs\":" + FmtNum(stats.peakEventMs);
    s += "}";
    return s;
}

std::string EventElemJson(const std::string& name, const EventPerfState& e) {
    const double avg = e.calls > 0 ? e.totalMs / static_cast<double>(e.calls) : 0.0;
    std::string s = "{";
    s += "\"name\":\"" + EscapeJsonKey(name) + "\"";
    s += ",\"calls\":" + FmtU64(e.calls);
    s += ",\"listeners\":" + FmtU64(e.lastListeners);
    s += ",\"totalMs\":" + FmtNum(e.totalMs);
    s += ",\"avgMs\":" + FmtNum(avg);
    s += ",\"p50Ms\":" + FmtNum(e.samples.percentile(0.50));
    s += ",\"p95Ms\":" + FmtNum(e.samples.percentile(0.95));
    s += ",\"p99Ms\":" + FmtNum(e.samples.percentile(0.99));
    s += ",\"maxMs\":" + FmtNum(e.maxMs);
    s += "}";
    return s;
}

std::string ProbeElemJson(const std::string& label, const PerfEntry& e) {
    const double avg = e.calls > 0 ? e.totalMs / static_cast<double>(e.calls) : 0.0;
    std::string s = "{";
    s += "\"label\":\"" + EscapeJsonKey(label) + "\"";
    s += ",\"calls\":" + FmtU64(e.calls);
    s += ",\"totalMs\":" + FmtNum(e.totalMs);
    s += ",\"avgMs\":" + FmtNum(avg);
    s += ",\"p95Ms\":" + FmtNum(e.p95Ms);
    s += ",\"p99Ms\":" + FmtNum(e.p99Ms);
    s += ",\"maxMs\":" + FmtNum(e.maxMs);
    s += "}";
    return s;
}

std::vector<std::string> BuildPerfEventLines() {
    std::vector<std::pair<std::string, EventPerfState>> rows(js_host::profiler::State().eventPerf.begin(), js_host::profiler::State().eventPerf.end());
    std::sort(rows.begin(), rows.end(),
              [](const auto& a, const auto& b) { return a.second.totalMs > b.second.totalMs; });
    std::vector<std::string> lines;
    lines.reserve(rows.size());
    for (const auto& [name, e] : rows) {
        lines.push_back(EventElemJson(name, e));
    }
    return lines;
}

std::vector<std::string> BuildPerfProbeLines() {
    const auto snap = SnapshotWithPercentiles();
    std::vector<std::pair<std::string, PerfEntry>> rows(snap.begin(), snap.end());
    std::sort(rows.begin(), rows.end(),
              [](const auto& a, const auto& b) { return a.second.totalMs > b.second.totalMs; });
    std::vector<std::string> lines;
    lines.reserve(rows.size());
    for (const auto& [label, e] : rows) {
        lines.push_back(ProbeElemJson(label, e));
    }
    return lines;
}

std::string BuildPerfSummaryJson(const char* tag) {
    std::string safeTag = (tag && tag[0]) ? tag : "manual";
    std::string s = "{";
    s += "\"tag\":\"" + EscapeJsonKey(safeTag) + "\"";
    s += ",\"windowSec\":" + FmtNum(PerfWindowSec());
    s += ",\"frames\":" + FramesJson(false);
    s += ",\"memory\":" + MemoryJson();
    s += ",\"vm\":" + VmJson();
    s += "}";
    return s;
}

std::string BuildPerfReportJson(const char* tag) {
    std::string safeTag = (tag && tag[0]) ? tag : "manual";
    std::string s;
    s.reserve(8192);
    s += "{\"tag\":\"" + EscapeJsonKey(safeTag) + "\"";
    s += ",\"windowSec\":" + FmtNum(PerfWindowSec());
    s += ",\"frames\":" + FramesJson(true);
    s += ",\"memory\":" + MemoryJson();
    s += ",\"vm\":" + VmJson();
    s += ",\"events\":[";
    const auto eventLines = BuildPerfEventLines();
    for (size_t i = 0; i < eventLines.size(); ++i) {
        if (i > 0) s += ",";
        s += eventLines[i];
    }
    s += "],\"probes\":[";
    const auto probeLines = BuildPerfProbeLines();
    for (size_t i = 0; i < probeLines.size(); ++i) {
        if (i > 0) s += ",";
        s += probeLines[i];
    }
    s += "]}";
    return s;
}

std::string PerfReportJson() {
    return BuildPerfReportJson(nullptr);
}


} // namespace reze::vm_internal

namespace reze::vm {

using js_host::NowMonotonicSec;
using js_host::profiler::FramePerfState;

void BeginFrame() {
    const double nowSec = NowMonotonicSec();
    if (js_host::profiler::State().framePerf.windowStartSec <= 0.0) {
        js_host::profiler::State().framePerf.windowStartSec = nowSec;
    }
    if (js_host::profiler::State().framePerf.hasPrevFrame) {
        // Finalize the previous HLDS server frame into the rolling window.
        const double wallMs = (nowSec - js_host::profiler::State().framePerf.prevFrameStartSec) * 1000.0;
        const double jsMs = js_host::profiler::State().framePerf.curFrameJsMs;
        const double sfMs = js_host::profiler::State().framePerf.curStartFrameMs;
        const double lzMs = js_host::profiler::State().framePerf.curLasersMs;
        ++js_host::profiler::State().framePerf.totalFrames;
        js_host::profiler::State().framePerf.totalWallMs += wallMs;
        js_host::profiler::State().framePerf.totalJsMs += jsMs;
        js_host::profiler::State().framePerf.totalStartFrameMs += sfMs;
        js_host::profiler::State().framePerf.totalLasersMs += lzMs;
        if (wallMs > js_host::profiler::State().framePerf.maxWallMs) js_host::profiler::State().framePerf.maxWallMs = wallMs;
        if (jsMs > js_host::profiler::State().framePerf.maxJsMs) js_host::profiler::State().framePerf.maxJsMs = jsMs;
        if (sfMs > js_host::profiler::State().framePerf.maxStartFrameMs) js_host::profiler::State().framePerf.maxStartFrameMs = sfMs;
        if (lzMs > js_host::profiler::State().framePerf.maxLasersMs) js_host::profiler::State().framePerf.maxLasersMs = lzMs;
        if (wallMs > 1.5) ++js_host::profiler::State().framePerf.wallOver1_5ms;
        if (wallMs > 2.0) ++js_host::profiler::State().framePerf.wallOver2ms;
        if (wallMs > 5.0) ++js_host::profiler::State().framePerf.wallOver5ms;
        if (wallMs > 10.0) ++js_host::profiler::State().framePerf.wallOver10ms;
        if (wallMs > 16.6) ++js_host::profiler::State().framePerf.wallOver16_6ms;
        if (jsMs > 0.25) ++js_host::profiler::State().framePerf.jsOver0_25ms;
        if (jsMs > 0.5) ++js_host::profiler::State().framePerf.jsOver0_5ms;
        if (jsMs > 1.0) ++js_host::profiler::State().framePerf.jsOver1ms;
        if (jsMs > 2.0) ++js_host::profiler::State().framePerf.jsOver2ms;
        if (jsMs > 5.0) ++js_host::profiler::State().framePerf.jsOver5ms;
        if (jsMs > 10.0) ++js_host::profiler::State().framePerf.jsOver10ms;
        js_host::profiler::State().framePerf.wallSamples.push(wallMs);
        js_host::profiler::State().framePerf.jsSamples.push(jsMs);
        js_host::profiler::State().framePerf.startFrameSamples.push(sfMs);
        js_host::profiler::State().framePerf.lasersSamples.push(lzMs);
    }
    js_host::profiler::State().framePerf.curFrameJsMs = 0.0;
    js_host::profiler::State().framePerf.curFrameJsCalls = 0;
    js_host::profiler::State().framePerf.curStartFrameMs = 0.0;
    js_host::profiler::State().framePerf.curLasersMs = 0.0;
    js_host::profiler::State().framePerf.prevFrameStartSec = nowSec;
    js_host::profiler::State().framePerf.hasPrevFrame = true;
}

void EndStartFrame(double startFrameMs, double lasersMs) {
    js_host::profiler::State().framePerf.curStartFrameMs = startFrameMs;
    js_host::profiler::State().framePerf.curLasersMs = lasersMs;
    if (startFrameMs > js_host::profiler::State().framePerf.maxStartFrameMs) js_host::profiler::State().framePerf.maxStartFrameMs = startFrameMs;
    if (lasersMs > js_host::profiler::State().framePerf.maxLasersMs) js_host::profiler::State().framePerf.maxLasersMs = lasersMs;
}

void ResetPerf() {
    vm_internal::PerfReset();
}

void DumpPerfReport(const char* tag) {
    const vm::VmStats stats = vm::GetStats();
    std::string safe;
    if (tag) {
        for (const char* p = tag; *p != '\0'; ++p) {
            const unsigned char c = static_cast<unsigned char>(*p);
            if (std::isalnum(c) || c == '_' || c == '-') {
                safe.push_back(static_cast<char>(c));
            }
        }
    }
    if (safe.empty()) safe = "manual";

    const uint64_t frames = js_host::profiler::State().framePerf.totalFrames;
    const double framesD = static_cast<double>(frames);
    const double windowSec = vm_internal::PerfWindowSec();
    const double wallAvg = frames > 0 ? js_host::profiler::State().framePerf.totalWallMs / framesD : 0.0;
    const double jsAvg = frames > 0 ? js_host::profiler::State().framePerf.totalJsMs / framesD : 0.0;
    const double sfAvg = frames > 0 ? js_host::profiler::State().framePerf.totalStartFrameMs / framesD : 0.0;
    const double lzAvg = frames > 0 ? js_host::profiler::State().framePerf.totalLasersMs / framesD : 0.0;
    const double avgFps = windowSec > 0.0 ? framesD / windowSec : 0.0;
    const double jsSharePct = wallAvg > 0.0 ? (jsAvg / wallAvg) * 100.0 : 0.0;

    // Human-readable summary (each line <= 220 chars)
    char buf[256];
    std::snprintf(buf, sizeof(buf), "[ReZE PERF] tag=%s window=%.1fs frames=%llu avgFps=%.1f\n",
                  safe.c_str(), windowSec, static_cast<unsigned long long>(frames), avgFps);
    engine::ServerPrint(buf);
    std::snprintf(buf, sizeof(buf),
                  "[ReZE PERF] wall ms avg=%.3f p50=%.3f p95=%.3f p99=%.3f max=%.3f | js ms avg=%.3f p95=%.3f p99=%.3f max=%.3f (%.1f%%)\n",
                  wallAvg, js_host::profiler::State().framePerf.wallSamples.percentile(0.50), js_host::profiler::State().framePerf.wallSamples.percentile(0.95),
                  js_host::profiler::State().framePerf.wallSamples.percentile(0.99), js_host::profiler::State().framePerf.maxWallMs,
                  jsAvg, js_host::profiler::State().framePerf.jsSamples.percentile(0.95), js_host::profiler::State().framePerf.jsSamples.percentile(0.99),
                  js_host::profiler::State().framePerf.maxJsMs, jsSharePct);
    engine::ServerPrint(buf);
    std::snprintf(buf, sizeof(buf), "[ReZE PERF] startFrame ms avg=%.3f p99=%.3f | lasers ms avg=%.3f p99=%.3f max=%.3f\n",
                  sfAvg, js_host::profiler::State().framePerf.startFrameSamples.percentile(0.99),
                  lzAvg, js_host::profiler::State().framePerf.lasersSamples.percentile(0.99), js_host::profiler::State().framePerf.maxLasersMs);
    engine::ServerPrint(buf);
    std::snprintf(buf, sizeof(buf),
                  "[ReZE PERF] spikes wall>1.5=%llu >2=%llu >5=%llu >10=%llu >16.6=%llu | js>0.25=%llu >0.5=%llu >1=%llu >2=%llu >5=%llu >10=%llu\n",
                  static_cast<unsigned long long>(js_host::profiler::State().framePerf.wallOver1_5ms),
                  static_cast<unsigned long long>(js_host::profiler::State().framePerf.wallOver2ms),
                  static_cast<unsigned long long>(js_host::profiler::State().framePerf.wallOver5ms),
                  static_cast<unsigned long long>(js_host::profiler::State().framePerf.wallOver10ms),
                  static_cast<unsigned long long>(js_host::profiler::State().framePerf.wallOver16_6ms),
                  static_cast<unsigned long long>(js_host::profiler::State().framePerf.jsOver0_25ms),
                  static_cast<unsigned long long>(js_host::profiler::State().framePerf.jsOver0_5ms),
                  static_cast<unsigned long long>(js_host::profiler::State().framePerf.jsOver1ms),
                  static_cast<unsigned long long>(js_host::profiler::State().framePerf.jsOver2ms),
                  static_cast<unsigned long long>(js_host::profiler::State().framePerf.jsOver5ms),
                  static_cast<unsigned long long>(js_host::profiler::State().framePerf.jsOver10ms));
    engine::ServerPrint(buf);
    std::snprintf(buf, sizeof(buf),
                  "[ReZE PERF] vm events=%llu exceptions=%llu watchdog=%llu timers=%zu reloads=%u lastReload=%.2fms peak=%.3fms\n",
                  static_cast<unsigned long long>(stats.eventsDispatched),
                  static_cast<unsigned long long>(stats.exceptionsCaught),
                  static_cast<unsigned long long>(stats.watchdogTrips),
                  vm::GetStats().activeTimers,
                  stats.reloadCount, stats.lastReloadMs, stats.peakEventMs);
    engine::ServerPrint(buf);
    {
        JSMemoryUsage mem{};
        if (auto* rt = js_host::ActiveRuntime()) JS_ComputeMemoryUsage(rt, &mem);
        std::snprintf(buf, sizeof(buf),
                      "[ReZE PERF] mem malloc=%lldB (%lld allocs) used=%lldB objs=%lld strs=%lld atoms=%lld\n",
                      static_cast<long long>(mem.malloc_size), static_cast<long long>(mem.malloc_count),
                      static_cast<long long>(mem.memory_used_size), static_cast<long long>(mem.obj_count),
                      static_cast<long long>(mem.str_count), static_cast<long long>(mem.atom_count));
        engine::ServerPrint(buf);
    }

    // Chunked single-line JSON markers (each line <= 700 bytes)
    engine::ServerPrint(("REZE_PERF_BEGIN:" + safe + "\n").c_str());
    engine::ServerPrint(("REZE_PERF_SUMMARY:" + vm_internal::BuildPerfSummaryJson(safe.c_str()) + "\n").c_str());
    engine::ServerPrint(("REZE_PERF_BUCKETS:" + vm_internal::BucketsJson() + "\n").c_str());
    for (const auto& line : vm_internal::BuildPerfEventLines()) {
        engine::ServerPrint(("REZE_PERF_EVENT:" + line + "\n").c_str());
    }
    for (const auto& line : vm_internal::BuildPerfProbeLines()) {
        engine::ServerPrint(("REZE_PERF_PROBE:" + line + "\n").c_str());
    }
    engine::ServerPrint(("REZE_PERF_END:" + safe + "\n").c_str());
}

} // namespace reze::vm
