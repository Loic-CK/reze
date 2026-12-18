#pragma once

namespace reze::plugin_bridge {

// Installs async-signal-safe crash handlers for SIGSEGV, SIGABRT, SIGBUS, SIGFPE.
// Disabled when environment variable REZE_CRASH_HANDLER=0.
// When logDir is non-empty, crash reports are also appended to <logDir>/crash.log.
void CrashHandlerInstall(const char* logDir = nullptr);

// Restores the signal handlers that were active before CrashHandlerInstall().
void CrashHandlerUninstall();

// Updates fixed-size async-signal-safe context buffers emitted on crash.
// Passing nullptr leaves the corresponding field unchanged.
void CrashHandlerSetContext(const char* mapName, const char* lastEvent);

} // namespace reze::plugin_bridge
