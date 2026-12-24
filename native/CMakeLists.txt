cmake_minimum_required(VERSION 3.18)
project(reze_native LANGUAGES C CXX)

# Single source of truth for stable or beta/rc SemVer
file(READ "${CMAKE_CURRENT_SOURCE_DIR}/../VERSION" REZE_VERSION_RAW)
string(STRIP "${REZE_VERSION_RAW}" REZE_VERSION)
if(NOT REZE_VERSION MATCHES "^(0|[1-9][0-9]*)\\.(0|[1-9][0-9]*)\\.(0|[1-9][0-9]*)(-(beta|rc)\\.(0|[1-9][0-9]*))?$")
    message(FATAL_ERROR "Invalid SemVer in VERSION ('${REZE_VERSION}'); expected X.Y.Z, X.Y.Z-beta.N, or X.Y.Z-rc.N")
endif()
message(STATUS "ReZE Native version: ${REZE_VERSION}")

# Resolve SDK root (passed by scripts/build-native.sh as -DREZE_SDK_DIR=...)
if(NOT DEFINED REZE_SDK_DIR OR REZE_SDK_DIR STREQUAL "")
    if(DEFINED SDK_DIR AND NOT SDK_DIR STREQUAL "")
        set(REZE_SDK_DIR "${SDK_DIR}")
    else()
        get_filename_component(REZE_SDK_DIR "${CMAKE_CURRENT_SOURCE_DIR}/../sdk" ABSOLUTE)
    endif()
endif()

message(STATUS "ReZE Native SDK dir: ${REZE_SDK_DIR}")

include(CheckCCompilerFlag)
include(CheckCXXCompilerFlag)

option(REZE_SANITIZE "Enable ASan and UBSan" OFF)
option(REZE_WERROR "Treat compiler warnings as errors" OFF)
option(REZE_EXTRA_WARNINGS "Enable -Wshadow -Wconversion" OFF)
option(REZE_BUILD_TOOLS "Build offline host tools (reze_navbake, reze_navmine)" OFF)
option(REZE_BUILD_HOST_TESTS "Build C++ host test binaries with CTest" OFF)

# Reproducible builds: strip checkout root from __FILE__ and debug info.
get_filename_component(REZE_REPO_ROOT "${CMAKE_CURRENT_SOURCE_DIR}/.." ABSOLUTE)
set(REZE_PREFIX_MAP_C_FLAG "")
set(REZE_PREFIX_MAP_CXX_FLAG "")
if(CMAKE_C_COMPILER_ID MATCHES "GNU|Clang")
    set(_REZE_PREFIX_CANDIDATE "-ffile-prefix-map=${REZE_REPO_ROOT}=.")
    check_c_compiler_flag("${_REZE_PREFIX_CANDIDATE}" REZE_C_HAS_FILE_PREFIX_MAP)
    if(REZE_C_HAS_FILE_PREFIX_MAP)
        set(REZE_PREFIX_MAP_C_FLAG "${_REZE_PREFIX_CANDIDATE}")
    endif()
endif()
if(CMAKE_CXX_COMPILER_ID MATCHES "GNU|Clang")
    set(_REZE_PREFIX_CANDIDATE "-ffile-prefix-map=${REZE_REPO_ROOT}=.")
    check_cxx_compiler_flag("${_REZE_PREFIX_CANDIDATE}" REZE_CXX_HAS_FILE_PREFIX_MAP)
    if(REZE_CXX_HAS_FILE_PREFIX_MAP)
        set(REZE_PREFIX_MAP_CXX_FLAG "${_REZE_PREFIX_CANDIDATE}")
    endif()
endif()

set(REZE_EXTRA_CXX_OPTIONS "")
set(REZE_EXTRA_LINK_OPTIONS "")
if(REZE_WERROR)
    list(APPEND REZE_EXTRA_CXX_OPTIONS -Werror)
endif()
if(REZE_EXTRA_WARNINGS)
    list(APPEND REZE_EXTRA_CXX_OPTIONS -Wshadow -Wconversion)
endif()
if(REZE_SANITIZE)
    list(APPEND REZE_EXTRA_CXX_OPTIONS -fsanitize=address,undefined -fno-omit-frame-pointer)
    list(APPEND REZE_EXTRA_LINK_OPTIONS -fsanitize=address,undefined -fno-omit-frame-pointer)
endif()

