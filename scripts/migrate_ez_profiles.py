#!/usr/bin/env python3
"""Zero-wipe Escapers-Zone & Rebuild 1.3 profile importer for ReZE.

Reads AMXX nVault (.vault), SQLite (.db / .sqlite3), MySQL dump (.sql), or
CSV (.csv) stores and writes/merges Schema v1 JSON profiles + _index.json.
Pure Python 3 stdlib only.
"""
from __future__ import annotations

import argparse
import csv
import json
import math
import os
import re
import shutil
import sqlite3
import struct
import sys
from dataclasses import dataclass
from datetime import datetime
from pathlib import Path
from typing import Any

sys.dont_write_bytecode = True

RE_STEAMID = re.compile(r"^(STEAM|VALVE)_(\d+:\d+:\d+)$", re.I)
RE_PROFILE_UNSAFE = re.compile(r"[^a-zA-Z0-9_-]")
RE_SQL_IDENT = re.compile(r"^[A-Za-z_][A-Za-z0-9_]*$")
RE_SQ_LITERAL = re.compile(r"'(?:\\.|''|[^'\\])*'")
RE_SQL_TOKEN = re.compile(r"\s*(?:('(?:\\.|''|[^'\\])*')|(\()|(\))|(,)|(;)|([^,()\s']+))")
INVALID_AUTH_IDS = frozenset({"STEAM_ID_PENDING", "STEAM_ID_LAN", "VALVE_ID_PENDING", "VALVE_ID_LAN", "BOT", "HLTV"})
KEY_SUFFIXES = (
    ("_coins", "coins"), ("-coins", "coins"), (":coins", "coins"), ("_ec", "coins"), ("_xp", "xp"), ("-xp", "xp"), (":xp", "xp"),
    ("_exp", "xp"), ("_level", "level"), ("-level", "level"), (":level", "level"), ("_lvl", "level"), ("_name", "name"), ("-name", "name"), (":name", "name"),
)
COL_ALIASES: dict[str, tuple[str, ...]] = {
    "auth": ("steamid", "steam_id", "authid", "auth_id", "auth", "sid", "player_authid", "id"),
    "name": ("name", "player_name", "nickname", "nick", "username", "last_name", "lastname"),
    "coins": ("ec", "coins", "escape_coins", "credits", "ap", "ammo_packs", "ammopacks", "points"),
    "xp": ("xp", "exp", "experience"), "level": ("level", "lvl", "rank_level"),
    "escapes": ("escapes", "escape_wins", "wins"), "kills": ("kills", "zm_kills"),
    "infects": ("infects", "infections"), "timestamp": ("last_seen", "lastseen", "timestamp", "updated_at"),
}
KNOWN_SQL_TABLES = ("zombie_escape", "ze_coins_system", "ze_coins", "ze_levels", "ze_xp", "ze_players", "ze_profiles", "players", "users", "accounts")
STAT_FIELDS = ("coins", "xp", "level", "escapes", "kills", "infects")
NVAULT_MAGICS = frozenset({0x6E564C54, 0x544C564E, 0x544C566E})
NVAULT_VERSIONS = frozenset({0x0200, 2})
VAULT_FMT_FIELDS = {"coins": ("coins",), "xp": ("xp",), "level": ("level",), "xp_level": ("xp", "level"), "level_xp": ("level", "xp"), "coins_xp": ("coins", "xp"), "coins_xp_level": ("coins", "xp", "level")}


@dataclass
class ImportedRecord:
    auth_id: str
    name: str = ""
    coins: int | None = None
    xp: int | None = None
    level: int | None = None
    escapes: int | None = None
    kills: int | None = None
    infects: int | None = None
    timestamp: int | None = None


def strip_outer_quotes(raw: str) -> str:
    s = str(raw or "").strip()
    return s[1:-1].strip() if len(s) >= 2 and s[0] == s[-1] and s[0] in ('"', "'") else s


def normalize_auth_id(raw: Any) -> str | None:
    s = strip_outer_quotes(str(raw or ""))
    if not s or s.upper() in INVALID_AUTH_IDS:
        return None
    m = RE_STEAMID.match(s)
    return f"{m.group(1).upper()}_{m.group(2)}" if m else None


def sanitize_profile_id(raw: str) -> str | None:
    return RE_PROFILE_UNSAFE.sub("_", str(raw or ""))[:64] or None


