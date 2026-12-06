import * as reze from "reze";
import * as rpg from "../addons/rpg.js";
import * as profiles from "../modules/profiles.js";

const PROFILE_ID = "fastdl_bridge_integration";

export function registerFastdlBridgeFixture() {
  reze.registerCommand("reze_fastdl_bridge_fixture", () => {
    const player = reze.players
      .all()
      .find((candidate) => candidate.connected && !candidate.hltv);
    if (!player) {
      reze.server.print("[REZE_FASTDL_BRIDGE] ERROR no_connected_player");
      return;
    }

    const profile = profiles.createOrLoadProfileById(PROFILE_ID, "FastDL Bridge Test");
    if (!profile) {
      reze.server.print("[REZE_FASTDL_BRIDGE] ERROR profile_creation_failed");
      return;
    }
    profiles.bindProfileForTest(player.id, PROFILE_ID);

    const session = rpg.createWebSession(player.id);
    if (!session) {
      reze.server.print("[REZE_FASTDL_BRIDGE] ERROR session_creation_failed");
      return;
    }

    reze.server.print(
      `[REZE_FASTDL_BRIDGE] TOKEN ${session.token} PLAYER ${player.id} PROFILE ${PROFILE_ID}`
    );
  });
}
