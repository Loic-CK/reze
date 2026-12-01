import * as reze from "reze";
import * as core from "../../core/engine.js";

export function createSuiteRunner() {
  const counts = { passed: 0, failed: 0 };

  function record(ok) {
    if (ok) counts.passed += 1;
    else counts.failed += 1;
  }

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

  function num2(v, fallback = 0) {
    const n = Number(v);
    return Number.isFinite(n) ? n : fallback;
  }

  function runSync(name, fn) {
    try {
      const detail = fn();
      pass(name, typeof detail === "string" ? detail : "");
      return true;
    } catch (err) {
      fail(name, err instanceof Error ? err.message : String(err));
      return false;
    }
  }

  function findAliveHumanBot() {
    const alive = reze.players.alive();
    return alive.find((p) => p.bot && core.isHuman(p.id)) || alive.find((p) => core.isHuman(p.id)) || null;
  }

  function findAliveZombieBot() {
    const alive = reze.players.alive();
    return alive.find((p) => p.bot && core.isZombie(p.id)) || alive.find((p) => core.isZombie(p.id)) || null;
  }

  function withAliveZombieBot(fn) {
    let zb = findAliveZombieBot();
    if (zb) {
      return fn(zb);
    }
    const humans = reze.players
      .alive()
      .filter((p) => p.bot && core.isHuman(p.id));
    const pool =
      humans.length > 0
        ? humans
        : reze.players.alive().filter((p) => core.isHuman(p.id));
    assert(pool.length >= 1, "no alive zombie bot and no alive human to temp-infect");
    const tempId = pool[0].id;
    assert(
      core.infect(tempId, 0, core.InfectReason.API, false, true) === true,
      "temp infect failed"
    );
    try {
      zb = reze.players.byId(tempId);
      assert(zb && core.isZombie(zb.id), "temp-infected zombie missing");
      return fn(zb);
    } finally {
      core.humanize(tempId, core.HumanReason.API, true);
    }
  }

  return {
    counts,
    record,
    runSync,
    pass,
    fail,
    assert,
    num2,
    findAliveHumanBot,
    findAliveZombieBot,
    withAliveZombieBot,
  };
}
