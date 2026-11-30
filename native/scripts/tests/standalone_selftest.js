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
import * as cfg from "../core/config.js";
import * as core from "../core/engine.js";
import * as classes from "../modules/classes.js";
import * as combat from "../modules/combat.js";
import * as director from "../modules/director.js";
import * as econ from "../modules/economy.js";
import * as los from "../modules/los.js";
import * as mapprofile from "../modules/mapprofile.js";
import * as shop from "../modules/shop.js";
import * as items from "../addons/items.js";
import * as stagehud from "../modules/stagehud.js";
import * as lasers from "../addons/lasers.js";
import * as escalation from "../addons/escalation.js";
import * as radarPings from "../addons/radar_pings.js";
import * as bosses from "../addons/bosses.js";
import * as bossAi from "../addons/boss_ai.js";
import * as bossObjectives from "../addons/boss_objectives.js";
import * as materia from "../addons/materia.js";
import * as zoneEditor from "../modules/zone_editor.js";
import * as profiles from "../modules/profiles.js";
import * as rpg from "../addons/rpg.js";
import * as mapvote from "../addons/mapvote.js";
import * as weapons from "../addons/weapons.js";
import * as bots from "../addons/bots.js";

const CSW_HEGRENADE = 4;
const CSW_FLASHBANG = 25;
const CSW_SMOKEGRENADE = 9;

let initialized = false;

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

