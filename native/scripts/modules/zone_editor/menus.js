import * as reze from "reze";
import {
  bindAimedBspSource,
  deleteZone,
  exitEditor,
  nudgeSelectedZone,
  runCustomAction,
  selectZone,
  setDraftEmitter,
  setDraftEndAndBuild,
} from "./sessions.js";
import { bspEntityPos, encodeBspSource, formatBspSource } from "./bsp.js";
import {
  EXPORT_CHUNK_CHARS,
  MENU_PAGE_SIZE,
  MOVETYPE_NOCLIP,
  MOVETYPE_WALK,
  TRIGGER_BSP_CLASSES,
  YAW_SNAP_STEPS,
  clamp,
  fmtPos,
  getAdapter,
  sameZoneId,
  selectedZoneOf,
  zoneEditorState,
} from "./state.js";
import { exportZonesJson } from "./storage.js";

// ============================================================================
// Paginated Menu Helper
// ============================================================================

function openPagedMenu(playerId, title, entries, onPick, page = 0) {
  const p = reze.players.byId(playerId);
  if (!p || !p.connected || p.bot || p.hltv) return false;

  const totalPages = Math.max(1, Math.ceil(entries.length / MENU_PAGE_SIZE));
  let cur = Math.floor(Number(page) || 0);
  cur = clamp(cur, 0, totalPages - 1);

  const items = [];
  const slice = entries.slice(cur * MENU_PAGE_SIZE, (cur + 1) * MENU_PAGE_SIZE);
  for (const e of slice) {
    items.push({ id: e.id, label: e.label, enabled: e.enabled !== false });
  }
  if (totalPages > 1) {
    if (cur > 0) items.push({ id: "__prev", label: `\\y<< Prev (${cur}/${totalPages})`, enabled: true });
    if (cur < totalPages - 1) {
      items.push({ id: "__next", label: `\\yNext (${cur + 2}/${totalPages}) >>`, enabled: true });
    }
  }

  const session = zoneEditorState.sessions.get(playerId);
  if (session) session.menuOpen = true;

  return p.showMenu(
    {
      title: totalPages > 1 ? `${title} (${cur + 1}/${totalPages})` : title,
      items,
      timeoutSec: 0,
      exitOption: true,
    },
    (_idx, itemId) => {
      if (!itemId) {
        exitEditor(playerId);
        return;
      }
      if (itemId === "__prev") {
        openPagedMenu(playerId, title, entries, onPick, cur - 1);
        return;
      }
      if (itemId === "__next") {
        openPagedMenu(playerId, title, entries, onPick, cur + 1);
        return;
      }
      onPick(itemId, cur);
    }
  );
}

// ============================================================================
// Editor Menus
// ============================================================================

function menuGuard(playerId) {
  const p = reze.players.byId(playerId);
  const session = zoneEditorState.sessions.get(playerId);
  if (!p || !p.connected || p.bot || p.hltv || !session) return { p: null, session: null };
  return { p, session };
}

function teleportAboveZone(playerId, zone) {
  const p = reze.players.byId(playerId);
  const ent = p ? reze.entities.byId(playerId) : null;
  if (!p || !p.alive || !ent || !ent.valid || !zone || !zone.origin) return false;
  const floorZ = typeof zone.floorZ === "number" ? zone.floorZ : zone.origin.z;
  ent.origin = { x: zone.origin.x, y: zone.origin.y, z: floorZ + 40 };
  return true;
}

// --- Main studio menu -------------------------------------------------------