def cumulative_xp_for_level(target_level: int, base_level_xp: int = 100, level_xp_step: int = 100) -> int:
    return 0 if target_level <= 1 else sum(base_level_xp + (lvl - 1) * level_xp_step for lvl in range(1, target_level))


def calc_level_from_xp(xp: int, base_level_xp: int = 100, level_xp_step: int = 100) -> int:
    clamped, level, needed = max(0, int(xp)), 1, base_level_xp
    while clamped >= needed and level < 1000:
        level += 1
        needed += base_level_xp + (level - 1) * level_xp_step
    return level


def reconcile_xp_level(xp: int | None, level: int | None, base_level_xp: int = 100, level_xp_step: int = 100) -> tuple[int, int]:
    cur_xp, cur_lvl = max(0, int(xp or 0)), max(1, min(1000, int(level or 1)))
    if cur_lvl > 1:
        cur_xp = max(cur_xp, cumulative_xp_for_level(cur_lvl, base_level_xp, level_xp_step))
    return cur_xp, calc_level_from_xp(cur_xp, base_level_xp, level_xp_step)


def _to_int(val: Any) -> int | None:
    if val is None or isinstance(val, bool):
        return None
    if isinstance(val, (int, float)):
        return int(val) if math.isfinite(val) else None
    if not (s := strip_outer_quotes(str(val))):
        return None
    for conv in (int, float):
        try:
            num = conv(s)
            return int(num) if math.isfinite(num) else None
        except ValueError:
            pass
    return None


def merge_imported_records(records: list[ImportedRecord]) -> list[ImportedRecord]:
    by_auth: dict[str, ImportedRecord] = {}
    for rec in records:
        if (cur := by_auth.get(rec.auth_id)) is None:
            by_auth[rec.auth_id] = ImportedRecord(**vars(rec))
            continue
        if not cur.name and rec.name:
            cur.name = rec.name
        for field in (*STAT_FIELDS, "timestamp"):
            a, b = getattr(cur, field), getattr(rec, field)
            setattr(cur, field, b if a is None else (a if b is None else max(a, b)))
    return list(by_auth.values())


def _apply_kv_map(rec: ImportedRecord, kv: dict[str, Any]) -> bool:
    applied = False
    for raw_k, raw_v in kv.items():
        k = str(raw_k).strip().lower()
        canon = next((c for c, al in COL_ALIASES.items() if k == c or k in al), None)
        if canon == "name":
            if val := strip_outer_quotes(str(raw_v or "")):
                rec.name, applied = val, True
        elif canon in STAT_FIELDS:
            num = _to_int(raw_v)
            if num is None or num < 0:
                return False
            setattr(rec, canon, num)
            applied = True
    return applied


