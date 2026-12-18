"""Staff-facing handlers: ``/mod`` moderation commands and report triage buttons/modals.

Pure stdlib. Mutating actions go through the HLDS RPC bridge and are returned
via the deferred contract ``(deferred_reply(ephemeral=True), followup_fn)``;
the permanent audit trail lives in the public ``#mod-log`` channel, so command
replies stay ephemeral.
"""

import re

from config import resolve_server_state_path
from discord_api import DiscordApiError
from formatters import (
    CALLBACK_MODAL,
    PREFIX_RPT_CLAIM,
    PREFIX_RPT_DISMISS,
    PREFIX_RPT_HWIDBAN,
    PREFIX_RPT_KICK,
    PREFIX_RPT_MODAL_HWIDBAN,
    PREFIX_RPT_MODAL_KICK,
    autocomplete_reply,
    build_lookup_embed,
    build_modlog_embed,
    build_report_message_body,
    deferred_reply,
    ephemeral_reply,
)
from state import read_server_state

PERM_ADMINISTRATOR = 0x8
PERM_MANAGE_GUILD = 0x20
HWID_RE = re.compile(r"^[0-9a-fA-F]{64}$")
MAX_AUTOCOMPLETE_CHOICES = 25

_RPT_PREFIXES = (
    (PREFIX_RPT_CLAIM, "claim"),
    (PREFIX_RPT_KICK, "kick"),
    (PREFIX_RPT_HWIDBAN, "hwidban"),
    (PREFIX_RPT_DISMISS, "dismiss"),
)


def _member_perms(interaction: dict) -> int:
    member = interaction.get("member") if isinstance(interaction.get("member"), dict) else {}
    try:
        return int(member.get("permissions") or 0)
    except (TypeError, ValueError):
        return 0


def _member_roles(interaction: dict) -> set[str]:
    member = interaction.get("member") if isinstance(interaction.get("member"), dict) else {}
    return {str(r) for r in (member.get("roles") or [])}


def is_staff(interaction: dict, config, state) -> bool:
    """Administrator/Manage Guild permission OR the effective staff role."""
    if (_member_perms(interaction) & (PERM_ADMINISTRATOR | PERM_MANAGE_GUILD)) != 0:
        return True
    effective_staff_role = state.get_role("staff") or getattr(config, "staff_role_id", "")
    if not effective_staff_role:
        return False
    return effective_staff_role in _member_roles(interaction)


def autocomplete_online_players(query: str, config) -> dict:
    """Autocomplete currently-online non-bot players by name or #slot id."""
    srv = read_server_state(resolve_server_state_path(config))
    data = srv.get("data") if isinstance(srv.get("data"), dict) else {}
    players = data.get("players")
    if not isinstance(players, list):
        return autocomplete_reply([])
    q = str(query or "").strip().lower()
    matches: list[tuple[str, str]] = []
    for p in players:
        if not isinstance(p, dict) or p.get("bot"):
            continue
        name = str(p.get("name") or "").strip()
        if not name:
            continue
        slot = p.get("id")
        slot_txt = str(slot) if slot is not None else ""
        haystack = f"{name} #{slot_txt}".lower()
        if q and q not in haystack and not name.lower().startswith(q):
            continue
        matches.append((f"{name} (#{slot_txt})", name))
    prefix = sorted((m for m in matches if q and m[1].lower().startswith(q)), key=lambda m: m[0].lower())
    rest = sorted((m for m in matches if m not in prefix), key=lambda m: m[0].lower())
    return autocomplete_reply((prefix + rest)[:MAX_AUTOCOMPLETE_CHOICES])


def _post_modlog(state, api, action: str, actor_id: str, target: str, reason: str, result_text: str, logger=None) -> None:
    """Best-effort permanent audit entry in the bound #mod-log channel."""
    modlog_ch = state.get_channel("modlog")
    if not modlog_ch:
        return
    try:
        api.create_message(modlog_ch, {
            "embeds": [build_modlog_embed(action, actor_id, target, reason, result_text)],
            "allowed_mentions": {"parse": []},
        })
    except DiscordApiError as exc:
        if logger:
            logger.warning("modlog post to %s failed: %s", modlog_ch, exc)


def _safe_repeat_count(record: dict) -> int:
    try:
        return max(1, int(record.get("repeatCount") or 1))
    except (TypeError, ValueError):
        return 1


def _patch_report_message(api, interaction: dict, rec: dict, updated: dict) -> None:
    ch_id = str(rec.get("channelId") or interaction.get("channel_id") or "").strip()
    msg = interaction.get("message") if isinstance(interaction.get("message"), dict) else {}
    msg_id = str(rec.get("messageId") or msg.get("id") or "").strip()
    if not ch_id or not msg_id:
        return
    api.edit_message(ch_id, msg_id, build_report_message_body({}, updated, _safe_repeat_count(updated)))


