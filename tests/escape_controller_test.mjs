import assert from "node:assert/strict";
import { createEscapeController } from "../native/scripts/modules/director/escape.js";

const handlers = new Map();
const killed = [];
const players = [
  { id: 1, connected: true, alive: true, bot: false, name: "Human", kill() {} },
  { id: 2, connected: true, alive: true, bot: true, name: "ZombieBot",
    kill(silent) { killed.push({ id: this.id, silent }); this.alive = false; } },
];
const core = {
  State: { ACTIVE: 3 },
  WinReason: { HUMANS_ESCAPED: 1 },
  getState: () => 3,
  isZombie: (id) => id === 2,
  emit(name, ev) {
    for (const handler of handlers.get(name) || []) handler(ev);
  },
  endRound(status, reason) {
    assert.equal(status, 99);
    assert.equal(reason, 1);
    return true;
  },
};
const reze = {
  WinStatus: { CTs: 99 },
  players: { byId: (id) => players.find((p) => p.id === id) || null, alive: () => players.filter((p) => p.alive) },
  hud: { chat() {} },
  entities: { byId: () => null, createTriggerBox: () => ({ valid: false }) },
  state: { set() {} },
};

const controller = createEscapeController({ reze, core });
assert.equal(controller.triggerWin(1), true);
assert.deepEqual(killed, [{ id: 2, silent: true }],
  "escape victory kills remaining zombie bots after round resolution");
console.log("PASS: escape victory disposes zombie bots");