def _parse_nvault_entry(raw_key: str, raw_val: str, ts: int, stem: str, vault_format: str, fname: str, warnings: list[str]) -> ImportedRecord | None:
    k = strip_outer_quotes(raw_key)
    k_base, key_field = next(((k[: -len(s)], f) for s, f in KEY_SUFFIXES if k.lower().endswith(s)), (k, None))
    if not (auth_id := normalize_auth_id(k_base)):
        warnings.append(f"{fname}: skipped invalid AuthID key {raw_key!r}")
        return None
    if not raw_val:
        warnings.append(f"{fname}: empty value for {auth_id}")
        return None
    rec = ImportedRecord(auth_id=auth_id, timestamp=ts if ts > 0 else None)
    if key_field == "name" and vault_format in ("auto", "kv"):
        rec.name = strip_outer_quotes(raw_val)
        return rec
    if vault_format in ("auto", "json") and raw_val.startswith("{"):
        try:
            obj = json.loads(raw_val)
        except json.JSONDecodeError:
            obj = None
        if isinstance(obj, dict) and _apply_kv_map(rec, obj):
            return rec
        if vault_format == "json":
            warnings.append(f"{fname}: malformed JSON value for {auth_id}: {raw_val!r}")
            return None
    if vault_format in ("auto", "kv") and "=" in raw_val:
        pairs = [tok.split("=", 1) for tok in re.split(r"[\s;|,]+", raw_val) if "=" in tok]
        if pairs and _apply_kv_map(rec, dict(pairs)):
            return rec
        if vault_format == "kv":
            warnings.append(f"{fname}: malformed key=value payload for {auth_id}: {raw_val!r}")
            return None
    nums = [_to_int(strip_outer_quotes(t)) for t in re.split(r"[\s#|;,]+", raw_val) if t.strip()]
    if not nums or any(n is None or n < 0 for n in nums):
        warnings.append(f"{fname}: malformed numeric value for {auth_id}: {raw_val!r}")
        return None
    fmt, s_low = vault_format, stem.lower()
    if fmt == "auto":
        if len(nums) == 1:
            fmt = key_field if key_field in ("coins", "xp", "level", "name") else (
                "coins" if any(t in s_low for t in ("coin", "ec", "credit", "ammo", "ap"))
                else ("level" if any(t in s_low for t in ("level", "lvl")) else ("xp" if any(t in s_low for t in ("xp", "exp")) else "coins"))
            )
        else:
            fmt = ("xp_level" if any(t in s_low for t in ("level", "lvl", "xp", "exp")) else "coins_xp") if len(nums) == 2 else "coins_xp_level"
            if len(nums) == 2 and (msg := f"{fname}: auto-guessed 2-field format {fmt!r} (pass --vault-format xp_level or level_xp to confirm order)") not in warnings:
                warnings.append(msg)
    fields = VAULT_FMT_FIELDS.get(fmt)
    if not fields or len(nums) < len(fields):
        warnings.append(f"{fname}: value {raw_val!r} incompatible with format {fmt!r} for {auth_id}")
        return None
    for idx, field in enumerate(fields):
        setattr(rec, field, nums[idx])
    return rec


def parse_nvault(path: str | Path, vault_format: str = "auto") -> tuple[list[ImportedRecord], list[str]]:
    """Parse an AMXX nVault v2 binary file into normalized ImportedRecords."""
    p = Path(path)
    data = p.read_bytes()
    if len(data) < 10:
        raise ValueError(f"nVault file too short ({len(data)}B): {p}")
    magic, version, count = struct.unpack_from("<IHI", data, 0)
    if magic not in NVAULT_MAGICS or version not in NVAULT_VERSIONS:
        raise ValueError(f"Invalid nVault header (magic=0x{magic:08x}, version=0x{version:04x}) in {p}")
    records, warnings, offset = [], [], 10
    for idx in range(count):
        if offset + 7 > len(data):
            warnings.append(f"{p.name}: truncated entry header at record {idx}/{count}")
            break
        ts, klen, vlen = struct.unpack_from("<iBH", data, offset)
        offset += 7
        if offset + klen + vlen > len(data):
            warnings.append(f"{p.name}: truncated payload at record {idx}/{count}")
            break
        b_key, b_val = data[offset : offset + klen], data[offset + klen : offset + klen + vlen]
        offset += klen + vlen
        try:
            raw_key, raw_val = b_key.decode("utf-8"), b_val.decode("utf-8")
        except UnicodeDecodeError:
            raw_key, raw_val = b_key.decode("latin-1"), b_val.decode("latin-1")
        if rec := _parse_nvault_entry(raw_key.replace("\x00", ""), raw_val.replace("\x00", "").strip(), ts, p.stem, vault_format, p.name, warnings):
            records.append(rec)
    return merge_imported_records(records), warnings


def _validate_col_table(table: str | None, col_map: dict[str, str] | None) -> tuple[str | None, dict[str, str]]:
    clean = {k: v for k, v in (col_map or {}).items() if v}
    for k, v in clean.items():
        if not RE_SQL_IDENT.fullmatch(v):
            raise ValueError(f"Invalid SQL identifier for --col-{k}: {v!r}")
    if table is not None and not RE_SQL_IDENT.fullmatch(table):
        raise ValueError(f"Invalid SQL identifier for --table: {table!r}")
    return table, clean


def _resolve_col_map(columns: list[str], col_map: dict[str, str] | None) -> dict[str, str]:
    col_map, low, resolved = col_map or {}, {c.lower(): c for c in columns}, {}
    for canon, aliases in COL_ALIASES.items():
        if override := col_map.get(canon):
            if override.lower() in low:
                resolved[canon] = low[override.lower()]
        elif match := next((low[a] for a in aliases if a in low), None):
            resolved[canon] = match
    return resolved


