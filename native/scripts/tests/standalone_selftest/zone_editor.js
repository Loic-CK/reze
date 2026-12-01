import * as reze from "reze";
import * as lasers from "../../addons/lasers.js";
import * as zoneEditor from "../../modules/zone_editor.js";

export function runZoneEditorTests(runner) {
  const {
    record,
    runSync,
    assert,
    findAliveHumanBot,
  } = runner;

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

}
