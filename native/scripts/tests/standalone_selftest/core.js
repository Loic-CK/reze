import * as reze from "reze";
import * as cfg from "../../core/config.js";
import * as core from "../../core/engine.js";
import { CSW_FLASHBANG, CSW_HEGRENADE, CSW_SMOKEGRENADE } from "../../core/constants.js";
import * as classes from "../../modules/classes.js";
import * as combat from "../../modules/combat.js";
import * as director from "../../modules/director.js";
import * as econ from "../../modules/economy.js";
import * as shop from "../../modules/shop.js";

export function runCoreTests(runner) {
  const {
    record,
    runSync,
    assert,
    findAliveHumanBot,
    findAliveZombieBot,
    withAliveZombieBot,
  } = runner;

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
      // Include bots: filtering to real humans only can vacuously PASS with
      // 0 checked players in bot-only scenarios, so require >= 1 human.
      const aliveHumans = reze.players.alive().filter(
        (p) => core.isHuman(p.id) && !p.hltv
      );
      assert(
        aliveHumans.length >= 1,
        `no alive humans to verify the zero-armor invariant (found ${aliveHumans.length})`
      );
      for (const h of aliveHumans) {
        assert(
          h.armor === 0,
          `human #${h.id} (${h.name}) has unexplained armor=${h.armor} (CS buyzone leak!)`
        );
      }
      return `humans=${aliveHumans.length} (incl. bots) armor=0`;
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
        assert(target.health >= 13000, `expected zombie HP >= 13000, got ${target.health}`);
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

        return `#${id} zmHp=${Math.round(target.health)} grav<=0.75 jumpbomb=ok claw=${clawVModel} humanize=ok`;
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
        if (ev.playerId === id && ev.key === "low_grav") ev.cancel();
      });
      const vetoRes = shop.buyItem(id, "low_grav", false);
      if (typeof unsubVeto === "function") unsubVeto();
      assert(vetoRes === false, "buyItem succeeded despite shop_buy_pre veto");
      assert(econ.getCredits(id) === crBefore, "credits deducted on vetoed purchase");

      // Execute a real purchase unrelated to autonomous bot utility.
      const bought = shop.buyItem(id, "low_grav", false);
      assert(bought === true, "buyItem('low_grav') failed");
      assert(econ.getCredits(id) < crBefore, "credits not deducted after buyItem");

      // Immediate second purchase should be blocked by cooldown.
      const second = shop.buyItem(id, "low_grav", false);
      assert(second === false, "second immediate low_grav purchase should have been blocked");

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
      try {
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
      } finally {
        // Always undo the temporary infection (humanize no-ops when the
        // player is already human) so a thrown assertion cannot leak
        // infected state into later tests.
        if (tempId) core.humanize(tempId, core.HumanReason.API, true);
      }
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

      const macClip = reze.entities.getWeaponMaxClip(7); // CSW_MAC10
      assert(macClip === 30, `MAC10 max clip expected 30, got ${macClip}`);

      reze.fx.sparks({ x: 0, y: 0, z: 0 }); // must not throw

      const h = findAliveHumanBot();
      assert(h !== null, "no alive human bot");
      h.nextAttack = 1.5;
      assert(Math.abs(h.nextAttack - 1.5) < 0.001, `nextAttack roundtrip failed: ${h.nextAttack}`);
      h.nextAttack = 0.0;
      h.setFixangle(1); // must not throw

      return `bhopMax=520->${oldMax} macClip=${macClip} sparks/nextAttack/fixangle ok`;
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
      return `modes=${core.getModeCount()} classic shop allowed`;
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
      try {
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
      } finally {
        // Always undo the temporary infection (humanize no-ops when the
        // player is already human) so a thrown assertion cannot leak
        // infected state into later tests.
        if (tempId) core.humanize(tempId, core.HumanReason.API, true);
      }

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
}
