/**
 * ReZE Native — Phase A Automated Self-Test Suite (`reze_native_selftest`)
 *
 * Emits deterministic markers parsed by `tests/run_server_test.sh`:
 *   [REZE_NATIVE_TEST] PASS: <case>
 *   [REZE_NATIVE_TEST] FAIL: <case> (<reason>)
 */
import * as reze from "reze";
import * as mapprofile from "../modules/mapprofile.js";

function pass(name, detail = "") {
  const suffix = detail ? ` (${detail})` : "";
  reze.server.print(`[REZE_NATIVE_TEST] PASS: ${name}${suffix}`);
}

function fail(name, reason) {
  reze.server.print(`[REZE_NATIVE_TEST] FAIL: ${name} (${reason})`);
}

function assert(cond, reason) {
  if (!cond) {
    throw new Error(reason);
  }
}

function runSyncCase(name, fn) {
  try {
    const detail = fn();
    pass(name, typeof detail === "string" ? detail : "");
    return true;
  } catch (err) {
    fail(name, err instanceof Error ? err.message : String(err));
    return false;
  }
}

function runSelfTestSuite() {
  reze.server.print("[REZE_NATIVE_TEST] === Starting ReZE Native Self-Test Suite ===");

  let passed = 0;
  let failed = 0;
  const record = (ok) => {
    if (ok) passed += 1;
    else failed += 1;
  };

  // 1. QuickJS-ng ES2023 features + reze.vec math
  record(
    runSyncCase("es2023_and_vec", () => {
      const raw = JSON.stringify({ ok: true, arr: [1, 2, 3], nested: { k: "reze" } });
      const parsed = JSON.parse(raw);
      assert(parsed.ok === true && parsed.arr.length === 3 && parsed.nested.k === "reze", "JSON round-trip mismatch");

      const m = new Map([["a", 10], ["b", 20]]);
      const s = new Set([1, 2, 2, 3]);
      assert(m.get("a") + m.get("b") === 30 && s.size === 3, "Map/Set check failed");

      const a = { x: 3, y: 4, z: 0 };
      const b = { x: 1, y: 2, z: 2 };
      const sum = reze.vec.add(a, b);
      assert(sum.x === 4 && sum.y === 6 && sum.z === 2, "vec.add mismatch");
      const diff = reze.vec.sub(sum, b);
      assert(Math.abs(diff.x - 3) < 1e-4 && Math.abs(diff.y - 4) < 1e-4, "vec.sub mismatch");
      const scaled = reze.vec.scale(a, 2);
      assert(scaled.x === 6 && scaled.y === 8, "vec.scale mismatch");
      assert(Math.abs(reze.vec.length(a) - 5) < 1e-4, "vec.length mismatch");
      assert(Math.abs(reze.vec.length2D({ x: 3, y: 4, z: 99 }) - 5) < 1e-4, "vec.length2D mismatch");
      assert(Math.abs(reze.vec.dot(a, b) - 11) < 1e-4, "vec.dot mismatch");
      assert(Math.abs(reze.vec.distance({ x: 0, y: 0, z: 0 }, { x: 0, y: 3, z: 4 }) - 5) < 1e-4, "vec.distance mismatch");
      const unit = reze.vec.normalize(a);
      assert(Math.abs(reze.vec.length(unit) - 1) < 1e-4, "vec.normalize mismatch");

      return "JSON+Map+Set+vec verified";
    })
  );

  // 2. reze.server & cvar queries
  record(
    runSyncCase("server_and_cvars", () => {
      const mapName = reze.server.mapName;
      assert(typeof mapName === "string" && mapName.length > 0, `invalid mapName='${mapName}'`);
      assert(reze.server.maxPlayers > 0 && reze.server.maxPlayers <= 32, `invalid maxPlayers=${reze.server.maxPlayers}`);
      assert(typeof reze.server.gameTime === "number" && reze.server.gameTime >= 0, `invalid gameTime=${reze.server.gameTime}`);

      const api = reze.server.apiVersions;
      assert(api.rehldsMajor >= 3, `unexpected rehldsMajor=${api.rehldsMajor}`);
      assert(api.regameMajor >= 5, `unexpected regameMajor=${api.regameMajor}`);

      const airAccel = reze.server.getCvarFloat("sv_airaccelerate");
      assert(typeof airAccel === "number" && Number.isFinite(airAccel) && airAccel > 0, `invalid sv_airaccelerate=${airAccel}`);

      return `map=${mapName} maxPlayers=${reze.server.maxPlayers} sv_airaccelerate=${airAccel}`;
    })
  );

  // 3. reze.bsp.getMapData() on live map (e.g. ze_jurassicpark4)
  record(
    runSyncCase("bsp_entity_graph", () => {
      const data = reze.bsp.getMapData();
      assert(data && data.valid === true, `BSP invalid for map '${reze.server.mapName}'`);
      assert(data.bspVersion === 30, `unexpected bspVersion=${data.bspVersion}`);
      assert(Array.isArray(data.entities) && data.entities.length > 0, "no BSP entities parsed");

      const buttons = data.entities.filter((e) => e.classname === "func_button");
      const breakables = data.entities.filter((e) => e.classname === "func_breakable");
      const linked = data.entities.filter(
        (e) => (e.target && e.target.length > 0) || (Array.isArray(e.outputs) && e.outputs.length > 0)
      );

      if (data.mapName.toLowerCase().startsWith("ze_")) {
        assert(buttons.length > 0, `expected func_button entities on ${data.mapName}`);
        assert(breakables.length > 0, `expected func_breakable entities on ${data.mapName}`);

        const hasNonZeroCentroid = [...buttons, ...breakables].some((e) => {
          const c = e.centroid;
          return e.hasBrushBounds && (Math.abs(c.x) + Math.abs(c.y) + Math.abs(c.z) > 0.1);
        });
        assert(hasNonZeroCentroid, "no func_button/func_breakable had a non-zero resolved brush centroid");
        assert(linked.length > 0, "no target links found in BSP entity graph");
      }

      const prof = mapprofile.ensureProfile();
      assert(
        prof && prof.valid === true && prof.mapName === String(reze.server.mapName || "").toLowerCase(),
        `ensureProfile() did not return a valid profile for '${reze.server.mapName}': ${prof ? `valid=${prof.valid} map=${prof.mapName}` : "null"}`
      );

      return `v${data.bspVersion} ents=${data.entities.length} buttons=${buttons.length} breakables=${breakables.length} links=${linked.length} objs=${data.objectives.length} profile=${prof.mapName}`;
    })
  );

  // 4. reze.players queries on live YaPB bots
  let testPlayerId = 1;
  record(
    runSyncCase("players_query", () => {
      const all = reze.players.all();
      const alive = reze.players.alive();
      assert(all.length > 0, "no connected players/bots found");
      assert(reze.players.count() === all.length, `players.count()=${reze.players.count()} != all.length=${all.length}`);

      let botCount = 0;
      for (const p of all) {
        assert(p.id >= 1 && p.id <= reze.server.maxPlayers, `bad player id=${p.id}`);
        assert(p.connected === true, `player #${p.id} not connected`);
        assert(typeof p.name === "string" && p.name.length > 0, `player #${p.id} empty name`);
        assert(p.origin && Number.isFinite(p.origin.x) && Number.isFinite(p.origin.y) && Number.isFinite(p.origin.z), `player #${p.id} bad origin`);
        assert(p.team >= 0 && p.team <= 3, `player #${p.id} bad team=${p.team}`);
        const lookup = reze.players.byId(p.id);
        assert(lookup !== null && lookup.id === p.id, `players.byId(${p.id}) lookup failed`);
        if (p.bot === true) botCount += 1;
      }

      assert(botCount > 0, "expected at least 1 connected YaPB bot with bot === true");
      assert(alive.length > 0, "expected at least 1 alive player/bot");
      testPlayerId = alive[0].id;

      return `connected=${all.length} alive=${alive.length} bots=${botCount}`;
    })
  );

  // 5. reze.hide C++ network teammate hide toggle & query
  record(
    runSyncCase("hide_toggle", () => {
      const prev = reze.hide.getMode(testPlayerId);

      reze.hide.setMode(testPlayerId, "distance", 256);
      const m1 = reze.hide.getMode(testPlayerId);
      assert(m1.mode === "distance" && Math.abs(m1.radius - 256) < 0.5, `expected distance/256, got ${m1.mode}/${m1.radius}`);

      reze.hide.setMode(testPlayerId, "teammates", 0);
      const m2 = reze.hide.getMode(testPlayerId);
      assert(m2.mode === "teammates", `expected teammates, got ${m2.mode}`);

      reze.hide.refresh();
      reze.hide.setMode(testPlayerId, prev.mode, prev.radius);
      const restored = reze.hide.getMode(testPlayerId);
      assert(restored.mode === prev.mode, `failed to restore hide mode to ${prev.mode}`);

      return `slot=#${testPlayerId} distance->teammates->${prev.mode}`;
    })
  );

  // 6. reze.semiclip C++ O(1) mode get/set
  record(
    runSyncCase("semiclip_api", () => {
      const orig = reze.semiclip.getMode();
      assert(orig === "off" || orig === "humans" || orig === "all", `invalid initial semiclip mode='${orig}'`);

      reze.semiclip.setMode("humans");
      assert(reze.semiclip.getMode() === "humans", `expected 'humans', got '${reze.semiclip.getMode()}'`);

      reze.semiclip.setMode("all");
      assert(reze.semiclip.getMode() === "all", `expected 'all', got '${reze.semiclip.getMode()}'`);

      // Restore original mode cleanly so Phase A coexistence with AMXX is preserved
      reze.semiclip.setMode(orig);
      assert(reze.semiclip.getMode() === orig, `failed to restore semiclip mode to '${orig}'`);

      return `restored=${orig}`;
    })
  );

  // 7. reze.state hot-reload persistence & reze.storage disk KV
  record(
    runSyncCase("state_and_storage", () => {
      const bootCount = reze.state.get("reze.bootCount");
      assert(typeof bootCount === "number" && bootCount >= 1, `missing reze.bootCount=${bootCount}`);

      // Mark a persistent key so post-reload checks can also confirm preservation
      reze.state.set("selftest.persisted", "reze_native_alive");
      assert(reze.state.has("selftest.persisted") === true, "state.has returned false");
      assert(reze.state.get("selftest.persisted") === "reze_native_alive", "state.get mismatch");

      reze.state.set("selftest.temp", 123);
      assert(reze.state.del("selftest.temp") === true, "state.del failed");
      assert(reze.state.has("selftest.temp") === false, "state.has true after del");

      const payload = { ok: true, count: 42, tag: "reze_native" };
      assert(reze.storage.save("selftest", "probe", payload) === true, "storage.save returned false");
      const loaded = reze.storage.load("selftest", "probe");
      assert(
        loaded !== null && loaded.ok === true && loaded.count === 42 && loaded.tag === "reze_native",
        `storage.load mismatch: ${JSON.stringify(loaded)}`
      );
      assert(reze.storage.remove("selftest", "probe") === true, "storage.remove returned false");
      const afterRemove = reze.storage.load("selftest", "probe");
      assert(afterRemove === null, "storage.load non-null after remove");

      return `bootCount=${bootCount} storage=save/load/remove ok`;
    })
  );

  // 8. reze.perf timing readout & snapshot
  record(
    runSyncCase("perf_metrics", () => {
      const t0 = reze.perf.nowMs();
      const tok = reze.perf.begin("native_selftest_probe");
      let acc = 0;
      for (let i = 0; i < 500; i++) acc += i;
      const elapsed = reze.perf.end(tok);
      const t1 = reze.perf.nowMs();

      assert(acc === 124750, "probe math check failed");
      assert(typeof elapsed === "number" && elapsed >= 0, `invalid perf.end=${elapsed}`);
      assert(t1 >= t0, `nowMs non-monotonic (${t0} -> ${t1})`);

      const snap = reze.perf.snapshot();
      const entry = snap["native_selftest_probe"];
      assert(entry && entry.calls >= 1 && entry.avgMs >= 0 && entry.maxMs >= 0, "snapshot missing probe entry");

      return `calls=${entry.calls} avg=${entry.avgMs.toFixed(3)}ms`;
    })
  );

  // 9. Async Promise microtask + reze.setTimeout callback (150ms)
  const startMs = reze.perf.nowMs();
  let promiseResolved = false;
  Promise.resolve("es2023_ok").then((val) => {
    if (val === "es2023_ok") {
      promiseResolved = true;
    }
  });

  reze.setTimeout(() => {
    const dt = reze.perf.nowMs() - startMs;
    if (!promiseResolved) {
      fail("async_timer", "ES2023 Promise microtask did not flush before timer");
      failed += 1;
    } else if (dt < 75) {
      fail("async_timer", `timer fired too early (${dt.toFixed(1)}ms < 75ms)`);
      failed += 1;
    } else {
      pass("async_timer", `fired in ${dt.toFixed(1)}ms, promise=ok`);
      passed += 1;
    }
    reze.server.print(
      `[REZE_NATIVE_TEST] SUMMARY: ${passed} passed, ${failed} failed (boots=${reze.state.get("reze.bootCount")}, reloads=${reze.state.get("reze.reloadCount")})`
    );
  }, 150);
}

