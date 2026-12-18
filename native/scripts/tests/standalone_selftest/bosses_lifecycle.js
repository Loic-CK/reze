import * as reze from "reze";
import * as bosses from "../../addons/bosses.js";
import * as zoneEditor from "../../modules/zone_editor.js";

export function runBossLifecycleTests(runner) {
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
}
