import * as reze from "reze";
import { resolveBspSourceInfo } from "./bsp.js";
import { getAimOrFeetPos } from "./sessions.js";
import {
  MAX_BEAMS_PER_TICK,
  MAX_LIVE_SEGMENTS,
  fmtPos,
  getAdapter,
  sameZoneId,
  selectedZoneOf,
  zoneEditorState,
} from "./state.js";

// ============================================================================
// Live 10 Hz Private 3D Wireframe + HUD (prioritized time-sliced beam budget)
// ============================================================================

/**
 * Pure wireframe beam-budget scheduler. Copies `segments`, sorts them by
 * `(priority asc, distSq asc)`, caps the live set at `maxLive`, then slices it
 * into round-robin batches of at most `maxPerTick` beams for `slotIndex`.
 * Returns `{ batch, nextSlot, slotCount, lifeTenths, shown, total }` where
 * `lifeTenths` keeps each emitted beam alive long enough to cover a full slot
 * cycle (clamped to [3, 12] tenths of a second).
 */
export function scheduleWireframeSlice(
  segments,
  slotIndex = 0,
  maxLive = MAX_LIVE_SEGMENTS,
  maxPerTick = MAX_BEAMS_PER_TICK
) {
  const sorted = (Array.isArray(segments) ? segments.slice() : []).sort(
    (a, b) => a.priority - b.priority || a.distSq - b.distSq
  );
  const total = sorted.length;
  const active = total > maxLive ? sorted.slice(0, maxLive) : sorted;
  const shown = active.length;
  if (shown === 0) {
    return { batch: [], nextSlot: 0, slotCount: 1, lifeTenths: 3, shown: 0, total: 0 };
  }
  const slotCount = Math.max(2, Math.ceil(shown / maxPerTick));
  const slot = ((slotIndex % slotCount) + slotCount) % slotCount;
  const start = slot * maxPerTick;
  const batch = start < shown ? active.slice(start, Math.min(shown, start + maxPerTick)) : [];
  const lifeTenths = Math.min(12, Math.max(3, slotCount + 1));
  const nextSlot = (slot + 1) % slotCount;
  return { batch, nextSlot, slotCount, lifeTenths, shown, total };
}

function drawBeam(playerId, a, b, width, color, brightness, lifeTenths = 5) {
  if (typeof reze.fx.beamPointsTo === "function") {
    reze.fx.beamPointsTo(playerId, a, b, zoneEditorState.sprWireframe, lifeTenths, width, color, brightness, 0, 1);
  } else if (typeof reze.fx.beamPoints === "function") {
    reze.fx.beamPoints(a, b, zoneEditorState.sprWireframe, lifeTenths, width, color, brightness, 0, 1);
  }
}

/**
 * Draws all 12 edges of an AABB. When `drawFn` is a function, the edges are
 * routed through it (e.g. into the wireframe scheduler) instead of being
 * emitted directly as private beams to one player.
 */
function drawBoxWire(playerId, mn, mx, width, color, brightness, drawFn = null) {
  const c = [
    { x: mn.x, y: mn.y, z: mn.z },
    { x: mx.x, y: mn.y, z: mn.z },
    { x: mn.x, y: mx.y, z: mn.z },
    { x: mx.x, y: mx.y, z: mn.z },
    { x: mn.x, y: mn.y, z: mx.z },
    { x: mx.x, y: mn.y, z: mx.z },
    { x: mn.x, y: mx.y, z: mx.z },
    { x: mx.x, y: mx.y, z: mx.z },
  ];
  const edges = [
    [0, 1],
    [2, 3],
    [4, 5],
    [6, 7], // x-parallel
    [0, 2],
    [1, 3],
    [4, 6],
    [5, 7], // y-parallel
    [0, 4],
    [1, 5],
    [2, 6],
    [3, 7], // z-parallel
  ];
  for (const [a, b] of edges) {
    if (typeof drawFn === "function") {
      drawFn(c[a], c[b], color, width, brightness);
    } else {
      drawBeam(playerId, c[a], c[b], width, color, brightness);
    }
  }
}

