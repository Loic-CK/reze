# Spec: Cosmetic VIP and EU operator transparency (`cosmetic-vip-eu-toolkit`)

- **Milestone:** `v3.1.0`
- **Horizon:** `future-proof`
- **Area:** `js`
- **GitLab:** #14
- **Playtest Required:** Yes

---

## 1. Goal

After GA, let operators recognize supporters with clearly disclosed, optional cosmetics and separately disclosed admission reservations. Keep every player's combat and progression rules identical.

## 2. Non-Goals

No stat buffs, XP/AP or quest bonuses, extra equipment, privileged shop access, discounts, lootboxes, paid randomness, fake scarcity, dark patterns, payment processing or automatic billing. No guarantee of legal compliance.

## 3. Affected Files

- `configs/reze/retention.json`, `native/scripts/core/config_schemas.js`, `configs/schemas/{retention,map}.schema.json`, `configs/reze/nextclient.json`, `configs/reze/weapons.json`, `configs/users.ini.example` and `configs/reze/lang/{en,es,pt,tr,ro,fr}.json`.
- Under `native/scripts/`, extend `addons/retention.js` with `addons/retention/cosmetics.js`. Integrate with `addons/retention/happy_hour.js`, `addons/nextclient.js`, `addons/custom_weapons/skins.js`, `modules/admin.js`, `modules/admin/permissions.js` and `modules/shop.js`.
- New operator guide `docs/COSMETIC_VIP_EU.md`. Extend `tests/{retention,nextclient,custom_weapons}_test.mjs` and their Python wrappers.

## 4. Implementation Plan

1. Add `retention.cosmetic_vip` within the retention domain (top-level `cosmetic_vip` in the file). Default `enabled`, `chat_tag`, `trail` and `skins` to false, `donor_flag` to empty and `reserved_slots` to 0. Require one dedicated unused custom access letter, for example `s` after auditing all admin, class and shop gates. Reject collisions, including super/admin permissions, on startup and reload. Disable donor perks and log the conflicting source.
2. Document `"<identity>" "<password>" "<accessFlags>" "<connectionFlags>"` in server-local `addons/reze/configs/users.ini` and AMXX precedence. Use authenticated SteamID entries (connection flag `c`), never publish credentials. Add a narrow static entitlement query to the permissions module using matched access flags and verified identity. Never infer payment from a name, IP, admin status, any nonempty host flags, or merged `getEffectiveUserFlags`.
3. All three dynamic Free-VIP sources ship with `t`: `happy_hour.windows[].free_vip_flags`, `discord.link.free_vip_flags` (`configs/reze/retention.json`, `native/scripts/addons/discord/link.js`), and NextClient `verified_free_vip_flags`. Keep filtered dynamic grants (`bopqrst`) separate. Check every configured window even when inactive. For legacy donor `t`, clear or remap all three dynamic sources in local overlays before enabling. Preserve public Happy Hour multipliers independently. Never derive donor perks from provider union or change `bonus_xp_mult`.
4. Extend `/vipstatus` with localized source, available perks, duration if known and opt-out controls. Register through the command registry. Use fixed, sanitized tags distinct from staff. Limit rate-bounded trails to noncompetitive waiting time, with viewer opt-out. Allow only visually equivalent skins with unchanged silhouettes, animations and visibility. Recheck on equip and profile restore. Add a distinct donor skin gate because existing `vip_only` accepts admins, dynamic `t` and host flags. Leave shop costs, limits, level and flag checks untouched. Audit all equipped items for gameplay differences.
5. Treat reservations as admission only. For capacity C validate 0 ≤ reserved_slots < C, cap public admissions at C minus reservations and admit authenticated donors up to C. Require an authenticated pre-admission hook or operator-managed queue that enforces this policy. If unavailable, disable and hide reservations with a diagnostic. Never evict connected players or grant team priority. Do not equate dynamic `b` with a paid reservation.
6. Revalidate on reload, revocation, provider change and reconnect. Clear effects and stale choices immediately, verify user ID before delayed work and release commands, hooks and timers in cleanup. No per-tick flag scans or remote entitlement lookups.

**EU Digital Fairness Act transparency checklist for the guide**

- [ ] Review the [European Commission's Digital Fairness Act page](https://commission.europa.eu/law/law-topic/consumer-protection-law/digital-fairness-act_en) and applicable national consumer rules before launch. Record review date and distinguish proposals from binding requirements.
- [ ] Publish operator identity, contact, exact perks, public alternatives, slot limits, total real-money price including taxes, duration, renewal terms and any client limitations before purchase.
- [ ] Require affirmative consent. Protect minors, avoid targeting vulnerable players and prohibit pressure timers, disguised ads, preselected purchases and misleading scarcity.
- [ ] Provide receipts, accessible cancellation, withdrawal and refund instructions, complaint handling and a data retention notice. Test removal and keep dated copies of offers.

## 5. Automated Verification

Exercise unauthenticated, regular, admin, Free-VIP from each source, overlapping windows, donor and combined accounts. Reject collisions and stale restored skins. Compare stats, inventory, XP/AP, quest progress, shop results and damage under identical public conditions. Assert opt-outs, revocation, reload and slot reuse, queue boundaries at C−1 and C with one reservation, no eviction and safe disabled behavior without admission support.

Run after implementation. Run each server scenario separately on isolated port 27099.
Require zero FAIL and zero `[ReZE-JS ERROR]` lines.

```bash
python3 -B scripts/generate_config_schemas.py
./scripts/deploy.sh --clean
./scripts/gitops-check.sh --skip-build
python3 -m unittest discover -s tests -p "test_*.py"
FASTDL=0 ./tests/run_server_test.sh tests/reze_native_standalone.scenario
FASTDL=0 ./tests/run_server_test.sh tests/reze_native_jurassicpark4.scenario
FASTDL=0 ./tests/run_server_test.sh tests/reze_native_phase_a.scenario
FASTDL=0 ./tests/run_server_test.sh tests/reze_native_hot_reload.scenario
```

## 6. Human Playtest Gate

- Join on 27099 as a donor, Free-VIP and ordinary player. Verify status, tags, trail visibility, cosmetic fallback, equal combat and shop outcomes. Revoke mid-session, reload and reconnect.
- Test full capacity and the unsupported queue case. Have an operator follow the guide from disclosure through cancellation and sign off the checklist before enabling paid offers.
