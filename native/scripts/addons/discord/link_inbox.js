/**
 * ReZE Native — Atomic File-Based Discord Link Inbox (`addons/discord/link_inbox.js`)
 *
 * Polls `addons/reze/data/discord_links_inbox/req_<id>.json` written by the
 * external Discord companion bot, executes link confirmation / unlink / status
 * queries inside QuickJS, and writes atomic `res_<id>.json` replies.
 */

import * as reze from "reze";
import { isPlainObject, numOrUndef } from "../../core/utils.js";

export const LINK_INBOX_DIR = "addons/reze/data/discord_links_inbox";

const REQ_FILE_RE = /^req_([a-zA-Z0-9_-]{8,48})\.json$/;
const RES_FILE_RE = /^res_([a-zA-Z0-9_-]{8,48})\.json$/;
const ACTIVE_POLL_MS = 250;
const IDLE_POLL_MS = 500;
const MAX_REQUESTS_PER_TICK = 16;
const RES_TTL_SECONDS = 60;
const RES_SWEEP_INTERVAL_MS = 30000;

let initialized = false;
let unsubs = [];
let handlers = null;
let lastPollMs = 0;
let lastSweepMs = 0;
const extraActions = new Map();

function writeResponseAtomic(resPath, payload) {
  const json = JSON.stringify(payload);
  if (typeof reze.server?.writeFileAtomic === "function") {
    return Boolean(reze.server.writeFileAtomic(resPath, json, false));
  }
  if (typeof reze.server?.writeFile === "function") {
    return Boolean(reze.server.writeFile(resPath, json));
  }
  return false;
}

function sweepStaleResponses(entries, nowSec) {
  if (typeof reze.server?.deleteFile !== "function") return;
  for (const entry of entries) {
    if (!RES_FILE_RE.test(entry)) continue;
    const resPath = `${LINK_INBOX_DIR}/${entry}`;
    let stale = false;
    try {
      const raw = reze.server?.readFile?.(resPath);
      if (raw == null || !String(raw).trim()) {
        stale = true;
      } else {
        const parsed = JSON.parse(String(raw));
        const createdAt = numOrUndef(parsed?.createdAt);
        if (createdAt === undefined || createdAt + RES_TTL_SECONDS <= nowSec) {
          stale = true;
        }
      }
    } catch (_err) {
      stale = true;
    }
    if (stale) {
      reze.server.deleteFile(resPath);
    }
  }
}

function dispatchInboxRequest(req, nowSec) {
  const h = handlers || {};
  const action = String(req.action || "").trim().toLowerCase();
  if (action === "confirm") {
    if (typeof h.confirmDiscordLink !== "function") {
      return { ok: false, reason: "handler_unavailable" };
    }
    return h.confirmDiscordLink(req.code, req.discordId, { nowSec });
  }
  if (action === "unlink") {
    if (typeof h.unlinkDiscordAccount !== "function") {
      return { ok: false, reason: "handler_unavailable" };
    }
    return h.unlinkDiscordAccount(req.target || req.discordId);
  }
  if (action === "status") {
    if (typeof h.getDiscordLinkByDiscordId !== "function") {
      return { ok: false, reason: "handler_unavailable" };
    }
    return { ok: true, ...h.getDiscordLinkByDiscordId(req.discordId) };
  }
  const fn = extraActions.get(action);
  if (typeof fn === "function") return fn(req, nowSec);
  return { ok: false, reason: "unknown_action" };
}

/**
 * Register additional inbox action handlers (e.g. Discord bot moderation
 * actions). Keys are lowercased; non-function values are ignored.
 */
export function registerDiscordInboxActions(actionMap) {
  if (!isPlainObject(actionMap)) return;
  for (const [key, fn] of Object.entries(actionMap)) {
    if (typeof fn !== "function") continue;
    const k = String(key || "").trim().toLowerCase();
    if (k) extraActions.set(k, fn);
  }
}

/** Clear all registered extra inbox action handlers. */
export function clearDiscordInboxActions() {
  extraActions.clear();
}