export function openEditorMenu(playerId) {
  const { p, session } = menuGuard(playerId);
  if (!p || !session) return false;
  const adapter = getAdapter(session.typeKey);
  const sel = selectedZoneOf(session);
  session.menuOpen = true;

  const items = [
    { id: "set_a", label: (adapter && adapter.pointALabel) || "Set Point A (Emitter) at Crosshair", enabled: true },
    { id: "set_b", label: (adapter && adapter.pointBLabel) || "Set Point B & Build Zone", enabled: true },
    {
      id: "finetune",
      label: sel ? `Fine-Tune Zone #${sel.id}` : "Fine-Tune Zone (none selected)",
      enabled: !!sel,
    },
    {
      id: "trigger",
      label: sel ? "Trigger & Intensity" : "Trigger & Intensity (none selected)",
      enabled: !!sel,
    },
    ...(adapter && typeof adapter.getCustomMenuItems === "function"
      ? [
          {
            id: "custom",
            label: sel
              ? adapter.customMenuLabel || "Objectives & Path"
              : `${adapter.customMenuLabel || "Objectives & Path"} (none selected)`,
            enabled: !!sel,
          },
        ]
      : []),
    { id: "test", label: "Test Selected Zone", enabled: !!sel && !session.testing },
    { id: "list", label: `Zones List (${session.zones.length})`, enabled: true },
    { id: "noclip", label: `Toggle Noclip (now ${session.noclip ? "ON" : "OFF"})`, enabled: true },
    { id: "export", label: "Export JSON to Console", enabled: true },
  ];

  p.showMenu(
    { title: `${adapter && adapter.label ? adapter.label : "Zone"} Editor`, items, timeoutSec: 0, exitOption: true },
    (_idx, itemId) => {
      if (!itemId) {
        exitEditor(playerId);
        return;
      }
      switch (itemId) {
        case "set_a": {
          const pos = setDraftEmitter(playerId);
          p.chat(`^4[ReZE]^1 Point A set at ${fmtPos(pos)} — now Set Point B.`);
          openEditorMenu(playerId);
          break;
        }
        case "set_b": {
          const zone = setDraftEndAndBuild(playerId);
          if (zone) p.chat(`^4[ReZE]^1 Zone #${zone.id} built and saved.`);
          else p.chat("^4[ReZE]^1 Could not build a zone (no adapter or invalid points).");
          openEditorMenu(playerId);
          break;
        }
        case "finetune":
          openFineTuneMenu(playerId);
          break;
        case "trigger":
          openTriggerMenu(playerId);
          break;
        case "custom":
          openCustomMenu(playerId, 0);
          break;
        case "test":
          testSelectedZone(playerId);
          break;
        case "list":
          openZoneListMenu(playerId, 0);
          break;
        case "noclip": {
          session.noclip = !session.noclip;
          const ent = reze.entities.byId(playerId);
          if (p.alive && ent && ent.valid) {
            ent.moveType = session.noclip ? MOVETYPE_NOCLIP : MOVETYPE_WALK;
          }
          p.chat(`^4[ReZE]^1 Noclip ${session.noclip ? "^3ON" : "OFF"}^1.`);
          openEditorMenu(playerId);
          break;
        }
        case "export":
          printExportToPlayer(p, session.typeKey);
          openEditorMenu(playerId);
          break;
      }
    }
  );
  return true;
}

// --- Generic adapter custom submenu ------------------------------------------

/** Paginated adapter custom submenu for the selected zone (Back -> main menu). */
function openCustomMenu(playerId, page = 0) {
  const { p, session } = menuGuard(playerId);
  if (!p || !session) return false;
  const sel = selectedZoneOf(session);
  const adapter = getAdapter(session.typeKey);
  if (!sel || !adapter || typeof adapter.getCustomMenuItems !== "function") {
    openEditorMenu(playerId);
    return false;
  }
  session.menuOpen = true;

  const customItems = adapter.getCustomMenuItems(sel, session) || [];
  const entries = [];
  for (const e of customItems) {
    entries.push({ id: e.id, label: e.label, enabled: e.enabled !== false });
  }
  entries.push({ id: "back", label: "\\wBack", enabled: true });

  return openPagedMenu(
    playerId,
    `${adapter.customMenuLabel || "Custom"} #${sel.id}`,
    entries,
    (itemId, curPage) => {
      if (itemId === "back") {
        openEditorMenu(playerId);
        return;
      }
      const out = runCustomAction(playerId, itemId);
      if (out && out.message) p.chat(out.message);
      openCustomMenu(playerId, curPage);
    },
    page
  );
}

// --- Fine-tune menu ---------------------------------------------------------

const FINETUNE_ACTIONS = {
  "width+": ["halfWidth", 16],
  "width-": ["halfWidth", -16],
  "sweep+": ["sweepDistance", 32],
  "sweep-": ["sweepDistance", -32],
  "floor+": ["floorZ", 4],
  "floor-": ["floorZ", -4],
  flip: ["flip", 1],
  reprobe: ["reprobe", 1],
};