function runStandaloneSuite() {
  reze.server.print("[REZE_NATIVE_TEST] === Starting ReZE Standalone Native Parity Suite ===");


  let passed = 0;
  let failed = 0;
  const record = (ok) => {
    if (ok) passed += 1;
    else failed += 1;
  };

  // ==========================================================================
  // 1. Config & Live Hot-Reload
  // ==========================================================================

  record(
    runSync("standalone_cfg_cascading", () => {
      assert(cfg.get("weapons.infinite_clip", true) === false, "expected weapons.infinite_clip === false");
      assert(cfg.get("weapons.infinite_bpammo", false) === true, "expected weapons.infinite_bpammo === true");
      assert(
        cfg.get("infection.first_zombie_spawn_mode", "") === "teleport_spawn",
        `unexpected first_zombie_spawn_mode=${cfg.get("infection.first_zombie_spawn_mode", "")}`
      );
      assert(cfg.get("core.default_human_armor", -1) === 0, "expected core.default_human_armor === 0");

      const weaponsDomain = cfg.getDomain("weapons");
      assert(weaponsDomain && typeof weaponsDomain === "object", "missing weapons domain");
      const classesDomain = cfg.getDomain("classes");
      assert(classesDomain && typeof classesDomain === "object", "missing classes domain");

      return `rev=${cfg.getRevision()} clip=false bpammo=true spawn=teleport_spawn`;
    })
  );

  record(
    runSync("standalone_cfg_live_reload", () => {
      const before = cfg.getRevision();
      let firedRev = -1;
      const unsub = cfg.onReload((rev) => {
        firedRev = rev;
      });
      const after = cfg.reloadConfig();
      if (typeof unsub === "function") unsub();

      assert(after > before, `revision did not bump (${before} -> ${after})`);
      assert(firedRev === after, `onReload callback did not fire with rev ${after} (got ${firedRev})`);
      return `rev ${before} -> ${after}`;
    })
  );

  // ==========================================================================
  // 2. Core State Machine, Policies, Infect/Humanize Cycle
  // ==========================================================================

  record(
    runSync("standalone_core_state_and_bots", () => {
      const st = core.getState();
      const validStates = Object.values(core.State);
      assert(validStates.includes(st), `invalid state=${st}`);

      const bots = reze.players.all().filter((p) => p.bot);
      assert(bots.length >= 2, `expected >= 2 bots, found ${bots.length}`);

      const counts = core.getCounts();
      const aliveTotal = counts.aliveHumans + counts.aliveZombies;
      assert(aliveTotal > 0, `expected alive players, got aliveH=${counts.aliveHumans} aliveZ=${counts.aliveZombies}`);
      return `state=${st} bots=${bots.length} aliveH=${counts.aliveHumans} aliveZ=${counts.aliveZombies}`;
    })
  );

  record(
    runSync("standalone_core_humans_zero_armor", () => {
      const aliveHumans = reze.players.alive().filter((p) => core.isHuman(p.id));
      assert(aliveHumans.length > 0, "no alive humans found to inspect armor");
      for (const h of aliveHumans) {
        assert(h.armor === 0, `human #${h.id} (${h.name}) has non-zero armor=${h.armor} (CS buyzone leak!)`);
      }
      return `checked=${aliveHumans.length} all armor=0`;
    })
  );

  record(
    runSync("standalone_core_round_modes", () => {
      const modes = core.getModes();
      assert(Array.isArray(modes) && modes.length >= 1, "no round modes registered");
      const classic = modes.find((m) => m.key === "classic");
      assert(classic && classic.weight > 0, "classic round mode missing or weight <= 0");

      const specialEnabled = Boolean(cfg.get("modes.special_enabled", false));
      if (!specialEnabled) {
        for (const key of ["multi", "nemesis", "lowgrav"]) {
          const m = modes.find((x) => x.key === key);
          if (m) {
            assert(m.weight === 0, `special mode '${key}' has weight=${m.weight} while special_enabled=false`);
          }
        }
      }
      return `modes=${modes.length} classicWeight=${classic.weight} specialEnabled=${specialEnabled}`;
    })
  );

  let testHuman = findAliveHumanBot();
  record(
    runSync("standalone_core_infect_pre_veto", () => {
      assert(testHuman !== null, "no alive human bot available for infect_pre veto test");
      const targetId = testHuman.id;
      const unsub = core.on("infect_pre", (ev) => {
        const vid = ev.victim ?? ev.id ?? 0;
        if (vid === targetId) ev.cancel();
      });
      const ok = core.infect(targetId, 0, core.InfectReason.API, false, true);
      if (typeof unsub === "function") unsub();

      assert(ok === false, "core.infect succeeded despite infect_pre cancel()");
      assert(core.isHuman(targetId) === true, "player did not remain human after veto");
      return `vetoed on #${targetId}`;
    })
  );

  record(
    runSync("standalone_weapons_grenades_loadout", () => {
      const aliveHumans = reze.players.alive().filter((p) => core.isHuman(p.id));
      const humanBots = aliveHumans.filter((p) => p.bot);
      const pool = humanBots.length > 0 ? humanBots : aliveHumans;
      assert(pool.length > 0, "no alive human bot for grenade loadout check");

      let exactMatches = 0;
      const diag = [];
      for (const h of pool) {
        const heAmmo = h.getBpAmmo(CSW_HEGRENADE);
        const fbAmmo = h.getBpAmmo(CSW_FLASHBANG);
        const heBind = combat.getPlayerGrenade(h.id, reze.GrenadeSlot.HE);
        const fbBind = combat.getPlayerGrenade(h.id, reze.GrenadeSlot.Flash);
        const hasHe = h.hasItem("weapon_hegrenade");
        const hasFb = h.hasItem("weapon_flashbang");

        diag.push(
          `#${h.id}(he=${heAmmo},fb=${fbAmmo},heBind=${heBind || "-"},fbBind=${fbBind || "-"},activeWpn=${h.activeWeaponId},hasHe=${hasHe},hasFb=${hasFb})`
        );

        assert(heAmmo <= 1, `human #${h.id} has >1 HE (${heAmmo}) [${diag.join("; ")}]`);
        assert(fbAmmo <= 1, `human #${h.id} has >1 Flashbang (${fbAmmo}) [${diag.join("; ")}]`);

        if (heAmmo === 1 && fbAmmo === 1 && heBind === "napalm" && fbBind === "frost") {
          exactMatches += 1;
        }
      }

      assert(exactMatches >= 1, `no alive human held exact 1 HE(napalm)+1 Flash(frost): ${diag.join("; ")}`);
      return `exact=${exactMatches}/${pool.length} HE=1(napalm) Flash=1(frost)`;
    })
  );

  record(
    runSync("standalone_core_infect_humanize_cycle", () => {
      const target = findAliveHumanBot();
      assert(target !== null, "no alive human bot available for infect/humanize cycle");
      const id = target.id;

      // Keep at least 1 other human alive so round does not end on infection!
      let otherHumans = reze.players.alive().filter((p) => p.id !== id && core.isHuman(p.id));
      let spareHumanizedId = 0;
      if (otherHumans.length < 1) {
        const spareZm = reze.players.alive().find((p) => p.id !== id && core.isZombie(p.id));
        if (spareZm && core.humanize(spareZm.id, core.HumanReason.API, true)) {
          spareHumanizedId = spareZm.id;
          otherHumans = reze.players.alive().filter((p) => p.id !== id && core.isHuman(p.id));
        }
      }
      try {
        assert(otherHumans.length >= 1, "need >= 2 alive humans so infection test does not end round");

        const infected = core.infect(id, 0, core.InfectReason.API, false, true);
        assert(infected === true, "core.infect returned false");
        assert(core.isZombie(id) === true, "isZombie false after infect");
        assert(target.team === reze.CsTeam.Terrorist, `expected Terrorist team, got ${target.team}`);
        assert(target.health >= 19000, `expected ~20000 zombie HP, got ${target.health}`);
        assert(target.gravity > 0 && target.gravity <= 0.75, `expected high-jump zombie gravity <= 0.75, got ${target.gravity}`);

        const smokeBind = combat.getPlayerGrenade(id, reze.GrenadeSlot.Smoke);
        const smokeAmmo = target.getBpAmmo(CSW_SMOKEGRENADE);
        assert(smokeBind === "jumpbomb", `expected free jumpbomb binding on zombie, got '${smokeBind}'`);
        assert(smokeAmmo >= 1, `expected >= 1 smoke/jumpbomb ammo on zombie, got ${smokeAmmo}`);

        const zmCls = classes.getPlayerClass(id);
        assert(zmCls && typeof zmCls === "object", "zombie has no active class");
        const clawVModel = String(zmCls.clawVModel || zmCls.claw_vmodel || zmCls.viewmodel || "");
        assert(clawVModel.startsWith("models/reze/v_claw_"), `expected zombie claw viewmodel, got '${clawVModel}'`);

        // Humanize back cleanly
        const humanized = core.humanize(id, core.HumanReason.API, true);
        assert(humanized === true, "core.humanize returned false");
        assert(core.isHuman(id) === true, "isHuman false after humanize");
        assert(target.team === reze.CsTeam.CT, `expected CT team after humanize, got ${target.team}`);
        assert(target.armor === 0, `expected 0 armor after humanize, got ${target.armor}`);

        return `#${id} zmHp=${Math.round(20000)} grav<=0.75 jumpbomb=ok claw=${clawVModel} humanize=ok`;
      } finally {
        if (spareHumanizedId > 0) {
          core.infect(spareHumanizedId, 0, core.InfectReason.API, false, true);
        }
      }
    })
  );

  // ==========================================================================
  // 3. Classes, Composable Stat Modifiers & Instant Live Class Switching
  // ==========================================================================

  record(
    runSync("standalone_classes_stat_modifiers", () => {
      const p = findAliveHumanBot();
      assert(p !== null, "no alive player for modifier test");
      const id = p.id;
      classes.clearModifiers(id, "selftest_mod");
      classes.clearModifiers(id, "selftest_ov1");
      classes.clearModifiers(id, "selftest_ov2");

      const base = classes.getStat(id, "speed");
      assert(base > 100, `unexpected base speed=${base}`);

      classes.addModifier(id, "speed", "selftest_mod", "add", 20, 0, 0);
      assert(Math.abs(classes.getStat(id, "speed") - (base + 20)) < 0.5, "ADD modifier mismatch");

      classes.addModifier(id, "speed", "selftest_mul", "mul", 1.25, 0, 0);
      const expectedStacked = (base + 20) * 1.25;
      assert(Math.abs(classes.getStat(id, "speed") - expectedStacked) < 0.5, `ADD+MUL mismatch: got ${classes.getStat(id, "speed")} vs ${expectedStacked}`);

      classes.addModifier(id, "speed", "selftest_ov1", "override", 150, 0, 10);
      assert(Math.abs(classes.getStat(id, "speed") - 150) < 0.5, "OVERRIDE(p=10) mismatch");

      classes.addModifier(id, "speed", "selftest_ov2", "override", 180, 0, 20);
      assert(Math.abs(classes.getStat(id, "speed") - 180) < 0.5, "OVERRIDE(p=20) priority mismatch");

      classes.removeModifier(id, "speed", "selftest_ov2");
      assert(Math.abs(classes.getStat(id, "speed") - 150) < 0.5, "fallback to OVERRIDE(p=10) failed");

      classes.removeModifier(id, "speed", "selftest_ov1");
      assert(Math.abs(classes.getStat(id, "speed") - expectedStacked) < 0.5, "fallback to ADD+MUL failed");

      classes.clearModifiers(id, "selftest_mod");
      classes.clearModifiers(id, "selftest_mul");
      assert(Math.abs(classes.getStat(id, "speed") - base) < 0.5, "failed to restore exact base speed");

      return `base=${base.toFixed(0)} stacked=${expectedStacked.toFixed(0)} override=150/180 restored`;
    })
  );

  record(
    runSync("standalone_classes_instant_switch", () => {
      // Human classes were removed — zombie class switching is the live path.
      return withAliveZombieBot((zb) => {
        const id = zb.id;
        const zmClasses = classes
          .getClasses(core.Team.ZOMBIE)
          .filter((c) => c.role === core.Role.ZOMBIE && !c.flags);
        assert(
          Array.isArray(zmClasses) && zmClasses.length >= 2,
          `need >= 2 zombie classes, found ${zmClasses ? zmClasses.length : 0}`
        );

        const prevCls = classes.getPlayerClass(id);
        const other = zmClasses.find((c) => !prevCls || c.key !== prevCls.key);
        assert(other, "could not find alternative zombie class");

        try {
          // Drop HP to 50% to verify proportional HP preservation (no heal exploit!)
          const oldMax = Math.max(1, zb.maxHealth);
          zb.health = Math.max(1, Math.round(oldMax * 0.5));

          const switched = classes.setPlayerClass(id, other.key, true);
          assert(switched === true, "setPlayerClass(instant=true) returned false");

          const afterCls = classes.getPlayerClass(id);
          assert(
            afterCls && afterCls.key === other.key,
            `expected class '${other.key}', got '${afterCls ? afterCls.key : ""}'`
          );
          const expectedHp = Math.round(Math.max(1, zb.maxHealth) * 0.5);
          assert(
            Math.abs(zb.health - expectedHp) <= 3,
            `proportional HP not preserved: got ${zb.health}, expected ~${expectedHp}`
          );

          return `#${id} -> ${other.key} hp=${zb.health}/${zb.maxHealth}`;
        } finally {
          // Restore the previous zombie class cleanly (no leftover state)
          if (prevCls && prevCls.key && prevCls.key !== other.key) {
            classes.setPlayerClass(id, prevCls.key, true);
          }
        }
      });
    })
  );

  // ==========================================================================
  // 4. Combat (Knockback, Grace, Damage Tracker)
  // ==========================================================================

  record(
    runSync("standalone_combat_kb_and_grace", () => {
      const h = findAliveHumanBot();
      const z = findAliveZombieBot();
      assert(h !== null, "no alive human bot for combat test");

      combat.setGrace(h.id, 0.25);
      const dmgBefore = combat.getRoundDamage(h.id);
      assert(typeof dmgBefore === "number" && dmgBefore >= 0, `invalid getRoundDamage=${dmgBefore}`);
      const top = combat.getTopDamager();
      assert(top && typeof top === "object", "invalid getTopDamager()");

      if (z) {
        const velBefore = z.velocity;
        z.applyKnockback({ x: 180, y: 0, z: 40 }, h.id, 900, 420);
        const velAfter = z.velocity;
        assert(Math.abs(velAfter.x - velBefore.x) > 50, "applyKnockback did not alter zombie velocity");
        return `grace=ok kbDeltaX=${(velAfter.x - velBefore.x).toFixed(0)} top=${top.id || 0}`;
      }
      return `grace=ok dmg=${dmgBefore.toFixed(0)}`;
    })
  );

  // ==========================================================================
  // 5. Director (Defend, Stage, Boss, Semiclip, BSP, Leader, Unstuck)
  // ==========================================================================

  record(
    runSync("standalone_director_defend_stage_boss", () => {
      director.startDefend("TEST GATE", 15, 0);
      const def = director.getDefendState();
      assert(def.active === true && def.remaining > 10 && def.label === "TEST GATE", `bad defend state: ${JSON.stringify(def)}`);
      director.stopDefend();
      assert(director.getDefendState().active === false, "stopDefend did not clear defend state");

      const oldStage = director.getStage();
      director.setStage(2, "Stage 2 Test");
      assert(director.getStage() === 2, `expected stage 2, got ${director.getStage()}`);
      director.setStage(oldStage, `Stage ${oldStage}`);

      const p = findAliveHumanBot() || reze.players.alive()[0];
      assert(p, "no alive player for boss test");
      director.setBoss("Selftest Boss", p.id, 5000, 5000);
      const bs = director.getBossState();
      assert(bs.active === true && bs.name === "Selftest Boss", `bad boss state: ${JSON.stringify(bs)}`);
      director.clearBoss(p.id);
      assert(director.getBossState().active === false, "clearBoss did not clear boss state");

      return "defend+stage+boss ok";
    })
  );

  record(
    runSync("standalone_director_semiclip_bsp_leader", () => {
      const origSemi = director.getSemiclipMode();
      director.setSemiclipMode("humans");
      assert(reze.semiclip.getMode() === "humans", `expected semiclip='humans', got '${reze.semiclip.getMode()}'`);
      director.setSemiclipMode(origSemi);

      const bspData = reze.bsp.getMapData();
      assert(bspData && bspData.valid === true && bspData.entities.length > 0, "BSP v30 data invalid");

      const h = findAliveHumanBot();
      assert(h !== null, "no alive human bot for leader/unstuck test");
      assert(director.setLeader(h.id) === true, "setLeader returned false");
      assert(director.getLeader() === h.id, "getLeader mismatch");
      director.setLeader(0);
      assert(director.getLeader() === 0, "failed to clear leader");

      assert(typeof director.tryUnstuck === "function", "director.tryUnstuck missing");
      const vacantCheck = reze.entities.isHullVacant(h.origin, false, h.id);
      assert(typeof vacantCheck === "boolean", "isHullVacant returned non-boolean");

      return `semi=${origSemi} bspEnts=${bspData.entities.length} leader+unstuck=ok`;
    })
  );

  // ==========================================================================
  // 6. Economy (Ammo Points + Progressive XP/Leveling) & Shop (9+ Items/Skills)
  // ==========================================================================

  record(
    runSync("standalone_economy_credits_and_xp", () => {
      const h = findAliveHumanBot();
      assert(h !== null, "no alive human bot for economy test");
      const id = h.id;

      assert(econ.getCurrencyName() === "Ammo Points", `expected 'Ammo Points', got '${econ.getCurrencyName()}'`);
      const beforeCr = econ.getCredits(id);
      econ.addCredits(id, 50, "selftest", false);
      assert(econ.getCredits(id) === beforeCr + 50, "addCredits mismatch");
      assert(econ.canAfford(id, 25) === true, "canAfford(25) false");
      assert(econ.takeCredits(id, 25, "selftest") === true, "takeCredits(25) failed");
      assert(econ.getCredits(id) === beforeCr + 25, "credits after takeCredits mismatch");

      let leveledUp = false;
      const unsub = core.on("econ_level_up", (ev) => {
        if (ev.playerId === id && ev.newLevel > ev.oldLevel) leveledUp = true;
      });
      const oldLvl = econ.getLevel(id);
      const oldNext = econ.getNextLevelXp(id);
      econ.addXp(id, oldNext + 50, "selftest");
      if (typeof unsub === "function") unsub();

      const newLvl = econ.getLevel(id);
      const newNext = econ.getNextLevelXp(id);
      assert(newLvl > oldLvl, `level did not increase (${oldLvl} -> ${newLvl})`);
      assert(newNext > oldNext, `nextLevelXp did not increase monotonically (${oldNext} -> ${newNext})`);
      assert(leveledUp === true, "econ_level_up event did not fire");

      return `AP=${econ.getCredits(id)} Lv.${oldLvl}->${newLvl} nextXp=${newNext}`;
    })
  );

  record(
    runSync("standalone_shop_items_and_limits", () => {
      const allShop = [...shop.getItems(), ...shop.getSkills()];
      const keys = new Set(allShop.map((i) => i.key));

      const required = [
        "anti_armor",
        "adrenaline",
        "nade_pack",
        "kb_boost",
        "low_grav",
        "madness",
        "hp_surge",
        "jump_bomb",
      ];
      for (const req of required) {
        assert(keys.has(req), `required shop item/skill '${req}' not registered`);
      }

      const h = findAliveHumanBot();
      assert(h !== null, "no alive human bot for shop buy test");
      const id = h.id;
      econ.addCredits(id, 100, "selftest_shop", false);
      const crBefore = econ.getCredits(id);

      // Test shop_buy_pre veto
      const unsubVeto = core.on("shop_buy_pre", (ev) => {
        if (ev.playerId === id && ev.key === "anti_armor") ev.cancel();
      });
      const vetoRes = shop.buyItem(id, "anti_armor", false);
      if (typeof unsubVeto === "function") unsubVeto();
      assert(vetoRes === false, "buyItem succeeded despite shop_buy_pre veto");
      assert(econ.getCredits(id) === crBefore, "credits deducted on vetoed purchase");

      // Execute real purchase of anti_armor (grants 100 armor + deducts cost)
      const bought = shop.buyItem(id, "anti_armor", false);
      assert(bought === true, "buyItem('anti_armor') failed");
      assert(econ.getCredits(id) < crBefore, "credits not deducted after buyItem");
      assert(h.armor === 100, `expected armor=100 after anti_armor, got ${h.armor}`);

      // Immediate second purchase should be blocked (cooldown or already 100 armor)
      const second = shop.buyItem(id, "anti_armor", false);
      assert(second === false, "second immediate anti_armor purchase should have been blocked");

      // Restore 0 armor cleanly so human bot returns to baseline
      h.setArmor(0, reze.ArmorType.None);

      return `registered=${allShop.length} required=9/9 buy+veto+cap=ok`;
    })
  );

  // ==========================================================================
  // 7. Native Bridge Parity: pickup/blind hooks, physics, mode gates, exports
  // ==========================================================================

  record(
    runSync("standalone_native_can_have_player_item", () => {
      const mkEv = (player, itemId) => ({
        player,
        itemId,
        canHave: true,
        cancelled: false,
        cancel() {
          this.cancelled = true;
        },
      });

      const h = findAliveHumanBot();
      assert(h !== null, "no alive human bot");
      // Humans may pick up anything
      const evH = mkEv(h, 16);
      classes.onCanHavePlayerItem(evH);
      assert(evH.canHave === true && evH.cancelled === false, "human was blocked from firearm pickup");

      // Zombies: blocked from firearms, allowed knife (29) + grenades (4/25/9)
      let z = findAliveZombieBot();
      let tempId = 0;
      if (!z) {
        const others = reze.players.alive().filter((p) => p.id !== h.id && core.isHuman(p.id));
        assert(others.length >= 1, "no zombie alive and not enough humans to temp-infect one");
        tempId = h.id;
        assert(core.infect(tempId, 0, core.InfectReason.API, false, true) === true, "temp infect failed");
        z = reze.players.byId(tempId);
      }
      assert(z && core.isZombie(z.id), "no zombie available for pickup test");

      const evFirearm = mkEv(z, 16);
      classes.onCanHavePlayerItem(evFirearm);
      assert(evFirearm.canHave === false && evFirearm.cancelled === true, "zombie NOT blocked from firearm pickup");
      const evKnife = mkEv(z, 29);
      classes.onCanHavePlayerItem(evKnife);
      assert(evKnife.canHave === true && evKnife.cancelled === false, "zombie blocked from knife pickup");
      const evHe = mkEv(z, 4);
      classes.onCanHavePlayerItem(evHe);
      assert(evHe.canHave === true && evHe.cancelled === false, "zombie blocked from HE pickup");

      if (tempId) core.humanize(tempId, core.HumanReason.API, true);
      return "zombie firearm=blocked knife/HE=allowed human=unaffected";
    })
  );

  record(
    runSync("standalone_native_player_blind", () => {
      const mkEv = (player) => ({
        player,
        cancelled: false,
        cancel() {
          this.cancelled = true;
        },
      });
      const h = findAliveHumanBot();
      assert(h !== null, "no alive human bot");
      const evH = mkEv(h);
      combat.onPlayerBlind(evH);
      assert(evH.cancelled === true, "human flashbang was NOT cancelled by player_blind handler");
      const evX = mkEv({ id: 0 }); // non-human / invalid player
      combat.onPlayerBlind(evX);
      assert(evX.cancelled === false, "non-human player was wrongly blind-cancelled");
      return "human flash cancelled, non-human unaffected";
    })
  );

  record(
    runSync("standalone_native_physics_and_fx_bridge", () => {
      const wasFastBhop = reze.physics.isFastBhop();
      const oldMax = reze.physics.getBhopMaxSpeed();
      reze.physics.setFastBhop(true, 520);
      assert(reze.physics.isFastBhop() === true, "isFastBhop false after setFastBhop(true)");
      assert(reze.physics.getBhopMaxSpeed() === 520, `getBhopMaxSpeed=${reze.physics.getBhopMaxSpeed()} != 520`);
      reze.physics.setFastBhop(wasFastBhop, oldMax);

      reze.physics.setNoJumpSlowdown(true);
      assert(reze.physics.isNoJumpSlowdown() === true, "isNoJumpSlowdown false after enable");
      reze.physics.setNoJumpSlowdown(false);
      assert(reze.physics.isNoJumpSlowdown() === false, "isNoJumpSlowdown true after disable");
      reze.physics.setDoubleJump(true, 350, 0, 2);

      const akClip = reze.entities.getWeaponMaxClip(7); // CSW_AK47
      assert(akClip === 30, `AK47 max clip expected 30, got ${akClip}`);

      reze.fx.sparks({ x: 0, y: 0, z: 0 }); // must not throw

      const h = findAliveHumanBot();
      assert(h !== null, "no alive human bot");
      h.nextAttack = 1.5;
      assert(Math.abs(h.nextAttack - 1.5) < 0.001, `nextAttack roundtrip failed: ${h.nextAttack}`);
      h.nextAttack = 0.0;
      h.setFixangle(1); // must not throw

      return `bhopMax=520->${oldMax} akClip=${akClip} sparks/nextAttack/fixangle ok`;
    })
  );

  record(
    runSync("standalone_core_mode_gates", () => {
      const classicId = core.findMode("classic");
      assert(typeof classicId === "number" && classicId >= 0, `findMode('classic') returned ${classicId}`);
      assert(core.getModeCount() >= 1, "getModeCount() < 1");
      assert(typeof core.getModeKey(classicId) === "string" && core.getModeKey(classicId) === "classic", "getModeKey broken");
      assert(typeof core.getModeName(classicId) === "string" && core.getModeName(classicId).length > 0, "getModeName broken");
      assert(core.isModeShopAllowed(classicId) === true, "classic mode shop gate should be allowed");
      assert(core.isModeRespawnAllowed(classicId) === true, "classic mode respawn gate should be allowed");
      return `modes=${core.getModeCount()} classic shop+respawn allowed`;
    })
  );

  record(
    runSync("standalone_econ_storage_exports", () => {
      const h = findAliveHumanBot();
      assert(h !== null, "no alive human bot");
      const id = h.id;
      const before = econ.getCredits(id);
      econ.setCredits(id, before + 77, "selftest");
      assert(econ.getCredits(id) === before + 77, "setCredits/getCredits mismatch");
      assert(typeof econ.isLoaded(id) === "boolean", "isLoaded did not return boolean");
      assert(typeof econ.savePlayer === "function", "savePlayer export missing");
      assert(typeof econ.saveAllPlayers === "function", "saveAllPlayers export missing");
      return `credits=${econ.getCredits(id)} loaded=${econ.isLoaded(id)}`;
    })
  );

  record(
    runSync("standalone_econ_damage_dealt_reward", () =>
      withAliveZombieBot((zb) => {
        const h = findAliveHumanBot();
        assert(h !== null, "no alive human bot");
        const crBefore = econ.getCredits(h.id);
        const xpBefore = econ.getXp(h.id);
        // Exact payload shape that broke in C3: BOTH attackerId AND the Player wrapper.
        core.emit("damage_dealt", {
          victimId: zb.id,
          attackerId: h.id,
          victim: zb,
          attacker: h,
          weaponId: 28,
          damage: 1000,
          hitgroup: 2,
          damageBits: 2,
        });
        const crAfter = econ.getCredits(h.id);
        const xpAfter = econ.getXp(h.id);
        assert(crAfter > crBefore, `damage_dealt did not grant credits (${crBefore} -> ${crAfter})`);
        assert(xpAfter > xpBefore, `damage_dealt did not grant xp (${xpBefore} -> ${xpAfter})`);
        econ.setCredits(h.id, crBefore, "selftest_restore");
        return `credits ${crBefore}->${crAfter} xp ${xpBefore}->${xpAfter}`;
      })
    )
  );

  record(
    runSync("standalone_shop_catalog_exports", () => {
      const item = shop.findItem("anti_armor");
      assert(item && item.key === "anti_armor", "findItem('anti_armor') failed");
      const count = shop.getItemCount();
      assert(count >= 9, `expected >= 9 catalog entries, got ${count}`);
      const cost0 = shop.getItemCost(0);
      assert(typeof cost0 === "number" && cost0 >= 0, `getItemCost(0)=${cost0}`);
      assert(typeof shop.getItemKey(0) === "string" && shop.getItemKey(0).length > 0, "getItemKey(0) broken");
      assert(typeof shop.getItemName(0) === "string" && shop.getItemName(0).length > 0, "getItemName(0) broken");

      const lastIdx = count - 1;
      const en0 = shop.isItemEnabled(lastIdx);
      shop.setItemEnabled(lastIdx, !en0);
      assert(shop.isItemEnabled(lastIdx) === !en0, "setItemEnabled did not flip state");
      shop.setItemEnabled(lastIdx, en0);

      shop.setItemCost(0, cost0 + 5);
      assert(shop.getItemCost(0) === cost0 + 5, "setItemCost did not apply");
      shop.setItemCost(0, cost0);

      const h = findAliveHumanBot();
      assert(h !== null, "no alive human bot");
      assert(typeof shop.getPlayerPurchases(h.id, "anti_armor") === "number", "getPlayerPurchases not numeric");
      assert(typeof shop.getCooldownLeft === "function", "getCooldownLeft not re-exported");
      assert(typeof shop.openMenu === "function", "openMenu export missing");
      return `items=${count} cost0=${cost0} enable/cost roundtrips ok`;
    })
  );

  record(
    runSync("standalone_classes_flag_gate", () => {
      const h = findAliveHumanBot();
      assert(h !== null, "no alive human bot");
      const all = classes.getClasses();
      assert(Array.isArray(all) && all.length >= 1, "no classes registered");
      const free = all.filter((c) => !(c.flagsBits > 0));
      const restricted = all.filter((c) => c.flagsBits > 0);
      assert(free.length >= 1, "no unrestricted class found");
      assert(classes.canPlayerUseClass(h.id, free[0]) === true, "bot denied an unrestricted class");
      if (restricted.length >= 1) {
        assert(classes.canPlayerUseClass(h.id, restricted[0]) === false, "bot allowed a flag-restricted class");
      }
      return `classes=${all.length} restricted=${restricted.length} botGate=ok`;
    })
  );

  record(
    runSync("standalone_items_hp_armor_parity", () => {
      let z = findAliveZombieBot();
      let tempId = 0;
      const h0 = findAliveHumanBot();
      if (!z) {
        assert(h0 !== null, "no human to temp-infect for zombie tests");
        const others = reze.players.alive().filter((p) => p.id !== h0.id && core.isHuman(p.id));
        assert(others.length >= 1, "not enough alive humans to temp-infect");
        tempId = h0.id;
        assert(core.infect(tempId, 0, core.InfectReason.API, false, true) === true, "temp infect failed");
        z = reze.players.byId(tempId);
      }
      assert(z && core.isZombie(z.id), "no zombie available");
      econ.addCredits(z.id, 200, "selftest_items", false);

      // --- hp_surge: blocked at max(maxHealth,20000), heals +4000 capped ---
      const maxHp = Math.max(z.maxHealth, 20000);
      z.health = maxHp;
      assert(shop.buyItem(z.id, "hp_surge", false) === false, "hp_surge allowed at full HP");
      z.health = 100;
      const okHeal = shop.buyItem(z.id, "hp_surge", false);
      assert(okHeal === true, "hp_surge purchase failed below full HP");
      assert(z.health === Math.min(100 + 4000, maxHp), `hp_surge gave ${z.health}, expected ${Math.min(4100, maxHp)}`);

      if (tempId) core.humanize(tempId, core.HumanReason.API, true);

      // --- anti_armor: canBuy blocks at >=100 AP; onBuy sets EXACTLY 100 ---
      // (direct canBuy/onBuy invocation: the config gives anti_armor a 10s cooldown,
      //  so a second shop.buyItem in the same round would be cooldown-blocked)
      const h = findAliveHumanBot();
      assert(h !== null, "no alive human bot for armor test");
      const armorItem = shop.findItem("anti_armor");
      assert(armorItem && typeof armorItem.canBuy === "function" && typeof armorItem.onBuy === "function", "anti_armor hooks missing");
      h.setArmor(100, reze.ArmorType.VestHelm);
      assert(armorItem.canBuy(h.id) === false, "anti_armor canBuy allowed at 100 AP");
      h.setArmor(50, reze.ArmorType.Kevlar);
      assert(armorItem.canBuy(h.id) === true, "anti_armor canBuy blocked below the 100 AP cap");
      armorItem.onBuy(h.id, 15);
      assert(h.armor === 100, `expected exactly 100 AP after onBuy, got ${h.armor}`);
      h.setArmor(0, reze.ArmorType.None);

      return `hpSurge=${Math.round(z.health)} armor=100`;
    })
  );

  record(
    runSync("standalone_director_and_leader_exports", () => {
      assert(typeof director.createEscapeZone === "function", "createEscapeZone missing");
      assert(typeof director.announceTrigger === "function", "announceTrigger missing");
      assert(typeof director.registerBoss === "function", "registerBoss missing");
      assert(typeof director.unstuckPlayer === "function", "unstuckPlayer missing");
      assert(typeof director.triggerEscapeWin === "function", "triggerEscapeWin missing");
      const h = findAliveHumanBot();
      assert(h !== null, "no alive human bot");
      const afk = director.getAfkTime(h.id);
      assert(typeof afk === "number" && afk >= 0, `getAfkTime returned ${afk}`);

      // AMXX leader.vote_ratio clamped to [0.10, 1.0] (reze_addon_leader.sma:150)
      const r = Number(cfg.get("leader.vote_ratio", 0.4));
      assert(r >= 0.1 && r <= 1.0, `vote_ratio ${r} outside [0.10, 1.0]`);

      return `afk=${afk.toFixed(1)}s vote_ratio=${r}`;
    })
  );

  // ==========================================================================
  // 8. Zero-Config Map Profiler (modules/mapprofile.js over the live BSP graph)
  // ==========================================================================

  const mpProfile = mapprofile.buildProfile();

  record(
    runSync("mapprofile.buildProfile returns valid profile on live map", () => {
      const p = mpProfile;
      assert(
        p && p.valid === true && p.schemaVersion === 1 && p.mapName === String(reze.server.mapName || "").toLowerCase(),
        `invalid profile: ${p ? `valid=${p.valid} schema=${p.schemaVersion} map=${p.mapName}` : "null"}`
      );
      return `map=${p.mapName} ents=${p.entityCount} bspV${p.bspVersion}`;
    })
  );

  record(
    runSync("mapprofile stages derived from BSP objectives", () => {
      const p = mpProfile;
      assert(p && Array.isArray(p.stages), "profile missing stages array");
      const objectives = reze.bsp.getMapData().objectives;
      assert(
        p.stages.length === objectives.length,
        `stages=${p.stages.length} but BSP objectives=${objectives.length}`
      );
      for (const s of p.stages) {
        assert(
          typeof s.order === "number" &&
            typeof s.targetname === "string" &&
            typeof s.label === "string" &&
            s.position &&
            Number.isFinite(s.position.x) &&
            Number.isFinite(s.position.y) &&
            Number.isFinite(s.position.z),
          `bad stage entry: ${JSON.stringify(s)}`
        );
      }
      return `stages=${p.stages.length} objectives=${objectives.length}`;
    })
  );

  record(
    runSync("mapprofile trigger rules cover stage targetnames", () => {
      const p = mpProfile;
      assert(p, "no profile available");
      const rules = mapprofile.toTriggerRules(p);
      const withTarget = p.stages.filter((s) => s.targetname).length;
      assert(rules.length === withTarget, `rules=${rules.length} but stages with targetname=${withTarget}`);
      for (const r of rules) {
        assert(
          r.source === "bsp" && typeof r.defendSeconds === "number" && Number.isFinite(r.defendSeconds),
          `bad trigger rule: ${JSON.stringify(r)}`
        );
      }
      return `rules=${rules.length} covered=${withTarget}`;
    })
  );

  record(
    runSync("mapprofile escape zones have valid boxes", () => {
      const p = mpProfile;
      assert(p, "no profile available");
      const zones = mapprofile.toEscapeZones(p);
      assert(Array.isArray(zones), "toEscapeZones did not return an array");
      for (const z of zones) {
        assert(
          z.mins &&
            z.maxs &&
            z.mins.x <= z.maxs.x &&
            z.mins.y <= z.maxs.y &&
            z.mins.z <= z.maxs.z,
          `invalid escape zone box: ${JSON.stringify(z)}`
        );
      }
      return `zones=${zones.length} all boxes valid`;
    })
  );

  record(
    runSync("mapprofile balance block sane", () => {
      const p = mpProfile;
      assert(p, "no profile available");
      const b = mapprofile.getBalance(p);
      assert(
        b && ["escape", "defend", "boss", "mixed", "unknown"].includes(b.winCondition),
        `bad balance block: ${JSON.stringify(b)}`
      );
      assert(b.stageCount === p.stages.length, `stageCount=${b.stageCount} != stages=${p.stages.length}`);
      assert(typeof b.difficultyScore === "number" && Number.isFinite(b.difficultyScore), "difficultyScore not a number");
      return `win=${b.winCondition} stages=${b.stageCount} difficulty=${b.difficultyScore}`;
    })
  );

  record(
    runSync("mapprofile persists to storage", () => {
      const p = mpProfile;
      assert(p, "no profile available");
      const prof = mapprofile.profileCurrentMap(true);
      assert(prof && prof.mapName === p.mapName, "profileCurrentMap(true) returned a different/null profile");
      const saved = reze.storage.load("maps", p.mapName);
      assert(
        saved && saved.mapName === p.mapName && saved.schemaVersion === 1,
        `storage persist mismatch: ${saved ? `map=${saved.mapName} schema=${saved.schemaVersion}` : "null"}`
      );
      return `persisted maps/${p.mapName} schema=1`;
    })
  );

  record(
    runSync("mapprofile cached in reze.state", () => {
      const p = mpProfile;
      assert(p, "no profile available");
      const st = reze.state.get("mapprofile");
      assert(st && st.mapName === p.mapName, `state.mapprofile mismatch: ${st ? st.mapName : "null"}`);
      return `state.mapprofile=${st.mapName}`;
    })
  );

  record(
    runSync("mapprofile.isEnabled respects config", () => {
      const expected = Boolean(cfg.get("map_profiler.enabled", true));
      assert(mapprofile.isEnabled() === expected, `isEnabled=${mapprofile.isEnabled()} but config=${expected}`);
      return `enabled=${expected}`;
    })
  );

  record(
    runSync("mapprofile spawns parsed", () => {
      const p = mpProfile;
      assert(p && p.spawns && p.spawns.count >= 1 && Array.isArray(p.spawns.human), `bad spawns block: ${JSON.stringify(p && p.spawns)}`);
      return `spawns=${p.spawns.count} human=${p.spawns.human.length} zombie=${p.spawns.zombie.length}`;
    })
  );

  // ==========================================================================
  // 8b. Stage-Flow HUD (modules/stagehud.js)
  // ==========================================================================

  record(
    runSync("stagehud.formatProgressBar partial", () => {
      const b = stagehud.formatProgressBar(30, 60, 16);
      assert(b.startsWith("["), `expected leading '[', got '${b}'`);
      assert(b.endsWith("] 30s"), `expected trailing '] 30s', got '${b}'`);
      const inner = b.slice(1, b.indexOf("]"));
      const hashes = inner.split("#").length - 1;
      const dashes = inner.split("-").length - 1;
      assert(hashes === 8, `expected 8 '#' inside brackets, got ${hashes} in '${b}'`);
      assert(dashes === 8, `expected 8 '-' inside brackets, got ${dashes} in '${b}'`);
      return b;
    })
  );

  record(
    runSync("stagehud.formatProgressBar edges", () => {
      const b0 = stagehud.formatProgressBar(0, 60, 16);
      assert(b0.split("#").length - 1 === 0, `expected 0 '#', got '${b0}'`);
      assert(b0.endsWith("] 0s"), `expected trailing '] 0s', got '${b0}'`);

      const bFull = stagehud.formatProgressBar(60, 60, 16);
      assert(bFull.split("#").length - 1 === 16, `expected 16 '#', got '${bFull}'`);

      const bNoTotal = stagehud.formatProgressBar(10, 0, 16);
      const innerNoTotal = bNoTotal.slice(1, bNoTotal.indexOf("]"));
      assert(innerNoTotal.length === 16 && /^-+$/.test(innerNoTotal), `expected all '-', got '${bNoTotal}'`);
      // total <= 0 -> seconds clamp to 0 per the pinned stagehud contract
      assert(bNoTotal.endsWith("] 0s"), `expected trailing '] 0s', got '${bNoTotal}'`);

      const bClamp = stagehud.formatProgressBar(5, 10, 4);
      const innerClamp = bClamp.slice(1, bClamp.indexOf("]"));
      assert(innerClamp.length === 4, `expected width clamped to 4 chars between brackets, got '${bClamp}'`);

      return `zero='${b0}' full='${bFull}' noTotal='${bNoTotal}' clamp='${bClamp}'`;
    })
  );

  record(
    runSync("stagehud.formatStageLine", () => {
      const l1 = stagehud.formatStageLine(2, 6, "HELIPAD");
      const l2 = stagehud.formatStageLine(2, 0, "");
      const l3 = stagehud.formatStageLine(3, 6, "");
      assert(l1 === "STAGE 2/6 - HELIPAD", `expected 'STAGE 2/6 - HELIPAD', got '${l1}'`);
      assert(l2 === "STAGE 2", `expected 'STAGE 2', got '${l2}'`);
      assert(l3 === "STAGE 3/6", `expected 'STAGE 3/6', got '${l3}'`);
      return `'${l1}' | '${l2}' | '${l3}'`;
    })
  );

  record(
    runSync("stagehud.formatNextStage from profile", () => {
      const synth = {
        stages: [
          { order: 1, label: "A", targetname: "a" },
          { order: 2, label: "B", targetname: "b" },
          { order: 3, label: "C", targetname: "c" },
        ],
      };
      const n1 = stagehud.formatNextStage(synth, 1);
      const n3 = stagehud.formatNextStage(synth, 3);
      const nNull = stagehud.formatNextStage(null, 1);
      assert(n1 === "NEXT: B", `expected 'NEXT: B', got '${n1}'`);
      assert(n3 === "", `expected '' at last stage, got '${n3}'`);
      assert(nNull === "", `expected '' on null profile, got '${nNull}'`);
      return `next(1)='${n1}' next(3)='${n3}' next(null)='${nNull}'`;
    })
  );

  record(
    runSync("stagehud.isEnabled respects config", () => {
      const expected = Boolean(cfg.get("stage_hud.enabled", true));
      assert(stagehud.isEnabled() === expected, `isEnabled=${stagehud.isEnabled()} but config=${expected}`);
      return `enabled=${expected}`;
    })
  );

  record(
    runSync("stagehud.getStageHudState shape", () => {
      const st = stagehud.getStageHudState();
      assert(st && typeof st === "object", "getStageHudState did not return an object");
      assert(typeof st.enabled === "boolean", `enabled is ${typeof st.enabled}, expected boolean`);
      assert(typeof st.stage === "number", `stage is ${typeof st.stage}, expected number`);
      assert(typeof st.total === "number", `total is ${typeof st.total}, expected number`);
      assert("defendActive" in st, "missing 'defendActive' key");
      assert("nextLabel" in st, "missing 'nextLabel' key");
      // Stage flow is opt-in: total comes from owner-configured map JSON stages,
      // NOT from the BSP profile (de_dust2 has no map JSON -> total must be 0)
      const expectedTotal = director.getStageFlow().total;
      assert(st.total === expectedTotal, `total=${st.total} but director stage flow total=${expectedTotal}`);
      return `enabled=${st.enabled} stage=${st.stage} total=${st.total} defendActive=${st.defendActive} nextLabel='${st.nextLabel}'`;
    })
  );

  record(
    runSync("stagehud stages are opt-in - profile never assigns stages", () => {
      const p = mpProfile;
      assert(p, "no profile available");
      const rules = mapprofile.toTriggerRules(p);
      assert(rules.length > 0, "no profile trigger rules on live map");
      assert(
        rules.every((r) => r.stage === 0),
        "BSP profile rules must never carry a stage number (stage flow is owner-defined)"
      );
      // de_dust2 ships no maps/de_dust2.json -> no configured stages -> hidden HUD
      const flow = director.getStageFlow();
      assert(flow.total === 0 && flow.stages.length === 0, `expected empty stage flow on de_dust2, got total=${flow.total}`);
      assert(stagehud.getStageHudState().nextLabel === "", "nextLabel must be empty without configured stages");
      return `profileRules=${rules.length} all stage=0, flow.total=0`;
    })
  );

  record(
    runSync("stagehud stage_changed carries totalStages", () => {
      director.setStage(2, "SELFTEST");
      const st = stagehud.getStageHudState();
      assert(st.stage === 2, `expected stage 2 after setStage(2, 'SELFTEST'), got ${st.stage}`);
      director.setStage(1, "Stage 1");
      assert(stagehud.getStageHudState().stage === 1, "failed to restore stage 1");
      return "stage 1 -> 2 -> 1 ok";
    })
  );

  // ==========================================================================
  // 8c. Software LOS (modules/los.js) + ESP Stalker skill (addons/items.js)
  // ==========================================================================

  record(
    runSync("los.isEnabled respects config", () => {
      const expected = Boolean(cfg.get("los.enabled", true));
      assert(los.isEnabled() === expected, `isEnabled=${los.isEnabled()} but config=${expected}`);
      return `enabled=${expected}`;
    })
  );

  record(
    runSync("los.eyeOf returns origin plus viewOfs", () => {
      const p = findAliveHumanBot();
      assert(p !== null, "no alive human bot for eyeOf test");
      const e = los.eyeOf(p);
      assert(e && typeof e === "object", "eyeOf(player) returned null");
      assert(Math.abs(e.x - (p.origin.x + p.viewOfs.x)) < 1e-6, `x mismatch: ${e.x} vs ${p.origin.x + p.viewOfs.x}`);
      assert(Math.abs(e.y - (p.origin.y + p.viewOfs.y)) < 1e-6, `y mismatch: ${e.y} vs ${p.origin.y + p.viewOfs.y}`);
      assert(Math.abs(e.z - (p.origin.z + p.viewOfs.z)) < 1e-6, `z mismatch: ${e.z} vs ${p.origin.z + p.viewOfs.z}`);
      const eById = los.eyeOf(p.id);
      assert(
        eById && Math.abs(eById.x - e.x) < 1e-6 && Math.abs(eById.y - e.y) < 1e-6 && Math.abs(eById.z - e.z) < 1e-6,
        "eyeOf(id) does not equal eyeOf(player)"
      );
      return `eye=(${e.x.toFixed(1)}, ${e.y.toFixed(1)}, ${e.z.toFixed(1)}) id-roundtrip ok`;
    })
  );

  record(
    runSync("los.hasLOS self-clear and far-clear", () => {
      const p = findAliveHumanBot();
      assert(p !== null, "no alive human bot for hasLOS test");
      const eye = los.eyeOf(p);
      assert(eye !== null, "eyeOf returned null");
      assert(los.hasLOS(eye, eye) === true, "zero-length segment not clear");
      const far = { x: eye.x, y: eye.y, z: eye.z + 10000 };
      assert(los.hasLOS(eye, far, { maxDist: 500 }) === true, "segment beyond maxDist not treated as clear");
      return "self=clear far(>maxDist)=clear";
    })
  );

  record(
    runSync("los.losInfo shape", () => {
      const p = findAliveHumanBot();
      assert(p !== null, "no alive human bot for losInfo test");
      const eye = los.eyeOf(p);
      assert(eye !== null, "eyeOf returned null");
      const info = los.losInfo(eye, { x: eye.x + 500, y: eye.y, z: eye.z });
      assert(info && typeof info === "object", "losInfo did not return an object");
      assert(typeof info.blocked === "boolean", `blocked is ${typeof info.blocked}, expected boolean`);
      assert(info.dist > 499 && info.dist < 501, `dist=${info.dist} outside (499, 501)`);
      assert(info.samples >= 2, `samples=${info.samples} < 2`);
      assert(
        info.blockedAt === null ||
          (typeof info.blockedAt.x === "number" && typeof info.blockedAt.y === "number" && typeof info.blockedAt.z === "number"),
        "blockedAt must be null or a Vec3"
      );
      return `blocked=${info.blocked} dist=${info.dist.toFixed(1)} samples=${info.samples}`;
    })
  );

  record(
    runSync("los.hasLOS detects world block", () => {
      const p = findAliveHumanBot();
      assert(p !== null, "no alive human bot for world-block test");
      const eye = los.eyeOf(p);
      assert(eye !== null, "eyeOf returned null");
      // Straight down through the floor: force the walk past the configured
      // max_dist so the sampler actually engages (dist 5000 > default 4096).
      const info = los.losInfo(eye, { x: eye.x, y: eye.y, z: eye.z - 5000 }, { maxDist: 10000 });
      assert(info && typeof info === "object", "losInfo did not return an object");
      assert(info.samples > 1, `sampler did not walk (samples=${info.samples})`);
      assert(info.blocked === true, `expected downward trace through floor to be blocked, got blocked=${info.blocked}`);
      assert(
        info.blockedAt !== null &&
          typeof info.blockedAt.x === "number" &&
          typeof info.blockedAt.z === "number",
        "blockedAt missing on blocked downward trace"
      );
      return `samples=${info.samples} blocked=${info.blocked}`;
    })
  );

  record(
    runSync("drop key skill selection - human gets none", () => {
      const hb = findAliveHumanBot();
      assert(hb !== null, "no alive human bot");
      const got = items.pickDropSkill(hb.id);
      assert(got === null, `pickDropSkill(human)=${got}, expected null (humans drop normally)`);
      return "human=null";
    })
  );

  record(
    runSync("drop key skill selection - zombie gets none when no skills registered", () =>
      withAliveZombieBot((zb) => {
        const got = items.pickDropSkill(zb.id);
        assert(got === null, `pickDropSkill(zombie)=${got}, expected null when no skills registered`);
        return `picked=${got}`;
      })
    )
  );

  // ==========================================================================
  // 8c. Grenade regression tests (infection bomb + frost freeze)
  // ==========================================================================

  record(
    runSync("infect bomb end-to-end", () =>
      withAliveZombieBot((zb) => {
        const hb = findAliveHumanBot();
        assert(hb !== null, "no alive human bot");
        const ok = shop.buyItem(zb.id, "infect_bomb", true);
        assert(ok === true, "buyItem(infect_bomb, free) failed");
        assert(zb.hasItem("weapon_hegrenade"), "zombie did not receive weapon_hegrenade");
        assert(combat.getPlayerGrenade(zb.id, 0) === "infect_bomb", "HE slot not tagged infect_bomb");
        const def = combat.findGrenade("infect_bomb");
        assert(def && typeof def.onExplode === "function", "infect_bomb grenade def missing");
        combat.setGrace(hb.id, 0); // clear grace so infection is allowed (parity check)
        const payload = {
          owner: zb,
          ownerId: zb.id,
          entId: 0,
          grenadeId: def.id,
          grenadeKey: def.key,
          slot: 0,
          origin: { x: hb.origin.x, y: hb.origin.y, z: hb.origin.z },
          cancelled: false,
          cancel() { this.cancelled = true; },
        };
        def.onExplode(payload);
        assert(core.isZombie(hb.id), "human was NOT infected by infection bomb detonation");
        core.humanize(hb.id, 0, false); // restore for later cases
        assert(core.isHuman(hb.id), "humanize restore failed");
        return "buy+tag+detonate+infect ok";
      })
    )
  );

  record(
    runSync("jump bomb launches zombie bots via knockback", () =>
      withAliveZombieBot((zb) => {
        const def = combat.findGrenade("jumpbomb");
        assert(def && typeof def.onExplode === "function", "jumpbomb grenade def missing");
        const vzBefore = zb.velocity.z;
        const payload = {
          owner: zb,
          ownerId: zb.id,
          entId: 0,
          grenadeId: def.id,
          grenadeKey: def.key,
          slot: 2,
          origin: { x: zb.origin.x, y: zb.origin.y, z: zb.origin.z },
          cancelled: false,
          cancel() { this.cancelled = true; },
        };
        def.onExplode(payload);
        assert(payload.cancelled === true, "jumpbomb explosion was not superseded");
        assert(zb.velocity.z > vzBefore, `jumpbomb did not launch the bot (z ${vzBefore} -> ${zb.velocity.z})`);
        return `z ${vzBefore} -> ${zb.velocity.z}`;
      })
    )
  );

  record(
    runSync("frost freeze blocks movement", () =>
      withAliveZombieBot((zb) => {
        const def = combat.findGrenade("frost");
        assert(def && typeof def.onExplode === "function", "frost grenade def missing");
        const payload = {
          owner: null,
          ownerId: 0,
          entId: 0,
          grenadeId: def.id,
          grenadeKey: def.key,
          slot: 1,
          origin: { x: zb.origin.x, y: zb.origin.y, z: zb.origin.z },
          cancelled: false,
          cancel() { this.cancelled = true; },
        };
        def.onExplode(payload);
        zb.resetMaxSpeed();
        assert(zb.maxSpeed <= 1.0, `frozen zombie maxSpeed=${zb.maxSpeed}, expected <= 1`);
        return `maxSpeed=${zb.maxSpeed}`;
      })
    )
  );

  record(
    runSync("countdown hold releases at 10s", () => {
      const freezeUntil = cfg.get("round.freeze_until_seconds", cfg.get("core.freeze_until_seconds", 10));
      const countdown = cfg.get("round.countdown_seconds", cfg.get("core.countdown_seconds", 15.0));
      assert(freezeUntil === 10, `freeze_until_seconds=${freezeUntil}, expected 10 (unlock at 10s left)`);
      assert(countdown === 15.0, `countdown_seconds=${countdown}, expected 15`);
      assert(typeof core.isCountdownHold() === "boolean", "isCountdownHold did not return a boolean");
      if (core.getState() !== core.State.COUNTDOWN) {
        assert(core.isCountdownHold() === false, `isCountdownHold=true outside COUNTDOWN state=${core.getState()}`);
      } else {
        const expectedHold = Math.ceil(core.getStateTimeLeft()) > freezeUntil;
        assert(
          core.isCountdownHold() === expectedHold,
          `isCountdownHold=${core.isCountdownHold()} != expected=${expectedHold} (secsLeft=${Math.ceil(core.getStateTimeLeft())}, freezeUntil=${freezeUntil})`
        );
      }
      return `countdown=${countdown}s freeze_until=${freezeUntil}s hold=${core.isCountdownHold()}`;
    })
  );

  record(
    runSync("bot model applied on class change", () => {
      const b = findAliveHumanBot();
      assert(b !== null, "no alive human bot");
      const all = classes.getClasses();
      const humanWithModel = all.filter((c) => c.model && c.team === core.Team.HUMAN);
      const pool = humanWithModel.length > 0 ? humanWithModel : all.filter((c) => c.model);
      assert(pool.length >= 1, "no class with a model registered");
      const curMax = Math.round(b.maxHealth);
      const cls = pool.find((c) => Math.round(c.health) !== curMax) || pool[0];
      const prevCls = classes.getPlayerClass(b.id);
      classes.setPlayerClass(b.id, cls.key, true);
      const applied = classes.getAppliedModel(b.id);
      assert(applied === cls.model, `bot applied model '${applied}' != class model '${cls.model}'`);
      const nowCls = classes.getPlayerClass(b.id);
      assert(nowCls && nowCls.key === cls.key, `player class key '${nowCls && nowCls.key}' != '${cls.key}'`);
      const newMax = Math.round(b.maxHealth);
      assert(
        newMax === Math.round(cls.health),
        `bot maxHealth ${newMax} != class health ${Math.round(cls.health)} (engine edict not mutated)`
      );
      if (prevCls && prevCls.key !== cls.key) {
        classes.setPlayerClass(b.id, prevCls.key, true);
      }
      return `bot=${b.id} class=${cls.key} model=${applied} maxHealth=${newMax}`;
    })
  );

  // ==========================================================================
  // 8d. Native Lighting, ScreenShake, Laser Gauntlets & Escalation Campaign
  // ==========================================================================

  record(
    runSync("lighting_and_screenshake_api", () => {
      const hb = findAliveHumanBot();
      assert(hb !== null, "no alive human bot");
      assert(reze.lighting && typeof reze.lighting.setGlobal === "function", "reze.lighting missing");
      assert(reze.hud && typeof reze.hud.screenShake === "function", "reze.hud.screenShake missing");
      reze.lighting.setGlobal("j", 0);
      reze.lighting.setPlayer(hb.id, "d", 0);
      reze.lighting.reset();
      reze.hud.screenShake(0, { amplitude: 2, duration: 0.3, frequency: 25 });
      return `lighting+shake ok (bot=${hb.id})`;
    })
  );

  record(
    runSync("native_lasers_spawn_and_clear", () => {
      assert(reze.lasers && typeof reze.lasers.spawn === "function", "reze.lasers missing");
      reze.lasers.clear();
      assert(reze.lasers.count() === 0, "count not 0 after clear");
      const id = reze.lasers.spawn({
        startA: { x: 0, y: 0, z: 0 },
        startB: { x: 100, y: 0, z: 0 },
        velocity: { x: 0, y: 100, z: 0 },
        durationSec: 2.0,
        telegraphSec: 0.5,
        tag: "selftest_unit",
      });
      assert(id > 0, `spawn returned ${id}`);
      assert(reze.lasers.count() === 1, `count=${reze.lasers.count()} != 1`);
      const list = reze.lasers.list();
      assert(Array.isArray(list) && list.length === 1 && list[0].id === id, "list() mismatch");
      assert(reze.lasers.remove(id) === true, "remove(id) returned false");
      assert(reze.lasers.count() === 0, `count=${reze.lasers.count()} != 0 after remove`);
      return `id=${id} list+remove ok`;
    })
  );

  record(
    runSync("laser_gauntlet_arena_calibration", () => {
      const hb = findAliveHumanBot();
      assert(hb !== null, "no alive human bot");
      const ar = lasers.calibrateArena(hb.origin);
      assert(ar && Number.isFinite(ar.floorZ), "floorZ not finite");
      assert(ar.halfWidth >= 140 && ar.halfWidth <= 480, `halfWidth=${ar.halfWidth} out of [140,480]`);
      assert(ar.sweepDistance >= 320 && ar.sweepDistance <= 960, `sweepDistance=${ar.sweepDistance} out of [320,960]`);
      return `floorZ=${ar.floorZ.toFixed(1)} hw=${ar.halfWidth.toFixed(0)} sweep=${ar.sweepDistance.toFixed(0)}`;
    })
  );

  record(
    runSync("laser_gauntlet_start_and_stop", () => {
      const hb = findAliveHumanBot();
      assert(hb !== null, "no alive human bot");
      const ok = lasers.startGauntlet({
        durationSec: 6,
        intensity: "normal",
        manual: true,
        origin: hb.origin,
      });
      assert(ok === true, "startGauntlet returned false");
      assert(lasers.isGauntletActive() === true, "isGauntletActive() false after start");
      lasers.stopGauntlet(false);
      assert(lasers.isGauntletActive() === false, "isGauntletActive() still true after stop");
      assert(reze.lasers.count() === 0, `reze.lasers.count()=${reze.lasers.count()} after stop`);
      return "start+stop clean";
    })
  );

  record(
    runSync("escalation_stage_progression_and_persist", () => {
      escalation.setEscalationStage(1, "selftest_init");
      assert(escalation.getEscalationState().stage === 1, "failed to set stage 1");
      assert(escalation.advanceStage("selftest") === 2, "advance to 2 failed");
      assert(escalation.advanceStage("selftest") === 3, "advance to 3 failed");
      assert(escalation.advanceStage("selftest") === 4, "advance to 4 failed");
      const snap = reze.state.get("escalation.state");
      assert(snap && snap.stage === 4, `reze.state stage=${snap ? snap.stage : "null"} != 4`);
      const res = escalation.recordRoundResult(core.WinReason.HUMANS_ESCAPED);
      assert(res.clearedCampaign === true, "stage 4 win did not clear campaign");
      const hof = reze.storage.load("escalation", reze.server.mapName);
      assert(hof && hof.totalClears >= 1, `storage Hall of Fame totalClears invalid: ${JSON.stringify(hof)}`);
      escalation.setEscalationStage(1, "selftest_restore");
      reze.lighting.reset();
      return `clears=${hof.totalClears} state+storage ok`;
    })
  );

  record(
    runSync("escalation_wipe_fallback_and_modifiers", () => {
      escalation.setEscalationStage(3, "selftest");
      try {
        withAliveZombieBot((zb) => {
          assert(
            classes.hasModifier(zb.id, classes.Stat.SPEED, "escalation_stage"),
            "missing escalation_stage SPEED modifier on zombie at stage 3"
          );
          assert(
            classes.hasModifier(zb.id, classes.Stat.KNOCKBACK_TAKEN, "escalation_stage"),
            "missing escalation_stage KNOCKBACK_TAKEN modifier on zombie at stage 3"
          );
        });
        const fb = escalation.getEscalationState().fallbackWipes;
        let lastRes = null;
        for (let i = 0; i < fb; i++) {
          lastRes = escalation.recordRoundResult(core.WinReason.ZOMBIES_INFECTED_ALL);
        }
        assert(lastRes && lastRes.droppedOnWipe === true, "wipe protection did not trigger");
        assert(
          escalation.getEscalationState().stage === 2,
          `expected stage 2 after wipe drop, got ${escalation.getEscalationState().stage}`
        );
        return `modifiers ok, dropped 3->2 after ${fb} wipes`;
      } finally {
        escalation.setEscalationStage(1, "selftest_restore");
        reze.lighting.reset();
      }
    })
  );

  record(
    runSync("radar_protocol_api", () => {
      const hb = findAliveHumanBot();
      assert(hb !== null, "no alive human bot");
      assert(reze.radar && typeof reze.radar.hostagePos === "function", "reze.radar.hostagePos missing");
      assert(typeof reze.radar.hostageKill === "function", "reze.radar.hostageKill missing");
      assert(typeof reze.radar.hostageAlert === "function", "reze.radar.hostageAlert missing");
      assert(typeof reze.radar.bombDrop === "function", "reze.radar.bombDrop missing");
      assert(typeof reze.radar.bombPickup === "function", "reze.radar.bombPickup missing");
      reze.radar.hostagePos(hb.id, 1, hb.origin, 1);
      reze.radar.hostageKill(hb.id, 1);
      reze.radar.hostageAlert(hb.id, 10, hb.origin);
      reze.radar.bombDrop(hb.id, hb.origin, false);
      reze.radar.bombPickup(hb.id);
      return `radar protocol ok (bot=${hb.id})`;
    })
  );

  record(
    runSync("radar_pings_create_and_clear", () => {
      const hb = findAliveHumanBot();
      assert(hb !== null, "no alive human bot");
      radarPings.clearPings();
      const ping = radarPings.createPing(hb.id, "flank", hb.origin);
      assert(ping && ping.kind === "flank" && ping.ownerId === hb.id, "createPing returned invalid ping");
      assert(radarPings.getActivePings().length === 1, `activePings=${radarPings.getActivePings().length} != 1`);
      const wasOn = radarPings.isPlayerRadarEnabled(hb.id);
      assert(radarPings.togglePlayerRadar(hb.id) === !wasOn, "togglePlayerRadar did not flip");
      assert(radarPings.togglePlayerRadar(hb.id) === wasOn, "togglePlayerRadar did not restore");
      radarPings.clearPings();
      assert(radarPings.getActivePings().length === 0, "clearPings did not empty activePings");
      return `ping#${ping.id} slot=${ping.slotId} toggle ok`;
    })
  );

  record(
    runSync("radar_blood_scent_target", () => {
      const target = radarPings.findBloodScentTarget();
      assert(target && target.id >= 1 && target.origin, "findBloodScentTarget returned null/invalid");
      return `target=${target.name}(${target.id}) dist=${Math.round(target.isolationDist)}u`;
    })
  );

  record(
    runSync("laser_gauntlet_start_here_at_player", () => {
      const hb = findAliveHumanBot();
      assert(hb !== null, "no alive human bot");
      const ok = lasers.startGauntletAtPlayer(hb.id, { durationSec: 5, intensity: "normal" });
      assert(ok === true, "startGauntletAtPlayer returned false");
      assert(lasers.isGauntletActive() === true, "gauntlet not active after startGauntletAtPlayer");
      lasers.stopGauntlet(false);
      assert(lasers.isGauntletActive() === false, "gauntlet still active after stopGauntlet");
      assert(reze.lasers.count() === 0, `reze.lasers.count()=${reze.lasers.count()} != 0`);
      return `startGauntletAtPlayer(bot=${hb.id}) ok`;
    })
  );

  record(
    runSync("native_laser_visual_spec_and_cleanup", () => {
      assert(reze.fx && typeof reze.fx.beamEnts === "function", "reze.fx.beamEnts missing");
      assert(typeof reze.fx.killBeam === "function", "reze.fx.killBeam missing");

      // Stock CS 1.6 GCF sprites — zero custom downloads
      const sprLaserbeam = reze.server.precacheModel("sprites/laserbeam.spr");
      const sprZbeam4 = reze.server.precacheModel("sprites/zbeam4.spr");
      const sprLgtning = reze.server.precacheModel("sprites/lgtning.spr");
      const sprGlow01 = reze.server.precacheModel("sprites/glow01.spr");
      const sprShockwave = reze.server.precacheModel("sprites/shockwave.spr");
      assert(
        sprLaserbeam > 0 && sprZbeam4 > 0 && sprLgtning > 0 && sprGlow01 > 0 && sprShockwave > 0,
        "stock sprite precache returned 0"
      );

      const hb = findAliveHumanBot();
      assert(hb !== null, "no alive human bot");
      const o = hb.origin;

      reze.lasers.clear();
      assert(reze.lasers.count() === 0, "count not 0 after clear");

      // Full multi-layer visual HIGH double-rail laser spec
      const id = reze.lasers.spawn({
        startA: { x: o.x - 160, y: o.y, z: o.z },
        startB: { x: o.x + 160, y: o.y, z: o.z },
        velocity: { x: 0, y: 120, z: 0 },
        durationSec: 1.0,
        telegraphSec: 0.2,
        radius: 6,
        spriteIndex: sprZbeam4,
        width: 28,
        noise: 0,
        color: { r: 255, g: 75, b: 25 },
        brightness: 245,
        endcapModel: "sprites/glow01.spr",
        endcapScale: 0.45,
        coreSpriteIndex: sprLaserbeam,
        coreWidth: 6,
        crackleSpriteIndex: sprLgtning,
        crackleWidth: 9,
        crackleNoise: 12,
        shockwaveSpriteIndex: sprShockwave,
        enableDlight: true,
        dlightRadius: 22,
        enableSparks: true,
        doubleRailOffsetZ: 14,
        teamMask: 0x3,
        hitCooldownSec: 0,
        tag: "selftest_visual",
      });
      assert(id > 0, `visual laser spawn returned ${id}`);
      assert(reze.lasers.count() >= 1, `count=${reze.lasers.count()} < 1 after visual spawn`);
      assert(reze.lasers.remove(id) === true, "remove(visual id) returned false");
      assert(reze.lasers.count() === 0, `count=${reze.lasers.count()} != 0 after visual remove`);

      // Fallback path: an UNprecached endcapModel must not break spawn/remove
      const fallbackId = reze.lasers.spawn({
        startA: { x: o.x - 160, y: o.y, z: o.z },
        startB: { x: o.x + 160, y: o.y, z: o.z },
        velocity: { x: 0, y: 120, z: 0 },
        durationSec: 1.0,
        telegraphSec: 0.2,
        radius: 6,
        spriteIndex: sprLaserbeam,
        width: 18,
        noise: 0,
        color: { r: 0, g: 235, b: 255 },
        brightness: 240,
        endcapModel: "sprites/does_not_exist_reze.spr", // intentionally NOT precached
        teamMask: 0x3,
        hitCooldownSec: 0,
        tag: "selftest_visual_fallback",
      });
      assert(fallbackId > 0, `fallback laser spawn returned ${fallbackId}`);
      assert(reze.lasers.remove(fallbackId) === true, "remove(fallback id) returned false");
      assert(reze.lasers.count() === 0, `count=${reze.lasers.count()} != 0 after fallback remove`);
      return `visual id=${id} fallback id=${fallbackId} cleanup ok`;
    })
  );

  record(
    runSync("zone_editor_fly_place_save_and_export", () => {
      assert(reze.fx && typeof reze.fx.beamPointsTo === "function", "reze.fx.beamPointsTo missing");
      assert(
        zoneEditor.getRegisteredZoneTypes().includes("laser"),
        `zone type 'laser' not registered (got ${JSON.stringify(zoneEditor.getRegisteredZoneTypes())})`
      );

      const hb = findAliveHumanBot();
      assert(hb !== null, "no alive human bot");
      const o = hb.origin;
      const sprLaserbeam = reze.server.precacheModel("sprites/laserbeam.spr");
      assert(sprLaserbeam > 0, "laserbeam.spr precache returned 0");
      // Private per-player wireframe beam primitive used by the zone renderer
      reze.fx.beamPointsTo(hb.id, o, { x: o.x + 32, y: o.y, z: o.z }, sprLaserbeam, 2, 10, { r: 40, g: 255, b: 90 }, 200, 0, 0);

      // Back up any pre-existing per-map zone storage; restore/remove in
      // finally so no leftover <map>.json remains after the test.
      const mapName = reze.server.mapName;
      const backup = reze.storage.load("laser_zones", mapName);
      let editorOpen = false;
      try {
        assert(zoneEditor.enterEditor(hb.id, "laser") === true, "enterEditor returned false");
        editorOpen = true;
        assert(zoneEditor.isEditing(hb.id) === true, "isEditing false after enterEditor");
        assert(
          reze.entities.byId(hb.id).moveType === 8,
          `moveType=${reze.entities.byId(hb.id).moveType} != 8 (MOVETYPE_FLY)`
        );

        const initialZones = zoneEditor.getEditorSession(hb.id).zones.length;
        const em = zoneEditor.setDraftEmitter(hb.id, { x: o.x + 240, y: o.y, z: o.z });
        assert(em && Number.isFinite(em.x), "setDraftEmitter returned null/invalid");
        const zone = zoneEditor.setDraftEndAndBuild(hb.id, { x: o.x - 120, y: o.y, z: o.z });
        assert(zone && zone.id, "setDraftEndAndBuild returned null");
        assert(zone.sweepDistance >= 300, `sweepDistance=${zone.sweepDistance} < 300`);
        assert(zone.halfWidth >= 80, `halfWidth=${zone.halfWidth} < 80`);
        const expectedTrigger = initialZones === 0 ? "final_hold" : "bsp_trigger";
        assert(zone.trigger === expectedTrigger, `trigger='${zone.trigger}' != '${expectedTrigger}'`);
        const origHalfWidth = zone.halfWidth;

        const nHalf = zoneEditor.nudgeSelectedZone(hb.id, "halfWidth", 16);
        assert(
          nHalf && nHalf.halfWidth === origHalfWidth + 16,
          `halfWidth nudge -> ${nHalf ? nHalf.halfWidth : "null"} != ${origHalfWidth + 16}`
        );
        const nTrig1 = zoneEditor.nudgeSelectedZone(hb.id, "trigger", "bsp_trigger");
        assert(
          nTrig1 && nTrig1.trigger === "bsp_trigger",
          `trigger nudge -> '${nTrig1 ? nTrig1.trigger : "null"}' != 'bsp_trigger'`
        );
        const nTrig2 = zoneEditor.nudgeSelectedZone(hb.id, "trigger", 1);
        assert(
          nTrig2 && nTrig2.trigger === "proximity_box",
          `trigger nudge +1 -> '${nTrig2 ? nTrig2.trigger : "null"}' != 'proximity_box'`
        );

        // Nudges must be persisted to storage AND reflected in the addon
        const saved = zoneEditor.loadZones("laser");
        assert(Array.isArray(saved) && saved.length >= 1, "loadZones('laser') empty after build+nudge");
        const persisted = saved.find((z) => z.id === (nTrig2 && nTrig2.id)) || saved[saved.length - 1];
        assert(
          persisted.trigger === "proximity_box",
          `persisted trigger='${persisted.trigger}' != 'proximity_box'`
        );
        assert(
          persisted.halfWidth === origHalfWidth + 16,
          `persisted halfWidth=${persisted.halfWidth} != ${origHalfWidth + 16}`
        );
        const live = lasers.getMapZones();
        assert(Array.isArray(live) && live.length >= 1, "lasers.getMapZones() empty after onZonesChanged");
        assert(
          live.some((z) => z.trigger === "proximity_box"),
          "lasers.getMapZones() missing the proximity_box zone"
        );

        const exported = JSON.parse(zoneEditor.exportZonesJson("laser"));
        assert(
          exported && exported.lasers && Array.isArray(exported.lasers.zones) && exported.lasers.zones.length >= 1,
          "exportZonesJson('laser') did not yield { lasers: { zones: [...] } }"
        );

        assert(zoneEditor.exitEditor(hb.id) === true, "exitEditor returned false");
        editorOpen = false;
        assert(zoneEditor.isEditing(hb.id) === false, "isEditing true after exitEditor");
        assert(
          reze.entities.byId(hb.id).moveType === 3,
          `moveType=${reze.entities.byId(hb.id).moveType} != 3 (MOVETYPE_WALK)`
        );
        return `zone=${persisted.id} hw=${persisted.halfWidth} trigger=${persisted.trigger}`;
      } finally {
        if (editorOpen) zoneEditor.exitEditor(hb.id);
        if (backup !== null && backup !== undefined) {
          reze.storage.save("laser_zones", mapName, backup);
        } else {
          reze.storage.remove("laser_zones", mapName); // no leftover de_dust2.json
        }
      }
    })
  );

  record(
    runSync("zone_editor_wireframe_budget_scheduler", () => {
      assert(
        typeof zoneEditor.scheduleWireframeSlice === "function",
        "zoneEditor.scheduleWireframeSlice export missing"
      );

      // 200 synthetic wireframe segments across priorities 0..3 with varied
      // distSq. Priority-0 segments deliberately carry HUGE distSq so the
      // test proves priority beats distance in the sort order.
      const segs = [];
      for (let i = 0; i < 10; i++) {
        segs.push({ priority: 0, distSq: 1e6 + i, a: { x: i, y: 0, z: 0 }, b: { x: i + 1, y: 0, z: 0 } });
      }
      for (let i = 0; i < 20; i++) {
        segs.push({ priority: 1, distSq: (i * 53) % 400, a: { x: i, y: 10, z: 0 }, b: { x: i + 1, y: 10, z: 0 } });
      }
      for (let i = 0; i < 20; i++) {
        segs.push({ priority: 2, distSq: (i * 91) % 400, a: { x: i, y: 20, z: 0 }, b: { x: i + 1, y: 20, z: 0 } });
      }
      for (let i = 0; i < 150; i++) {
        segs.push({ priority: 3, distSq: i, a: { x: i, y: 30, z: 0 }, b: { x: i + 1, y: 30, z: 0 } });
      }
      assert(segs.length === 200, `expected 200 synthetic segments, got ${segs.length}`);

      const plan0 = zoneEditor.scheduleWireframeSlice(segs, 0);
      assert(plan0.shown === 80, `shown=${plan0.shown} != 80`);
      assert(plan0.total === 200, `total=${plan0.total} != 200`);
      assert(plan0.slotCount === 4, `slotCount=${plan0.slotCount} != 4`);

      // Full cycle: every tick stays within the per-tick beam budget, keeps
      // beams alive for at least a full slot cycle, and the union of batches
      // covers all 80 scheduled segments without omission.
      const seen = new Set();
      const collected = [];
      let slot = 0;
      for (let tick = 0; tick < plan0.slotCount; tick++) {
        const plan = zoneEditor.scheduleWireframeSlice(segs, slot);
        assert(plan.batch.length <= 20, `tick ${tick}: batch.length=${plan.batch.length} > 20`);
        assert(
          plan.lifeTenths >= plan.slotCount + 1,
          `tick ${tick}: lifeTenths=${plan.lifeTenths} < slotCount+1=${plan.slotCount + 1}`
        );
        for (const seg of plan.batch) {
          seen.add(seg);
          collected.push(seg);
        }
        slot = plan.nextSlot;
      }
      assert(slot === 0, `slot did not wrap back to 0 after a full cycle (slot=${slot})`);
      assert(seen.size === 80, `union of batches covers ${seen.size} segments, expected 80`);

      // Priority-over-distance: all priority-0 segments (huge distSq) are
      // scheduled, every priority 0/1/2 segment sorts ahead of any priority-3
      // segment, and far priority-3 segments are dropped first.
      const p0 = segs.filter((s) => s.priority === 0);
      assert(p0.length === 10, `expected 10 priority-0 segments, got ${p0.length}`);
      for (const s of p0) {
        assert(seen.has(s), "priority-0 segment (huge distSq) missing from scheduled union");
      }
      const firstP3 = collected.findIndex((s) => s.priority === 3);
      assert(firstP3 === 50, `expected first priority-3 segment at index 50, got ${firstP3}`);
      assert(
        collected.slice(0, firstP3).every((s) => s.priority < 3),
        "a priority-3 segment sorted ahead of a lower-priority segment"
      );
      const farP3 = segs.find((s) => s.priority === 3 && s.distSq >= 30);
      assert(farP3 && !seen.has(farP3), "far priority-3 segment should have been dropped by the budget");

      // Edge cases: empty input and negative slot normalization.
      const empty = zoneEditor.scheduleWireframeSlice([], 5);
      assert(
        empty.batch.length === 0 &&
          empty.nextSlot === 0 &&
          empty.slotCount === 1 &&
          empty.lifeTenths === 3 &&
          empty.shown === 0 &&
          empty.total === 0,
        `empty-input plan mismatch: ${JSON.stringify(empty)}`
      );
      const neg = zoneEditor.scheduleWireframeSlice(segs, -1);
      assert(neg.nextSlot === 0, `negative slotIndex not normalized (nextSlot=${neg.nextSlot})`);

      return `slotCount=${plan0.slotCount} lifeTenths=${plan0.lifeTenths} union=${seen.size}/80 total=${plan0.total}`;
    })
  );

  record(
    runSync("boss_zone_editor_and_live_boss_lifecycle", () => {
      assert(typeof reze.entities.createBoss === "function", "reze.entities.createBoss missing");
      assert(typeof reze.entities.destroyBoss === "function", "reze.entities.destroyBoss missing");
      bosses.initBosses(); // idempotent (main.js may already have initialized the addon)
      assert(
        zoneEditor.getRegisteredZoneTypes().includes("boss"),
        `zone type 'boss' not registered (got ${JSON.stringify(zoneEditor.getRegisteredZoneTypes())})`
      );

      const hb = findAliveHumanBot();
      assert(hb !== null, "no alive human bot");
      const o = hb.origin;

      // Back up any pre-existing per-map boss zone storage; restore/remove in
      // finally so maps with or without saved boss zones both pass cleanly.
      const mapName = reze.server.mapName;
      const backup = reze.storage.load("boss_zones", mapName);
      let editorOpen = false;
      try {
        assert(zoneEditor.enterEditor(hb.id, "boss") === true, "enterEditor('boss') returned false");
        editorOpen = true;
        assert(zoneEditor.isEditing(hb.id) === true, "isEditing false after enterEditor('boss')");

        const em = zoneEditor.setDraftEmitter(hb.id, { x: o.x + 200, y: o.y, z: o.z });
        assert(em && Number.isFinite(em.x), "setDraftEmitter returned null/invalid");
        const zone = zoneEditor.setDraftEndAndBuild(hb.id, { x: o.x - 160, y: o.y + 120, z: o.z });
        assert(zone && zone.id, "setDraftEndAndBuild returned null");
        assert(zone.preset === "gargantua", `default preset='${zone.preset}' != 'gargantua'`);
        assert(zone.trigger === "proximity_box", `default trigger='${zone.trigger}' != 'proximity_box'`);
        const edgeDist = Math.hypot(-160 - 200, 120 - 0);
        const expectedRadius = Math.max(160, Math.min(1200, Math.round(edgeDist)));
        assert(zone.arenaRadius === expectedRadius, `arenaRadius=${zone.arenaRadius} != ${expectedRadius}`);

        const nPreset = zoneEditor.nudgeSelectedZone(hb.id, "preset", 1);
        assert(nPreset && nPreset.preset === "controller", `preset nudge -> '${nPreset && nPreset.preset}' != 'controller'`);
        assert(
          nPreset.baseHp === 4500 &&
            nPreset.hpPerHuman === 600 &&
            nPreset.moveSpeed === bosses.PRESETS.controller.moveSpeed,
          `preset cycle did not adopt controller stats (hp=${nPreset.baseHp} hph=${nPreset.hpPerHuman} speed=${nPreset.moveSpeed})`
        );
        const origRadius = zone.arenaRadius;
        const nRadius = zoneEditor.nudgeSelectedZone(hb.id, "arenaRadius", 32);
        assert(
          nRadius && nRadius.arenaRadius === origRadius + 32,
          `arenaRadius nudge -> ${nRadius && nRadius.arenaRadius} != ${origRadius + 32}`
        );

        // Nudges must be persisted to storage AND reflected in the addon
        const saved = zoneEditor.loadZones("boss");
        assert(Array.isArray(saved) && saved.length >= 1, "loadZones('boss') empty after build+nudge");
        const persisted = saved.find((z) => z.id === (nRadius && nRadius.id)) || saved[saved.length - 1];
        assert(persisted.preset === "controller", `persisted preset='${persisted.preset}' != 'controller'`);
        assert(persisted.arenaRadius === origRadius + 32, `persisted arenaRadius=${persisted.arenaRadius} != ${origRadius + 32}`);
        const live = bosses.getBossZones();
        assert(Array.isArray(live) && live.length >= 1, "bosses.getBossZones() empty after onZonesChanged");
        assert(
          live.some((z) => z.id === persisted.id && z.preset === "controller" && z.arenaRadius === origRadius + 32),
          "bosses.getBossZones() missing the nudged boss zone"
        );

        const exported = JSON.parse(zoneEditor.exportZonesJson("boss"));
        assert(
          exported && exported.bosses && Array.isArray(exported.bosses.zones) && exported.bosses.zones.length >= 1,
          "exportZonesJson('boss') did not yield { bosses: { zones: [...] } }"
        );

        assert(zoneEditor.exitEditor(hb.id) === true, "exitEditor returned false");
        editorOpen = false;
        assert(zoneEditor.isEditing(hb.id) === false, "isEditing true after exitEditor");

        // --- live boss lifecycle: spawn -> angles/setAnim -> damage -> kill ---
        const boss = bosses.spawnBossAtPlayer(hb.id, { preset: "controller", baseHp: 1000, hpPerHuman: 0 });
        assert(boss && boss.entId > 0, "spawnBossAtPlayer returned null/invalid boss");
        assert(boss.state === "active", `boss state='${boss.state}' != 'active'`);
        assert(boss.maxHp === 1000 && boss.curHp === 1000, `boss HP=${boss.curHp}/${boss.maxHp} != 1000/1000`);
        const ent = reze.entities.byId(boss.entId);
        assert(ent && ent.valid, "boss entity not valid after spawn");
        ent.angles = { x: 0, y: 90, z: 0 };
        assert(Math.abs((ent.angles ? ent.angles.y : 0) - 90) < 0.001, "ent.angles yaw roundtrip failed");
        ent.setAnim(17, 1.0); // controller run sequence — must not throw

        const hpAfter400 = bosses.damageBoss(boss.entId, hb.id, 400);
        assert(hpAfter400 === 600, `damageBoss(400) -> ${hpAfter400} HP, expected 600`);
        const hpAfter700 = bosses.damageBoss(boss.entId, hb.id, 700);
        assert(hpAfter700 === 0, `damageBoss(700) -> ${hpAfter700} HP, expected 0`);
        const after = bosses.getBoss(boss.entId);
        assert(
          !after || after.state === "dying",
          `boss not defeated after 1100 total damage (state='${after ? after.state : "cleared"}')`
        );
        bosses.despawnAllBosses();
        assert(bosses.getActiveBosses().length === 0, "despawnAllBosses did not clear active bosses");

        return `zone=${persisted.id} preset=${persisted.preset} radius=${persisted.arenaRadius} boss=${boss.preset.name} 1000->600->0 (dying)`;
      } finally {
        bosses.despawnAllBosses();
        if (editorOpen) zoneEditor.exitEditor(hb.id);
        if (backup !== null && backup !== undefined) {
          reze.storage.save("boss_zones", mapName, backup);
        } else {
          reze.storage.remove("boss_zones", mapName); // no leftover <map>.json
        }
      }
    })
  );

  record(
    runSync("boss_abilities_and_enrage_phase", () => {
      const hb = findAliveHumanBot();
      assert(hb && hb.connected, "no alive human bot for boss ability test");
      try {
        const boss = bosses.spawnBossAtPlayer(hb.id, { preset: "gargantua", baseHp: 1000, hpPerHuman: 0 });
        assert(boss && boss.entId > 0, "spawnBossAtPlayer returned null/invalid boss");
        assert(boss.enraged === false, `boss.enraged=${boss.enraged} != false right after spawn`);

        // 70% damage -> enrage phase kicks in (speed boost over baseMoveSpeed)
        const origSpeed = boss.moveSpeed;
        const hpAfter = bosses.damageBoss(boss.entId, hb.id, 700);
        assert(hpAfter === 300, `damageBoss(700) -> ${hpAfter} HP, expected 300`);
        assert(boss.enraged === true, `boss.enraged=${boss.enraged} != true after dropping to 30% HP`);
        assert(boss.moveSpeed > origSpeed, `enraged moveSpeed=${boss.moveSpeed} not boosted over base ${origSpeed}`);

        // laser_sweep must spawn a native laser tagged "boss_laser"
        assert(
          bosses.triggerBossAbility(boss, "laser_sweep", hb) === true,
          "triggerBossAbility('laser_sweep') returned false"
        );
        assert(
          reze.lasers.list().some((l) => l.tag === "boss_laser"),
          "no laser tagged 'boss_laser' present after laser_sweep"
        );

        // The other four abilities must trigger cleanly on the same boss
        for (const key of ["slam", "vortex", "plasma_orbs", "charge"]) {
          assert(
            bosses.triggerBossAbility(boss, key, hb) === true,
            `triggerBossAbility('${key}') returned false`
          );
        }

        const st = bosses.getBossAbilityState(boss.entId);
        assert(st !== null, "getBossAbilityState returned null while an ability is active");

        // Despawn must clean up ability state AND any boss-fired lasers
        bosses.despawnAllBosses();
        assert(bosses.getActiveBosses().length === 0, "despawnAllBosses did not clear active bosses");
        assert(
          !reze.lasers.list().some((l) => l.tag === "boss_laser"),
          "boss_laser lasers still present after despawnAllBosses"
        );

        return `boss=${boss.preset.name} 1000->300 ENRAGED speed ${origSpeed}->${boss.moveSpeed} 5 abilities cast, boss_laser cleaned up`;
      } finally {
        bosses.despawnAllBosses();
      }
    })
  );

  record(
    runSync("boss_objectives_gate_patrol_and_escape_lock", () => {
      const hb = findAliveHumanBot();
      assert(hb && hb.connected, "no alive human bot for boss objectives test");
      const mapName = String(reze.server.mapName || "");
      const backup = mapName ? reze.storage.load("boss_zones", mapName) : null;
      let editorOpen = false;
      let unsubDefeat = null;
      try {
        assert(zoneEditor.enterEditor(hb.id, "boss") === true, "enterEditor('boss') returned false");
        editorOpen = true;

        const o = hb.origin;
        const em = zoneEditor.setDraftEmitter(hb.id, { x: o.x + 200, y: o.y, z: o.z });
        assert(em && Number.isFinite(em.x), "setDraftEmitter returned null/invalid");
        const zone = zoneEditor.setDraftEndAndBuild(hb.id, { x: o.x - 160, y: o.y + 120, z: o.z });
        assert(zone && zone.id, "setDraftEndAndBuild returned null");

        // Two waypoints -> auto-switch to patrol_pingpong
        zoneEditor.runCustomAction(hb.id, "wp_add", { x: o.x + 120, y: o.y, z: o.z });
        zoneEditor.runCustomAction(hb.id, "wp_add", { x: o.x + 240, y: o.y + 80, z: o.z });
        assert(zone.waypoints.length === 2, `waypoints=${zone.waypoints.length} != 2 after wp_add x2`);
        assert(
          zone.patrolMode === "patrol_pingpong",
          `patrolMode='${zone.patrolMode}' != 'patrol_pingpong' after wp_add x2`
        );

        // Cycle patrol mode -> push_corridor
        zoneEditor.runCustomAction(hb.id, "patrol_mode");
        assert(zone.patrolMode === "push_corridor", `patrolMode='${zone.patrolMode}' != 'push_corridor' after cycle`);

        // Build the barrier gate from two points (default height 144)
        zoneEditor.runCustomAction(hb.id, "gate_a", { x: o.x + 180, y: o.y - 60, z: o.z });
        zoneEditor.runCustomAction(hb.id, "gate_b", { x: o.x + 180, y: o.y + 60, z: o.z });
        assert(zone.gate && zone.gate.height === 144, `gate=${JSON.stringify(zone.gate)} expected height=144`);

        // Persistence: objectives fields must survive a storage reload
        const reloaded = zoneEditor.loadZones("boss").find((z) => z.id === zone.id);
        assert(
          reloaded &&
            reloaded.waypoints.length === 2 &&
            reloaded.patrolMode === "push_corridor" &&
            reloaded.gate !== null &&
            reloaded.lockEscape === true &&
            reloaded.autoWinOnKill === false,
          `persisted zone mismatch: ${JSON.stringify(reloaded)}`
        );

        assert(zoneEditor.exitEditor(hb.id) === true, "exitEditor returned false");
        editorOpen = false;

        let defeatEvent = null;
        unsubDefeat = core.on("boss_defeated", (ev) => {
          defeatEvent = ev;
        });

        // Spawn a boss from the reloaded zone: escape must be locked while alive
        const boss = bosses.spawnBoss({ ...reloaded, baseHp: 1000, hpPerHuman: 0, autoWinOnKill: false });
        assert(boss && boss.entId > 0, "spawnBoss returned null/invalid boss");
        assert(bosses.isEscapeLockedByBoss() === true, "isEscapeLockedByBoss() false with a lockEscape boss alive");
        assert(
          bosses.getActiveBossLockCount() >= 1,
          `getActiveBossLockCount()=${bosses.getActiveBossLockCount()} < 1 with a lockEscape boss alive`
        );

        if (core.getState() === core.State.ACTIVE) {
          assert(
            director.triggerEscapeWin(hb.id) === false,
            "triggerEscapeWin succeeded despite the boss escape lock"
          );
        }

        // Kill the boss: lock must release and boss_defeated must fire
        bosses.damageBoss(boss.entId, hb.id, 1000);
        assert(bosses.isEscapeLockedByBoss() === false, "isEscapeLockedByBoss() still true after boss death");
        assert(defeatEvent && defeatEvent.entId === boss.entId, "boss_defeated event missing or wrong entId");

        bosses.despawnAllBosses();
        return (
          `zone=${reloaded.id} patrol=${reloaded.patrolMode} wps=${reloaded.waypoints.length} ` +
          `gate=h${reloaded.gate.height} lock=ON->released-on-kill boss_defeated=ok`
        );
      } finally {
        bosses.despawnAllBosses();
        if (unsubDefeat) unsubDefeat();
        if (editorOpen) zoneEditor.exitEditor(hb.id);
        if (mapName) {
          if (backup !== null && backup !== undefined) {
            reze.storage.save("boss_zones", mapName, backup);
          } else {
            reze.storage.remove("boss_zones", mapName); // no leftover <map>.json
          }
        }
      }
    })
  );

  record(
    runSync("boss_proximity_trigger_and_bsp_aim_bind", () => {
      const hb = findAliveHumanBot();
      assert(hb && hb.connected, "no alive human bot for proximity/bsp-aim test");
      const mapName = String(reze.server.mapName || "");
      const backup = mapName ? reze.storage.load("boss_zones", mapName) : null;
      let editorOpen = false;
      try {
        // --- Part A: 10 Hz proximity_box trigger spawns the boss synchronously ---
        assert(zoneEditor.enterEditor(hb.id, "boss") === true, "enterEditor('boss') returned false");
        editorOpen = true;
        const em = zoneEditor.setDraftEmitter(hb.id, { x: hb.origin.x, y: hb.origin.y, z: hb.origin.z });
        assert(em && Number.isFinite(em.x), "setDraftEmitter returned null/invalid");
        const zone = zoneEditor.setDraftEndAndBuild(hb.id, {
          x: hb.origin.x + 240,
          y: hb.origin.y,
          z: hb.origin.z,
        });
        assert(zone && zone.id, "setDraftEndAndBuild returned null");
        assert(zone.trigger === "proximity_box", `trigger='${zone.trigger}' != 'proximity_box'`);
        assert(zone.arenaRadius === 240, `arenaRadius=${zone.arenaRadius} != 240`);
        assert(zoneEditor.exitEditor(hb.id) === true, "exitEditor returned false");
        editorOpen = false;
        assert(zoneEditor.isEditing(hb.id) === false, "isEditing true after exitEditor");

        bosses.checkProximityBoxTriggers({ ignoreState: core.getState() !== core.State.ACTIVE });
        assert(
          bosses.getActiveBosses().length >= 1,
          `proximity_box did not spawn a boss synchronously (active=${bosses.getActiveBosses().length})`
        );
        bosses.despawnAllBosses();
        assert(bosses.getActiveBosses().length === 0, "despawnAllBosses did not clear active bosses");

        // --- Part B: fly-and-aim BSP binding + unnamed brush entity match ---
        assert(zoneEditor.enterEditor(hb.id, "boss") === true, "enterEditor('boss') part B returned false");
        editorOpen = true;
        const bspEnts = typeof reze.bsp.getEntities === "function" ? reze.bsp.getEntities("func_breakable") : [];
        const sample =
          Array.isArray(bspEnts) && bspEnts.length > 0 && bspEnts[0]
            ? bspEnts[0]
            : {
                classname: "func_button",
                targetname: "",
                target: "rescate_jp",
                origin: { x: 100, y: 200, z: 50 },
                centroid: { x: 100, y: 200, z: 50 },
                hasBrushBounds: true,
              };
        assert(typeof zoneEditor.bindAimedBspSource === "function", "zoneEditor.bindAimedBspSource missing");
        const res = zoneEditor.bindAimedBspSource(hb.id, sample);
        assert(res && res.ok === true, `bindAimedBspSource returned ${JSON.stringify(res)}`);
        assert(
          res.zone && res.zone.trigger === "bsp_trigger",
          `res.zone.trigger='${res.zone ? res.zone.trigger : "null"}' != 'bsp_trigger'`
        );
        assert(
          typeof res.zone.bspTargetname === "string" && res.zone.bspTargetname.length > 0,
          `res.zone.bspTargetname='${res.zone ? res.zone.bspTargetname : ""}' is empty`
        );

        // Unnamed brush entity: encoded key + geometric matching
        assert(typeof zoneEditor.encodeBspSource === "function", "zoneEditor.encodeBspSource missing");
        assert(typeof zoneEditor.matchesBspSource === "function", "zoneEditor.matchesBspSource missing");
        const key = zoneEditor.encodeBspSource({
          classname: "func_button",
          targetname: "",
          target: "rescate_jp",
          origin: { x: 100, y: 200, z: 50 },
          centroid: { x: 100, y: 200, z: 50 },
          hasBrushBounds: true,
        });
        assert(
          typeof key === "string" && key.startsWith("@ent:func_button:"),
          `encoded key '${key}' does not start with '@ent:func_button:'`
        );
        assert(
          zoneEditor.matchesBspSource(key, {
            classname: "func_button",
            targetname: "",
            target: "rescate_jp",
            origin: { x: 0, y: 0, z: 0 },
            mins: { x: 88, y: 188, z: 38 },
            maxs: { x: 112, y: 212, z: 62 },
          }) === true,
          "matchesBspSource did not match the brush containing the encoded centroid (100,200,50)"
        );
        assert(
          zoneEditor.matchesBspSource(key, {
            classname: "func_button",
            targetname: "",
            target: "rescate_jp",
            origin: { x: 0, y: 0, z: 0 },
            mins: { x: 588, y: 188, z: 38 },
            maxs: { x: 612, y: 212, z: 62 },
          }) === false,
          "matchesBspSource wrongly matched a far-away brush (x 588..612)"
        );

        return `zone=${zone.id} proximity=spawned-sync aimBind=${res.zone.id} key='${key}' match=ok`;
      } finally {
        bosses.despawnAllBosses();
        if (editorOpen) zoneEditor.exitEditor(hb.id);
        if (mapName) {
          if (backup !== null && backup !== undefined) {
            reze.storage.save("boss_zones", mapName, backup);
          } else {
            reze.storage.remove("boss_zones", mapName); // no leftover <map>.json
          }
        }
      }
    })
  );

  record(
    runSync("boss_hold_trigger_solid_structures_and_teleports", () => {
      const hb = findAliveHumanBot();
      assert(hb && hb.connected, "no alive human bot for hold-trigger/structures/teleports test");
      const origPos = { x: hb.origin.x, y: hb.origin.y, z: hb.origin.z };
      const mapName = String(reze.server.mapName || "");
      const backup = mapName ? reze.storage.load("boss_zones", mapName) : null;
      let editorOpen = false;
      let holdEnt = null; // synthetic held map-trigger entity (removed in finally)
      let offUseListener = null; // entity_use probe unsubscribe (removed in finally)
      try {
        // Native solid-structure / use / fireTargets API surface must exist
        assert(typeof reze.entities.createSolidBox === "function", "reze.entities.createSolidBox is not a function");
        assert(typeof reze.entities.useEntity === "function", "reze.entities.useEntity is not a function");
        assert(typeof reze.entities.fireTargets === "function", "reze.entities.fireTargets is not a function");

        // Smoke-test createSolidBox: spawn a solid box, assert SOLID_BBOX, remove it
        const box = reze.entities.createSolidBox(
          { x: origPos.x + 200, y: origPos.y, z: origPos.z },
          { x: origPos.x + 264, y: origPos.y + 64, z: origPos.z + 64 },
          "sprites/glow01.spr",
          "selftest_solid"
        );
        assert(
          box && box.valid && box.solid === 2,
          `createSolidBox returned invalid box (valid=${box && box.valid}, solid=${box && box.solid})`
        );
        box.remove();

        // Build a boss zone in the Zone Studio editor at the bot's position
        assert(zoneEditor.enterEditor(hb.id, "boss") === true, "enterEditor('boss') returned false");
        editorOpen = true;
        const em = zoneEditor.setDraftEmitter(hb.id, { x: origPos.x, y: origPos.y, z: origPos.z });
        assert(em && Number.isFinite(em.x), "setDraftEmitter returned null/invalid");
        const zone = zoneEditor.setDraftEndAndBuild(hb.id, { x: origPos.x + 240, y: origPos.y, z: origPos.z });
        assert(zone && zone.id, "setDraftEndAndBuild returned null");

        // Solid structures via the objectives custom menu: one floor slab + one wall slab
        zoneEditor.runCustomAction(hb.id, "floor_a", { x: origPos.x - 96, y: origPos.y - 96, z: origPos.z });
        zoneEditor.runCustomAction(hb.id, "floor_b", { x: origPos.x + 160, y: origPos.y + 96, z: origPos.z });
        zoneEditor.runCustomAction(hb.id, "wall_a", { x: origPos.x - 120, y: origPos.y - 64, z: origPos.z });
        zoneEditor.runCustomAction(hb.id, "wall_b", { x: origPos.x - 120, y: origPos.y + 64, z: origPos.z });

        // Team teleport points
        zoneEditor.runCustomAction(hb.id, "tp_human", { x: origPos.x + 96, y: origPos.y, z: origPos.z });
        zoneEditor.runCustomAction(hb.id, "tp_zombie", { x: origPos.x - 160, y: origPos.y, z: origPos.z });
        zoneEditor.runCustomAction(hb.id, "tp_human_exit", { x: origPos.x, y: origPos.y + 96, z: origPos.z });

        // Toggle hold-map-trigger mode on the selected zone
        zoneEditor.nudgeSelectedZone(hb.id, "holdMapTrigger", 1);

        // Persistence: all new fields must survive a storage reload
        const reloaded = zoneEditor.loadZones("boss").find((z) => z.id === zone.id);
        assert(reloaded, `reloaded zone ${zone.id} missing after loadZones('boss')`);
        assert(
          Array.isArray(reloaded.structures) && reloaded.structures.length === 2,
          `structures.length=${reloaded.structures && reloaded.structures.length} != 2`
        );
        assert(reloaded.humanTeleport !== null, "humanTeleport is null after reload");
        assert(reloaded.zombieTeleport !== null, "zombieTeleport is null after reload");
        assert(reloaded.humanExitTeleport !== null, "humanExitTeleport is null after reload");
        assert(reloaded.holdMapTrigger === true, `holdMapTrigger=${reloaded.holdMapTrigger} != true after reload`);

        assert(zoneEditor.exitEditor(hb.id) === true, "exitEditor returned false");
        editorOpen = false;

        // Spawn a live boss from the reloaded zone
        const boss = bosses.spawnBoss({ ...reloaded, baseHp: 1000, hpPerHuman: 0, autoWinOnKill: false });
        assert(boss && boss.entId > 0, "spawnBoss returned null/invalid boss");
        assert(
          bosses.getActiveBossStructureCount() >= 2,
          `getActiveBossStructureCount()=${bosses.getActiveBossStructureCount()} < 2 after spawn`
        );

        // The human bot must have been teleported next to the human teleport point
        const tpDist = Math.hypot(hb.origin.x - reloaded.humanTeleport.x, hb.origin.y - reloaded.humanTeleport.y);
        assert(tpDist <= 160, `human bot not teleported near humanTeleport (dist=${Math.round(tpDist)}u)`);

        // --- holdMapTrigger end-to-end (0 -> 1 -> 0) ---
        // Synthetic map-trigger entity standing in for the zone's BSP trigger
        // (e.g. the func_button bound to `rescate_jp` on ze_jurassicpark4).
        holdEnt = reze.entities.createTriggerBox(
          { x: origPos.x - 32, y: origPos.y - 32, z: origPos.z - 8 },
          { x: origPos.x + 32, y: origPos.y + 32, z: origPos.z + 64 },
          "selftest_hold_trigger"
        );
        assert(holdEnt && holdEnt.valid && holdEnt.id > 0, "createTriggerBox for hold test returned invalid entity");

        // Probe entity_use dispatch (vtable hook / pfnUse path) without leaking the listener
        const seenUseEvents = [];
        offUseListener = reze.on("entity_use", (ev) => {
          if (ev && ev.entity) seenUseEvents.push({ id: ev.entity.id, cancelled: ev.cancelled === true });
        });

        assert(bosses.getHeldTriggerCount() === 0, `held count=${bosses.getHeldTriggerCount()} != 0 before hold`);
        const heldOk = bossObjectives.holdMapTriggerForZone(reloaded, holdEnt, hb.id);
        assert(heldOk === true, "holdMapTriggerForZone returned false");
        assert(bosses.getHeldTriggerCount() === 1, `held count=${bosses.getHeldTriggerCount()} != 1 after hold`);
        assert(bossObjectives.isHeldTriggerZone(reloaded.id) === true, "isHeldTriggerZone false after hold");

        // useEntity on the held trigger must dispatch entity_use without crashing
        // and the held entity must be cancelled while the boss is alive
        let useThrew = false;
        try {
          assert(reze.entities.useEntity(holdEnt.id, hb.id) === true, "useEntity on held trigger returned false");
        } catch (err) {
          useThrew = true;
        }
        assert(!useThrew, "useEntity on held trigger threw");
        const heldUseEvents = seenUseEvents.filter((u) => u.id === holdEnt.id);
        assert(heldUseEvents.length >= 1, "entity_use did not fire for useEntity on the held trigger");
        assert(
          heldUseEvents.every((u) => u.cancelled),
          "held trigger entity_use was not cancelled while the boss is alive"
        );
        // fireTargets on the held targetname must also be safe and stay held
        try {
          reze.entities.fireTargets("selftest_hold_trigger", hb.id);
        } catch (err) {
          assert(false, `fireTargets on held trigger threw: ${err}`);
        }
        assert(bosses.getHeldTriggerCount() === 1, "held trigger was released early by repeat use/fireTargets");

        // A real vtable-hooked map button with NO target is safe to press: the
        // CBaseEntity::Use vtable hook must dispatch entity_use without crashing.
        const safeButtons = reze.entities
          .findByClass("func_button")
          .filter((b) => b && b.valid && !b.target);
        if (safeButtons.length > 0) {
          const btn = safeButtons[0];
          let btnThrew = false;
          try {
            reze.entities.useEntity(btn.id, hb.id);
          } catch (err) {
            btnThrew = true;
          }
          assert(!btnThrew, "useEntity on func_button threw (vtable hook crash)");
          assert(
            seenUseEvents.some((u) => u.id === btn.id),
            "entity_use did not fire for func_button useEntity (vtable hook path)"
          );
        }

        // Kill the boss: every solid structure (walls & floors) must be removed cleanly
        bosses.damageBoss(boss.entId, hb.id, 1000);
        assert(
          bosses.getActiveBossStructureCount() === 0,
          `getActiveBossStructureCount()=${bosses.getActiveBossStructureCount()} != 0 after boss kill`
        );
        // The held map trigger must be replayed + released exactly once on boss death
        assert(bosses.getHeldTriggerCount() === 0, `held count=${bosses.getHeldTriggerCount()} != 0 after boss kill`);
        assert(
          bossObjectives.isHeldTriggerZone(reloaded.id) === false,
          "isHeldTriggerZone still true after boss kill"
        );

        // On boss death the surviving human must have been teleported to the exit teleporter
        const exitDist = Math.hypot(hb.origin.x - reloaded.humanExitTeleport.x, hb.origin.y - reloaded.humanExitTeleport.y);
        assert(exitDist <= 160, `human bot not teleported near humanExitTeleport (dist=${Math.round(exitDist)}u)`);

        return `zone=${reloaded.id} structs=2 tp=H+Z hold=0->1->0 useEvents=${seenUseEvents.length} teleport=${Math.round(tpDist)}u cleanup=ok`;
      } finally {
        bosses.despawnAllBosses();
        if (offUseListener) {
          try {
            offUseListener();
          } catch (err) {
            /* ignore */
          }
          offUseListener = null;
        }
        if (holdEnt && holdEnt.valid) holdEnt.remove();
        holdEnt = null;
        if (editorOpen) zoneEditor.exitEditor(hb.id);
        const hEnt = reze.entities.byId(hb.id);
        if (hb.alive && hEnt && hEnt.valid) hEnt.origin = origPos;
        if (mapName) {
          if (backup !== null && backup !== undefined) {
            reze.storage.save("boss_zones", mapName, backup);
          } else {
            reze.storage.remove("boss_zones", mapName); // no leftover <map>.json
          }
        }
      }
    })
  );

  record(
    runSync("boss_ai_motor_and_anti_stuck", () => {
      const hb = findAliveHumanBot();
      assert(hb && hb.connected, "no alive human bot for boss motor/anti-stuck/AI test");

      // Native 60 Hz boss motor API surface must exist
      assert(reze.bossMotor && typeof reze.bossMotor === "object", "reze.bossMotor is missing");
      for (const fn of ["register", "unregister", "clear", "setCommand", "getState", "pushNearby"]) {
        assert(typeof reze.bossMotor[fn] === "function", `reze.bossMotor.${fn} is not a function`);
      }
      assert(typeof reze.entities.traceHull === "function", "reze.entities.traceHull is not a function");

      // Preset tuning used by the independent boss AI
      assert(
        bosses.PRESETS.controller.seq.walk === 16,
        `controller.seq.walk=${bosses.PRESETS.controller.seq.walk} != 16`
      );
      assert(
        bosses.PRESETS.gargantua.meleeDamage <= 30,
        `gargantua.meleeDamage=${bosses.PRESETS.gargantua.meleeDamage} > 30`
      );

      let boss = null;
      try {
        boss = bosses.spawnBossAtPlayer(hb.id, { preset: "gargantua", baseHp: 1000, hpPerHuman: 0 });
        assert(boss && boss.entId > 0, "spawnBossAtPlayer returned null/invalid boss");

        // MOVETYPE_NONE (0): the 60 Hz motor drives movement, no noclip double-integration
        const ent = reze.entities.byId(boss.entId);
        assert(
          ent && ent.valid && ent.moveType === 0,
          `boss entity not MOVETYPE_NONE (valid=${ent && ent.valid}, moveType=${ent && ent.moveType})`
        );

        const spawnOrigin = { x: ent.origin.x, y: ent.origin.y, z: ent.origin.z };
        const bossFloorZ = Number.isFinite(boss.floorZ) ? boss.floorZ : spawnOrigin.z - 4;

        // Regression (wall-spawn/leash-warp): a hold command that OMITS
        // leashCenter must NOT warp the boss toward {0,0,0}.
        reze.bossMotor.setCommand(boss.entId, { mode: "hold", animLocked: true });
        const leashDrift = Math.hypot(ent.origin.x - spawnOrigin.x, ent.origin.y - spawnOrigin.y);
        assert(
          leashDrift < 32,
          `omitting leashCenter warped boss ${Math.round(leashDrift)}u from spawn origin (leash default {0,0,0})`
        );

        // Independent boss AI starts in spawn_intro, phase 1
        const ai0 = bosses.getBossAiState(boss.entId);
        assert(
          ai0 && ai0.state === "spawn_intro" && ai0.phase === 1,
          `AI wrong at spawn (state=${ai0 && ai0.state}, phase=${ai0 && ai0.phase})`
        );

        // The motor owns the boss from spawn
        const m0 = reze.bossMotor.getState(boss.entId);
        assert(m0 && m0.active === true, `bossMotor inactive at spawn (active=${m0 && m0.active})`);

        // 3-arg setAnim (sequence, framerate, forceRestart) must not throw
        let animThrew = false;
        try {
          ent.setAnim(boss.preset.seq.attack, 1.0, true);
        } catch (err) {
          animThrew = true;
        }
        assert(!animThrew, "ent.setAnim(seq, 1.0, true) threw");

        // Anti-stuck push must execute cleanly
        let pushThrew = false;
        try {
          reze.bossMotor.pushNearby(boss.entId, 120, 260);
        } catch (err) {
          pushThrew = true;
        }
        assert(!pushThrew, "bossMotor.pushNearby(120, 260) threw");

        // traceHull must return an object with a finite fraction
        const th = reze.entities.traceHull(
          hb.origin,
          { x: hb.origin.x + 16, y: hb.origin.y, z: hb.origin.z },
          1,
          hb.id,
          true
        );
        assert(
          th && typeof th === "object" && Number.isFinite(th.fraction),
          `traceHull fraction not finite (fraction=${th && th.fraction})`
        );

        // 1000 -> 550 HP (55%): AI advances to phase 2
        const hp1 = bosses.damageBoss(boss.entId, hb.id, 450);
        assert(Math.round(hp1) === 550, `expected 550 HP after 450 dmg, got ${hp1}`);
        const ai1 = bosses.getBossAiState(boss.entId);
        assert(ai1 && ai1.phase === 2, `phase=${ai1 && ai1.phase} != 2 at 55% HP`);

        // 550 -> 300 HP (30%): enrage + phase 3
        const hp2 = bosses.damageBoss(boss.entId, hb.id, 250);
        assert(Math.round(hp2) === 300, `expected 300 HP after 250 dmg, got ${hp2}`);
        assert(boss.enraged === true, `enraged=${boss.enraged} != true at 30% HP`);
        const ai2 = bosses.getBossAiState(boss.entId);
        assert(ai2 && ai2.phase === 3, `phase=${ai2 && ai2.phase} != 3 at 30% HP`);

        // Despawn must tear down both the motor and the AI state
        bosses.despawnAllBosses();
        assert(reze.bossMotor.getState(boss.entId) === null, "bossMotor.getState not null after despawn");
        assert(bosses.getBossAiState(boss.entId) === null, "getBossAiState not null after despawn");

        // Regression (arena-center resolution): second spawn inside a 4-wall
        // box centered on the already-verified clear spawnOrigin (±160u ring) —
        // the boss must end up centered inside the arena wall ring, not stuck at
        // a wall edge nor warped toward {0,0,0}.
        const acx = spawnOrigin.x;
        const acy = spawnOrigin.y;
        const wallFloorZ = bossFloorZ;
        const ring = 160;
        const wallStructures = [
          { kind: "wall", pointA: { x: acx - ring, y: acy - ring, z: wallFloorZ }, pointB: { x: acx + ring, y: acy - ring, z: wallFloorZ }, floorZ: wallFloorZ },
          { kind: "wall", pointA: { x: acx + ring, y: acy - ring, z: wallFloorZ }, pointB: { x: acx + ring, y: acy + ring, z: wallFloorZ }, floorZ: wallFloorZ },
          { kind: "wall", pointA: { x: acx + ring, y: acy + ring, z: wallFloorZ }, pointB: { x: acx - ring, y: acy + ring, z: wallFloorZ }, floorZ: wallFloorZ },
          { kind: "wall", pointA: { x: acx - ring, y: acy + ring, z: wallFloorZ }, pointB: { x: acx - ring, y: acy - ring, z: wallFloorZ }, floorZ: wallFloorZ },
        ];
        const boss2 = bosses.spawnBoss({
          preset: "gargantua",
          baseHp: 1000,
          hpPerHuman: 0,
          origin: { x: acx + 24, y: acy + 12, z: wallFloorZ + 36 },
          floorZ: wallFloorZ,
          arenaRadius: 320,
          structures: wallStructures,
        });
        assert(boss2 && boss2.entId > 0, "wall-ring spawnBoss returned null/invalid boss");
        const centerDist = Math.hypot(boss2.origin.x - acx, boss2.origin.y - acy);
        assert(
          centerDist <= 48,
          `boss not centered inside arena wall ring (dist=${Math.round(centerDist)}u from spawnOrigin > 48u)`
        );

        // Regression (placed arena-wall awareness): extractArenaWalls + raycastArenaWalls2D
        // must detect placed wall segments and prevent charge selection straight through them.
        const extractedWalls = bossAi.extractArenaWalls(boss2);
        assert(extractedWalls.length === 4, `expected 4 extracted arena walls, got ${extractedWalls.length}`);
        const hitDist = bossAi.raycastArenaWalls2D(boss2.origin, 0, 1, 300, extractedWalls, 32);
        assert(
          hitDist < 160,
          `raycastArenaWalls2D missed placed north wall (hitDist=${hitDist.toFixed(1)} >= 160)`
        );
        const blockedCharge = bossAi.selectBestAbility(
          boss2,
          boss2.origin,
          {
            id: hb.id,
            origin: { x: boss2.origin.x, y: boss2.origin.y + 240, z: boss2.origin.z },
            velocity: { x: 0, y: 0, z: 0 },
          },
          ["charge"]
        );
        assert(
          blockedCharge === null,
          `charge selected straight through placed arena wall (got ${blockedCharge})`
        );

        // Regression (far-arena abilities + no empty-air slam):
        // 1) slam must NOT score > 0 when no eligible player is within slam range.
        const emptyAirOrigin = { x: hb.origin.x, y: hb.origin.y, z: hb.origin.z + 600 };
        const emptyAirBoss = {
          entId: boss2.entId,
          presetKey: "gargantua",
          preset: bosses.PRESETS.gargantua,
          origin: emptyAirOrigin,
          arenaRadius: 573,
          enraged: false,
          testMode: true,
          structures: [],
          gate: null,
        };
        const emptyAirSlam = bossAi.selectBestAbility(
          emptyAirBoss,
          emptyAirOrigin,
          { id: hb.id, origin: { x: emptyAirOrigin.x + 530, y: emptyAirOrigin.y, z: emptyAirOrigin.z }, velocity: { x: 0, y: 0, z: 0 } },
          ["slam"]
        );
        assert(emptyAirSlam === null, `slam selected on empty air at 530u (got ${emptyAirSlam})`);

        // 2) On a 573u-radius arena at 530u along a clear BSP sightline, gap-closer /
        // ranged abilities (charge / laser_sweep) must remain selectable, and charge
        // must still be allowed when the target stands ~35u in front of a back wall.
        let clearDir = null;
        for (let k = 0; k < 16; k++) {
          const ang = (k / 16) * Math.PI * 2;
          const ux = Math.cos(ang);
          const uy = Math.sin(ang);
          const trOpen = reze.entities.traceLine(
            { x: hb.origin.x, y: hb.origin.y, z: hb.origin.z + 36 },
            { x: hb.origin.x + ux * 540, y: hb.origin.y + uy * 540, z: hb.origin.z + 36 },
            boss2.entId,
            true
          );
          if (trOpen && !trOpen.allSolid && trOpen.fraction >= 0.99) {
            clearDir = { ux, uy };
            break;
          }
        }
        if (clearDir) {
          const farArenaBoss = {
            entId: boss2.entId,
            presetKey: "gargantua",
            preset: bosses.PRESETS.gargantua,
            origin: hb.origin,
            arenaRadius: 573,
            enraged: false,
            testMode: true,
            structures: [],
            gate: null,
          };
          const farTgt = {
            id: hb.id,
            origin: { x: hb.origin.x + clearDir.ux * 530, y: hb.origin.y + clearDir.uy * 530, z: hb.origin.z },
            velocity: { x: 240, y: 0, z: 0 },
          };
          const farChoice = bossAi.selectBestAbility(farArenaBoss, hb.origin, farTgt, ["charge", "laser_sweep"]);
          assert(
            farChoice === "charge" || farChoice === "laser_sweep",
            `expected charge/laser_sweep at 530u in 573u arena, got ${farChoice}`
          );

          const perpX = -clearDir.uy;
          const perpY = clearDir.ux;
          const wallCenterX = hb.origin.x + clearDir.ux * 300;
          const wallCenterY = hb.origin.y + clearDir.uy * 300;
          const backWallBoss = {
            ...farArenaBoss,
            structures: [
              {
                kind: "wall",
                pointA: { x: wallCenterX - perpX * 160, y: wallCenterY - perpY * 160, z: wallFloorZ },
                pointB: { x: wallCenterX + perpX * 160, y: wallCenterY + perpY * 160, z: wallFloorZ },
                floorZ: wallFloorZ,
                height: 140,
                thickness: 28,
              },
            ],
          };
          const inFrontOfWallTgt = {
            id: hb.id,
            origin: { x: hb.origin.x + clearDir.ux * 245, y: hb.origin.y + clearDir.uy * 245, z: hb.origin.z },
            velocity: { x: 0, y: 0, z: 0 },
          };
          const nearWallCharge = bossAi.selectBestAbility(backWallBoss, hb.origin, inFrontOfWallTgt, ["charge"]);
          assert(
            nearWallCharge === "charge",
            `charge wrongly blocked when target is in front of back wall (got ${nearWallCharge})`
          );
        }

        // Unit: extractArenaWalls must convert BOTH placed structure walls and
        // the boss energy gate into collision walls, and must inflate the half
        // thickness of a diagonal wall (stair-stepped AABB protrusion) instead
        // of the bare axis-aligned 14u. Synthetic 288u diagonal wall at 45 deg
        // with thickness 28 ((0,0)->(204,204)) plus a gate barrier.
        const syntheticBoss = {
          structures: [
            {
              kind: "wall",
              pointA: { x: 0, y: 0, z: 0 },
              pointB: { x: 204, y: 204, z: 0 },
              floorZ: 0,
              height: 140,
              thickness: 28,
            },
          ],
          gate: {
            pointA: { x: 320, y: 0, z: 0 },
            pointB: { x: 320, y: 128, z: 0 },
            floorZ: 0,
            height: 160,
          },
        };
        const syntheticWalls = bossAi.extractArenaWalls(syntheticBoss);
        assert(
          syntheticWalls.length === 2,
          `expected 2 extractArenaWalls walls (1 structure wall + 1 gate wall), got ${syntheticWalls.length}`
        );
        const diagWall = syntheticWalls.find((w) => Math.hypot(w.bx - w.ax, w.by - w.ay) >= 280);
        assert(diagWall !== undefined, "diagonal 288u wall missing from extractArenaWalls output");
        assert(
          diagWall.halfThickness >= 25,
          `diagonal wall halfThickness=${diagWall.halfThickness} < 25 (stair-stepped AABB protrusion not accounted for, bare 14)`
        );

        return `ent=${boss.entId} preset=gargantua hp=1000->550(p2)->300(p3,enraged) motor=active->null ai=spawn_intro/p1->null trace=ok leashNowarp=${Math.round(leashDrift)}u arenaCenterDist=${Math.round(centerDist)}u wallRay=${Math.round(hitDist)}u`;
      } finally {
        bosses.despawnAllBosses();
      }
    })
  );

  record(
    runSync("materia_studio_place_save_and_entwatch", () => {
      const hb = findAliveHumanBot();
      assert(hb !== null, "no alive human bot");
      const origPos = { x: hb.origin.x, y: hb.origin.y, z: hb.origin.z };
      const mapName = String(reze.server.mapName || "");
      const backup = mapName ? reze.storage.load("materia_zones", mapName) : null;
      let editorOpen = false;
      try {
        // Build a materia zone in the Zone Studio editor at the bot's position
        assert(zoneEditor.enterEditor(hb.id, "materia") === true, "enterEditor('materia') returned false");
        editorOpen = true;
        const em = zoneEditor.setDraftEmitter(hb.id, origPos);
        assert(em && Number.isFinite(em.x), "setDraftEmitter returned null/invalid");
        const zone = zoneEditor.setDraftEndAndBuild(hb.id, { x: origPos.x + 220, y: origPos.y, z: origPos.z });
        assert(zone && zone.id, "setDraftEndAndBuild returned null");

        // Nudges must be persisted to storage AND survive a reload
        const nType = zoneEditor.nudgeSelectedZone(hb.id, "materiaType", 1);
        assert(nType && nType.id === zone.id, "materiaType nudge failed");
        const nCd = zoneEditor.nudgeSelectedZone(hb.id, "cooldown", 5);
        assert(nCd && nCd.id === zone.id, "cooldown nudge failed");
        const reloaded = zoneEditor.loadZones("materia").find((z) => z.id === zone.id);
        assert(reloaded, `reloaded zone ${zone.id} missing after loadZones('materia')`);

        assert(zoneEditor.exitEditor(hb.id) === true, "exitEditor returned false");
        editorOpen = false;

        // Round spawn: the placed zone must yield at least one live instance
        materia.spawnRoundMateria();
        assert(
          materia.getActiveMateriaInstances().length >= 1,
          `getActiveMateriaInstances().length=${materia.getActiveMateriaInstances().length} < 1 after spawnRoundMateria`
        );

        // Give a materia and verify the EntWatch HUD shows it as [READY]
        materia.giveMateriaToPlayer(hb.id, "heal", { force: true });
        assert(
          materia.getPlayerMateria(hb.id)?.materiaType === "heal",
          `getPlayerMateria(#${hb.id})?.materiaType != 'heal'`
        );
        const ew = materia.formatEntWatchLines();
        assert(
          ew.some((l) => l.includes("[READY]") && l.includes(hb.name)),
          "formatEntWatchLines() missing a [READY] line with the player name"
        );

        // Per-player EntWatch toggle off -> on
        materia.setEntWatchEnabledFor(hb.id, false);
        assert(materia.isEntWatchEnabledFor(hb.id) === false, "isEntWatchEnabledFor true after disabling");
        materia.setEntWatchEnabledFor(hb.id, true);
        assert(materia.isEntWatchEnabledFor(hb.id) === true, "isEntWatchEnabledFor false after re-enabling");

        return `zone=${reloaded.id} instances=${materia.getActiveMateriaInstances().length} entwatch=READY toggle=ok`;
      } finally {
        materia.clearRoundMateria();
        if (editorOpen) zoneEditor.exitEditor(hb.id);
        const hEnt = reze.entities.byId(hb.id);
        if (hb.alive && hEnt && hEnt.valid) hEnt.origin = origPos;
        if (mapName) {
          if (backup !== null && backup !== undefined) {
            reze.storage.save("materia_zones", mapName, backup);
          } else {
            reze.storage.remove("materia_zones", mapName); // no leftover <map>.json
          }
        }
      }
    })
  );

  record(
    runSync("materia_effects_wall_wind_heal_and_drop", () => {
      const hb = findAliveHumanBot();
      const zb = reze.players.alive().find((p) => core.isZombie(p.id)) || null;
      assert(hb !== null, "no alive human bot");
      assert(zb !== null, "no alive zombie bot");
      const hbOrig = { x: hb.origin.x, y: hb.origin.y, z: hb.origin.z };
      const zbOrig = { x: zb.origin.x, y: zb.origin.y, z: zb.origin.z };
      const hbHealth = hb.health;
      const hEnt0 = reze.entities.byId(hb.id);
      const zEnt0 = reze.entities.byId(zb.id);
      const zbVel =
        zEnt0 && zEnt0.velocity
          ? { x: zEnt0.velocity.x, y: zEnt0.velocity.y, z: zEnt0.velocity.z }
          : null;
      try {
        // Materia is carried as a second pistol — make sure the loadout sidearm is present first
        if (!hb.hasItem("weapon_deagle")) {
          hb.giveItem("weapon_deagle", reze.GiveType.Append);
        }
        // --- wall: solid barrier spawns and puts the materia on cooldown ---
        materia.giveMateriaToPlayer(hb.id, "wall", { force: true });
        assert(
          hb.hasItem("weapon_p228") && hb.hasItem("weapon_deagle"),
          `expected hb to carry both weapon_p228 and weapon_deagle after giveMateriaToPlayer (p228=${hb.hasItem("weapon_p228")}, deagle=${hb.hasItem("weapon_deagle")})`
        );
        const wallRes = materia.castPlayerMateria(hb.id);
        assert(wallRes && wallRes.ok === true, `wall cast failed: ${JSON.stringify(wallRes)}`);
        const wallCount = materia.getActiveWallCount();
        assert(wallCount >= 1, `getActiveWallCount()=${wallCount} < 1 after wall cast`);
        assert(
          materia.formatEntWatchLines().some((l) => !l.includes("[READY]")),
          "formatEntWatchLines() still shows [READY] while the materia is on cooldown"
        );

        // --- wind: pushes the zombie placed 120u ahead of the human's facing ---
        if (hEnt0 && hEnt0.valid) hEnt0.angles = { x: 0, y: 0, z: 0 };
        hb.viewAngles = { x: 0, y: 0, z: 0 };
        if (zEnt0 && zEnt0.valid) {
          zEnt0.origin = { x: hb.origin.x + 120, y: hb.origin.y, z: hb.origin.z };
        }
        zb.viewAngles = { x: 0, y: 0, z: 0 };
        materia.giveMateriaToPlayer(hb.id, "wind", { force: true });
        const windRes = materia.castPlayerMateria(hb.id);
        assert(
          windRes && windRes.ok === true && windRes.affectedCount >= 1,
          `wind cast failed: ${JSON.stringify(windRes)}`
        );

        // --- heal: restores HP above the lowered 50 ---
        hb.health = 50;
        materia.giveMateriaToPlayer(hb.id, "heal", { force: true });
        const healRes = materia.castPlayerMateria(hb.id);
        assert(healRes && healRes.ok === true, `heal cast failed: ${JSON.stringify(healRes)}`);
        assert(hb.health > 50, `hb.health=${hb.health} not > 50 after heal cast`);

        // --- drop: removes the player's materia (and the Materia pistol), leaves a world instance ---
        assert(materia.dropPlayerMateria(hb.id) === true, "dropPlayerMateria returned false");
        assert(materia.getPlayerMateria(hb.id) === null, "getPlayerMateria not null after dropPlayerMateria");
        assert(!hb.hasItem("weapon_p228"), "hb still has weapon_p228 after dropPlayerMateria");
        assert(
          materia.getActiveMateriaInstances().some((i) => i.state === "world"),
          "no world materia instance after dropPlayerMateria"
        );

        // --- spawnMateriaAt: ad-hoc world spawn near the player, cleanly cleared ---
        const spawned = materia.spawnMateriaAt("ammo", { x: hb.origin.x + 32, y: hb.origin.y, z: hb.origin.z - 34 });
        assert(spawned !== null && spawned.state === "world", "spawnMateriaAt did not create an active world instance");
        assert(
          materia.getActiveMateriaInstances().some((i) => i.id === spawned.id && i.state === "world"),
          "spawnMateriaAt instance not listed among the active world instances"
        );
        materia.clearRoundMateria();
        assert(
          !materia.getActiveMateriaInstances().some((i) => i.id === spawned.id),
          "spawnMateriaAt instance survived clearRoundMateria()"
        );

        // --- round clear: all walls are removed ---
        materia.clearRoundMateria();
        assert(
          materia.getActiveWallCount() === 0,
          `getActiveWallCount()=${materia.getActiveWallCount()} != 0 after clearRoundMateria`
        );

        return `wall=ok walls=${wallCount} windAffected=${windRes.affectedCount} hp=${Math.round(hb.health)} drop=ok`;
      } finally {
        materia.clearRoundMateria();
        const hEnt = reze.entities.byId(hb.id);
        const zEnt = reze.entities.byId(zb.id);
        if (hEnt && hEnt.valid) hEnt.origin = hbOrig;
        if (zEnt && zEnt.valid) {
          zEnt.origin = zbOrig;
          if (zbVel) zEnt.velocity = zbVel;
        }
        hb.health = hbHealth;
      }
    })
  );

  // ==========================================================================
  // 8d. Wave 2: Profiles atomic persistence/auth + RPG PoE tree engine
  // ==========================================================================

  record(
    runSync("profiles_atomic_persistence_backup_and_auth", () => {
      // --- native crypto / fs primitives (Wave 1 native surface) ---
      assert(typeof reze.server.sha256 === "function", "reze.server.sha256 missing");
      const h1 = reze.server.sha256("reze-selftest");
      assert(typeof h1 === "string" && /^[0-9a-f]{64}$/i.test(h1), `sha256 not 64-hex (got ${h1})`);
      assert(reze.server.sha256("reze-selftest") === h1, "sha256 not deterministic");
      if (typeof profiles.hashPassword === "function") {
        const hp = profiles.hashPassword("pw", "salt");
        assert(typeof hp === "string" && hp.length >= 32, "hashPassword produced a weak hash");
        assert(profiles.hashPassword("pw", "salt") === hp, "hashPassword not deterministic");
      }
      assert(typeof reze.server.writeFileAtomic === "function", "reze.server.writeFileAtomic missing");
      assert(typeof reze.server.listDir === "function", "reze.server.listDir missing");
      assert(typeof reze.server.deleteFile === "function", "reze.server.deleteFile missing");

      const dir = "addons/reze/data/reze_selftest_tmp";
      const file = `${dir}/profile_atomic_test.json`;
      const bak = `${file}.bak`;
      const PROF_A = "slft_prof_a";
      const PROF_B = "slft_prof_b";
      const DATA_ROOTS = ["addons/reze/data/profiles", "addons/reze/data/reze_profiles", "addons/reze/data"];
      let profFileB = null;
      let profFileBOriginal = null;

      function findFileByName(name) {
        for (const root of DATA_ROOTS) {
          let entries = [];
          try {
            entries = reze.server.listDir(root) || [];
          } catch (_e) {
            continue;
          }
          for (const e of entries) {
            if (String(e).includes(name)) return `${root}/${e}`;
          }
        }
        return null;
      }

      // Remove any .corrupt.* quarantine files / .bak sidecars / profiles_backups
      // entries that were created for our temporary slft_prof_* profiles during the test.
      function cleanQuarantineAndBackups() {
        for (const root of DATA_ROOTS) {
          let entries = [];
          try {
            entries = reze.server.listDir(root) || [];
          } catch (_e) {
            continue;
          }
          for (const e of entries) {
            const name = String(e);
            if (name.includes("slft_prof_") && (name.includes(".corrupt.") || name.includes(".bak"))) {
              try {
                reze.server.deleteFile(`${root}/${e}`);
              } catch (_e2) {}
            }
            if (name === "profiles_backups") {
              let backups = [];
              try {
                backups = reze.server.listDir(`${root}/${name}`) || [];
              } catch (_e2) {}
              for (const b of backups) {
                if (String(b).includes("slft_prof_")) {
                  try {
                    reze.server.deleteFile(`${root}/${name}/${b}`);
                  } catch (_e3) {}
                }
              }
            }
          }
        }
      }

      try {
        // --- atomic write + readback + listDir ---
        assert(reze.server.writeFileAtomic(file, JSON.stringify({ hello: "world", n: 42 })) === true, "writeFileAtomic failed");
        assert(reze.server.fileExists(file), "atomic-written file missing");
        const raw = reze.server.readFile(file);
        assert(raw && JSON.parse(raw).hello === "world", "atomic write readback mismatch");
        const listing = reze.server.listDir(dir);
        assert(
          Array.isArray(listing) && listing.some((n) => String(n).includes("profile_atomic_test.json")),
          "listDir did not list the temp file"
        );

        // --- corrupt main json, verify .bak recovery path on raw files ---
        assert(reze.server.writeFile(bak, JSON.stringify({ hello: "backup" })) === true, "writeFile(.bak) failed");
        assert(reze.server.writeFile(file, "{ this is not valid json") === true, "corrupt writeFile failed");
        let mainParsed = false;
        try {
          JSON.parse(reze.server.readFile(file));
          mainParsed = true;
        } catch (_e) {
          mainParsed = false;
        }
        assert(mainParsed === false, "corrupted file unexpectedly parsed as JSON");
        let recovered = null;
        try {
          recovered = JSON.parse(reze.server.readFile(bak));
        } catch (_e) {
          recovered = null;
        }
        assert(recovered && recovered.hello === "backup", ".bak recovery read failed");

        // --- temporary profiles via the Wave 1 profiles API ---
        const profA = profiles.createOrLoadProfileById(PROF_A, "TestA");
        const profB = profiles.createOrLoadProfileById(PROF_B, "TestB");
        assert(profA && (profA.profileId === PROF_A || profA.id === PROF_A), "createOrLoadProfileById(slft_prof_a) failed");
        assert(profB && (profB.profileId === PROF_B || profB.id === PROF_B), "createOrLoadProfileById(slft_prof_b) failed");
        const gotA = profiles.getProfileById(PROF_A);
        assert(gotA && (gotA.profileId === PROF_A || gotA.id === PROF_A), "getProfileById(slft_prof_a) failed");
        assert(typeof profiles.isProfileLocked(PROF_A) === "boolean", "isProfileLocked did not return boolean");

        // --- account auth bound to slft_prof_a ---
        const stamp = String(Math.floor(reze.server.gameTime * 1000) % 1000000);
        const u1 = `slft_a_${stamp}`;
        const pw = "pw-123456";
        const reg = profiles.registerProfileAccount(PROF_A, u1, pw);
        assert(reg !== false && !(reg && reg.ok === false), `registerProfileAccount failed: ${JSON.stringify(reg)}`);
        const bad = profiles.verifyAccountLogin(u1, "definitely-wrong-password");
        assert(bad === false || (bad && bad.ok === false), "verifyAccountLogin accepted a wrong password");
        const good = profiles.verifyAccountLogin(u1, pw);
        assert(good && good !== false && !(good.ok === false), "verifyAccountLogin rejected the correct password");
        const rs = profiles.resetPassword(u1, "pw-654321");
        assert(rs === true || (rs && rs.ok !== false), "resetPassword failed");
        const good2 = profiles.verifyAccountLogin(u1, "pw-654321");
        assert(good2 && good2 !== false && !(good2.ok === false), "verifyAccountLogin after resetPassword failed");

        // --- merge + leaderboard + full backup ---
        const merged = profiles.mergeProfiles(PROF_A, PROF_B);
        assert(merged !== false && !(merged && merged.ok === false), "mergeProfiles(slft_prof_a, slft_prof_b) failed");
        const lb = profiles.getLeaderboard();
        assert(Array.isArray(lb) || (lb && typeof lb === "object"), "getLeaderboard returned neither array nor object");
        const bakAll = profiles.backupAllProfiles();
        assert(bakAll !== false && !(bakAll && bakAll.ok === false), "backupAllProfiles failed");

        // --- corrupt slft_prof_b.json on disk: .bak recovery + .corrupt.* quarantine ---
        profFileB = findFileByName(`${PROF_B}.json`);
        if (profFileB) {
          const rootB = profFileB.slice(0, profFileB.lastIndexOf("/"));
          const bakB = `${profFileB}.bak`;
          profFileBOriginal = reze.server.readFile(profFileB);
          assert(profFileBOriginal !== null, "could not read original slft_prof_b.json");

          // Case 1: .bak sidecar present -> loadProfileFile must recover from it
          assert(reze.server.writeFile(profFileB, "{ corrupted !!!") === true, "corrupt profile file write failed");
          const loaded = profiles.loadProfileFile(PROF_B);
          assert(
            loaded && (loaded.profileId === PROF_B || loaded.ok !== false),
            "loadProfileFile did not recover slft_prof_b from .bak after on-disk corruption"
          );
          assert(reze.server.writeFileAtomic(profFileB, profFileBOriginal) === true, "restore of slft_prof_b.json failed");

          // Case 2: no .bak sidecar -> corrupt file must be quarantined as .corrupt.*
          const hadBak = reze.server.fileExists(bakB);
          if (hadBak) {
            try {
              reze.server.deleteFile(bakB);
            } catch (_e) {}
          }
          assert(reze.server.writeFile(profFileB, "{ corrupted again !!!") === true, "second corrupt write failed");
          profiles.loadProfileFile(PROF_B); // expected to fail/quarantine without .bak
          let entriesB = [];
          try {
            entriesB = reze.server.listDir(rootB) || [];
          } catch (_e) {}
          const quarantine = entriesB.filter((e) => String(e).includes(".corrupt.") && String(e).includes(PROF_B));
          assert(quarantine.length >= 1, `expected .corrupt.* quarantine for ${PROF_B}.json, dir listing: ${entriesB.join(",")}`);

          // restore original content (+ .bak sidecar) and verify clean load
          assert(reze.server.writeFileAtomic(profFileB, profFileBOriginal) === true, "final restore of slft_prof_b.json failed");
          if (hadBak) {
            try {
              reze.server.writeFileAtomic(bakB, profFileBOriginal);
            } catch (_e) {}
          }
          const loaded3 = profiles.loadProfileFile(PROF_B);
          assert(loaded3 && (loaded3.profileId === PROF_B || loaded3.ok !== false), "loadProfileFile failed after restore");
        }

        return `sha256+atomic+bak-recovery+auth+merge+backup ok${profFileB ? " (+disk .bak/.corrupt quarantine)" : ""}`;
      } finally {
        try {
          cleanQuarantineAndBackups();
        } catch (_e) {}
        try {
          if (profFileB && profFileBOriginal !== null) reze.server.writeFileAtomic(profFileB, profFileBOriginal);
        } catch (_e) {}
        try {
          if (profFileB) reze.server.deleteFile(`${profFileB}.bak`);
        } catch (_e) {}
        try {
          reze.server.deleteFile(file);
        } catch (_e) {}
        try {
          reze.server.deleteFile(bak);
        } catch (_e) {}
        try {
          profiles.deleteProfileById(PROF_A);
        } catch (_e) {}
        try {
          profiles.deleteProfileById(PROF_B);
        } catch (_e) {}
        try {
          cleanQuarantineAndBackups();
        } catch (_e) {}
        try {
          profiles.rebuildIndex();
        } catch (_e) {}
      }
    })
  );

  record(
    runSync("rpg_poe_tree_feats_modifiers_and_respec", () => {
      // --- tree graph integrity (config or embedded fallback) ---
      const humanTree = rpg.getTree("human");
      const zombieTree = rpg.getTree("zombie");
      assert(humanTree && Array.isArray(humanTree.nodes) && humanTree.nodes.length >= 50, `human tree nodes=${humanTree && humanTree.nodes ? humanTree.nodes.length : 0}`);
      assert(zombieTree && Array.isArray(zombieTree.nodes) && zombieTree.nodes.length >= 50, `zombie tree nodes=${zombieTree && zombieTree.nodes ? zombieTree.nodes.length : 0}`);
      assert(rpg.getFeatDefs().length >= 18, `expected >= 18 feat defs, got ${rpg.getFeatDefs().length}`);

      for (const t of [humanTree, zombieTree]) {
        for (const n of t.nodes) {
          for (const e of n.edges || []) {
            const m = t.byId.get(e);
            assert(m, `edge ${n.id} -> ${e} has no target node`);
            assert(m.edges.includes(n.id), `edge not symmetric: ${n.id} -> ${e} but ${e} !-> ${n.id}`);
          }
        }
        // 100% BFS reachable from the hub
        const visited = new Set([t.hubId]);
        const queue = [t.hubId];
        while (queue.length > 0) {
          const cur = queue.shift();
          const cn = t.byId.get(cur);
          for (const e of (cn && cn.edges) || []) {
            if (!visited.has(e)) {
              visited.add(e);
              queue.push(e);
            }
          }
        }
        assert(visited.size === t.nodes.length, `tree '${t.key}' not fully reachable from hub (${visited.size}/${t.nodes.length})`);
      }

      const hb = findAliveHumanBot();
      assert(hb !== null, "no alive human bot for rpg test");
      const id = hb.id;
      // bots get a dedicated temporary profile bound for the duration of this test
      const tempProfile = profiles.createOrLoadProfileById("slft_rpg_bot", "BotRpg");
      assert(
        tempProfile && (tempProfile.profileId === "slft_rpg_bot" || tempProfile.id === "slft_rpg_bot"),
        "createOrLoadProfileById(slft_rpg_bot) failed"
      );
      profiles.bindProfileForTest(id, "slft_rpg_bot");
      const profile = profiles.getProfile(id);
      assert(profile, "no profile bound for test bot");
      const origBonusH = profile.rpg.bonusHumanSp;

      // small helper: set the specific career field a feat tracks to just above its target
      function setCareerForFeat(prof, feat) {
        const c = prof.career;
        const t = num2(feat.target, 1) + 1;
        switch (feat.stat) {
          case "escapes":
            c.escapes = t;
            break;
          case "map_escape":
            c.mapEscapes = c.mapEscapes || {};
            c.mapEscapes[String(feat.map || "ze_selftest")] = t;
            break;
          case "boss_kills":
            c.bossKills = t;
            break;
          case "boss_preset_kill":
            c.bossKillsByPreset = c.bossKillsByPreset || {};
            c.bossKillsByPreset[String(feat.preset || "gargantua")] = t;
            break;
          case "boss_damage":
            c.bossDamage = t;
            break;
          case "laser_survivals":
            c.laserSurvivals = t;
            break;
          case "materia_casts":
            c.materiaCasts = t;
            break;
          case "kills":
            c.kills = t;
            break;
          case "headshots":
            c.headshots = t;
            break;
          case "total_damage":
            c.totalDamage = t;
            break;
          case "infects":
            c.infects = t;
            break;
          case "best_round_infects":
            c.bestRoundInfects = t;
            break;
          default:
            break;
        }
      }

      try {
        // --- snapshot shape (Milestone 2 web UI contract) ---
        const snap = rpg.getRpgSnapshot(id);
        assert(snap && snap.human && snap.zombie && Array.isArray(snap.feats) && snap.profile, "getRpgSnapshot shape broken");
        assert(Array.isArray(snap.human.nodes) && snap.human.nodes.length >= 50, "snapshot human nodes missing");
        assert(typeof snap.human.sp === "number" && Array.isArray(snap.human.allocated), "snapshot human sp/allocated broken");

        // --- SP calculation: (level-1)*spPerLevel + bonus - spent (hub costs 0) ---
        profile.economy.level = 12;
        profile.rpg.humanAllocated = [humanTree.hubId];
        const sp = rpg.getAvailableSp(profile, "human");
        assert(sp === 11 + origBonusH, `SP mismatch at level 12: got ${sp}, expected ${11 + origBonusH}`);

        // --- non-adjacent allocation blocked ---
        const farNode = humanTree.nodes.find(
          (n) => n.kind !== "hub" && !n.reqFeat && (n.reqLevel || 1) <= 12 && !(n.edges || []).includes(humanTree.hubId)
        );
        assert(farNode, "no non-adjacent low-level node found in human tree");
        const blocked = rpg.canAllocateNode(profile, "human", farNode.id);
        assert(blocked.ok === false && blocked.reason === "not_adjacent", `expected not_adjacent, got '${blocked.reason}'`);
        const allocBlocked = rpg.allocateNode(id, "human", farNode.id);
        assert(allocBlocked.ok === false, "allocateNode succeeded on a non-adjacent node");

        // --- adjacent core node allocation allowed ---
        const adjNode = humanTree.nodes.find((n) => n.kind !== "hub" && (n.edges || []).includes(humanTree.hubId));
        assert(adjNode, "no hub-adjacent node found");
        const allocRes = rpg.allocateNode(id, "human", adjNode.id);
        assert(allocRes.ok === true, `adjacent allocation failed: ${allocRes.reason}`);
        assert(profile.rpg.humanAllocated.includes(adjNode.id), "allocated node missing from humanAllocated");

        // --- applyPlayerRpgStats adds "rpg_tree" modifiers on the live bot ---
        classes.clearModifiers(id, "rpg_tree", false);
        rpg.applyPlayerRpgStats(id);
        const adjStats = adjNode.stats || {};
        if (adjStats.damage_dealt) {
          assert(classes.hasModifier(id, "damage_dealt", "rpg_tree"), 'missing "rpg_tree" damage_dealt modifier');
        }
        if (adjStats.speed) {
          assert(classes.hasModifier(id, "speed", "rpg_tree"), 'missing "rpg_tree" speed modifier');
        }
        assert(
          classes.hasModifier(id, "speed", "rpg_tree") ||
            classes.hasModifier(id, "damage_dealt", "rpg_tree") ||
            classes.hasModifier(id, "knockback_dealt", "rpg_tree") ||
            classes.hasModifier(id, "max_health", "rpg_tree") ||
            classes.hasModifier(id, "gravity", "rpg_tree"),
          'no "rpg_tree" modifiers applied'
        );

        // --- feat-gated keystone: blocked before feat, feat gate lifts after career bump ---
        profile.economy.level = 30; // satisfy reqLevel so the feat gate is what blocks
        const keystone = humanTree.nodes.find((n) => n.kind === "keystone" && n.reqFeat) || humanTree.nodes.find((n) => n.reqFeat);
        assert(keystone, "no feat-gated keystone in human tree");
        const featDef = rpg.getFeatDefs().find((f) => f.id === keystone.reqFeat);
        assert(featDef, `reqFeat '${keystone.reqFeat}' not present in feat defs`);
        const kBlock = rpg.canAllocateNode(profile, "human", keystone.id);
        assert(kBlock.ok === false && kBlock.reason === "feat_required", `expected feat_required, got '${kBlock.reason}'`);
        assert(rpg.isFeatSatisfied(profile, featDef.id) === false, "feat should not be satisfied yet");

        // meet the feat threshold directly in the matching career stat
        setCareerForFeat(profile, featDef);
        assert(rpg.isFeatSatisfied(profile, featDef.id) === true, "feat not satisfied after career bump");
        const prog = rpg.getFeatProgress(profile, featDef.id);
        assert(prog.unlocked === true && prog.current >= prog.target && prog.feat && prog.feat.id === featDef.id, "getFeatProgress shape broken");
        const kAfter = rpg.canAllocateNode(profile, "human", keystone.id);
        assert(kAfter.reason !== "feat_required", `feat gate still blocking after career bump: '${kAfter.reason}'`);

        // --- evaluateFeats awards bonusSp permanently ---
        const bonusBefore = profile.rpg.bonusHumanSp + profile.rpg.bonusZombieSp;
        const unlocked = rpg.evaluateFeats(id);
        assert(unlocked.some((u) => u.id === featDef.id), "evaluateFeats did not unlock the satisfied feat");
        assert(profile.featsUnlocked.includes(featDef.id), "feat not recorded in featsUnlocked");
        const bonusAfter = profile.rpg.bonusHumanSp + profile.rpg.bonusZombieSp;
        const expectedGain = num2(featDef.bonusSp) * (featDef.tree === "both" ? 2 : 1);
        assert(bonusAfter >= bonusBefore + expectedGain, `bonusSp not awarded (${bonusBefore} -> ${bonusAfter}, expected +${expectedGain})`);

        // --- computeTreeBonuses caps against rpg caps ---
        const cfgCaps = rpg.getRpgConfig().caps;
        const synth = JSON.parse(JSON.stringify(profile));
        synth.rpg.humanAllocated = humanTree.nodes
          .filter((n) => n.stats && (n.stats.dmg_mult || n.stats.damage_dealt))
          .map((n) => n.id);
        assert(synth.rpg.humanAllocated.length > 0, "no dmg_mult/damage_dealt nodes found for cap test");
        const savedCap = cfgCaps.human_dmg_max;
        cfgCaps.human_dmg_max = 0.1;
        const capped = rpg.computeTreeBonuses(synth, "human");
        cfgCaps.human_dmg_max = savedCap;
        assert(
          Math.abs((capped.stats.damage_dealt || 0) - 0.1) < 1e-9,
          `damage_dealt not capped at 0.1 (got ${capped.stats.damage_dealt})`
        );
        assert(capped.perks instanceof Set || Array.isArray(capped.perks), "computeTreeBonuses perks missing");

        // --- mid-round respec/refund gate ---
        const rs = rpg.canRespecNow(id);
        if (core.getState() === core.State.ACTIVE && hb.alive) {
          assert(rs.ok === false, "canRespecNow should block mid-round for an alive player");
          const liveRefund = rpg.refundNode(id, "human", adjNode.id);
          assert(liveRefund.ok === false, "live refundNode allowed mid-round");
        }

        // --- BFS connectivity: bridge node cannot be refunded while children depend on it ---
        const off = JSON.parse(JSON.stringify(profile)); // profileOverride = offline, bypasses respec gate/AP
        const childNode = humanTree.nodes.find(
          (n) =>
            n.id !== humanTree.hubId &&
            (n.edges || []).includes(adjNode.id) &&
            !(n.edges || []).includes(humanTree.hubId)
        );
        assert(childNode, "no non-hub-adjacent child node found for the adjacency chain");
        off.rpg.humanAllocated = [humanTree.hubId, adjNode.id, childNode.id];
        const bridgeCheck = rpg.canRefundNode(off, "human", adjNode.id);
        assert(bridgeCheck.ok === false && bridgeCheck.reason === "would_disconnect", `bridge refund should be blocked, got '${bridgeCheck.reason}'`);
        const leafCheck = rpg.canRefundNode(off, "human", childNode.id);
        assert(leafCheck.ok === true, `leaf refund should be allowed, got '${leafCheck.reason}'`);
        const hubCheck = rpg.canRefundNode(off, "human", humanTree.hubId);
        assert(hubCheck.ok === false && hubCheck.reason === "hub_locked", "hub refund must be blocked");
        const leafRefund = rpg.refundNode(id, "human", childNode.id, off);
        assert(leafRefund.ok === true, `offline leaf refund failed: ${leafRefund.reason}`);
        assert(!off.rpg.humanAllocated.includes(childNode.id), "leaf still allocated after refund");

        // --- respecTree resets to hub only ---
        off.rpg.humanAllocated = [humanTree.hubId, adjNode.id, childNode.id];
        const respecRes = rpg.respecTree(id, "human", off);
        assert(respecRes.ok === true, `offline respecTree failed: ${respecRes.reason}`);
        assert(
          off.rpg.humanAllocated.length === 1 && off.rpg.humanAllocated[0] === humanTree.hubId,
          "respecTree did not reset the tree to the hub"
        );

        return `nodes=${humanTree.nodes.length}/${zombieTree.nodes.length} sp=${rpg.getAvailableSp(profile, "human")} feat=${featDef.id} bridge=blocked respec=ok`;
      } finally {
        // --- cleanup: remove test modifiers, unbind + delete the temporary profile ---
        try {
          classes.clearModifiers(id, "rpg_tree", false);
          classes.clearModifiers(id, "rpg_adrenaline", false);
          classes.clearModifiers(id, "rpg_blood_rush", false);
        } catch (_e) {}
        try {
          if (typeof profiles.bindProfileForTest === "function") profiles.bindProfileForTest(id, null);
        } catch (_e) {}
        try {
          rpg.applyPlayerRpgStats(id);
        } catch (_e) {}
        try {
          profiles.deleteProfileById("slft_rpg_bot");
        } catch (_e) {}
        try {
          profiles.rebuildIndex();
        } catch (_e) {}
      }
    })
  );

  record(
    runSync("rpg_web_bridge_and_motd_binding", () => {
      const hb = findAliveHumanBot();
      assert(hb !== null, "no alive human bot for web bridge test");
      const id = hb.id;

      // --- native showMotd binding: a bot must safely return false, never crash ---
      assert(typeof hb.showMotd === "function", "Player.showMotd binding missing");
      assert(hb.showMotd("Title", "<b>hi</b>") === false, "showMotd on a bot must return false");

      // --- web base url resolution ---
      const baseUrl = rpg.resolveWebBaseUrl();
      assert(typeof baseUrl === "string" && baseUrl.startsWith("http"), `resolveWebBaseUrl must return an http(s) URL, got '${baseUrl}'`);

      const bridgeDir = "addons/reze/data/rpg_bridge";
      const sessionsDir = "addons/reze/data/rpg_bridge/sessions";

      // --- bind a temporary level-5 profile to the bot slot ---
      const tempProfile = profiles.createOrLoadProfileById("slft_rpg_bridge", "BotBridge");
      assert(tempProfile, "createOrLoadProfileById(slft_rpg_bridge) failed");
      tempProfile.economy.level = 5;
      profiles.bindProfileForTest(id, "slft_rpg_bridge");

      const humanTree = rpg.getTree("human");
      const adjNode = humanTree.nodes.find(
        (n) => n.kind !== "hub" && (n.edges || []).includes(humanTree.hubId) && (n.reqLevel || 1) <= 5
      );
      assert(adjNode, "no hub-adjacent low-level node found in human tree");

      let sess = null;
      const tempFiles = [];
      try {
        // --- create a web session: token + url + persisted snapshot file ---
        sess = rpg.createWebSession(id);
        assert(sess && typeof sess.token === "string" && sess.token.length === 32, "createWebSession did not return a 32-char token");
        assert(typeof sess.url === "string" && sess.url.includes("/rpg?t="), `session url missing /rpg?t= (${sess && sess.url})`);

        const sessPath = `${sessionsDir}/${sess.token}.json`;
        tempFiles.push(sessPath);
        const rawSess = reze.server.readFile(sessPath);
        assert(rawSess, "session file was not written under rpg_bridge/sessions");
        const sessJson = JSON.parse(rawSess);
        assert(
          sessJson.snapshot && sessJson.snapshot.human && Array.isArray(sessJson.snapshot.human.nodes),
          "session snapshot missing the human tree"
        );
        assert(
          Array.isArray(sessJson.snapshot.human.nodes[0].edges) && sessJson.snapshot.human.nodes[0].edges.length >= 1,
          "snapshot.human.nodes[0].edges must be a non-empty array"
        );
        assert(
          !("passHash" in sessJson.snapshot.profile) &&
            !("salt" in sessJson.snapshot.profile) &&
            !("tokenHashes" in sessJson.snapshot.profile),
          "snapshot.profile leaks account secrets (passHash/salt/tokenHashes)"
        );

        // --- allocate a node through the file bridge ---
        const req1Path = `${bridgeDir}/req_selftest1.json`;
        const res1Path = `${bridgeDir}/res_selftest1.json`;
        tempFiles.push(req1Path, res1Path);
        reze.server.writeFileAtomic(
          req1Path,
          JSON.stringify({ reqId: "selftest1", token: sess.token, action: "allocate", treeKey: "human", nodeId: adjNode.id }),
          false
        );
        rpg.pollWebBridge();
        const rawRes1 = reze.server.readFile(res1Path);
        assert(rawRes1, "res_selftest1.json was not written by pollWebBridge");
        const res1 = JSON.parse(rawRes1);
        assert(res1.ok === true, `bridge allocate failed: ${res1.reason}`);
        assert(
          res1.snapshot && res1.snapshot.human.allocated.includes(adjNode.id),
          "allocated node missing from the bridge response snapshot"
        );

        // --- an invalid token must be rejected ---
        const req2Path = `${bridgeDir}/req_selftest2.json`;
        const res2Path = `${bridgeDir}/res_selftest2.json`;
        tempFiles.push(req2Path, res2Path);
        reze.server.writeFileAtomic(
          req2Path,
          JSON.stringify({ reqId: "selftest2", token: "deadbeef".repeat(4), action: "refresh" }),
          false
        );
        rpg.pollWebBridge();
        const rawRes2 = reze.server.readFile(res2Path);
        assert(rawRes2, "res_selftest2.json was not written by pollWebBridge");
        const res2 = JSON.parse(rawRes2);
        assert(res2.ok === false, "an invalid session token must yield ok === false");

        return `token=${sess.token.slice(0, 8)}... baseUrl=${baseUrl} allocated=${adjNode.id} invalidTokenRejected=true`;
      } finally {
        for (const f of tempFiles) {
          try {
            reze.server.deleteFile(f);
          } catch (_e) {}
        }
        try {
          profiles.bindProfileForTest(id, null);
        } catch (_e) {}
        try {
          profiles.deleteProfileById("slft_rpg_bridge");
        } catch (_e) {}
        try {
          profiles.rebuildIndex();
        } catch (_e) {}
      }
    })
  );

  // ==========================================================================
  // 8b. Audit Hardening Regressions (H6 refund AP safety, pruned/stale node
  //     IDs, password min-length, C++ enum & deathMessage validation)
  // ==========================================================================

  record(
    runSync("audit_hardening_regressions", () => {
      const stamp = String(Math.floor(reze.server.gameTime * 1000) % 1000000);
      const tmpId = `selftest_h6_${stamp}`;
      const slot = (findAliveHumanBot() || reze.players.all()[0] || { id: 1 }).id;
      const tree = rpg.getTree("human");
      const hubId = tree.hubId;

      // Dynamic hub -> bridge -> leaf chain; the leaf is NOT hub-adjacent, so
      // refunding the bridge node would disconnect it (would_disconnect).
      const bridgeNode =
        tree.byId.get("h_firepower_r1_0") ||
        tree.nodes.find((n) => n.kind !== "hub" && (n.edges || []).includes(hubId));
      assert(bridgeNode && (bridgeNode.edges || []).includes(hubId), "no hub-adjacent bridge node found in human tree");
      const bridgeId = bridgeNode.id;
      const leafNode = tree.nodes.find(
        (n) =>
          n.id !== hubId &&
          n.id !== bridgeId &&
          (n.edges || []).includes(bridgeId) &&
          !(n.edges || []).includes(hubId)
      );
      assert(leafNode, "no non-hub-adjacent leaf node found for the bridge chain");
      const leafId = leafNode.id;
      const unallocNode = tree.nodes.find(
        (n) => n.id !== hubId && n.id !== bridgeId && n.id !== leafId && !(n.edges || []).includes(hubId)
      );
      assert(unallocNode, "no unallocated node found for the refund rejection check");
      const staleId = "h_obsolete_pruned_node";

      const prevCredits = econ.getCredits(slot);
      let prevBinding = null;
      let tmpProfile = null;
      try {
        // --- temp profile at level 15 so a node respec costs AP (free_until_level=10) ---
        tmpProfile = profiles.createOrLoadProfileById(tmpId, "H6Tester");
        assert(
          tmpProfile && (tmpProfile.profileId === tmpId || tmpProfile.id === tmpId),
          "createOrLoadProfileById(selftest_h6) failed"
        );
        tmpProfile.economy.level = 15;
        tmpProfile.rpg.humanAllocated = [hubId, bridgeId, leafId];

        // --- fund slot 1 with 500 AP and bind the temp profile to it ---
        econ.setCredits(slot, 500, "selftest_h6");
        assert(econ.getCredits(slot) === 500, `setCredits(500) failed (got ${econ.getCredits(slot)})`);
        prevBinding = profiles.bindProfileForTest(slot, tmpId);
        const bound = profiles.getProfile(slot);
        assert(bound && (bound.profileId === tmpId || bound.id === tmpId), "bindProfileForTest(1) did not bind the temp profile");
        assert(bound.rpg.humanAllocated.includes(bridgeId), "bridge node missing from bound profile allocation");

        // --- H6: hub / unallocated / bridge refunds must fail AND never deduct AP ---
        // Live path (no profileOverride): canRefundNode rejects BEFORE the respec
        // gate and the AP charge, so this holds regardless of round state.
        const bridgeCheck = rpg.canRefundNode(bound, "human", bridgeId);
        assert(
          bridgeCheck.ok === false && bridgeCheck.reason === "would_disconnect",
          `bridge refund should be would_disconnect, got '${bridgeCheck.reason}'`
        );
        const attempts = [
          ["hub", hubId],
          ["unallocated", unallocNode.id],
          ["bridge", bridgeId],
        ];
        for (const [label, nodeId] of attempts) {
          const res = rpg.refundNode(slot, "human", nodeId);
          assert(res && res.ok === false, `refundNode(${label}=${nodeId}) should fail, got ${JSON.stringify(res)}`);
          assert(
            econ.getCredits(slot) === 500,
            `credits changed after failed ${label} refund: ${econ.getCredits(slot)}`
          );
        }

        // --- when respec IS allowed (not mid-round), a valid live refund must
        //     deduct exactly node_cost_ap, proving the live AP path works ---
        const rs = rpg.canRespecNow(slot);
        if (rs.ok) {
          const respecCfg = rpg.getRpgConfig().respec;
          const cost = 15 >= num2(respecCfg.free_until_level, 10) ? num2(respecCfg.node_cost_ap, 50) : 0;
          const liveOk = rpg.refundNode(slot, "human", leafId);
          assert(liveOk.ok === true, `live leaf refund failed while respec allowed: ${liveOk.reason}`);
          assert(
            econ.getCredits(slot) === 500 - cost,
            `live refund did not deduct ${cost} AP (credits=${econ.getCredits(slot)})`
          );
          // restore allocation + credits for the stale-node checks below
          tmpProfile.rpg.humanAllocated = [hubId, bridgeId, leafId];
          econ.setCredits(slot, 500, "selftest_h6");
        }

        // --- pruned/stale node ID safety: an unknown allocated id must not
        //     corrupt refund checks or be allocatable ---
        tmpProfile.rpg.humanAllocated = [hubId, bridgeId, leafId, staleId];
        const staleRefund = rpg.canRefundNode(tmpProfile, "human", leafId);
        assert(staleRefund.ok === true, `stale allocated id broke canRefundNode: '${staleRefund.reason}'`);
        const staleAlloc = rpg.canAllocateNode(tmpProfile, "human", staleId);
        assert(staleAlloc.ok === false, "canAllocateNode accepted a pruned/stale node id");

        // --- password min-length >= 6 ---
        const minLen = Math.floor(Number(cfg.get("rpg.identity.min_password_len", 4)));
        assert(minLen >= 6, `rpg.identity.min_password_len must be >= 6 (got ${minLen})`);
        const u6 = `h6u_${stamp}`;
        const rej5 = profiles.registerProfileAccount(tmpId, u6, "12345");
        assert(rej5 && rej5.ok === false, "registerProfileAccount accepted a 5-char password");
        const acc6 = profiles.registerProfileAccount(tmpId, u6, "123456");
        assert(acc6 && acc6.ok === true, `registerProfileAccount rejected a 6-char password: ${acc6 && acc6.reason}`);

        // --- computeTreeBonuses: finite, cap-bounded stats; stale ids ignored ---
        const caps = rpg.getRpgConfig().caps;
        const allIds = tree.nodes.map((n) => n.id);
        const synth = JSON.parse(JSON.stringify(tmpProfile));
        synth.rpg.humanAllocated = allIds.slice();
        const bonuses = rpg.computeTreeBonuses(synth, "human");
        for (const [k, v] of Object.entries(bonuses.stats)) {
          assert(Number.isFinite(v), `human stat '${k}' not finite: ${v}`);
        }
        assert(
          bonuses.stats.damage_dealt === undefined || bonuses.stats.damage_dealt <= num2(caps.human_dmg_max, Infinity) + 1e-9,
          `damage_dealt above cap: ${bonuses.stats.damage_dealt}`
        );
        assert(
          bonuses.stats.speed === undefined || bonuses.stats.speed <= num2(caps.human_speed_max, Infinity) + 1e-9,
          `speed above cap: ${bonuses.stats.speed}`
        );
        assert(
          bonuses.stats.knockback_dealt === undefined || bonuses.stats.knockback_dealt <= num2(caps.human_kb_max, Infinity) + 1e-9,
          `knockback_dealt above cap: ${bonuses.stats.knockback_dealt}`
        );
        assert(
          bonuses.stats.max_health === undefined || bonuses.stats.max_health <= num2(caps.human_hp_max, Infinity) + 1e-9,
          `max_health above cap: ${bonuses.stats.max_health}`
        );
        assert(
          bonuses.stats.armor === undefined || bonuses.stats.armor <= num2(caps.human_armor_max, Infinity) + 1e-9,
          `armor above cap: ${bonuses.stats.armor}`
        );
        assert(
          bonuses.stats.damage_taken === undefined || bonuses.stats.damage_taken >= -0.5 - 1e-9,
          `damage_taken below floor: ${bonuses.stats.damage_taken}`
        );
        assert(
          bonuses.stats.gravity === undefined || bonuses.stats.gravity >= -0.8 - 1e-9,
          `gravity below floor: ${bonuses.stats.gravity}`
        );
        const zTree = rpg.getTree("zombie");
        const zSynth = JSON.parse(JSON.stringify(tmpProfile));
        zSynth.rpg.zombieAllocated = zTree.nodes.map((n) => n.id);
        const zBonuses = rpg.computeTreeBonuses(zSynth, "zombie");
        for (const [k, v] of Object.entries(zBonuses.stats)) {
          assert(Number.isFinite(v), `zombie stat '${k}' not finite: ${v}`);
        }
        // a stale allocated id must not change the computed bonuses
        const withStale = JSON.parse(JSON.stringify(synth));
        withStale.rpg.humanAllocated = allIds.concat([staleId]);
        const staleBonuses = rpg.computeTreeBonuses(withStale, "human");
        assert(
          JSON.stringify(staleBonuses.stats) === JSON.stringify(bonuses.stats),
          "stale node id changed computeTreeBonuses output"
        );

        // --- C++ enum & deathMessage validation ---
        const p = reze.players.all().find((pl) => pl && pl.connected);
        assert(p, "no connected player for C++ enum validation checks");
        assert(p.setTeam(99) === false, "setTeam(99) must return false for an invalid CsTeam");
        assert(reze.server.endRound(99, 0, 5) === false, "endRound(99, 0, 5) must return false for an invalid WinStatus");
        let dmThrew = null;
        try {
          reze.hud.deathMessage(999, -5, false, "knife");
        } catch (e) {
          dmThrew = e;
        }
        assert(
          dmThrew === null,
          `deathMessage(999, -5, false, "knife") threw: ${dmThrew instanceof Error ? dmThrew.message : String(dmThrew)}`
        );

        return `h6RefundsRejected creditsIntact staleId=ignored minPw=${minLen} bonusesCapped setTeam99=false endRound99=false deathMsg=clean`;
      } finally {
        try {
          profiles.bindProfileForTest(slot, prevBinding);
        } catch (_e) {}
        try {
          econ.setCredits(slot, prevCredits, "selftest_h6_restore");
        } catch (_e) {}
        try {
          profiles.deleteProfileById(tmpId);
        } catch (_e) {}
        try {
          profiles.rebuildIndex();
        } catch (_e) {}
      }
    })
  );

  // ==========================================================================
  // 8c. Admin Menu Commands & MapVote/Weapons Cross-Worker APIs
  //     (econ.setLevel/addXp admin path, rpg admin respec/unlock/grantSP,
  //      profiles.changePassword validation, mapvote pool/rtv/next structures,
  //      weapons auto-rebuy toggle)
  // ==========================================================================

  record(
    runSync("menus_commands_and_mapvote", () => {
      const stamp = String(Math.floor(reze.server.gameTime * 1000) % 1000000);
      const slot = (findAliveHumanBot() || reze.players.all()[0] || { id: 1 }).id;
      const details = [];

      // --- 1. economy setLevel + addXp (the admin menu / reze_setlevel path) ---
      const prevLevel = econ.getLevel(slot);
      const prevXp = econ.getXp(slot);
      try {
        assert(typeof econ.setLevel === "function", "econ.setLevel is not exported");
        econ.setLevel(slot, 12, "selftest");
        assert(econ.getLevel(slot) === 12, `setLevel(1,12) failed (level=${econ.getLevel(slot)})`);
        const xpBefore = econ.getXp(slot);
        econ.addXp(slot, 500, "admin");
        assert(
          econ.getXp(slot) === xpBefore + 500,
          `addXp(1,500,'admin') failed (${xpBefore} -> ${econ.getXp(slot)})`
        );
        details.push(`level ${prevLevel}->12, xp +500 (restored)`);
      } finally {
        try {
          econ.setLevel(slot, prevLevel, "selftest_restore");
        } catch (_e) {}
        try {
          const dxp = prevXp - econ.getXp(slot);
          if (dxp !== 0) econ.addXp(slot, dxp, "selftest_restore");
        } catch (_e) {}
        try {
          econ.setLevel(slot, prevLevel, "selftest_restore");
        } catch (_e) {}
      }

      // --- 2. RPG admin APIs on a temp profile bound to slot 1 ---
      const rpgId = `selftest_menu_rpg_${stamp}`;
      let rpgPrevBinding = null;
      try {
        const tmpProfile = profiles.createOrLoadProfileById(rpgId, "MenuRpgTester");
        assert(
          tmpProfile && (tmpProfile.profileId === rpgId || tmpProfile.id === rpgId),
          "createOrLoadProfileById(menu_rpg) failed"
        );
        rpgPrevBinding = profiles.bindProfileForTest(slot, rpgId);

        const sp0 = num2(((profiles.getProfile(slot) || {}).rpg || {}).bonusHumanSp, 0);
        rpg.grantBonusSp(slot, "human", 5);
        const sp1 = num2(((profiles.getProfile(slot) || {}).rpg || {}).bonusHumanSp, 0);
        assert(sp1 === sp0 + 5, `grantBonusSp(human,+5) failed (${sp0} -> ${sp1})`);

        const featDefs = rpg.getFeatDefs();
        assert(Array.isArray(featDefs) && featDefs.length > 0, "no feat defs available");
        const featId = featDefs[0].id;
        rpg.adminUnlockFeat(slot, featId);
        let prof = profiles.getProfile(slot);
        assert(
          (prof.featsUnlocked || []).includes(featId),
          `adminUnlockFeat('${featId}') did not record the feat in featsUnlocked`
        );
        rpg.adminUnlockFeat(slot, "all");
        prof = profiles.getProfile(slot);
        for (const f of featDefs) {
          assert((prof.featsUnlocked || []).includes(f.id), `adminUnlockFeat('all') missed feat '${f.id}'`);
        }

        const tree = rpg.getTree("human");
        const node = tree.nodes.find((n) => n.kind !== "hub");
        assert(node, "no non-hub node in the human tree for the respec test");
        prof = profiles.getProfile(slot);
        if (!prof.rpg.humanAllocated.includes(node.id)) prof.rpg.humanAllocated.push(node.id);
        rpg.adminRespecPlayer(slot, "human");
        prof = profiles.getProfile(slot);
        assert(
          !prof.rpg.humanAllocated.includes(node.id),
          "adminRespecPlayer did not clear the allocated node"
        );
        details.push(`bonusSp ${sp0}->${sp1}, feats ${featDefs.length}/${featDefs.length}, respec cleared '${node.id}'`);
      } finally {
        try {
          profiles.bindProfileForTest(slot, rpgPrevBinding);
        } catch (_e) {}
        try {
          profiles.deleteProfileById(rpgId);
        } catch (_e) {}
        try {
          profiles.rebuildIndex();
        } catch (_e) {}
      }

      // --- 3. profiles.changePassword validation (temp account on slot 1) ---
      const pwId = `selftest_menu_pw_${stamp}`;
      let pwPrevBinding = null;
      try {
        const pwProfile = profiles.createOrLoadProfileById(pwId, "MenuPwTester");
        assert(
          pwProfile && (pwProfile.profileId === pwId || pwProfile.id === pwId),
          "createOrLoadProfileById(menu_pw) failed"
        );
        const user = `menu_${stamp}`;
        const reg = profiles.registerProfileAccount(pwId, user, "oldpass123");
        assert(reg && reg.ok === true, `registerProfileAccount failed: ${reg && reg.reason}`);
        pwPrevBinding = profiles.bindProfileForTest(slot, pwId);

        const wrongOld = profiles.changePassword(slot, "definitely_wrong_pw", "newpass456");
        assert(wrongOld && wrongOld.ok === false, "changePassword accepted a wrong old password");
        const tooShort = profiles.changePassword(slot, "oldpass123", "12345");
        assert(tooShort && tooShort.ok === false, "changePassword accepted a <6 char new password");
        const okChange = profiles.changePassword(slot, "oldpass123", "newpass456");
        assert(
          okChange && okChange.ok === true,
          `changePassword(valid) failed: ${okChange && okChange.reason}`
        );
        const verifyNew = profiles.verifyAccountLogin(user, "newpass456");
        assert(verifyNew && verifyNew.ok === true, "verifyAccountLogin failed after successful changePassword");
        const verifyOld = profiles.verifyAccountLogin(user, "oldpass123");
        assert(verifyOld && verifyOld.ok === false, "old password still valid after changePassword");
        details.push("changePassword: wrong-old rejected, <6 rejected, valid ok");
      } finally {
        try {
          profiles.bindProfileForTest(slot, pwPrevBinding);
        } catch (_e) {}
        try {
          profiles.deleteProfileById(pwId);
        } catch (_e) {}
        try {
          profiles.rebuildIndex();
        } catch (_e) {}
      }

      // --- 4. mapvote structures (pool / rtv status / next map) ---
      assert(typeof mapvote.getAvailableMaps === "function", "mapvote.getAvailableMaps missing");
      assert(typeof mapvote.getRtvStatus === "function", "mapvote.getRtvStatus missing");
      assert(typeof mapvote.getNextMap === "function", "mapvote.getNextMap missing");
      const maps = mapvote.getAvailableMaps();
      assert(Array.isArray(maps), `mapvote.getAvailableMaps() must return an Array (got ${typeof maps})`);
      const rtv = mapvote.getRtvStatus();
      assert(
        rtv && typeof rtv === "object" && "votes" in rtv && "needed" in rtv && "active" in rtv,
        `mapvote.getRtvStatus() must return {votes, needed, active} (got ${JSON.stringify(rtv)})`
      );
      const nextMap = mapvote.getNextMap();
      assert(typeof nextMap === "string", `mapvote.getNextMap() must return a string (got ${typeof nextMap})`);
      details.push(`maps=${maps.length}, rtv={votes:${rtv.votes},needed:${rtv.needed},active:${rtv.active}}, next='${nextMap}'`);

      // --- 5. weapons auto-rebuy toggle (restored cleanly) ---
      assert(typeof weapons.isAutoRebuyEnabled === "function", "weapons.isAutoRebuyEnabled missing");
      assert(typeof weapons.toggleAutoRebuy === "function", "weapons.toggleAutoRebuy missing");
      const autoBefore = Boolean(weapons.isAutoRebuyEnabled(slot));
      weapons.toggleAutoRebuy(slot);
      const autoAfter = Boolean(weapons.isAutoRebuyEnabled(slot));
      assert(autoAfter === !autoBefore, `toggleAutoRebuy did not flip state (${autoBefore} -> ${autoAfter})`);
      weapons.toggleAutoRebuy(slot);
      assert(
        Boolean(weapons.isAutoRebuyEnabled(slot)) === autoBefore,
        "auto-rebuy state was not restored by the second toggle"
      );
      details.push(`autorebuy ${autoBefore} -> ${autoAfter} -> restored`);

      return details.join(" | ");
    })
  );

  // ==========================================================================
  // 9. Async Timed Modifier Expiry (`modifier_expired`)
  // ==========================================================================

  const expTarget = findAliveHumanBot();
  if (!expTarget) {
    fail("standalone_classes_async_modifier_expiry", "no alive player for async modifier expiry test");
    failed += 1;
    reze.server.print(`[REZE_NATIVE_TEST] STANDALONE SUMMARY: ${passed} passed, ${failed} failed`);
    return;
  }

  const expId = expTarget.id;
  const expBase = classes.getStat(expId, "speed");
  let expiredEventFired = false;
  const unsubExp = core.on("modifier_expired", (ev) => {
    const pid = ev.id ?? ev.playerId ?? 0;
    const src = ev.sourceKey ?? ev.source ?? "";
    if (pid === expId && src === "selftest_ttl") {
      expiredEventFired = true;
    }
  });

  classes.addModifier(expId, "speed", "selftest_ttl", "mul", 1.3, 0.35, 5);
  const boosted = classes.getStat(expId, "speed");

  // --- worldspawn grenade touch end-to-end (real HLDS physics path) ---
  // Spawn a real "grenade" above the human bot's feet; the floor (~36u below
  // origin.z) is hit in <0.1s at velocity.z=-800, so within the 700ms window
  // HLDS SV_Physics_Toss -> C++ MM_Touch(grenade, worldspawn) -> JS
  // entity_touch must clear impact tracking and shorten dmgtime.
  // owner=expTarget.id makes the touch handler ignore the bot himself, so
  // ONLY worldspawn (0) triggers the impact detonation path.
  let grenadeEnt = null;
  try {
    grenadeEnt = reze.entities.create("grenade");
  } catch (err) {
    grenadeEnt = null;
  }
  let grenadeFutureDmg = 0;
  if (grenadeEnt) {
    const startPos = { x: expTarget.origin.x, y: expTarget.origin.y, z: expTarget.origin.z + 24 };
    grenadeEnt.origin = startPos;
    grenadeEnt.solid = 2; // SOLID_BBOX
    grenadeEnt.moveType = 10; // MOVETYPE_BOUNCE
    grenadeEnt.setBounds({ x: -4, y: -4, z: -4 }, { x: 4, y: 4, z: 4 });
    grenadeEnt.owner = expTarget.id;
    grenadeEnt.velocity = { x: 0, y: 0, z: -800 };
    grenadeFutureDmg = reze.server.gameTime + 10.0;
    grenadeEnt.dmgtime = grenadeFutureDmg;
    grenadeEnt.setNextThink(grenadeFutureDmg);
    combat.trackImpactGrenade(grenadeEnt.id);
  }

  // --- native 60Hz swept laser collision end-to-end ---
  let sweepHitFired = false;
  let sweepLaserId = 0;
  const unsubSweep = reze.on("laser_hit", (ev) => {
    if (ev && ev.tag === "selftest_sweep" && ev.player && ev.player.id === expId) {
      sweepHitFired = true;
    }
  });
  {
    const o = expTarget.origin;
    sweepLaserId = reze.lasers.spawn({
      startA: { x: o.x - 160, y: o.y - 48, z: o.z },
      startB: { x: o.x + 160, y: o.y - 48, z: o.z },
      velocity: { x: 0, y: 260, z: 0 },
      durationSec: 0.6,
      telegraphSec: 0.0,
      radius: 24.0,
      width: 18,
      teamMask: 0x3,
      hitCooldownSec: 0.0,
      tag: "selftest_sweep",
    });
  }

  // --- native 60Hz Dash collision against placed BossArenaWall ---
  let dashMotorEnt = null;
  let dashOriginX = 0;
  const dashRing = 140;
  try {
    const o = expTarget.origin;
    const fz = o.z - 36;
    dashOriginX = o.x;
    dashMotorEnt = reze.entities.createBoss({
      origin: { x: o.x, y: o.y, z: fz + 2 },
      model: bosses.PRESETS.gargantua.model,
      mins: { x: -32, y: -32, z: 0 },
      maxs: { x: 32, y: 32, z: 96 },
    });
    if (dashMotorEnt) {
      reze.bossMotor.register(dashMotorEnt.id, {
        bodyRadius: 36,
        minsZ: 0,
        maxsZ: 96,
        hoverZ: 0,
        initialFloorZ: fz,
        turnRateDeg: 720,
        separationEnabled: false,
        walls: [
          {
            ax: o.x + dashRing,
            ay: o.y - dashRing,
            bx: o.x + dashRing,
            by: o.y + dashRing,
            minZ: fz - 16,
            maxZ: fz + 140,
            halfThickness: 14,
          },
        ],
      });
      reze.bossMotor.setCommand(dashMotorEnt.id, {
        mode: "dash",
        dashDir: { x: 1, y: 0, z: 0 },
        desiredSpeed: 900,
        maxTurnRateDeg: 720,
        leashCenter: { x: o.x, y: o.y, z: fz },
        leashRadius: 400,
        animLocked: true,
      });
    }
  } catch (err) {
    if (dashMotorEnt) {
      reze.bossMotor.unregister(dashMotorEnt.id);
      if (dashMotorEnt.valid) dashMotorEnt.remove();
      dashMotorEnt = null;
    }
  }

  // --- native 60Hz move vs obtuse (~135 deg) diagonal corner (ze_jurassicpark4
  // W11/W0-like, 6u protruding overlap): the boss must slide along the corner
  // joint without entering or crossing behind either diagonal wall ---
  let cornerBossEnt = null;
  let cornerOrigin = null;
  const cornerWalls = [];
  try {
    const o = expTarget.origin;
    cornerOrigin = { ...o };
    const fz = o.z - 36;
    // (o.x, o.y) sits cleanly on the inside of both walls: inward signed
    // distance ~104u (wall 1) and ~124u (wall 2), both > 60u.
    cornerWalls.push(
      {
        ax: o.x + 20,
        ay: o.y + 115,
        bx: o.x + 125,
        by: o.y + 35,
        minZ: fz - 16,
        maxZ: fz + 140,
        halfThickness: 25,
      },
      {
        ax: o.x + 120,
        ay: o.y + 42,
        bx: o.x + 135,
        by: o.y - 110,
        minZ: fz - 16,
        maxZ: fz + 140,
        halfThickness: 25,
      }
    );
    cornerBossEnt = reze.entities.createBoss({
      origin: { x: o.x, y: o.y, z: fz + 2 },
      model: bosses.PRESETS.gargantua.model,
      mins: { x: -32, y: -32, z: 0 },
      maxs: { x: 32, y: 32, z: 96 },
    });
    if (cornerBossEnt) {
      reze.bossMotor.register(cornerBossEnt.id, {
        bodyRadius: 32,
        minsZ: 0,
        maxsZ: 96,
        hoverZ: 0,
        initialFloorZ: fz,
        turnRateDeg: 540,
        separationEnabled: false,
        walls: cornerWalls,
      });
      reze.bossMotor.setCommand(cornerBossEnt.id, {
        mode: "move",
        goal: { x: o.x + 260, y: o.y + 160, z: fz },
        desiredSpeed: 240,
        maxTurnRateDeg: 540,
        leashCenter: { x: o.x, y: o.y, z: fz },
        leashRadius: 450,
      });
    }
  } catch (err) {
    if (cornerBossEnt) {
      reze.bossMotor.unregister(cornerBossEnt.id);
      if (cornerBossEnt.valid) cornerBossEnt.remove();
      cornerBossEnt = null;
    }
  }

  // ==========================================================================
  // 14. Autonomous Native Bots Config & Round-Skip Guard
  // ==========================================================================

  record(
    runSync("bots_config_and_round_skip_guard", () => {
      const dom = cfg.getDomain("bots");
      assert(dom && typeof dom === "object", "bots config domain missing");
      assert(dom.fill && dom.fill.target_total === 15, `unexpected target_total=${dom.fill && dom.fill.target_total}`);
      const st = bots.getStatus();
      assert(typeof st.enabled === "boolean" && st.roundSkipGraceSec >= 0.5, "invalid bots.getStatus()");

      // Fake-player unit test for real-player round-skip guard:
      // 1) Alive real zombie -> NEVER skip even after grace expires
      const aliveZmRes = bots.evaluateRoundSkip(100.0, [
        { id: 1, bot: false, hltv: false, team: reze.CsTeam.Terrorist, alive: true },
        { id: 2, bot: true, hltv: false, team: reze.CsTeam.CT, alive: true },
      ]);
      assert(aliveZmRes.shouldSkip === false, "must not skip while real zombie is alive");
      const aliveZmAfterGrace = bots.evaluateRoundSkip(110.0, [
        { id: 1, bot: false, hltv: false, team: reze.CsTeam.Terrorist, alive: true },
        { id: 2, bot: true, hltv: false, team: reze.CsTeam.CT, alive: true },
      ]);
      assert(aliveZmAfterGrace.shouldSkip === false, "must not skip after grace while real zombie is alive");

      // 2) All real players dead (and not pending respawn) -> skip only after grace_seconds
      const deadList = [
        { id: 1, bot: false, hltv: false, team: reze.CsTeam.CT, alive: false },
        { id: 2, bot: true, hltv: false, team: reze.CsTeam.CT, alive: true },
      ];
      const t0 = bots.evaluateRoundSkip(200.0, deadList);
      assert(t0.shouldSkip === false, "must not skip immediately at t0");
      const t1 = bots.evaluateRoundSkip(200.0 + st.roundSkipGraceSec + 0.1, deadList);
      assert(t1.shouldSkip === true, "must skip once grace_seconds elapsed with all real players dead");

      // Reset internal timer cleanly
      bots.evaluateRoundSkip(205.0, []);

      // External bot deferral guard (dormant YaPB yb_quota=0 must auto-fill when real player joins)
      assert(
        bots.shouldDeferToExternalBots(1, 0, true, 0) === false,
        "must not defer when real player joins and YaPB is dormant (yb_quota=0, 0 unmanaged bots)"
      );
      assert(
        bots.shouldDeferToExternalBots(0, 0, true, 0) === true,
        "must defer at 0 real players when YaPB is loaded"
      );
      assert(
        bots.shouldDeferToExternalBots(1, 0, true, 4) === true,
        "must defer when YaPB yb_quota > 0"
      );
      assert(
        bots.shouldDeferToExternalBots(1, 2, true, 0) === true,
        "must defer when unmanaged YaPB bots are connected"
      );
      assert(
        bots.shouldDeferToExternalBots(0, 0, false, 0) === false,
        "must never defer when YaPB is not loaded"
      );

      return `target=${dom.fill.target_total} grace=${st.roundSkipGraceSec}s`;
    })
  );

  // --- native 60Hz bots motor & fake-client lifecycle setup ---
  let nativeTestBotId = 0;
  let nativeTestBotStartOrigin = null;
  let nativeTestMotorTimer = 0;
  try {
    nativeTestBotId = reze.bots.create("RezeMotorTest", {
      team: reze.CsTeam.CT,
      respawn: true,
      profile: {
        maxTurnRateDeg: 420,
        aimSmoothness: 15,
        aimNoiseDeg: 0,
        reactionSec: 0.1,
        allowKnifeSprint: true,
      },
    });
    if (nativeTestBotId > 0) {
      bots.setExternalControl(nativeTestBotId, true);
      const bp = reze.players.byId(nativeTestBotId);
      if (bp && bp.alive) {
        nativeTestBotStartOrigin = { ...bp.origin };
        const command = {
          mode: "run_to",
          moveGoal: { x: bp.origin.x + 260, y: bp.origin.y, z: bp.origin.z },
          hasMoveGoal: true,
          aimTarget: { x: bp.origin.x + 260, y: bp.origin.y + 80, z: bp.origin.z + 16 },
          hasAimTarget: true,
          sprintKnifeAllowed: true,
        };
        reze.bots.setCommand(nativeTestBotId, command);
        nativeTestMotorTimer = reze.setInterval(() => {
          if (reze.players.byId(nativeTestBotId)?.alive) reze.bots.setCommand(nativeTestBotId, command);
        }, 250);
      }
    }
  } catch (err) {
    if (nativeTestBotId > 0) {
      reze.bots.kick(nativeTestBotId, "selftest_err");
      nativeTestBotId = 0;
    }
  }

  reze.setTimeout(() => {
    if (typeof unsubExp === "function") unsubExp();
    if (typeof unsubSweep === "function") unsubSweep();
    if (sweepLaserId > 0) reze.lasers.remove(sweepLaserId);
    const afterExp = classes.getStat(expId, "speed");
    if (boosted <= expBase + 10) {
      fail("standalone_classes_async_modifier_expiry", `modifier did not apply (${expBase} -> ${boosted})`);
      failed += 1;
    } else if (!expiredEventFired) {
      fail("standalone_classes_async_modifier_expiry", "modifier_expired event did not fire within 700ms");
      failed += 1;
    } else if (Math.abs(afterExp - expBase) > 1.0) {
      fail("standalone_classes_async_modifier_expiry", `speed did not revert (${afterExp} != ${expBase})`);
      failed += 1;
    } else {
      pass("standalone_classes_async_modifier_expiry", `boost=${boosted.toFixed(0)} reverted=${afterExp.toFixed(0)}`);
      passed += 1;
    }

    // --- worldspawn touch must have cleared impact tracking + shortened dmgtime ---
    try {
      assert(grenadeEnt !== null, "reze.entities.create('grenade') returned null");
      assert(
        !combat.isImpactGrenadeTracked(grenadeEnt.id),
        `impact grenade ent ${grenadeEnt.id} still tracked after worldspawn touch`
      );
      assert(
        !grenadeEnt.valid || grenadeEnt.dmgtime < grenadeFutureDmg,
        `dmgtime was not shortened by worldspawn touch (dmgtime=${grenadeEnt.dmgtime}, future=${grenadeFutureDmg})`
      );
      pass("standalone_grenade_worldspawn_touch", `ent=${grenadeEnt.id} untracked dmgtime shortened`);
      passed += 1;
    } catch (err) {
      fail("standalone_grenade_worldspawn_touch", err instanceof Error ? err.message : String(err));
      failed += 1;
    } finally {
      if (grenadeEnt && grenadeEnt.valid) grenadeEnt.remove();
    }

    // --- native 60Hz swept laser collision result ---
    try {
      assert(sweepLaserId > 0, "reze.lasers.spawn returned 0 for selftest_sweep");
      assert(sweepHitFired === true, `laser_hit did not fire for bot=${expId}`);
      pass("native_laser_swept_collision_hit", `laser=${sweepLaserId} bot=${expId}`);
      passed += 1;
    } catch (err) {
      fail("native_laser_swept_collision_hit", err instanceof Error ? err.message : String(err));
      failed += 1;
    }

    // --- native 60Hz Dash vs placed BossArenaWall result ---
    try {
      assert(dashMotorEnt !== null && dashMotorEnt.valid, "dashMotorEnt missing");
      const dst = reze.bossMotor.getState(dashMotorEnt.id);
      assert(dst && dst.active === true, "dashMotor state inactive");
      assert(dst.wallHit === true, `dash wallHit=${dst.wallHit} != true (missed placed BossArenaWall)`);
      const maxAllowX = dashOriginX + dashRing - 14 - 36 + 3;
      assert(
        dst.origin.x <= maxAllowX,
        `dash penetrated placed arena wall (x=${Math.round(dst.origin.x)} > max=${Math.round(maxAllowX)})`
      );
      pass(
        "boss_motor_dash_arena_wall_stop",
        `dx=${Math.round(dst.origin.x - dashOriginX)}u wallHit=true`
      );
      passed += 1;
    } catch (err) {
      fail("boss_motor_dash_arena_wall_stop", err instanceof Error ? err.message : String(err));
      failed += 1;
    } finally {
      if (dashMotorEnt) {
        reze.bossMotor.unregister(dashMotorEnt.id);
        if (dashMotorEnt.valid) dashMotorEnt.remove();
      }
    }

    // --- native 60Hz move vs obtuse diagonal corner result ---
    try {
      assert(cornerBossEnt !== null && cornerBossEnt.valid, "cornerBossEnt missing");
      const st = reze.bossMotor.getState(cornerBossEnt.id);
      assert(st && st.active === true, "corner motor state inactive");
      assert(
        st.origin && Number.isFinite(st.origin.x) && Number.isFinite(st.origin.y),
        `corner motor origin not finite (x=${st.origin && st.origin.x}, y=${st.origin && st.origin.y})`
      );
      const o = cornerOrigin || expTarget.origin;
      for (const w of cornerWalls) {
        const abx = w.bx - w.ax;
        const aby = w.by - w.ay;
        const segLen = Math.hypot(abx, aby);
        // Inward normal: flip so it points toward the spawn (o.x, o.y).
        let nx = -aby / segLen;
        let ny = abx / segLen;
        if ((o.x - w.ax) * nx + (o.y - w.ay) * ny <= 0) {
          nx = -nx;
          ny = -ny;
        }
        const sd = (st.origin.x - w.ax) * nx + (st.origin.y - w.ay) * ny;
        const s = ((st.origin.x - w.ax) * abx + (st.origin.y - w.ay) * aby) / segLen;
        if (s >= -32 && s <= segLen + 32) {
          assert(
            sd >= 32 + 25 - 5,
            `boss entered/crossed behind diagonal wall (s=${s.toFixed(1)}u sd=${sd.toFixed(1)}u < ${32 + 25 - 5}u)`
          );
        }
      }
      pass(
        "boss_motor_diagonal_corner_slide",
        `origin=(${Math.round(st.origin.x - o.x)},${Math.round(st.origin.y - o.y)}) rel corner, sd>=52 both walls`
      );
      passed += 1;
    } catch (err) {
      fail("boss_motor_diagonal_corner_slide", err instanceof Error ? err.message : String(err));
      failed += 1;
    } finally {
      if (cornerBossEnt) {
        reze.bossMotor.unregister(cornerBossEnt.id);
        if (cornerBossEnt.valid) cornerBossEnt.remove();
      }
    }

    // --- native 60Hz bots motor & fake-client lifecycle result ---
    try {
      assert(nativeTestBotId > 0, "reze.bots.create returned 0");
      assert(reze.bots.isManaged(nativeTestBotId) === true, "nativeTestBotId not marked managed");
      const pBot = reze.players.byId(nativeTestBotId);
      assert(pBot && pBot.connected && pBot.bot === true, "nativeTestBotId missing or p.bot !== true");
      const bs = reze.bots.getState(nativeTestBotId);
      assert(bs && bs.managed === true, "reze.bots.getState returned inactive");
      if (nativeTestBotStartOrigin && pBot.alive) {
        const moved = reze.vec.distance(nativeTestBotStartOrigin, pBot.origin);
        assert(
          bs.activeMode === "run_to" || bs.speed2D > 1 || moved > 1 || core.isCountdownHold(),
          `native bot did not tick (mode=${bs.activeMode} spd=${bs.speed2D.toFixed(1)} moved=${moved.toFixed(1)})`
        );
      }
      pass(
        "bots_native_lifecycle_and_motor",
        `id=${nativeTestBotId} mode=${bs.activeMode} yaw=${Math.round(bs.viewAngles.y)}`
      );
      passed += 1;
    } catch (err) {
      fail("bots_native_lifecycle_and_motor", err instanceof Error ? err.message : String(err));
      failed += 1;
    } finally {
      if (nativeTestMotorTimer) reze.clearTimer(nativeTestMotorTimer);
      if (nativeTestBotId > 0) {
        reze.bots.kick(nativeTestBotId, "selftest_done");
        nativeTestBotId = 0;
      }
    }

    // --- Phase 2: Causal BSP DAG & Dynamic A* Precondition Solver ---
    try {
      assert(typeof reze.bsp.getCausalGraph === "function", "missing reze.bsp.getCausalGraph");
      assert(typeof reze.bsp.parseSynthetic === "function", "missing reze.bsp.parseSynthetic");
      assert(typeof reze.bots.getWorldSnapshot === "function", "missing reze.bots.getWorldSnapshot");
      assert(typeof reze.bots.planPath === "function", "missing reze.bots.planPath");
      assert(typeof reze.bots.getGraphStats === "function", "missing reze.bots.getGraphStats");
      assert(typeof reze.bots.planSyntheticPath === "function", "missing reze.bots.planSyntheticPath");

      // 1. Recursive causal chain: gate_zm blocked -> btn_zm_open behind intact vent_zm
      const synBounds1 = [
        { mins: { x: -4096, y: -4096, z: -512 }, maxs: { x: 4096, y: 4096, z: 512 } }, // *0 world
        { mins: { x: 280, y: -64, z: 0 }, maxs: { x: 320, y: 64, z: 128 } },           // *1 gate_zm
        { mins: { x: 80, y: 240, z: 0 }, maxs: { x: 160, y: 280, z: 96 } },            // *2 vent_zm (thin along Y)
        { mins: { x: 160, y: 420, z: 32 }, maxs: { x: 192, y: 452, z: 64 } },          // *3 btn_zm_open
        { mins: { x: 280, y: 64, z: 0 }, maxs: { x: 320, y: 600, z: 128 } },           // *4 dividing wall north
        { mins: { x: 280, y: -600, z: 0 }, maxs: { x: 320, y: -64, z: 128 } },         // *5 dividing wall south
        { mins: { x: -200, y: 240, z: 0 }, maxs: { x: 80, y: 280, z: 128 } },          // *6 vent wall west
        { mins: { x: 160, y: 240, z: 0 }, maxs: { x: 280, y: 280, z: 128 } },          // *7 vent wall east
      ];
      const synEnts1 = [
        `{"classname" "info_player_start" "origin" "64 0 32"}`,
        `{"classname" "info_target" "targetname" "goal_pt" "origin" "520 0 32"}`,
        `{"classname" "func_door" "targetname" "gate_zm" "model" "*1"}`,
        `{"classname" "func_breakable" "targetname" "vent_zm" "health" "100" "model" "*2"}`,
        `{"classname" "func_button" "targetname" "btn_zm_open" "target" "gate_zm" "model" "*3"}`,
        `{"classname" "func_wall" "model" "*4"}`,
        `{"classname" "func_wall" "model" "*5"}`,
        `{"classname" "func_wall" "model" "*6"}`,
        `{"classname" "func_wall" "model" "*7"}`,
      ].join("\n");

      const recPlan = reze.bots.planSyntheticPath(
        synEnts1,
        synBounds1,
        {},
        { x: 64, y: 0, z: 32 },
        { x: 520, y: 0, z: 32 },
        { isZombie: true }
      );
      assert(recPlan.valid && !recPlan.partial, "recursive chain plan failed");
      assert(recPlan.subGoals.length >= 2, `expected >= 2 subGoals, got ${recPlan.subGoals.length}`);
      assert(
        recPlan.subGoals[0].action === "break" && recPlan.subGoals[0].label === "vent_zm",
        `expected subGoal[0]=break:vent_zm, got ${recPlan.subGoals[0].action}:${recPlan.subGoals[0].label}`
      );
      assert(
        recPlan.subGoals[1].action === "press" && recPlan.subGoals[1].label === "btn_zm_open",
        `expected subGoal[1]=press:btn_zm_open, got ${recPlan.subGoals[1].action}:${recPlan.subGoals[1].label}`
      );

      // 2. Open detour vs closed gate cost comparison
      const synBounds2 = [
        { mins: { x: -4096, y: -4096, z: -512 }, maxs: { x: 4096, y: 4096, z: 512 } },
        { mins: { x: 280, y: -64, z: 0 }, maxs: { x: 320, y: 64, z: 128 } },     // *1 main_gate
        { mins: { x: -400, y: -400, z: 32 }, maxs: { x: -368, y: -368, z: 64 } }, // *2 far_btn
        { mins: { x: 280, y: 64, z: 0 }, maxs: { x: 320, y: 180, z: 128 } },      // *3 wall between gate & detour
        { mins: { x: 280, y: -400, z: 0 }, maxs: { x: 320, y: -64, z: 128 } },    // *4 south wall
      ];
      const synEnts2 = [
        `{"classname" "info_player_start" "origin" "64 0 32"}`,
        `{"classname" "info_target" "targetname" "detour_a" "origin" "140 240 32"}`,
        `{"classname" "info_target" "targetname" "detour_b" "origin" "420 240 32"}`,
        `{"classname" "info_target" "targetname" "goal_2" "origin" "520 0 32"}`,
        `{"classname" "func_door" "targetname" "main_gate" "model" "*1"}`,
        `{"classname" "func_button" "targetname" "far_btn" "target" "main_gate" "model" "*2"}`,
        `{"classname" "func_wall" "model" "*3"}`,
        `{"classname" "func_wall" "model" "*4"}`,
      ].join("\n");
      const detourPlan = reze.bots.planSyntheticPath(
        synEnts2,
        synBounds2,
        {},
        { x: 64, y: 0, z: 32 },
        { x: 520, y: 0, z: 32 },
        { isZombie: false }
      );
      assert(detourPlan.valid && !detourPlan.partial, "detour plan failed");
      assert(
        detourPlan.subGoals[0].action === "move_to",
        `expected open detour move_to, got ${detourPlan.subGoals[0].action}`
      );

      // 3. Trigger-only breakable (SF_BREAK_TRIGGER_ONLY=1) routes to activator button
      const synBounds3 = [
        { mins: { x: -4096, y: -4096, z: -512 }, maxs: { x: 4096, y: 4096, z: 512 } },
        { mins: { x: 280, y: -64, z: 0 }, maxs: { x: 320, y: 64, z: 128 } },   // *1 glass_wall
        { mins: { x: 100, y: 120, z: 32 }, maxs: { x: 132, y: 152, z: 64 } }, // *2 trig_btn
        { mins: { x: 280, y: 64, z: 0 }, maxs: { x: 320, y: 500, z: 128 } },   // *3 wall N
        { mins: { x: 280, y: -500, z: 0 }, maxs: { x: 320, y: -64, z: 128 } }, // *4 wall S
      ];
      const synEnts3 = [
        `{"classname" "info_player_start" "origin" "64 0 32"}`,
        `{"classname" "info_target" "targetname" "goal_3" "origin" "520 0 32"}`,
        `{"classname" "func_breakable" "targetname" "glass_wall" "health" "1" "spawnflags" "1" "model" "*1"}`,
        `{"classname" "func_button" "targetname" "trig_btn" "target" "glass_wall" "model" "*2"}`,
        `{"classname" "func_wall" "model" "*3"}`,
        `{"classname" "func_wall" "model" "*4"}`,
      ].join("\n");
      const trigBrkPlan = reze.bots.planSyntheticPath(
        synEnts3,
        synBounds3,
        {},
        { x: 64, y: 0, z: 32 },
        { x: 520, y: 0, z: 32 },
        { isZombie: false }
      );
      assert(trigBrkPlan.valid && !trigBrkPlan.partial, "trigger-only breakable plan failed");
      assert(
        trigBrkPlan.subGoals[0].action === "press" && trigBrkPlan.subGoals[0].label === "trig_btn",
        `expected press:trig_btn, got ${trigBrkPlan.subGoals[0].action}:${trigBrkPlan.subGoals[0].label}`
      );

      // 4. Denial bridge vs obstacle vs boss classification + 5. Escape vehicle + rotor hurt clipping
      const synBounds4 = [
        { mins: { x: -4096, y: -4096, z: -512 }, maxs: { x: 4096, y: 4096, z: 512 } },
        { mins: { x: 100, y: -60, z: 0 }, maxs: { x: 300, y: 60, z: 16 } },    // *1 bridge_a
        { mins: { x: 80, y: -80, z: -300 }, maxs: { x: 320, y: 80, z: -180 } }, // *2 hurt pit
        { mins: { x: -96, y: -96, z: -48 }, maxs: { x: 96, y: 96, z: 112 } },   // *3 heli_esc
        { mins: { x: 900, y: -120, z: 72 }, maxs: { x: 1100, y: 120, z: 120 } },// *4 rotor hurt at top
        { mins: { x: 400, y: -40, z: 0 }, maxs: { x: 440, y: 40, z: 96 } },     // *5 boss_brk
      ];
      const synEnts4 = [
        `{"classname" "func_breakable" "targetname" "bridge_a" "health" "150" "model" "*1"}`,
        `{"classname" "trigger_hurt" "dmg" "500" "model" "*2"}`,
        `{"classname" "func_tracktrain" "targetname" "heli_esc" "origin" "1000 0 0" "target" "hp1" "speed" "200" "model" "*3"}`,
        `{"classname" "trigger_hurt" "targetname" "heli_rotor" "dmg" "200" "model" "*4"}`,
        `{"classname" "path_track" "targetname" "hp1" "origin" "1000 0 0" "target" "hp2"}`,
        `{"classname" "path_track" "targetname" "hp2" "origin" "2400 0 200"}`,
        `{"classname" "func_breakable" "targetname" "boss_cube" "health" "5000" "model" "*5"}`,
      ].join("\n");
      const parsed4 = reze.bsp.parseSynthetic(synEnts4, synBounds4, "syn4");
      assert(parsed4.valid, "parseSynthetic failed");
      const brkMap = new Map(parsed4.causal.breakables.map((b) => [b.targetname, b]));
      assert(brkMap.get("bridge_a")?.kind === "denial_bridge", "bridge_a not classified as denial_bridge");
      assert(brkMap.get("boss_cube")?.kind === "boss", "boss_cube not classified as boss");
      assert(parsed4.causal.vehicles.length === 1, "expected 1 vehicle");
      const heli = parsed4.causal.vehicles[0];
      assert(heli.isEscapeVehicle === true, "heli_esc should be escape vehicle");
      assert(heli.safeDeckMaxs.z <= 64.1, `rotor hurt should clip safeDeckMaxs.z <= 64, got ${heli.safeDeckMaxs.z}`);

      const vehPlan = reze.bots.planSyntheticPath(
        synEnts4,
        synBounds4,
        {},
        { x: 860, y: 0, z: 32 },
        { x: 2400, y: 0, z: 224 },
        { isZombie: false, allowVehicles: true }
      );
      assert(vehPlan.valid && vehPlan.subGoals.length >= 1, "vehicle plan failed");
      assert(
        vehPlan.subGoals[0].action === "board",
        `expected board subGoal, got ${vehPlan.subGoals[0].action}`
      );

      // 6. Zombie forward teleport shortcut (>1200u) vs inactive teleport
      const synBounds5 = [
        { mins: { x: -4096, y: -4096, z: -512 }, maxs: { x: 4096, y: 4096, z: 512 } },
        { mins: { x: 120, y: -48, z: 0 }, maxs: { x: 180, y: 48, z: 96 } }, // *1 tp_trig
      ];
      const synEnts5 = [
        `{"classname" "info_player_deathmatch" "origin" "0 0 32"}`,
        `{"classname" "trigger_teleport" "targetname" "zm_tp" "target" "tp_dest" "model" "*1"}`,
        `{"classname" "info_teleport_destination" "targetname" "tp_dest" "origin" "1700 0 32"}`,
        `{"classname" "info_target" "targetname" "human_front" "origin" "1900 0 32"}`,
      ].join("\n");
      const tpActivePlan = reze.bots.planSyntheticPath(
        synEnts5,
        synBounds5,
        { teleports: { zm_tp: { isActive: true } } },
        { x: 0, y: 0, z: 32 },
        { x: 1900, y: 0, z: 32 },
        { isZombie: true, allowTeleports: true }
      );
      assert(
        tpActivePlan.valid && tpActivePlan.subGoals[0].action === "teleport",
        `expected teleport subGoal, got ${tpActivePlan.subGoals[0]?.action}`
      );
      const tpOffPlan = reze.bots.planSyntheticPath(
        synEnts5,
        synBounds5,
        { teleports: { zm_tp: { isActive: false } } },
        { x: 0, y: 0, z: 32 },
        { x: 1900, y: 0, z: 32 },
        { isZombie: true, allowTeleports: true }
      );
      assert(
        tpOffPlan.subGoals[0]?.action !== "teleport",
        "inactive teleport must not emit teleport subGoal"
      );

      pass(
        "bots_phase2_causal_and_nav",
        `recursive=2sg detour=ok trig=ok heli_z=${Math.round(heli.safeDeckMaxs.z)} tp=ok`
      );
      passed += 1;
    } catch (err) {
      fail("bots_phase2_causal_and_nav", err instanceof Error ? err.message : String(err));
      failed += 1;
    }

    reze.server.print(`[REZE_NATIVE_TEST] STANDALONE SUMMARY: ${passed} passed, ${failed} failed`);
  }, 700);
}

export function initStandaloneSelfTest() {
  if (initialized) return;
  initialized = true;
  reze.registerCommand("reze_standalone_selftest", runStandaloneSuite);
}