set(QJS_DIR "${REZE_SDK_DIR}/quickjs-ng")
set(METAMOD_DIR "${REZE_SDK_DIR}/metamod-r")
set(REHLDS_DIR "${REZE_SDK_DIR}/rehlds")
set(REGAME_DIR "${REZE_SDK_DIR}/regamedll")

# ---------------------------------------------------------------------------
# Static 32-bit C11 QuickJS-ng library
# ---------------------------------------------------------------------------
add_library(quickjs_ng STATIC
    "${QJS_DIR}/dtoa.c"
    "${QJS_DIR}/libregexp.c"
    "${QJS_DIR}/libunicode.c"
    "${QJS_DIR}/quickjs.c"
)

target_include_directories(quickjs_ng PUBLIC "${QJS_DIR}")
target_compile_options(quickjs_ng PRIVATE
    -m32
    -fPIC
    -std=c11
    -O2
    -D_GNU_SOURCE
    -Wno-unused-parameter
    -Wno-sign-compare
    -Wno-missing-field-initializers
    -Wno-implicit-fallthrough
    ${REZE_PREFIX_MAP_C_FLAG}
)

# ---------------------------------------------------------------------------
# ReZE Native Metamod-R Shared Library (reze_mm_i386.so)
# ---------------------------------------------------------------------------
set(REZE_BOT_BRAIN_SOURCES
    src/bots/brain/demo_recorder.cpp
    src/bots/brain/ghost_io.cpp
    src/bots/brain/nav_io.cpp
    src/bots/brain/nav_flow.cpp
    src/bots/brain/steering.cpp
    src/bots/brain/brain_host.cpp
    src/bots/brain/smart_objects.cpp
    src/bots/brain/influence.cpp
    src/bots/brain/iaus.cpp
    src/bots/brain/combat.cpp
)

add_library(reze_mm_i386 SHARED
    ${REZE_BOT_BRAIN_SOURCES}
    src/plugin.cpp
    src/bridge/plugin_host_state.cpp
    src/bridge/plugin_callbacks.cpp
    src/bridge/native_bots.cpp
    src/bridge/train_unblock.cpp
    src/bridge/plugin_rehlds_bridge.cpp
    src/bridge/plugin_exports.cpp
    src/bridge/crash_handler.cpp
    src/bridge/nextclient.cpp
    src/bridge/nextclient_ui.cpp
    src/bridge/nextclient_crypto.cpp
    src/reapi_bridge.cpp
    src/bridge/regame_support.cpp
    src/bridge/regame_hooks.cpp
    src/bridge/regame_weapons.cpp
    src/bridge/regame_lifecycle.cpp
    src/bridge/engine_server_player.cpp
    src/bridge/engine_items.cpp
    src/bridge/engine_network.cpp
    src/bridge/engine_entities.cpp
    src/bridge/engine_movement.cpp
    src/bridge/ez_compat_host.cpp
    src/bsp_parser.cpp
    src/world/bsp_entity_parser.cpp
    src/world/bsp_causal.cpp
    src/world/mini_json.cpp
    src/world/stripper.cpp
    src/world/unprecacher.cpp
    src/laser_engine.cpp
    src/world_ui.cpp
    src/boss_motor.cpp
    src/world/boss_motion.cpp
    src/bots/yapb_backend.cpp
    src/bots/bot_backend.cpp
    src/js_host.cpp
    src/js/state.cpp
    src/js/modules.cpp
    src/js/storage.cpp
    src/js/pbkdf2_worker.cpp
    src/js/profiler.cpp
    src/js/dispatch.cpp
    src/js/events.cpp
    src/js_bindings.cpp
    src/js_bindings/common.cpp
    src/js_bindings/player.cpp
    src/js_bindings/entity.cpp
    src/js_bindings/events_world.cpp
    src/js_bindings/server.cpp
    src/js_bindings/effects.cpp
    src/js_bindings/bsp.cpp
    src/js_bindings/controls.cpp
    src/js_bindings/boss.cpp
    src/js_bindings/bots.cpp
    src/js_bindings/state.cpp
    src/js_bindings/ez_compat.cpp
)

target_compile_definitions(reze_mm_i386 PRIVATE REZE_VERSION="${REZE_VERSION}")
set_target_properties(reze_mm_i386 PROPERTIES
    PREFIX ""
    OUTPUT_NAME "reze_mm_i386"
    SUFFIX ".so"
    CXX_STANDARD 20
    CXX_STANDARD_REQUIRED ON
    CXX_EXTENSIONS OFF
)

