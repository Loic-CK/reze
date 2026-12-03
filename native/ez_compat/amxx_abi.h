#pragma once

#include <cstddef>
#include <cstdint>
#include <cstring>

// ============================================================================
// Minimal AMX Mod X Module ABI v4 definitions (Linux 32-bit x86 / i386)
// Matches official alliedmodders/amxmodx `public/sdk/amxxmodule.h`.
// ============================================================================

constexpr int kAmxxInterfaceVersion = 4;

constexpr int kAmxxOk = 0;
constexpr int kAmxxIfvers = 1;
constexpr int kAmxxParam = 2;
constexpr int kAmxxFuncNotPresent = 3;

constexpr int kAmxxGameOk = 0;
constexpr int kAmxxGameBad = 1;

constexpr int kAmxErrNative = 10;

using cell = int32_t;
using ucell = uint32_t;
using REAL = float;

struct tagAMX;
using AMX = tagAMX;

using AMX_NATIVE = cell (*)(AMX* amx, cell* params);

struct AMX_NATIVE_INFO {
    const char* name;
    AMX_NATIVE func;
};

struct amxx_module_info_s {
    const char* name;
    const char* author;
    const char* version;
    int reload;
    const char* logtag;
    const char* library;
    const char* libclass;
};

enum ForwardExecType {
    ET_IGNORE = 0,
    ET_STOP = 1,
    ET_STOP2 = 2,
    ET_CONTINUE = 3,
};

enum ForwardParam {
    FP_DONE = -1,
    FP_CELL = 0,
    FP_FLOAT = 1,
    FP_STRING = 2,
    FP_STRINGEX = 3,
    FP_ARRAY = 4,
    FP_CELL_BYREF = 5,
    FP_FLOAT_BYREF = 6,
};

enum LibType {
    LibType_Library = 0,
    LibType_Class = 1,
};

using PFN_REQ_FNPTR = void* (*)(const char* name);
using PFN_ADD_NATIVES = int (*)(const AMX_NATIVE_INFO* list);
using PFN_ADD_LIBRARIES = size_t (*)(const char* name, LibType type, void* parent);
using PFN_REMOVE_LIBRARIES = size_t (*)(void* parent);
using PFN_PRINT_SRVCONSOLE = void (*)(const char* format, ...);
using PFN_LOG = void (*)(const char* format, ...);
using PFN_LOG_ERROR = void (*)(AMX* amx, int err, const char* format, ...);
using PFN_GET_AMXADDR = cell* (*)(AMX* amx, cell offset);
using PFN_GET_AMXSTRING = char* (*)(AMX* amx, cell amx_addr, int bufferId, int* pLen);
using PFN_SET_AMXSTRING = int (*)(AMX* amx, cell amx_addr, const char* source, int max);
using PFN_FORMAT_AMXSTRING = char* (*)(AMX* amx, cell* params, int startParam, int* pLen);
using PFN_REGISTER_FORWARD = int (*)(const char* funcname, ForwardExecType exectype, ...);
using PFN_REGISTER_SPFORWARD_BYNAME = int (*)(AMX* amx, const char* funcName, ...);
using PFN_UNREGISTER_SPFORWARD = void (*)(int id);
using PFN_EXECUTE_FORWARD = int (*)(int id, ...);
using PFN_PREPARE_CELLARRAY = cell (*)(cell* ptr, unsigned int size);
using PFN_PREPARE_CHARARRAY = cell (*)(char* ptr, unsigned int size);
using PFN_PREPARE_CELLARRAY_A = cell (*)(cell* ptr, unsigned int size, bool copyBack);
using PFN_PREPARE_CHARARRAY_A = cell (*)(char* ptr, unsigned int size, bool copyBack);
using PFN_FIND_AMXSCRIPT_BYNAME = int (*)(const char* name);
using PFN_GET_AMXSCRIPT = AMX* (*)(int id);
using PFN_IS_PLAYER_VALID = int (*)(int id);
using PFN_IS_PLAYER_INGAME = int (*)(int id);
using PFN_IS_PLAYER_CONNECTING = int (*)(int id);
using PFN_REAL_TO_CELL = cell (*)(REAL x);
using PFN_CELL_TO_REAL = REAL (*)(cell x);

inline cell FloatToCell(float f) {
    cell c = 0;
    static_assert(sizeof(cell) == sizeof(float), "AMXX cell must be 32-bit");
    std::memcpy(&c, &f, sizeof(cell));
    return c;
}

inline float CellToFloat(cell c) {
    float f = 0.0f;
    static_assert(sizeof(cell) == sizeof(float), "AMXX cell must be 32-bit");
    std::memcpy(&f, &c, sizeof(float));
    return f;
}

inline int ParamCount(const cell* params) {
    return params ? static_cast<int>(params[0] / static_cast<cell>(sizeof(cell))) : 0;
}