export function registerNativeSelfTest() {
  reze.registerCommand("reze_native_selftest", runSelfTestSuite);
  reze.registerCommand("reze_reload_rollback_probe", (args = []) => {
    const action = String(args[0] || "").toLowerCase();
    if (action === "arm") {
      reze.state.set("reze.test.reloadRollbackProbe", true);
      reze.state.set("reze.test.reloadRollbackBoots", reze.state.get("reze.bootCount") || 1);
      reze.state.set("reze.test.reloadRollbackReloads", reze.state.get("reze.reloadCount") || 0);
      reze.state.set("reze.test.reloadRollbackMaxspeed", reze.server.getCvarFloat("sv_maxspeed"));
      reze.state.set("reze.test.reloadRollbackFastBhop", reze.physics.isFastBhop());
      reze.state.set(
        "reze.test.reloadRollbackNoJumpSlowdown",
        reze.physics.isNoJumpSlowdown()
      );
      reze.state.set("reze.test.reloadRollbackSemiclip", reze.semiclip.getMode());
      reze.storage.save("reze_test", "reload_rollback", "baseline");
      reze.server.writeFile("addons/reze/data/reload_rollback_probe.txt", "baseline");
      reze.server.print("[REZE_NATIVE_TEST] reload rollback probe armed");
      return;
    }
    if (action === "clear") {
      for (const key of [
        "reze.test.reloadRollbackProbe",
        "reze.test.reloadRollbackBoots",
        "reze.test.reloadRollbackReloads",
        "reze.test.reloadRollbackMaxspeed",
        "reze.test.reloadRollbackFastBhop",
        "reze.test.reloadRollbackNoJumpSlowdown",
        "reze.test.reloadRollbackSemiclip",
      ]) {
        reze.state.del(key);
      }
      reze.storage.remove("reze_test", "reload_rollback");
      reze.server.deleteFile("addons/reze/data/reload_rollback_probe.txt");
      reze.server.print("[REZE_NATIVE_TEST] reload rollback probe cleared");
      return;
    }

    const probeEntities = reze.entities
      .findByClass("info_target")
      .filter((entity) => entity && entity.valid && entity.targetname === "reze_reload_rollback_probe")
      .length;
    const bootsRestored =
      (reze.state.get("reze.bootCount") || 1) ===
      (reze.state.get("reze.test.reloadRollbackBoots") || 1);
    const reloadsRestored =
      (reze.state.get("reze.reloadCount") || 0) ===
      (reze.state.get("reze.test.reloadRollbackReloads") || 0);
    const maxspeedRestored =
      reze.server.getCvarFloat("sv_maxspeed") ===
      reze.state.get("reze.test.reloadRollbackMaxspeed");
    const storageRestored =
      reze.storage.load("reze_test", "reload_rollback") === "baseline";
    const fileRestored =
      reze.server.readFile("addons/reze/data/reload_rollback_probe.txt") === "baseline";
    const physicsRestored =
      reze.physics.isFastBhop() ===
        reze.state.get("reze.test.reloadRollbackFastBhop") &&
      reze.physics.isNoJumpSlowdown() ===
        reze.state.get("reze.test.reloadRollbackNoJumpSlowdown") &&
      reze.semiclip.getMode() ===
        reze.state.get("reze.test.reloadRollbackSemiclip");
    const markerPreserved = reze.state.get("reze.test.reloadRollbackProbe") === true;
    const restored =
      probeEntities === 0 &&
      bootsRestored &&
      reloadsRestored &&
      maxspeedRestored &&
      storageRestored &&
      fileRestored &&
      physicsRestored &&
      markerPreserved;
    reze.server.print(
      `[REZE_NATIVE_TEST] ${restored ? "PASS" : "FAIL"}: reload_rollback_context ` +
        `probeEntities=${probeEntities} boots=${bootsRestored} reloads=${reloadsRestored} ` +
        `cvar=${maxspeedRestored} storage=${storageRestored} file=${fileRestored} ` +
        `physics=${physicsRestored} marker=${markerPreserved}`
    );
  });
}