function openFineTuneMenu(playerId) {
  const { p, session } = menuGuard(playerId);
  if (!p || !session) return false;
  const adapter = getAdapter(session.typeKey);
  const sel = selectedZoneOf(session);
  if (!sel) {
    p.chat("^4[ReZE]^1 No zone selected.");
    openEditorMenu(playerId);
    return false;
  }
  session.menuOpen = true;

  // Adapter-provided fine-tune items (e.g. boss zones); falls back to the
  // laser-specific FINETUNE_ACTIONS menu below when not provided.
  if (adapter && typeof adapter.getFineTuneItems === "function") {
    const customItems = adapter.getFineTuneItems(sel, session) || [];
    const entries = [];
    for (const e of customItems) {
      entries.push({ id: e.id, label: e.label, enabled: e.enabled !== false });
    }
    entries.push({ id: "back", label: "\\wBack", enabled: true });

    return openPagedMenu(playerId, `Fine-Tune Zone #${sel.id}`, entries, (itemId) => {
      if (itemId === "back") {
        openEditorMenu(playerId);
        return;
      }
      if (itemId === "yaw") {
        const i = YAW_SNAP_STEPS.indexOf(session.snapYawDeg);
        session.snapYawDeg = YAW_SNAP_STEPS[(i + 1) % YAW_SNAP_STEPS.length];
        nudgeSelectedZone(playerId, "snapYaw", session.snapYawDeg);
        p.chat(`^4[ReZE]^1 Yaw snap -> ${session.snapYawDeg}°.`);
        openFineTuneMenu(playerId);
        return;
      }
      const picked = customItems.find((e) => e.id === itemId);
      if (picked) {
        const z = nudgeSelectedZone(playerId, picked.field, picked.delta);
        if (z) {
          p.chat(
            `^4[ReZE]^1 ${picked.field} ${picked.delta >= 0 ? "+" : ""}${picked.delta} -> zone #${z.id} saved.`
          );
        }
        openFineTuneMenu(playerId);
      }
    });
  }

  const items = [
    { id: "width+", label: "Width +16", enabled: true },
    { id: "width-", label: "Width -16", enabled: true },
    { id: "sweep+", label: "Sweep +32", enabled: true },
    { id: "sweep-", label: "Sweep -32", enabled: true },
    { id: "floor+", label: "FloorZ +4", enabled: true },
    { id: "floor-", label: "FloorZ -4", enabled: true },
    { id: "flip", label: "Flip Direction 180°", enabled: true },
    { id: "yaw", label: `Cycle Yaw Snap (now ${session.snapYawDeg}°)`, enabled: true },
    { id: "reprobe", label: "Re-Probe Corridor Walls", enabled: true },
    { id: "back", label: "\\wBack", enabled: true },
  ];

  p.showMenu(
    { title: `Fine-Tune Zone #${sel.id}`, items, timeoutSec: 0, exitOption: true },
    (_idx, itemId) => {
      if (!itemId) {
        exitEditor(playerId);
        return;
      }
      if (itemId === "back") {
        openEditorMenu(playerId);
        return;
      }
      if (itemId === "yaw") {
        const i = YAW_SNAP_STEPS.indexOf(session.snapYawDeg);
        session.snapYawDeg = YAW_SNAP_STEPS[(i + 1) % YAW_SNAP_STEPS.length];
        nudgeSelectedZone(playerId, "snapYaw", session.snapYawDeg);
        p.chat(`^4[ReZE]^1 Yaw snap -> ${session.snapYawDeg}°.`);
        openFineTuneMenu(playerId);
        return;
      }
      const action = FINETUNE_ACTIONS[itemId];
      if (action) {
        const z = nudgeSelectedZone(playerId, action[0], action[1]);
        if (z) {
          p.chat(`^4[ReZE]^1 ${action[0]} ${action[1] >= 0 ? "+" : ""}${action[1]} -> zone #${z.id} saved.`);
        }
        openFineTuneMenu(playerId);
      }
    }
  );
  return true;
}

// --- Trigger & intensity menu ------------------------------------------------

