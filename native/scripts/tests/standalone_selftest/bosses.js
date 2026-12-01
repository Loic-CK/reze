import * as reze from "reze";
import * as core from "../../core/engine.js";
import * as bossAi from "../../addons/boss_ai.js";
import * as bosses from "../../addons/bosses.js";
import * as bossObjectives from "../../addons/boss_objectives.js";
import * as director from "../../modules/director.js";
import * as zoneEditor from "../../modules/zone_editor.js";

export function runBossTests(runner) {
  const {
    record,
    runSync,
    assert,
    findAliveHumanBot,
  } = runner;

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

}