def handle_mod_command(interaction, subcmd: str, options: dict, discord_id: str, config, state, bridge, api, logger=None):
    """``/mod`` staff moderation commands; every RPC path is deferred + ephemeral."""
    if not is_staff(interaction, config, state):
        return ephemeral_reply("Staff role or Manage Server permission is required for `/mod`.")

    sub = str(subcmd or "").strip().lower()
    opts = options or {}
    target = str(opts.get("target") or "").strip()
    reason = str(opts.get("reason") or "").strip() or "No reason given"
    message = str(opts.get("message") or "").strip()
    map_name = str(opts.get("map") or "").strip()
    query = str(opts.get("query") or target or "").strip()

    def _deferred(call, action: str, target_desc: str, fail_msg: str):
        def _run():
            res = call()
            if res.get("ok"):
                result_text = str(res.get("result") or "done")
                _post_modlog(state, api, action, discord_id, target_desc, reason, result_text, logger)
                detail = result_text if result_text != "done" else ""
                return {"content": f"Done: {target_desc}" + (f" — {detail}" if detail else ""),
                        "allowed_mentions": {"parse": []}}
            err = str(res.get("reason") or res.get("error") or "unknown")
            return {"content": f"{fail_msg} (`{err}`)", "allowed_mentions": {"parse": []}}
        return deferred_reply(ephemeral=True), _run

    if sub == "kick":
        if not target:
            return ephemeral_reply("Missing `target` option.")
        return _deferred(lambda: bridge.mod_kick(target, reason, actor=discord_id), "kick", target, "Kick failed")

    if sub == "ban-hwid":
        if not target:
            return ephemeral_reply("Missing `target` option (player name/slot or 64-hex HWID).")
        if HWID_RE.match(target):
            desc = f"hwid:{target[:16]}…"
            return _deferred(lambda: bridge.mod_ban_hwid(hwid=target, reason=reason, actor=discord_id),
                             "ban_hwid", desc, "HWID ban failed")
        return _deferred(lambda: bridge.mod_ban_hwid(target=target, reason=reason, actor=discord_id),
                         "ban_hwid", target, "HWID ban failed")

    if sub == "unban-hwid":
        hwid = target or str(opts.get("hwid") or "").strip()
        if not hwid:
            return ephemeral_reply("Missing `hwid` option.")
        return _deferred(lambda: bridge.mod_unban_hwid(hwid, actor=discord_id),
                         "unban_hwid", f"hwid:{hwid[:16]}…", "HWID unban failed")

    if sub == "map":
        if not map_name:
            return ephemeral_reply("Missing `map` option.")
        return _deferred(lambda: bridge.mod_map(map_name, actor=discord_id), "map_change", map_name, "Map change failed")

    if sub == "announce":
        if not message:
            return ephemeral_reply("Missing `message` option.")
        return _deferred(lambda: bridge.mod_announce(message, actor=discord_id), "announce", "server announcement", "Announce failed")

    if sub == "lookup":
        if not query:
            return ephemeral_reply("Missing `query` option.")

        def _run_lookup():
            res = bridge.mod_lookup(query)
            if res.get("ok"):
                return {"embeds": [build_lookup_embed(query, res.get("matches") or [])],
                        "allowed_mentions": {"parse": []}}
            err = str(res.get("reason") or res.get("error") or "unknown")
            return {"content": f"Lookup failed (`{err}`).", "allowed_mentions": {"parse": []}}

        return deferred_reply(ephemeral=True), _run_lookup

    return ephemeral_reply(f"Unknown `/mod` subcommand: `{sub or '?'}`.")


def _parse_report_custom_id(custom_id: str):
    cid = str(custom_id or "")
    for prefix, action in _RPT_PREFIXES:
        if cid.startswith(prefix):
            return action, cid[len(prefix):]
    return "", ""


def _modal_reply(modal_custom_id: str, title: str) -> dict:
    return {
        "type": CALLBACK_MODAL,
        "data": {
            "custom_id": modal_custom_id,
            "title": title,
            "components": [{"type": 1, "components": [{
                "type": 4,
                "custom_id": "reason",
                "style": 2,
                "label": "Reason",
                "placeholder": "Why are you taking this action?",
                "required": True,
                "min_length": 1,
                "max_length": 200,
            }]}],
        },
    }