function openTriggerMenu(playerId) {
  const { p, session } = menuGuard(playerId);
  if (!p || !session) return false;
  const adapter = getAdapter(session.typeKey);
  const sel = selectedZoneOf(session);
  if (!sel) {
    p.chat("^4[ReZE]^1 No zone selected.");
    openEditorMenu(playerId);
    return false;
  }
  session.menuOpen = true;

  // Adapter-provided settings items (e.g. boss zones); falls back to the
  // laser-specific trigger menu below when not provided.
  if (adapter && typeof adapter.getSettingsItems === "function") {
    const customItems = adapter.getSettingsItems(sel, session) || [];
    const entries = [];
    for (const e of customItems) {
      entries.push({ id: e.id, label: e.label, enabled: e.enabled !== false });
    }
    entries.push({ id: "back", label: "\\wBack", enabled: true });

    return openPagedMenu(playerId, `Trigger & Intensity #${sel.id}`, entries, (itemId) => {
      if (itemId === "back") {
        openEditorMenu(playerId);
        return;
      }
      if (itemId === "bsp_aim") {
        const res = bindAimedBspSource(playerId);
        if (res.ok) {
          p.chat(`^4[ReZE]^1 Bound zone #${res.zone.id} -> ^3${res.label}^1 (trigger=^3bsp_trigger^1)!`);
        } else {
          p.chat(
            "^4[ReZE]^1 No button/breakable/trigger aimed or within 192u — fly closer & aim at it, or use Pick Nearby BSP Object."
          );
        }
        openTriggerMenu(playerId);
        return;
      }
      if (itemId === "bsp") {
        openBspTriggerPicker(playerId, 0);
        return;
      }
      const picked = customItems.find((e) => e.id === itemId);
      if (picked) {
        nudgeSelectedZone(playerId, picked.field, picked.delta);
        openTriggerMenu(playerId);
      }
    });
  }

  const modes =
    adapter && typeof adapter.getTriggerModes === "function" ? adapter.getTriggerModes() : [];
  const curTrigger = sel.trigger || modes[0] || "final_hold";

  const items = [
    { id: "mode", label: `Cycle Trigger Mode (now: ${curTrigger})`, enabled: true },
    { id: "bsp_aim", label: "Bind Aimed / Nearby Map Object (Crosshair)", enabled: true },
    { id: "bsp", label: "Pick Nearby BSP Object...", enabled: true },
    { id: "delay+", label: "Trigger Delay +2s", enabled: true },
    { id: "delay-", label: "Trigger Delay -2s", enabled: true },
    { id: "intensity", label: `Toggle Intensity (now: ${sel.intensity || "normal"})`, enabled: true },
    { id: "dur+", label: "Duration +3s", enabled: true },
    { id: "dur-", label: "Duration -3s", enabled: true },
    { id: "back", label: "\\wBack", enabled: true },
  ];

  p.showMenu(
    { title: `Trigger & Intensity #${sel.id}`, items, timeoutSec: 0, exitOption: true },
    (_idx, itemId) => {
      if (!itemId) {
        exitEditor(playerId);
        return;
      }
      if (itemId === "back") {
        openEditorMenu(playerId);
        return;
      }
      if (itemId === "bsp_aim") {
        const res = bindAimedBspSource(playerId);
        if (res.ok) {
          p.chat(`^4[ReZE]^1 Bound zone #${res.zone.id} -> ^3${res.label}^1 (trigger=^3bsp_trigger^1)!`);
        } else {
          p.chat(
            "^4[ReZE]^1 No button/breakable/trigger aimed or within 192u — fly closer & aim at it, or use Pick Nearby BSP Object."
          );
        }
        openTriggerMenu(playerId);
        return;
      }
      if (itemId === "bsp") {
        openBspTriggerPicker(playerId, 0);
        return;
      }
      const actions = {
        mode: ["trigger", 1],
        "delay+": ["triggerDelaySec", 2],
        "delay-": ["triggerDelaySec", -2],
        intensity: ["intensity", 1],
        "dur+": ["durationSec", 3],
        "dur-": ["durationSec", -3],
      };
      const action = actions[itemId];
      if (action) {
        nudgeSelectedZone(playerId, action[0], action[1]);
        openTriggerMenu(playerId);
      }
    }
  );
  return true;
}

// --- BSP trigger picker ------------------------------------------------------

