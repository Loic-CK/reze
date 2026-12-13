# Spec: Ops Hardening & Rebuild-1.3-EOL Positioning (`ops-eol-positioning`)

- **Milestone:** `v3.0.0-beta.3`
- **Horizon:** `present-proof`
- **Area:** `ops`
- **Playtest Required:** No (config/docs/website + automated test verification)

---

## 1. Goal & Market Signal

The December 2026 CS 1.6 Zombie Escape ecosystem report highlights two immediate, high-leverage gaps that require zero C++ runtime risk:

1. **Rebuild v1.3 End-of-Life vacuum (Jan 31, 2026):** Operators are being pushed toward closed-source `$40` `.amxx` packs with recurring backdoor fears. ReZE is MIT-licensed, auditable, actively maintained, and already ships `reze_ez_amxx_i386.so` (185+ EZ/Rebuild natives), but `README.md` and `reze-website` do not yet lead with this narrative.
2. **Real-world 2026 operations baseline:** Non-Steam players are the majority, requiring `ReUnion` + `ReVoice` (Opus ↔ Speex) so Steam and Non-Steam teammates hear escape callouts. Competitive L7 A2S DDoS floods empty lobbies in 60 seconds, and IP changes destroy server concurrency. `configs/server.cfg.example` currently omits `sv_filterban 1` and ReVoice guidance.

## 2. Non-Goals

- Do **not** bundle proprietary or third-party Non-Steam binaries (`reunion`, `revoice`) directly in Git.
- Do **not** change C++ runtime binaries or bump `VERSION`.
- Do **not** rewrite `reze-website` visual layout; update copy/messaging and docs cleanly.

## 3. Affected Files & Config/Schema Impact

- `configs/server.cfg.example`: add `sv_filterban 1` and concise ReVoice/ReUnion comments matching `scripts/install/_config.py`.
- `scripts/install/_config.py`: add `sv_filterban 1` to generated `server.cfg` (preserving exact parity with `server.cfg.example`).
- `docs/OPERATIONS.md`: add an explicit **Production Hardening (2026)** section covering ReUnion + ReVoice bidirectional voice checks, always-on GoldSrc DDoS scrubbing (L3/L4/L7 A2S), and IP stability.
- `docs/MIGRATION_AMXX.md`: add a short **Migrating off EOL Zombie Escape Rebuild v1.3** callout.
- `README.md`: sharpen the hero/Why ReZE positioning around MIT open-source trust, post-Rebuild-1.3-EOL succession, and built-in retention (YaPB dead-hour seeding, Free-VIP Happy Hours, Discord webhooks).
- `tests/test_installer.py` / config parity tests: verify `sv_filterban 1` parity between `server.cfg.example` and `_config.py`.
- `reze-website/src/data/reze.ts` (coordinated follow-up MR in `reze-website`): align hero/comparison messaging.

## 4. Implementation Plan

1. Add `sv_filterban 1` under the ReHLDS anti-flood block in `configs/server.cfg.example` and `scripts/install/_config.py`, plus a unit test assertion for parity.
2. Document ReUnion + ReVoice (Opus ↔ Speex voice transcoding verification), always-on GoldSrc DDoS mitigation, and IP-stability warnings in `docs/OPERATIONS.md`.
3. Update `README.md` and `docs/MIGRATION_AMXX.md` to position ReZE directly as the auditable MIT successor to EOL Zombie Escape Rebuild v1.3 while highlighting the optional `reze_ez_amxx_i386.so` bridge.
4. Update `CHANGELOG.md` under `## [Unreleased]`.

## 5. Automated Verification (`AGENTS.md §3`)

- `./scripts/gitops-check.sh --skip-build`
- `python3 -m unittest discover -s tests -p "test_*.py"`
- Confirm `server.cfg.example` and `scripts/install/_config.py` remain at exact cvar parity.

## 6. Human Playtest Gate

- Not required (no gameplay or binary behavior changes). Review copy accuracy in MR diff.