target_include_directories(reze_mm_i386 PRIVATE
    "${CMAKE_CURRENT_SOURCE_DIR}/src"
)

# Isolate ReHLDS headers (plugin.cpp) from ReGameDLL headers (reapi_bridge.cpp)
# because both SDKs ship distinct hookchains.h templates. Use -isystem for
# third-party SDK dirs so external headers don't pollute -Wall -Wextra.
set_source_files_properties(
    src/plugin.cpp
    src/bridge/plugin_host_state.cpp
    src/bridge/plugin_callbacks.cpp
    src/bridge/native_bots.cpp
    src/bridge/train_unblock.cpp
    src/bridge/plugin_rehlds_bridge.cpp
    src/bridge/plugin_exports.cpp
    src/bridge/crash_handler.cpp
    src/bridge/nextclient.cpp
    src/bridge/nextclient_ui.cpp
    src/bridge/nextclient_crypto.cpp
    PROPERTIES
    COMPILE_OPTIONS
        "-isystem;${METAMOD_DIR};-isystem;${REHLDS_DIR}/common;-isystem;${REHLDS_DIR}/dlls;-isystem;${REHLDS_DIR}/engine;-isystem;${REHLDS_DIR}/pm_shared;-isystem;${REHLDS_DIR}/public/rehlds;-isystem;${REHLDS_DIR}/public"
)

set_source_files_properties(
    src/reapi_bridge.cpp
    src/bridge/regame_support.cpp
    src/bridge/regame_hooks.cpp
    src/bridge/regame_weapons.cpp
    src/bridge/regame_lifecycle.cpp
    src/bridge/engine_server_player.cpp
    src/bridge/engine_items.cpp
    src/bridge/engine_network.cpp
    src/bridge/engine_entities.cpp
    src/bridge/engine_movement.cpp
    PROPERTIES
    COMPILE_OPTIONS
        "-isystem;${METAMOD_DIR};-isystem;${REGAME_DIR};-isystem;${REGAME_DIR}/public/regamedll;-isystem;${REGAME_DIR}/public;-isystem;${REGAME_DIR}/common;-isystem;${REGAME_DIR}/dlls;-isystem;${REGAME_DIR}/engine;-isystem;${REGAME_DIR}/pm_shared;-isystem;${REGAME_DIR}/game_shared"
    COMPILE_DEFINITIONS "REGAMEDLL_API;USE_QSTRING"
)

set_source_files_properties(
    src/js_host.cpp
    src/js/state.cpp
    src/js/modules.cpp
    src/js/storage.cpp
    src/js/pbkdf2_worker.cpp
    src/js/profiler.cpp
    src/js/dispatch.cpp
    src/js/events.cpp
    src/js_bindings.cpp
    src/js_bindings/common.cpp
    src/js_bindings/player.cpp
    src/js_bindings/entity.cpp
    src/js_bindings/events_world.cpp
    src/js_bindings/server.cpp
    src/js_bindings/effects.cpp
    src/js_bindings/bsp.cpp
    src/js_bindings/controls.cpp
    src/js_bindings/boss.cpp
    src/js_bindings/bots.cpp
    src/js_bindings/state.cpp
    src/js_bindings/ez_compat.cpp
    PROPERTIES
    COMPILE_OPTIONS
        "-isystem;${QJS_DIR}"
)

target_compile_options(reze_mm_i386 PRIVATE
    -m32
    -fPIC
    -std=c++20
    -Wall
    -Wextra
    -Wno-unknown-pragmas
    -Wno-unused-parameter
    -fvisibility=hidden
    # Binary hardening (v1.0.0 freeze): strong stack canaries on every function
    # with a stack array; _FORTIFY_SOURCE=2 only where optimization is on
    # (Release) — it is a no-op/warning without -O.
    -fstack-protector-strong
    $<$<CONFIG:Release>:-D_FORTIFY_SOURCE=2>
    ${REZE_PREFIX_MAP_CXX_FLAG}
    ${REZE_EXTRA_CXX_OPTIONS}
)