function openBspTriggerPicker(playerId, page = 0) {
  const { p, session } = menuGuard(playerId);
  if (!p || !session) return false;
  const sel = selectedZoneOf(session);
  if (!sel || !sel.origin) {
    p.chat("^4[ReZE]^1 No zone selected.");
    openTriggerMenu(playerId);
    return false;
  }

  let ents = [];
  try {
    ents = typeof reze.bsp.getEntities === "function" ? reze.bsp.getEntities() : [];
  } catch (_err) {
    ents = [];
  }

  // Sort by distance from where the flying player is right now (fallback: zone)
  const refPos = p && p.origin ? p.origin : sel.origin;

  const candidates = ents
    .filter((e) => e && TRIGGER_BSP_CLASSES.has(String(e.classname || "").toLowerCase()))
    .map((e) => {
      const pos = bspEntityPos(e) || { x: 0, y: 0, z: 0 };
      let d = 0;
      try {
        d = reze.vec.distance(refPos, pos);
      } catch (_err) {
        d = Number.MAX_SAFE_INTEGER;
      }
      return { e, d };
    })
    .sort((a, b) => a.d - b.d)
    .slice(0, 48);

  const entries = candidates.map((c) => {
    const key = encodeBspSource(c.e);
    return {
      id: `bsp:${key}`,
      label: `${formatBspSource(key)} ~${Math.round(c.d)}u`,
      enabled: true,
    };
  });
  entries.push({ id: "bsp_clear", label: "\\rClear BSP target (none)", enabled: true });
  entries.push({ id: "back", label: "\\wBack", enabled: true });

  if (entries.length <= 2) {
    p.chat("^4[ReZE]^1 No button/breakable/trigger BSP objects found on this map.");
  }

  return openPagedMenu(
    playerId,
    "Pick BSP Trigger",
    entries,
    (itemId) => {
      if (itemId === "back") {
        openTriggerMenu(playerId);
        return;
      }
      if (itemId === "bsp_clear") {
        nudgeSelectedZone(playerId, "bspTargetname", "");
        p.chat("^4[ReZE]^1 BSP trigger target cleared.");
        openTriggerMenu(playerId);
        return;
      }
      if (itemId.startsWith("bsp:")) {
        const tn = itemId.slice(4);
        nudgeSelectedZone(playerId, "trigger", "bsp_trigger");
        nudgeSelectedZone(playerId, "bspTargetname", tn);
        p.chat(`^4[ReZE]^1 Zone bound to ^3${formatBspSource(tn)}^1 (trigger=^3bsp_trigger^1).`);
        openTriggerMenu(playerId);
      }
    },
    page
  );
}

// --- Zone list menu -----------------------------------------------------------

function openZoneListMenu(playerId, page = 0) {
  const { p, session } = menuGuard(playerId);
  if (!p || !session) return false;
  session.menuOpen = true;

  const zones = session.zones;
  const totalPages = Math.max(1, Math.ceil(zones.length / MENU_PAGE_SIZE));
  let cur = clamp(Math.floor(Number(page) || 0), 0, totalPages - 1);

  const items = [];
  for (const z of zones.slice(cur * MENU_PAGE_SIZE, (cur + 1) * MENU_PAGE_SIZE)) {
    const mark = sameZoneId(z.id, session.selectedZoneId) ? "\\y* " : "";
    const o = z.origin || { x: 0, y: 0, z: 0 };
    items.push({
      id: `zone:${z.id}`,
      label: `${mark}#${z.id} (${Math.round(o.x)}, ${Math.round(o.y)}, ${Math.round(o.z)})`,
      enabled: true,
    });
  }
  if (totalPages > 1) {
    if (cur > 0) items.push({ id: "__prev", label: `\\y<< Prev (${cur}/${totalPages})`, enabled: true });
    if (cur < totalPages - 1) {
      items.push({ id: "__next", label: `\\yNext (${cur + 2}/${totalPages}) >>`, enabled: true });
    }
  }
  items.push({ id: "delete", label: "\\rDelete Selected Zone", enabled: session.selectedZoneId != null });
  items.push({ id: "back", label: "\\wBack", enabled: true });

  p.showMenu(
    {
      title: totalPages > 1 ? `Zones (${zones.length}) (${cur + 1}/${totalPages})` : `Zones (${zones.length})`,
      items,
      timeoutSec: 0,
      exitOption: true,
    },
    (_idx, itemId) => {
      if (!itemId) {
        exitEditor(playerId);
        return;
      }
      if (itemId === "back") {
        openEditorMenu(playerId);
        return;
      }
      if (itemId === "__prev") {
        openZoneListMenu(playerId, cur - 1);
        return;
      }
      if (itemId === "__next") {
        openZoneListMenu(playerId, cur + 1);
        return;
      }
      if (itemId === "delete") {
        if (session.selectedZoneId != null) {
          const id = session.selectedZoneId;
          deleteZone(playerId, id);
          p.chat(`^4[ReZE]^1 Zone #${id} deleted.`);
        }
        openZoneListMenu(playerId, 0);
        return;
      }
      if (itemId.startsWith("zone:")) {
        const zone = selectZone(playerId, itemId.slice(5));
        if (zone) {
          teleportAboveZone(playerId, zone);
          p.chat(`^4[ReZE]^1 Selected zone #${zone.id} and teleported above it.`);
        }
        openZoneListMenu(playerId, cur);
      }
    }
  );
  return true;
}