def _row_to_record(row: dict[str, Any], mapping: dict[str, str], label: str, warnings: list[str]) -> ImportedRecord | None:
    if "auth" not in mapping:
        return None
    raw_auth = row.get(mapping["auth"])
    if not (auth_id := normalize_auth_id(raw_auth)):
        warnings.append(f"{label}: skipped invalid AuthID {raw_auth!r}")
        return None
    rec = ImportedRecord(auth_id=auth_id)
    if "name" in mapping and row.get(mapping["name"]) is not None:
        rec.name = strip_outer_quotes(str(row[mapping["name"]]))
    for field in (*STAT_FIELDS, "timestamp"):
        if field in mapping and row.get(mapping[field]) is not None:
            val = _to_int(row[mapping[field]])
            if val is None or val < 0:
                warnings.append(f"{label}: invalid {field}={row[mapping[field]]!r} for {auth_id}")
            else:
                setattr(rec, field, val)
    return rec


def parse_sqlite(path: str | Path, table: str | None = None, col_map: dict[str, str] | None = None) -> tuple[list[ImportedRecord], list[str]]:
    """Read player rows from a SQLite database in read-only URI mode."""
    p = Path(path).resolve()
    if not p.is_file():
        raise FileNotFoundError(f"SQLite file not found: {p}")
    table, clean_cols = _validate_col_table(table, col_map)
    records, warnings = [], []
    conn = sqlite3.connect(f"{p.as_uri()}?mode=ro", uri=True)
    try:
        all_tables = [r[0] for r in conn.execute("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name")]
        known = {t.lower(): i for i, t in enumerate(KNOWN_SQL_TABLES)}
        if table is not None:
            if table not in all_tables:
                raise ValueError(f"Table {table!r} not found in {p.name} (available: {all_tables})")
            candidates = [table]
        else:
            candidates = sorted((t for t in all_tables if t.lower() in known), key=lambda t: known[t.lower()]) + [t for t in all_tables if t.lower() not in known]
        matched = False
        for tbl in candidates:
            if table is None and matched and tbl.lower() not in known:
                break
            cols = [r[1] for r in conn.execute(f'PRAGMA table_info("{tbl}")')]
            mapping = _resolve_col_map(cols, clean_cols)
            if "auth" not in mapping or not (set(STAT_FIELDS) & set(mapping)):
                if table is not None:
                    raise ValueError(f"Table {tbl!r} missing required auth/stat columns (found {cols})")
                continue
            matched = True
            cur = conn.execute(f'SELECT * FROM "{tbl}"')
            names = [d[0] for d in cur.description]
            for raw_row in cur:
                if rec := _row_to_record(dict(zip(names, raw_row)), mapping, f"{p.name}:{tbl}", warnings):
                    records.append(rec)
        if not matched:
            raise ValueError(f"No compatible EZ/Rebuild player tables found in {p.name}")
    finally:
        conn.close()
    return merge_imported_records(records), warnings


def _extract_create_tables(sql_text: str) -> dict[str, list[str]]:
    tables, skip_kw = {}, ("PRIMARY", "KEY", "UNIQUE", "INDEX", "CONSTRAINT", "FOREIGN", "CHECK", "FULLTEXT")
    pat = re.compile(r"CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?[`\"]?([A-Za-z_][A-Za-z0-9_]*)[`\"]?\s*\(", re.I)
    for m in pat.finditer(sql_text):
        pos, depth, cols, start = m.end(), 1, [], m.end()
        while pos < len(sql_text) and depth > 0:
            if sq := RE_SQ_LITERAL.match(sql_text, pos):
                pos = sq.end()
                continue
            ch = sql_text[pos]
            depth += 1 if ch == "(" else (-1 if ch == ")" else 0)
            if (ch == "," and depth == 1) or (ch == ")" and depth == 0):
                if (part := sql_text[start:pos].strip()) and not part.upper().startswith(skip_kw):
                    cols.append(part.split()[0].strip('`"'))
                start = pos + 1
            pos += 1
        if cols:
            tables[m.group(1).lower()] = cols
    return tables