target_link_options(reze_mm_i386 PRIVATE
    -m32
    -static-libstdc++
    -static-libgcc
    -Wl,--exclude-libs,ALL
    $<$<NOT:$<BOOL:${REZE_SANITIZE}>>:-Wl,--no-undefined>
    # Full RELRO (relro + now) + non-executable stack.
    -Wl,-z,relro,-z,now
    -Wl,-z,noexecstack
    # Strip release tarballs at link time (-s); debug info stays in
    # RelWithDebInfo/Debug builds.
    $<$<CONFIG:Release>:-s>
    ${REZE_EXTRA_LINK_OPTIONS}
)

target_link_libraries(reze_mm_i386 PRIVATE
    quickjs_ng
    m
    dl
    pthread
)

# ---------------------------------------------------------------------------
# ReZE Escapers-Zone AMX Mod X Compatibility Module (reze_ez_amxx_i386.so)
# Loaded by AMX Mod X in coexistence mode to bridge Escapers-Zone extra items
# and extra gameplay plugins synchronously to reze_mm_i386.so.
# ---------------------------------------------------------------------------
add_library(reze_ez_amxx_i386 SHARED
    ez_compat/module_main.cpp
    ez_compat/forwards.cpp
    ez_compat/natives_core.cpp
    ez_compat/natives_items.cpp
    ez_compat/natives_classes.cpp
    ez_compat/natives_legacy.cpp
)

target_compile_definitions(reze_ez_amxx_i386 PRIVATE REZE_VERSION="${REZE_VERSION}")

set_target_properties(reze_ez_amxx_i386 PROPERTIES
    PREFIX ""
    OUTPUT_NAME "reze_ez_amxx_i386"
    SUFFIX ".so"
    CXX_STANDARD 20
    CXX_STANDARD_REQUIRED ON
    CXX_EXTENSIONS OFF
)

target_include_directories(reze_ez_amxx_i386 PRIVATE
    "${CMAKE_CURRENT_SOURCE_DIR}/ez_compat"
    "${CMAKE_CURRENT_SOURCE_DIR}/src"
)

target_compile_options(reze_ez_amxx_i386 PRIVATE
    -m32
    -fPIC
    -std=c++20
    -Wall
    -Wextra
    -Wno-unknown-pragmas
    -Wno-unused-parameter
    -fvisibility=hidden
    -fstack-protector-strong
    $<$<CONFIG:Release>:-D_FORTIFY_SOURCE=2>
    ${REZE_PREFIX_MAP_CXX_FLAG}
    ${REZE_EXTRA_CXX_OPTIONS}
)

target_link_options(reze_ez_amxx_i386 PRIVATE
    -m32
    -static-libstdc++
    -static-libgcc
    -Wl,--exclude-libs,ALL
    $<$<NOT:$<BOOL:${REZE_SANITIZE}>>:-Wl,--no-undefined>
    -Wl,-z,relro,-z,now
    -Wl,-z,noexecstack
    $<$<CONFIG:Release>:-s>
    ${REZE_EXTRA_LINK_OPTIONS}
)

target_link_libraries(reze_ez_amxx_i386 PRIVATE
    dl
)

# ---------------------------------------------------------------------------
# Optional C++ host unit tests (registered with CTest)
# ---------------------------------------------------------------------------
set(REZE_NAVBAKE_SOURCES
    src/bots/brain/bsp_geometry.cpp
    src/bots/brain/nav_baker.cpp
    src/bots/brain/nav_baker_links.cpp
    src/bots/brain/nav_io.cpp
    src/bots/brain/steering.cpp
)
set(REZE_NAVMINE_SOURCES
    src/bots/brain/ghost_miner.cpp
    src/bots/brain/ghost_io.cpp
    src/bots/brain/nav_io.cpp
    src/bots/brain/smart_objects.cpp
    src/bots/brain/nav_flow.cpp
)
if(REZE_BUILD_TOOLS)
    add_executable(reze_navmine tools/navmine_main.cpp ${REZE_NAVMINE_SOURCES})
    set_target_properties(reze_navmine PROPERTIES
        CXX_STANDARD 20 CXX_STANDARD_REQUIRED ON CXX_EXTENSIONS OFF
    )
    target_include_directories(reze_navmine PRIVATE "${CMAKE_CURRENT_SOURCE_DIR}/src")
    target_compile_options(reze_navmine PRIVATE -Wall -Wextra -O2 ${REZE_EXTRA_CXX_OPTIONS})
    target_link_options(reze_navmine PRIVATE ${REZE_EXTRA_LINK_OPTIONS})

    add_executable(reze_navbake tools/navbake_main.cpp ${REZE_NAVBAKE_SOURCES})
    set_target_properties(reze_navbake PROPERTIES
        CXX_STANDARD 20 CXX_STANDARD_REQUIRED ON CXX_EXTENSIONS OFF
    )
    target_include_directories(reze_navbake PRIVATE "${CMAKE_CURRENT_SOURCE_DIR}/src")
    target_compile_options(reze_navbake PRIVATE -Wall -Wextra -O2 ${REZE_EXTRA_CXX_OPTIONS})
    target_link_options(reze_navbake PRIVATE ${REZE_EXTRA_LINK_OPTIONS})