// ============================================================================
// Test Preview
// ============================================================================

function testSelectedZone(playerId) {
  const session = zoneEditorState.sessions.get(playerId);
  const p = reze.players.byId(playerId);
  if (!session || !p || !p.connected) return false;
  if (session.testing) {
    if (!p.bot && !p.hltv) p.chat("^4[ReZE]^1 Already testing a zone — wait for it to finish.");
    return false;
  }
  const adapter = getAdapter(session.typeKey);
  const zone = selectedZoneOf(session);
  if (!zone || !adapter || typeof adapter.onTestZone !== "function") {
    if (!p.bot && !p.hltv) p.chat("^4[ReZE]^1 No zone selected to test.");
    return false;
  }

  session.testing = true;
  session.menuOpen = false;
  if (!p.bot && !p.hltv) {
    try {
      p.closeMenu();
    } catch (_err) {
      // ignore
    }
  }

  // Drop noclip and teleport the admin above the zone floor to watch the wave
  const ent = reze.entities.byId(playerId);
  const origin = zone.origin || zone.emitterOrigin;
  if (p.alive && ent && ent.valid && origin) {
    ent.moveType = MOVETYPE_WALK;
    const floorZ = typeof zone.floorZ === "number" ? zone.floorZ : origin.z;
    ent.origin = { x: origin.x, y: origin.y, z: floorZ + 40 };
  }

  let restored = false;
  const restoreFn = () => {
    if (restored) return;
    restored = true;
    if (session.previewTimerId) {
      reze.clearTimer(session.previewTimerId);
      zoneEditorState.previewTimers.delete(session.previewTimerId);
      session.previewTimerId = 0;
    }
    // Only restore when THIS exact session is still the active one: the
    // player may have exited and re-entered the editor since the preview
    // started, and a stale restoreFn must not touch the new session.
    if (zoneEditorState.sessions.get(playerId) !== session) return;
    session.testing = false;
    const p2 = reze.players.byId(playerId);
    const ent2 = p2 ? reze.entities.byId(playerId) : null;
    if (p2 && p2.alive && ent2 && ent2.valid && session.noclip) {
      ent2.moveType = MOVETYPE_NOCLIP;
    }
    if (p2 && !p2.bot && !p2.hltv) openEditorMenu(playerId);
  };

  // Safety net in case the adapter never calls onDone
  session.previewTimerId = reze.setTimeout(restoreFn, 45000);
  zoneEditorState.previewTimers.add(session.previewTimerId);

  try {
    adapter.onTestZone(playerId, zone, restoreFn);
  } catch (err) {
    reze.server.error(`[ReZE ZoneEditor] onTestZone error: ${err}`);
    restoreFn();
  }
  return true;
}

// ============================================================================
// Export-to-Console
// ============================================================================

export function printExportToPlayer(p, typeKey = "laser") {
  const json = exportZonesJson(typeKey);
  p.consolePrint(`[ReZE ZoneEditor] ${typeKey} zone export (${json.length} chars):\n`);
  for (let i = 0; i < json.length; i += EXPORT_CHUNK_CHARS) {
    p.consolePrint(json.slice(i, i + EXPORT_CHUNK_CHARS) + "\n");
  }
  p.chat(`^4[ReZE]^1 Zone JSON (${json.length} chars) printed to your console.`);
}
