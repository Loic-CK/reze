# Architecture

The old 100%-AMXX architecture document has been retired. ReZE is now a single native
Metamod-R plugin (`reze_mm_i386.so`) hosting a QuickJS-ng ES2023 script engine — there are
no AMXX/Pawn modules.

See **[NATIVE_ARCHITECTURE.md](NATIVE_ARCHITECTURE.md)** for the current C++ / JS
architecture, hookchains, and runtime layout.