def _parse_sql_tuples(text: str, start: int) -> tuple[list[list[Any]], int]:
    rows: list[list[Any]] = []
    cur_row: list[Any] | None = None
    pos = start
    while pos < len(text) and (m := RE_SQL_TOKEN.match(text, pos)):
        pos = m.end()
        sq, lp, rp, _comma, semi, bare = m.groups()
        if lp:
            cur_row = []
        elif rp and cur_row is not None:
            rows.append(cur_row)
            cur_row = None
        elif cur_row is not None and sq is not None:
            cur_row.append(re.sub(r"\\(.)|''", lambda x: "'" if x.group(1) is None else x.group(1), sq[1:-1]))
        elif cur_row is not None and bare is not None:
            cur_row.append(None if bare.upper() == "NULL" else bare)
        elif semi or (cur_row is None and bare is not None):
            break
    return rows, pos


def parse_sql_dump(path: str | Path, table: str | None = None, col_map: dict[str, str] | None = None) -> tuple[list[ImportedRecord], list[str]]:
    """Parse CREATE TABLE + INSERT INTO statements from a MySQL/SQLite .sql dump."""
    p = Path(path)
    sql_text = p.read_text(encoding="utf-8", errors="replace")
    table, clean_cols = _validate_col_table(table, col_map)
    schema_cols = _extract_create_tables(sql_text)
    ins_pat = re.compile(
        r"INSERT\s+(?:IGNORE\s+)?INTO\s+(?:[`\"]?[A-Za-z_][A-Za-z0-9_]*[`\"]?\.)?"
        r"[`\"]?([A-Za-z_][A-Za-z0-9_]*)[`\"]?\s*(?:\(([^)]*)\))?\s*VALUES\s*", re.I,
    )
    records, warnings, pos = [], [], 0
    while (m := ins_pat.search(sql_text, pos)) is not None:
        tbl = m.group(1)
        explicit = [c.strip().strip('`"') for c in m.group(2).split(",")] if m.group(2) else None
        rows, next_pos = _parse_sql_tuples(sql_text, m.end())
        pos = max(next_pos, m.end() + 1)
        if table is not None and tbl.lower() != table.lower():
            continue
        if not (cols := explicit or schema_cols.get(tbl.lower())):
            warnings.append(f"{p.name}:{tbl}: missing column list for INSERT")
            continue
        mapping = _resolve_col_map(cols, clean_cols)
        if "auth" not in mapping or not (set(STAT_FIELDS) & set(mapping)):
            continue
        for values in rows:
            if len(values) != len(cols):
                warnings.append(f"{p.name}:{tbl}: row column count mismatch ({len(values)} vs {len(cols)})")
            elif rec := _row_to_record(dict(zip(cols, values)), mapping, f"{p.name}:{tbl}", warnings):
                records.append(rec)
    return merge_imported_records(records), warnings


def parse_csv(path: str | Path, col_map: dict[str, str] | None = None) -> tuple[list[ImportedRecord], list[str]]:
    """Parse comma-, semicolon-, or tab-delimited player progression CSV exports."""
    p, records, warnings = Path(path), [], []
    with p.open("r", encoding="utf-8-sig", newline="") as fh:
        if not (first_line := fh.readline()):
            return [], warnings
        fh.seek(0)
        reader = csv.DictReader(fh, delimiter=max((",", ";", "\t"), key=lambda d: first_line.count(d)))
        if not reader.fieldnames:
            return [], warnings
        mapping = _resolve_col_map([str(f).strip() for f in reader.fieldnames], col_map)
        if "auth" not in mapping:
            raise ValueError(f"CSV {p.name} missing recognizable SteamID/AuthID column: {reader.fieldnames}")
        for idx, row in enumerate(reader, start=2):
            if rec := _row_to_record({str(k).strip(): v for k, v in row.items() if k is not None}, mapping, f"{p.name}:L{idx}", warnings):
                records.append(rec)
    return merge_imported_records(records), warnings


def make_default_profile(profile_id: str, auth_id: str, name: str, ts: int | None, starting_credits: int = 20) -> dict[str, Any]:
    now = int(ts) if ts and ts > 0 else int(datetime.now().timestamp())
    ckeys = ("escapes", "bossKills", "bossDamage", "infects", "bestRoundInfects", "kills", "headshots", "assists", "totalDamage", "materiaCasts", "laserSurvivals")
    return {
        "schemaVersion": 1, "profileId": profile_id, "authIds": [auth_id], "lastName": name or "Player", "createdAt": now, "lastSeenAt": now,
        "playtimeSec": 0, "lang": "", "account": {"username": "", "salt": "", "passHash": "", "kdf": "", "iterations": 0, "tokenHashes": []},
        "economy": {"credits": max(0, int(starting_credits)), "xp": 0, "level": 1}, "featsUnlocked": [], "extensions": {},
        "rpg": {"humanAllocated": ["h_start"], "zombieAllocated": ["z_start"], "bonusHumanSp": 0, "bonusZombieSp": 0},
        "career": dict.fromkeys(ckeys, 0) | {"mapEscapes": {}, "bossKillsByPreset": {}},
    }