export function onRenderTick() {
  zoneEditorState.tickCounter++;
  if (zoneEditorState.sessions.size === 0) return;

  for (const [playerId, session] of zoneEditorState.sessions) {
    if (!session.menuOpen || session.testing) continue;
    const p = reze.players.byId(playerId);
    if (!p || !p.connected || p.bot || p.hltv) continue;
    const adapter = getAdapter(session.typeKey);
    if (!adapter) continue;

    // Collect this tick's wireframe segments into a prioritized, distance-
    // sorted queue, then emit only one budgeted time slice per 10 Hz tick so
    // dense zone setups cannot exceed the engine beam budget.
    session.wireSlot = session.wireSlot || 0;
    const segs = [];
    const pushSeg = (priority, a, b, color, width, brightness) => {
      if (!a || !b) return;
      const mx = (a.x + b.x) * 0.5;
      const my = (a.y + b.y) * 0.5;
      const mz = (a.z + b.z) * 0.5;
      const dx = mx - p.origin.x;
      const dy = my - p.origin.y;
      const dz = mz - p.origin.z;
      segs.push({ priority, distSq: dx * dx + dy * dy + dz * dz, a, b, color, width, brightness });
    };
    const makeDrawer = (prio) => (a, b, color, width = 3, brightness = 220) =>
      pushSeg(prio, a, b, color, width, brightness);
    const drawP0 = makeDrawer(0);
    const drawP1 = makeDrawer(1);
    const drawP2 = makeDrawer(2);
    const drawP3 = makeDrawer(3);

    // Priority 0: draft overlays (emitter pillar + aim line, adapter draft)
    if (session.draftEmitter) {
      const d = session.draftEmitter;
      const cyan = { r: 90, g: 240, b: 255 };
      drawP0({ x: d.x, y: d.y, z: d.z }, { x: d.x, y: d.y, z: d.z + 72 }, cyan, 10, 220);
      drawP0({ x: d.x, y: d.y, z: d.z + 36 }, getAimOrFeetPos(playerId), cyan, 6, 200);
    }
    if (typeof adapter.renderDraftOverlay === "function" && zoneEditorState.sprWireframe > 0) {
      try {
        adapter.renderDraftOverlay(playerId, session, zoneEditorState.sprWireframe, getAimOrFeetPos(playerId), drawP0);
      } catch (err) {
        reze.server.error(`[ReZE ZoneEditor] renderDraftOverlay error: ${err}`);
      }
    }

    // Priority 1: selected zone wireframe
    const sel = selectedZoneOf(session);
    if (sel && typeof adapter.renderWireframe === "function") {
      try {
        adapter.renderWireframe(playerId, sel, zoneEditorState.sprWireframe, true, drawP1);
      } catch (err) {
        reze.server.error(`[ReZE ZoneEditor] renderWireframe error: ${err}`);
      }
    }

    // Priority 2: gold wireframe highlight around the bound BSP source (named or @ent: encoded)
    if (sel && sel.trigger === "bsp_trigger" && sel.bspTargetname && zoneEditorState.sprWireframe > 0) {
      try {
        const info = resolveBspSourceInfo(sel.bspTargetname);
        if (info) {
          const pos = info.position || { x: 0, y: 0, z: 0 };
          // Origin-brush BSP entities keep local mins/maxs: add the entity
          // origin so the wireframe box lands in world space.
          const org = info.origin || { x: 0, y: 0, z: 0 };
          const mn =
            info.hasBrushBounds && info.mins
              ? {
                  x: info.mins.x + org.x,
                  y: info.mins.y + org.y,
                  z: info.mins.z + org.z,
                }
              : { x: pos.x - 24, y: pos.y - 24, z: pos.z - 24 };
          const mx =
            info.hasBrushBounds && info.maxs
              ? {
                  x: info.maxs.x + org.x,
                  y: info.maxs.y + org.y,
                  z: info.maxs.z + org.z,
                }
              : { x: pos.x + 24, y: pos.y + 24, z: pos.z + 24 };
          const gold = { r: 255, g: 215, b: 40 };
          drawBoxWire(playerId, mn, mx, 4, gold, 240, drawP2);
          const anchor = sel.emitterOrigin || sel.origin;
          if (anchor) drawP2(pos, anchor, gold, 3, 200);
        }
      } catch (err) {
        reze.server.error(`[ReZE ZoneEditor] bspSource wireframe error: ${err}`);
      }
    }

    // Priority 3: unselected zone wireframes
    if (typeof adapter.renderWireframe === "function") {
      for (const z of session.zones) {
        if (sameZoneId(z.id, session.selectedZoneId)) continue;
        try {
          adapter.renderWireframe(playerId, z, zoneEditorState.sprWireframe, false, drawP3);
        } catch (err) {
          reze.server.error(`[ReZE ZoneEditor] renderWireframe error: ${err}`);
        }
      }
    }

    // Emit this tick's prioritized slice within the beam budget
    const plan = scheduleWireframeSlice(segs, session.wireSlot);
    session.wireSlot = plan.nextSlot;
    session.lastWireStats = { shown: plan.shown, total: plan.total };
    if (zoneEditorState.sprWireframe > 0) {
      for (const seg of plan.batch) {
        drawBeam(playerId, seg.a, seg.b, seg.width, seg.color, seg.brightness, plan.lifeTenths);
      }
    }

    // Compact HUD readout every ~0.4s (every 4th 10 Hz tick)
    if (zoneEditorState.tickCounter % 4 === 0) {
      const lines = [];
      lines.push(
        `[${adapter.label || session.typeKey} Editor] map=${reze.server.mapName || "?"} zones=${session.zones.length}`
      );
      if (sel && typeof adapter.getSummaryLines === "function") {
        const summary = adapter.getSummaryLines(sel);
        for (const line of Array.isArray(summary) ? summary : [String(summary)]) {
          lines.push(line);
        }
      } else {
        lines.push("No zone selected — Set Point A, then Point B to build.");
      }
      lines.push(
        `Point A: ${session.draftEmitter ? fmtPos(session.draftEmitter) : "(not set)"} | yaw snap ${session.snapYawDeg}°`
      );
      lines.push(`Menu: /${session.typeKey}edit (set points, fine-tune, trigger, test, export)`);
      if (session.lastWireStats && session.lastWireStats.total > session.lastWireStats.shown) {
        lines.push(
          `Wireframe: ${session.lastWireStats.shown}/${session.lastWireStats.total} segs (priority + nearest)`
        );
      }
      p.hud(
        { x: 0.02, y: 0.22, r: 120, g: 240, b: 255, holdTime: 0.6, fadeIn: 0, fadeOut: 0.1, channel: 3 },
        lines.join("\n")
      );
    }
  }
}
