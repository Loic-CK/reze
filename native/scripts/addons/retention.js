/**
 * ReZE Native — Retention & Community Loops Facade (`addons/retention.js`)
 *
 * Public facade for Daily/Weekly Quests (`addons/retention/quests.js`),
 * Scheduled Free-VIP & Happy-Hour (`addons/retention/happy_hour.js`),
 * lifecycle hooks (`initRetention`, `cleanupRetention`, `snapshotRetention`,
 * `restoreRetention`), and SDK exports.
 */

import * as reze from "reze";
import {
  cleanupQuests,
  getActiveQuests,
  getIsoWeekKey,
  getPlayerQuestProgress,
  getUtcDateKey,
  initQuests,
  openQuestsMenu,
  restoreQuests,
  setClockForTesting,
  snapshotQuests,
} from "./retention/quests.js";
import {
  cleanupHappyHour,
  evaluateHappyHourAt,
  getHappyHourState,
  initHappyHour,
  restoreHappyHour,
  snapshotHappyHour,
} from "./retention/happy_hour.js";

const SNAPSHOT_KEY = "retention.runtime";
let initialized = false;

export {
  evaluateHappyHourAt,
  getActiveQuests,
  getHappyHourState,
  getIsoWeekKey,
  getPlayerQuestProgress,
  getUtcDateKey,
  openQuestsMenu,
  setClockForTesting,
};

/** Initialize Daily/Weekly Quests and Happy-Hour Free-VIP subsystems. */
export function initRetention() {
  if (initialized) return;
  initialized = true;
  try {
    initQuests();
    initHappyHour();
  } catch (err) {
    cleanupRetention();
    throw err;
  }
}

/** Snapshot retention runtime state across `reze_js_reload`. */
export function snapshotRetention() {
  reze.state?.set?.(SNAPSHOT_KEY, {
    quests: snapshotQuests(),
    happyHour: snapshotHappyHour(),
  });
}

/** Restore retention runtime state after `reze_js_reload`. */
export function restoreRetention() {
  const saved = reze.state?.get?.(SNAPSHOT_KEY);
  if (typeof reze.state?.del === "function") reze.state.del(SNAPSHOT_KEY);
  if (!saved || typeof saved !== "object") return;
  restoreQuests(saved.quests);
  restoreHappyHour(saved.happyHour);
}

/** Tear down all retention listeners, commands, extensions, and providers. */
export function cleanupRetention() {
  cleanupHappyHour();
  cleanupQuests();
  initialized = false;
}