def _atomic_write_json(path: Path, data: Any) -> None:
    tmp = path.with_name(f"{path.name}.tmp.{os.getpid()}")
    tmp.write_text(json.dumps(data, indent=2) + "\n", encoding="utf-8")
    os.replace(tmp, path)


def _warn_xp_lift(warnings: list[str] | None, auth_id: str, raw_xp: int | None, xp: int, lvl: int) -> None:
    if warnings is not None and raw_xp is not None and ((raw_xp > 0 and xp > max(raw_xp * 2, raw_xp + 1000)) or (raw_xp == 0 and xp >= 10000)):
        warnings.append(f"{auth_id}: reconciled XP lifted {raw_xp} -> {xp} for level {lvl} (verify --vault-format xp_level vs level_xp)")
def _apply_record(rec: ImportedRecord, existing: dict[str, Any] | None, strategy: str, coins_scale: float,
                  max_credits: int, starting_credits: int, base_level_xp: int, level_xp_step: int,
                  warnings: list[str] | None = None) -> tuple[str, dict[str, Any] | None]:
    imp_c = min(max_credits, max(0, int(round(rec.coins * coins_scale)))) if rec.coins is not None else None
    if existing is None:
        pid = sanitize_profile_id(rec.auth_id.lower())
        assert pid is not None
        prof = make_default_profile(pid, rec.auth_id, rec.name, rec.timestamp, starting_credits)
        xp, lvl = reconcile_xp_level(rec.xp, rec.level, base_level_xp, level_xp_step)
        _warn_xp_lift(warnings, rec.auth_id, rec.xp, xp, lvl)
        prof["economy"] = {"credits": imp_c if imp_c is not None else max(0, int(starting_credits)), "xp": xp, "level": lvl}
        for ckey in ("escapes", "kills", "infects"):
            if (val := getattr(rec, ckey)) is not None:
                prof["career"][ckey] = max(0, val)
        return "created", prof
    if strategy == "skip":
        return "skipped", None
    if strategy not in ("max", "overwrite"):
        raise ValueError(f"Unsupported strategy: {strategy}")
    prof = json.loads(json.dumps(existing))
    if rec.auth_id not in prof.setdefault("authIds", []):
        prof["authIds"].append(rec.auth_id)
    eco = prof.setdefault("economy", {"credits": starting_credits, "xp": 0, "level": 1})
    cur_c, cur_xp, cur_lvl = max(0, int(eco.get("credits", 0) or 0)), max(0, int(eco.get("xp", 0) or 0)), max(1, int(eco.get("level", 1) or 1))
    career, is_max = prof.setdefault("career", {}), strategy == "max"
    eco["credits"] = (max(cur_c, imp_c) if is_max else imp_c) if imp_c is not None else cur_c
    t_xp = max(cur_xp, rec.xp or 0) if is_max else (rec.xp if rec.xp is not None else (0 if rec.level is not None else cur_xp))
    t_lvl = max(cur_lvl, rec.level or 1) if is_max else (rec.level if rec.level is not None else (1 if rec.xp is not None else cur_lvl))
    eco["xp"], eco["level"] = reconcile_xp_level(t_xp, t_lvl, base_level_xp, level_xp_step)
    if rec.xp is not None:
        _warn_xp_lift(warnings, rec.auth_id, t_xp, eco["xp"], eco["level"])
    if rec.name and (not is_max or not prof.get("lastName") or prof.get("lastName") == "Player"):
        prof["lastName"] = rec.name
    for ckey in ("escapes", "kills", "infects"):
        if (val := getattr(rec, ckey)) is not None:
            career[ckey] = max(int(career.get(ckey, 0) or 0), val) if is_max else max(0, val)
    prof["lastSeenAt"] = max(int(prof.get("lastSeenAt", 0) or 0), int(rec.timestamp or 0), int(datetime.now().timestamp()))
    return "merged", prof


