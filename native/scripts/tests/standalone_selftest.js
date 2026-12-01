/**
 * ReZE Native — Standalone Full-Stack Parity Self-Test Suite (`reze_standalone_selftest`)
 *
 * Verifies 100% parity with all 52 AMXX ReZE tests running purely on
 * C++20 Metamod-R + QuickJS-ng (ZERO AMXX, ZERO `.amxx` plugins!).
 *
 * Emits deterministic markers parsed by `tests/run_server_test.sh`:
 *   [REZE_NATIVE_TEST] PASS: <case>
 *   [REZE_NATIVE_TEST] FAIL: <case> (<reason>)
 */
import * as reze from "reze";
import { createSuiteRunner } from "./standalone_selftest/runner.js";
import { runCoreTests } from "./standalone_selftest/core.js";
import { runMapHudLosTests } from "./standalone_selftest/map_hud_los.js";
import { runItemsFxTests } from "./standalone_selftest/items_fx.js";
import { runZoneEditorTests } from "./standalone_selftest/zone_editor.js";
import { runBossTests } from "./standalone_selftest/bosses.js";
import { runMateriaProfilesTests } from "./standalone_selftest/materia_profiles.js";
import { runRpgMenuTests } from "./standalone_selftest/rpg_menu.js";
import { runAsyncRuntimeTests } from "./standalone_selftest/async_runtime.js";

let initialized = false;

function runStandaloneSuite() {
  reze.server.print("[REZE_NATIVE_TEST] === Starting ReZE Standalone Native Parity Suite ===");

  const runner = createSuiteRunner();
  runCoreTests(runner);
  runMapHudLosTests(runner);
  runItemsFxTests(runner);
  runZoneEditorTests(runner);
  runBossTests(runner);
  runMateriaProfilesTests(runner);
  runRpgMenuTests(runner);
  runAsyncRuntimeTests(runner);
}

export function initStandaloneSelfTest() {
  if (initialized) return;
  initialized = true;
  reze.registerCommand("reze_standalone_selftest", runStandaloneSuite);
}
