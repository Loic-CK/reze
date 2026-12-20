import * as reze from "reze";
import * as core from "../../core/engine.js";
import * as bosses from "../../addons/bosses.js";
import * as bossObjectives from "../../addons/boss_objectives.js";
import * as director from "../../modules/director.js";
import * as zoneEditor from "../../modules/zone_editor.js";

export function runBossObjectivesTests(runner) {
  const {
    record,
    runSync,
    assert,
    findAliveHumanBot,
  } = runner;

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

        // Test-mode boss must NOT emit boss_defeated on death
        defeatEvent = null;
        const testBoss = bosses.spawnBoss({
          ...reloaded,
          baseHp: 1000,
          hpPerHuman: 0,
          autoWinOnKill: false,
          testMode: true,
        });
        assert(testBoss && testBoss.entId > 0 && testBoss.testMode === true, "spawnBoss(testMode) returned invalid boss");
        assert(bosses.isEscapeLockedByBoss() === false, "isEscapeLockedByBoss() true for a testMode boss");
        bosses.damageBoss(testBoss.entId, hb.id, 1000);
        assert(defeatEvent === null, "boss_defeated event must not fire for a testMode boss");

        bosses.despawnAllBosses();
        return (
          `zone=${reloaded.id} patrol=${reloaded.patrolMode} wps=${reloaded.waypoints.length} ` +
          `gate=h${reloaded.gate.height} lock=ON->released-on-kill boss_defeated=ok testMode_suppressed=ok`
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
}