def _index_profile(index: dict[str, dict[str, str]], prof: dict[str, Any], pid: str) -> None:
    for aid in prof.get("authIds") or []:
        index["byAuthId"][aid] = pid
    acc = prof.get("account") or {}
    if uname := str(acc.get("username") or "").strip().lower():
        index["byUsername"][uname] = pid
    for tok in acc.get("tokenHashes") or []:
        if tok:
            index["byTokenHash"][tok] = pid
    if lan := str(prof.get("lanName") or "").strip().lower():
        index["byLanName"][lan] = pid

def _backup_existing(output_dir: Path, backup_root: Path) -> str | None:
    if not (existing_json := sorted(p for p in output_dir.glob("*.json") if p.is_file())):
        return None
    stamp = datetime.now().strftime("pre_migrate_%Y%m%d_%H%M%S")
    dest, suffix = backup_root / stamp, 2
    while dest.exists():
        dest, suffix = backup_root / f"{stamp}_{suffix}", suffix + 1
    dest.mkdir(parents=True, exist_ok=False)
    for sf in existing_json:
        shutil.copy2(sf, dest / sf.name)
    return str(dest)

def migrate_profiles(
    inputs: list[Path], output_dir: Path, backup_dir: Path | None = None, fmt: str = "auto",
    strategy: str = "skip", dry_run: bool = False, coins_scale: float = 1.0, max_credits: int = 100000,
    starting_credits: int = 20, base_level_xp: int = 100, level_xp_step: int = 100,
    vault_format: str = "auto", table: str | None = None, col_map: dict[str, str] | None = None,
) -> dict[str, Any]:
    """Import records from all inputs and create/merge ReZE Schema v1 profiles."""
    if not math.isfinite(coins_scale) or coins_scale < 0:
        raise ValueError(f"--coins-scale must be a finite non-negative float (got {coins_scale})")
    ext_map = {".vault": "nvault", ".db": "sqlite", ".sqlite": "sqlite", ".sqlite3": "sqlite", ".sql": "sql", ".csv": "csv"}
    parsers = {"nvault": lambda s: parse_nvault(s, vault_format=vault_format), "sqlite": lambda s: parse_sqlite(s, table=table, col_map=col_map),
               "sql": lambda s: parse_sql_dump(s, table=table, col_map=col_map), "csv": lambda s: parse_csv(s, col_map=col_map)}
    raw_records, warnings = [], []
    for src in inputs:
        in_fmt = ext_map.get(src.suffix.lower(), "") if fmt == "auto" else fmt
        if in_fmt not in parsers:
            raise ValueError(f"Unsupported or unknown format {in_fmt!r} for {src}; pass --format explicitly")
        recs, warns = parsers[in_fmt](src)
        raw_records.extend(recs)
        warnings.extend(warns)
    merged_records = merge_imported_records(raw_records)
    index: dict[str, dict[str, str]] = {"byAuthId": {}, "byUsername": {}, "byTokenHash": {}, "byLanName": {}}
    existing_profiles: dict[str, dict[str, Any]] = {}
    if output_dir.is_dir():
        if (idx_path := output_dir / "_index.json").is_file():
            loaded_idx = json.loads(idx_path.read_text(encoding="utf-8"))
            for k in index:
                if isinstance(loaded_idx.get(k), dict):
                    index[k].update(loaded_idx[k])
        for pf in sorted(output_dir.glob("*.json")):
            if pf.name != "_index.json":
                prof = json.loads(pf.read_text(encoding="utf-8"))
                pid = prof.get("profileId") or pf.stem
                existing_profiles[pid] = prof
                _index_profile(index, prof, pid)
    pending, counts = {}, {"parsed": len(merged_records), "created": 0, "merged": 0, "skipped": 0}
    for rec in merged_records:
        eid = index["byAuthId"].get(rec.auth_id) or sanitize_profile_id(rec.auth_id.lower())
        action, updated = _apply_record(rec, existing_profiles.get(eid) if eid else None, strategy, coins_scale,
                                        max_credits, starting_credits, base_level_xp, level_xp_step, warnings)
        counts[action] += 1
        if updated is not None:
            pending[updated["profileId"]] = updated
    backup_created: str | None = None
    if not dry_run and pending:
        output_dir.mkdir(parents=True, exist_ok=True)
        backup_created = _backup_existing(output_dir, backup_dir or (output_dir.parent / "profiles_backups"))
        for pid, prof in pending.items():
            _atomic_write_json(output_dir / f"{pid}.json", prof)
            existing_profiles[pid] = prof
        for pid, prof in existing_profiles.items():
            _index_profile(index, prof, pid)
        _atomic_write_json(output_dir / "_index.json", index)
    return {
        "dry_run": dry_run, "strategy": strategy, "output_dir": str(output_dir), "backup_dir": backup_created, **counts,
        "total_credits": sum(int(p["economy"]["credits"]) for p in pending.values()),
        "total_xp": sum(int(p["economy"]["xp"]) for p in pending.values()),
        "max_level": max((int(p["economy"]["level"]) for p in pending.values()), default=0),
        "warnings_count": len(warnings), "warnings": warnings,
    }

