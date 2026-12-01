/**
 * ReZE Native — reusable 3D zone studio facade.
 *
 * Zone types register adapters here and keep existing consumers compatible.
 * Implementation is split across ./zone_editor/ while this module remains the
 * sole public API.
 */

export {
  encodeBspSource,
  findAimedOrNearbyBspEntity,
  formatBspSource,
  matchesBspSource,
  resolveBspSourceInfo,
} from "./zone_editor/bsp.js";
export { enterEditor } from "./zone_editor/controller.js";
export { initZoneEditor } from "./zone_editor/lifecycle.js";
export { getRegisteredZoneTypes, registerZoneType } from "./zone_editor/registry.js";
export { scheduleWireframeSlice } from "./zone_editor/rendering.js";
export {
  bindAimedBspSource,
  deleteZone,
  exitEditor,
  getAimOrFeetPos,
  getEditorSession,
  isEditing,
  nudgeSelectedZone,
  runCustomAction,
  selectZone,
  setDraftEmitter,
  setDraftEndAndBuild,
} from "./zone_editor/sessions.js";
export {
  clearZones,
  exportZonesJson,
  loadZones,
  saveZones,
} from "./zone_editor/storage.js";
