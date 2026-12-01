import { isAdmin } from "../admin/permissions.js";
import { enterEditor } from "./controller.js";
import { openEditorMenu, printExportToPlayer } from "./menus.js";
import { exitEditor, getEditorSession, isEditing } from "./sessions.js";
import { stripQuotes } from "./helpers.js";
import { zoneEditorState } from "./state.js";

// ============================================================================
// Commands
// ============================================================================

function handleEditCommand(id, arg, typeKey = "laser") {
  const a = String(arg || "").trim().toLowerCase();
  if (a === "off" || a === "exit" || a === "0" || a === "close") {
    if (isEditing(id)) exitEditor(id);
    return;
  }
  if (a === "menu") {
    const session = getEditorSession(id);
    if (session && session.typeKey === typeKey) openEditorMenu(id);
    else enterEditor(id, typeKey);
    return;
  }
  // Empty arg (or any other arg): toggle — same typeKey exits, different
  // typeKey switches the editor over to the requested zone type cleanly.
  const session = getEditorSession(id);
  if (session) {
    if (session.typeKey === typeKey) exitEditor(id);
    else enterEditor(id, typeKey);
    return;
  }
  enterEditor(id, typeKey);
}

export function onClientCommand(ev) {
  const p = ev.player;
  if (!p || !p.connected) return;

  const cmd = String(ev.command || "").toLowerCase();

  if (cmd === "say" || cmd === "say_team") {
    const text = stripQuotes(ev.args || "");
    const lower = text.toLowerCase();
    const isEditChat =
      lower === "/laseredit" ||
      lower === "!laseredit" ||
      lower === "/zones" ||
      lower === "!zones" ||
      lower.startsWith("/laseredit ") ||
      lower.startsWith("!laseredit ") ||
      lower.startsWith("/zones ") ||
      lower.startsWith("!zones ");
    const isBossEditChat =
      lower === "/bossedit" ||
      lower === "!bossedit" ||
      lower.startsWith("/bossedit ") ||
      lower.startsWith("!bossedit ");
    const isMateriaEditChat =
      lower === "/materiaedit" ||
      lower === "!materiaedit" ||
      lower.startsWith("/materiaedit ") ||
      lower.startsWith("!materiaedit ");
    if (isEditChat || isBossEditChat || isMateriaEditChat) {
      ev.cancel();
      if (!isAdmin(p.id)) {
        p.chat("^4[ReZE]^1 You do not have access to the zone editor.");
        return;
      }
      const arg = lower.includes(" ") ? text.slice(text.indexOf(" ") + 1).trim() : "";
      const typeKey = isBossEditChat ? "boss" : isMateriaEditChat ? "materia" : "laser";
      handleEditCommand(p.id, arg, typeKey);
      return;
    }
    return;
  }

  switch (cmd) {
    case "reze_laser_edit":
    case "reze_zone_editor": {
      ev.cancel();
      if (!isAdmin(p.id)) {
        p.chat("^4[ReZE]^1 You do not have access to the zone editor.");
        return;
      }
      handleEditCommand(p.id, stripQuotes(ev.args || ""));
      return;
    }
    case "reze_laser_export":
    case "reze_zone_export": {
      ev.cancel();
      if (!isAdmin(p.id)) {
        p.chat("^4[ReZE]^1 You do not have access to this command.");
        return;
      }
      printExportToPlayer(p, "laser");
      return;
    }
    case "reze_boss_edit": {
      ev.cancel();
      if (!isAdmin(p.id)) {
        p.chat("^4[ReZE]^1 You do not have access to the zone editor.");
        return;
      }
      handleEditCommand(p.id, stripQuotes(ev.args || ""), "boss");
      return;
    }
    case "reze_boss_export": {
      ev.cancel();
      if (!isAdmin(p.id)) {
        p.chat("^4[ReZE]^1 You do not have access to this command.");
        return;
      }
      printExportToPlayer(p, "boss");
      return;
    }
    case "reze_materia_edit": {
      ev.cancel();
      if (!isAdmin(p.id)) {
        p.chat("^4[ReZE]^1 You do not have access to the zone editor.");
        return;
      }
      handleEditCommand(p.id, stripQuotes(ev.args || ""), "materia");
      return;
    }
    case "reze_materia_export": {
      ev.cancel();
      if (!isAdmin(p.id)) {
        p.chat("^4[ReZE]^1 You do not have access to this command.");
        return;
      }
      printExportToPlayer(p, "materia");
      return;
    }
  }
}