def handle_report_button(custom_id: str, interaction: dict, discord_id: str, config, state, api, logger=None):
    """Triage buttons on anti-grief report messages: claim / dismiss / kick / hwidban."""
    if not is_staff(interaction, config, state):
        return ephemeral_reply("Only staff can triage player reports.")
    action, report_id = _parse_report_custom_id(custom_id)
    if not action or not report_id:
        return ephemeral_reply("Unknown report action.")
    rec = state.get_report(report_id)
    if rec is None:
        return ephemeral_reply("Report record not found or expired.")
    if rec.get("status") in ("resolved", "dismissed"):
        return ephemeral_reply("This report has already been resolved.")

    if action == "kick":
        return _modal_reply(f"{PREFIX_RPT_MODAL_KICK}{report_id}", "Kick Reported Player")

    if action == "hwidban":
        if not rec.get("suspectHwid"):
            return ephemeral_reply("Cannot HWID ban: suspect has no verified NextClient HWID on this report.")
        return _modal_reply(f"{PREFIX_RPT_MODAL_HWIDBAN}{report_id}", "HWID Ban Reported Player")

    if action == "claim":
        updated = state.update_report(report_id, status="claimed", claimedBy=discord_id)
        if updated is None:
            return ephemeral_reply("Report record not found or expired.")

        def _run_claim():
            try:
                _patch_report_message(api, interaction, updated, updated)
            except DiscordApiError as exc:
                if logger:
                    logger.warning("report claim patch failed: %s", exc)
            return {"content": f"Claimed report `{report_id}`.", "allowed_mentions": {"parse": []}}

        return deferred_reply(ephemeral=True), _run_claim

    if action == "dismiss":
        updated = state.update_report(
            report_id, status="dismissed", resolvedBy=discord_id, resolutionAction="dismissed"
        )
        if updated is None:
            return ephemeral_reply("Report record not found or expired.")

        def _run_dismiss():
            try:
                _patch_report_message(api, interaction, updated, updated)
            except DiscordApiError as exc:
                if logger:
                    logger.warning("report dismiss patch failed: %s", exc)
            _post_modlog(state, api, "report_dismiss", discord_id,
                         str(rec.get("suspectName") or report_id), "Dismissed",
                         f"Report {report_id} dismissed", logger)
            return {"content": f"Dismissed report `{report_id}`.", "allowed_mentions": {"parse": []}}

        return deferred_reply(ephemeral=True), _run_dismiss

    return ephemeral_reply("Unknown report action.")


def handle_report_modal_submit(custom_id: str, reason: str, interaction: dict, discord_id: str, config, state, bridge, api, logger=None):
    """Modal submit for report kick / HWID-ban: execute the RPC, then resolve the report."""
    if not is_staff(interaction, config, state):
        return ephemeral_reply("Only staff can triage player reports.")
    cid = str(custom_id or "")
    if cid.startswith(PREFIX_RPT_MODAL_KICK):
        action = "kick"
        report_id = cid[len(PREFIX_RPT_MODAL_KICK):]
    elif cid.startswith(PREFIX_RPT_MODAL_HWIDBAN):
        action = "hwidban"
        report_id = cid[len(PREFIX_RPT_MODAL_HWIDBAN):]
    else:
        return ephemeral_reply("Unknown report modal.")
    reason = str(reason or "").strip() or "No reason given"

    def _run():
        rec = state.get_report(report_id)
        if rec is None:
            return {"content": "Report record not found or expired.", "allowed_mentions": {"parse": []}}
        if action == "kick":
            target = f"#{rec.get('suspectSlot') or rec.get('suspectName') or report_id}"
            res = bridge.mod_kick(target=target, reason=reason, actor=discord_id)
            action_label = "kick"
            target_desc = str(rec.get("suspectName") or target)
        else:
            hwid = str(rec.get("suspectHwid") or "")
            if not hwid:
                return {"content": "Cannot HWID ban: suspect has no verified NextClient HWID on this report.",
                        "allowed_mentions": {"parse": []}}
            res = bridge.mod_ban_hwid(hwid=hwid, reason=reason, actor=discord_id)
            action_label = "hwid_ban"
            target_desc = str(rec.get("suspectName") or f"hwid:{hwid[:16]}…")
        if not res.get("ok"):
            err = str(res.get("reason") or res.get("error") or "unknown")
            return {"content": f"Could not {action_label} **{target_desc}** (`{err}`). The player may have already disconnected; the report stays open.",
                    "allowed_mentions": {"parse": []}}
        updated = state.update_report(
            report_id, status="resolved", resolvedBy=discord_id,
            resolutionAction=action_label, resolutionReason=reason,
        ) or rec
        try:
            _patch_report_message(api, interaction, rec, updated)
        except DiscordApiError as exc:
            if logger:
                logger.warning("report resolve patch failed: %s", exc)
        _post_modlog(state, api, f"report_{action_label}", discord_id, target_desc, reason,
                     f"Report {report_id} resolved ({action_label})", logger)
        return {"content": f"Report `{report_id}` resolved: **{action_label}** applied to {target_desc}.",
                "allowed_mentions": {"parse": []}}

    return deferred_reply(ephemeral=True), _run