/**
 * Poll `LINK_INBOX_DIR` for pending `req_<id>.json` requests, execute them via
 * the registered `link.js` handlers, and write atomic `res_<id>.json` replies.
 */
export function pollDiscordLinkInbox(opts = {}) {
  const tok = reze.perf?.begin?.("discord.pollLinkInbox");
  try {
    let entries = [];
    try {
      entries = reze.server?.listDir?.(LINK_INBOX_DIR) || [];
    } catch (_err) {
      entries = [];
    }
    if (!Array.isArray(entries) || entries.length === 0) return 0;

    const nowMs = Date.now();
    const overrideNow = numOrUndef(opts.nowSec);
    const nowSec = overrideNow !== undefined ? Math.trunc(overrideNow) : Math.floor(nowMs / 1000);

    const reqEntries = entries.filter((name) => REQ_FILE_RE.test(name)).sort();
    let processed = 0;

    for (const entry of reqEntries) {
      if (processed >= MAX_REQUESTS_PER_TICK) break;
      const m = REQ_FILE_RE.exec(entry);
      if (!m) continue;
      const reqId = m[1];
      const reqPath = `${LINK_INBOX_DIR}/${entry}`;

      let raw = null;
      try {
        raw = reze.server?.readFile?.(reqPath);
      } catch (_err) {
        raw = null;
      }
      reze.server?.deleteFile?.(reqPath);
      if (raw == null) continue;
      processed += 1;

      const resPath = `${LINK_INBOX_DIR}/res_${reqId}.json`;
      let req = null;
      try {
        req = JSON.parse(String(raw));
      } catch (_err) {
        req = null;
      }
      if (!isPlainObject(req)) {
        writeResponseAtomic(resPath, {
          ok: false,
          reason: "bad_request",
          createdAt: nowSec,
        });
        continue;
      }

      let result;
      try {
        result = dispatchInboxRequest(req, nowSec);
      } catch (err) {
        reze.server?.error?.(`[ReZE Discord] link inbox error (${reqId}): ${err}`);
        result = { ok: false, reason: "internal_error" };
      }

      if (req.noReply !== true) {
        const replyPayload = isPlainObject(result)
          ? { ...result, createdAt: nowSec }
          : { ok: false, reason: "internal_error", createdAt: nowSec };
        writeResponseAtomic(resPath, replyPayload);
      }
    }

    if (opts.sweepResponses === true || nowMs - lastSweepMs >= RES_SWEEP_INTERVAL_MS) {
      lastSweepMs = nowMs;
      sweepStaleResponses(entries, nowSec);
    }
    return processed;
  } finally {
    reze.perf?.end?.(tok);
  }
}

function pollInboxOnTick() {
  const nowMs = Date.now();
  const hasPending =
    typeof handlers?.hasPendingDiscordLinks === "function" &&
    Boolean(handlers.hasPendingDiscordLinks());
  const pollIntervalMs = hasPending ? ACTIVE_POLL_MS : IDLE_POLL_MS;
  if (lastPollMs > 0 && nowMs - lastPollMs < pollIntervalMs) return;
  lastPollMs = nowMs;
  pollDiscordLinkInbox();
}

/** Register the `tick_10hz` inbox listener using `link.js` callback handlers. */
export function initDiscordLinkInbox(linkHandlers) {
  if (initialized) return;
  handlers = isPlainObject(linkHandlers) ? linkHandlers : {};
  initialized = true;
  lastPollMs = 0;
  lastSweepMs = 0;
  unsubs = [reze.on("tick_10hz", pollInboxOnTick)];
}

/** Tear down `tick_10hz` inbox listener and clear handler references. */
export function cleanupDiscordLinkInbox() {
  while (unsubs.length > 0) {
    const fn = unsubs.pop();
    if (typeof fn === "function") fn();
  }
  handlers = null;
  clearDiscordInboxActions();
  lastPollMs = 0;
  lastSweepMs = 0;
  initialized = false;
}