endif()

enable_testing()
if(REZE_BUILD_HOST_TESTS)
    set(REZE_TESTS_DIR "${CMAKE_CURRENT_SOURCE_DIR}/../tests")

    add_executable(ez_compat_host_test
        "${REZE_TESTS_DIR}/ez_compat_host_test.cpp"
        src/bridge/ez_compat_host.cpp
    )
    set_target_properties(ez_compat_host_test PROPERTIES
        CXX_STANDARD 20
        CXX_STANDARD_REQUIRED ON
        CXX_EXTENSIONS OFF
    )
    target_include_directories(ez_compat_host_test PRIVATE
        "${CMAKE_CURRENT_SOURCE_DIR}/src"
        "${CMAKE_CURRENT_SOURCE_DIR}"
    )
    target_compile_options(ez_compat_host_test PRIVATE
        -m32
        -Wall
        -Wextra
        ${REZE_EXTRA_CXX_OPTIONS}
    )
    target_link_options(ez_compat_host_test PRIVATE
        -m32
        -rdynamic
        ${REZE_EXTRA_LINK_OPTIONS}
    )
    target_link_libraries(ez_compat_host_test PRIVATE dl)
    add_test(
        NAME ez_compat_host_test
        COMMAND ez_compat_host_test "$<TARGET_FILE:reze_ez_amxx_i386>"
    )

    add_executable(native_world_host_test
        "${REZE_TESTS_DIR}/native_world_host_test.cpp"
        src/world/mini_json.cpp
        src/world/bsp_entity_parser.cpp
        src/world/bsp_causal.cpp
        src/world/stripper.cpp
        src/world/unprecacher.cpp
    )
    set_target_properties(native_world_host_test PROPERTIES
        CXX_STANDARD 20
        CXX_STANDARD_REQUIRED ON
        CXX_EXTENSIONS OFF
    )
    target_include_directories(native_world_host_test PRIVATE
        "${CMAKE_CURRENT_SOURCE_DIR}/src"
    )
    target_compile_options(native_world_host_test PRIVATE
        -m32
        -Wall
        -Wextra
        ${REZE_EXTRA_CXX_OPTIONS}
    )
    target_link_options(native_world_host_test PRIVATE
        -m32
        ${REZE_EXTRA_LINK_OPTIONS}
    )
    add_test(NAME native_world_host_test COMMAND native_world_host_test)

    add_executable(bot_brain_host_test
        "${REZE_TESTS_DIR}/bot_brain_host_test.cpp"
        ${REZE_BOT_BRAIN_SOURCES}
    )
    set_target_properties(bot_brain_host_test PROPERTIES
        CXX_STANDARD 20 CXX_STANDARD_REQUIRED ON CXX_EXTENSIONS OFF
    )
    target_include_directories(bot_brain_host_test PRIVATE "${CMAKE_CURRENT_SOURCE_DIR}/src")
    target_compile_options(bot_brain_host_test PRIVATE -m32 -Wall -Wextra ${REZE_EXTRA_CXX_OPTIONS})
    target_link_options(bot_brain_host_test PRIVATE -m32 ${REZE_EXTRA_LINK_OPTIONS})
    add_test(NAME bot_brain_host_test COMMAND bot_brain_host_test)

    add_executable(bot_tactics_host_test
        "${REZE_TESTS_DIR}/bot_tactics_host_test.cpp"
        src/bots/brain/nav_io.cpp
        src/bots/brain/nav_flow.cpp
        src/bots/brain/smart_objects.cpp
        src/bots/brain/influence.cpp
        src/bots/brain/iaus.cpp
    )
    set_target_properties(bot_tactics_host_test PROPERTIES
        CXX_STANDARD 20 CXX_STANDARD_REQUIRED ON CXX_EXTENSIONS OFF
    )
    target_include_directories(bot_tactics_host_test PRIVATE "${CMAKE_CURRENT_SOURCE_DIR}/src")
    target_compile_options(bot_tactics_host_test PRIVATE -m32 -Wall -Wextra ${REZE_EXTRA_CXX_OPTIONS})
    target_link_options(bot_tactics_host_test PRIVATE -m32 ${REZE_EXTRA_LINK_OPTIONS})
    add_test(NAME bot_tactics_host_test COMMAND bot_tactics_host_test)

    add_executable(bot_combat_host_test
        "${REZE_TESTS_DIR}/bot_combat_host_test.cpp"
        src/bots/brain/combat.cpp
    )
    set_target_properties(bot_combat_host_test PROPERTIES
        CXX_STANDARD 20 CXX_STANDARD_REQUIRED ON CXX_EXTENSIONS OFF
    )
    target_include_directories(bot_combat_host_test PRIVATE "${CMAKE_CURRENT_SOURCE_DIR}/src")
    target_compile_options(bot_combat_host_test PRIVATE -m32 -Wall -Wextra ${REZE_EXTRA_CXX_OPTIONS})
    target_link_options(bot_combat_host_test PRIVATE -m32 ${REZE_EXTRA_LINK_OPTIONS})
    add_test(NAME bot_combat_host_test COMMAND bot_combat_host_test)

    add_executable(nav_baker_host_test
        "${REZE_TESTS_DIR}/nav_baker_host_test.cpp"
        src/bots/brain/nav_flow.cpp
        ${REZE_NAVBAKE_SOURCES}
    )
    set_target_properties(nav_baker_host_test PROPERTIES
        CXX_STANDARD 20 CXX_STANDARD_REQUIRED ON CXX_EXTENSIONS OFF
    )
    target_include_directories(nav_baker_host_test PRIVATE "${CMAKE_CURRENT_SOURCE_DIR}/src")
    target_compile_options(nav_baker_host_test PRIVATE -Wall -Wextra ${REZE_EXTRA_CXX_OPTIONS})
    target_link_options(nav_baker_host_test PRIVATE ${REZE_EXTRA_LINK_OPTIONS})
    add_test(NAME nav_baker_host_test COMMAND nav_baker_host_test)

    add_executable(ghost_miner_host_test
        "${REZE_TESTS_DIR}/ghost_miner_host_test.cpp"
        ${REZE_NAVMINE_SOURCES}
    )
    set_target_properties(ghost_miner_host_test PROPERTIES
        CXX_STANDARD 20 CXX_STANDARD_REQUIRED ON CXX_EXTENSIONS OFF
    )
    target_include_directories(ghost_miner_host_test PRIVATE "${CMAKE_CURRENT_SOURCE_DIR}/src")
    target_compile_options(ghost_miner_host_test PRIVATE -Wall -Wextra ${REZE_EXTRA_CXX_OPTIONS})
    target_link_options(ghost_miner_host_test PRIVATE ${REZE_EXTRA_LINK_OPTIONS})
    add_test(NAME ghost_miner_host_test COMMAND ghost_miner_host_test)

    add_executable(train_unblock_host_test
        "${REZE_TESTS_DIR}/train_unblock_host_test.cpp"
        src/bridge/train_unblock.cpp
    )
    set_target_properties(train_unblock_host_test PROPERTIES
        CXX_STANDARD 20
        CXX_STANDARD_REQUIRED ON
        CXX_EXTENSIONS OFF
    )
    target_include_directories(train_unblock_host_test PRIVATE
        "${CMAKE_CURRENT_SOURCE_DIR}/src"
    )
    target_include_directories(train_unblock_host_test SYSTEM PRIVATE
        "${METAMOD_DIR}"
        "${REHLDS_DIR}/common"
        "${REHLDS_DIR}/dlls"
        "${REHLDS_DIR}/engine"
        "${REHLDS_DIR}/pm_shared"
        "${REHLDS_DIR}/public/rehlds"
        "${REHLDS_DIR}/public"
    )
    target_compile_options(train_unblock_host_test PRIVATE
        -m32
        -Wall
        -Wextra
        -Wno-unknown-pragmas
        -Wno-unused-parameter
        ${REZE_EXTRA_CXX_OPTIONS}
    )
    target_link_options(train_unblock_host_test PRIVATE
        -m32
        ${REZE_EXTRA_LINK_OPTIONS}
    )
    add_test(NAME train_unblock_host_test COMMAND train_unblock_host_test)
endif()