def build_parser() -> argparse.ArgumentParser:
    p = argparse.ArgumentParser(description="Zero-wipe Escapers-Zone & Rebuild 1.3 profile importer for ReZE.")
    p.add_argument("-i", "--input", action="append", required=True, help="Input (.vault/.db/.sql/.csv); repeatable")
    p.add_argument("-f", "--format", default="auto", choices=("auto", "nvault", "sqlite", "sql", "csv"))
    p.add_argument("-o", "--output", default="addons/reze/data/profiles", help="Target ReZE profiles directory")
    for opt in ("--backup-dir", "--core-config", "--table"): p.add_argument(opt, default=None)
    p.add_argument("--strategy", default="skip", choices=("skip", "max", "overwrite"))
    p.add_argument("--dry-run", action="store_true")
    p.add_argument("--json-report", action="store_true")
    p.add_argument("--coins-scale", type=float, default=1.0)
    for opt in ("--max-credits", "--base-level-xp", "--level-xp-step"): p.add_argument(opt, type=int, default=None)
    p.add_argument("--vault-format", default="auto", choices=("auto", *VAULT_FMT_FIELDS.keys(), "json", "kv"))
    for field in ("auth", "name", *STAT_FIELDS): p.add_argument(f"--col-{field}", dest=f"col_{field}", default=None)
    return p

def main(argv: list[str] | None = None) -> int:
    args = build_parser().parse_args(argv)
    eco = {"max_credits": 100000, "starting_credits": 20, "base_level_xp": 100, "level_xp_step": 100}
    if args.core_config:
        cfg_eco = json.loads(Path(args.core_config).read_text(encoding="utf-8")).get("economy") or {}
        xp_cfg = cfg_eco.get("xp") or {}
        eco.update({k: int(cfg_eco.get(k, eco[k])) for k in ("max_credits", "starting_credits")} | {k: int(xp_cfg.get(k, eco[k])) for k in ("base_level_xp", "level_xp_step")})
    for k in ("max_credits", "base_level_xp", "level_xp_step"):
        if (val := getattr(args, k)) is not None: eco[k] = val
    col_map = {f: getattr(args, f"col_{f}") for f in ("auth", "name", *STAT_FIELDS) if getattr(args, f"col_{f}")}
    report = migrate_profiles(
        inputs=[Path(p) for p in args.input], output_dir=Path(args.output),
        backup_dir=Path(args.backup_dir) if args.backup_dir else None, fmt=args.format, strategy=args.strategy,
        dry_run=args.dry_run, coins_scale=args.coins_scale, vault_format=args.vault_format,
        table=args.table, col_map=col_map or None, **eco,
    )
    if args.json_report:
        print(json.dumps(report, indent=2))
    else:
        print(f"[migrate_ez_profiles] {'DRY-RUN' if report['dry_run'] else 'APPLY'} ({report['strategy']}): "
              f"parsed={report['parsed']} created={report['created']} merged={report['merged']} skipped={report['skipped']} "
              f"total_credits={report['total_credits']} total_xp={report['total_xp']} max_level={report['max_level']} "
              f"warnings={report['warnings_count']}")
        if report["backup_dir"]:
            print(f"[migrate_ez_profiles] backup={report['backup_dir']}")
        for w in report["warnings"]:
            print(f"[WARN] {w}", file=sys.stderr)
    return 0

if __name__ == "__main__":
    raise SystemExit(main())
