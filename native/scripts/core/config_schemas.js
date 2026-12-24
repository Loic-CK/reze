/**
 * ReZE Native — Configuration Domain & Entry Schemas (`core/config_schemas.js`)
 *
 * Extracted from `core/config_validation.js` to keep validation logic and schema
 * definitions modular and cleanly under the 700-line file-size target.
 */

export const number = (options = {}) => ({ type: "number", ...options });
export const integer = (options = {}) => ({ type: "number", integer: true, ...options });
export const boolean = () => ({ type: "boolean" });
export const string = (options = {}) => ({ type: "string", ...options });
export const object = (properties = {}) => ({ type: "object", properties });
export const record = (value) => ({ type: "object", values: value });
export const array = (items = null, options = {}) => ({ type: "array", items, ...options });

const optionalString = () => string();
export const positiveNumber = () => number({ minExclusive: 0 });
export const nonNegativeNumber = () => number({ min: 0 });
export const nonNegativeInteger = () => integer({ min: 0 });
export const probability = () => number({ min: 0, max: 1 });

const classEntrySchema = object({
  key: string({ nonEmpty: true, required: true }),
  name: string({ nonEmpty: true, required: true }),
  desc: optionalString(),
  team: string({ oneOf: ["human", "zombie"], required: true }),
  role: string({ nonEmpty: true, required: true }),
  health: { ...positiveNumber(), required: true },
  armor: { ...nonNegativeNumber(), required: true },
  speed: { ...positiveNumber(), required: true },
  gravity: { ...nonNegativeNumber(), required: true },
  knockback_res: { ...nonNegativeNumber(), required: true },
  damage_mult: { ...nonNegativeNumber(), required: true },
  model: string({ nonEmpty: true, required: true }),
  claw_vmodel: string(),
  claw_pmodel: string(),
  flags: string(),
});

const weaponEntrySchema = object({
  key: string({ nonEmpty: true, required: true }),
  name: string({ nonEmpty: true, required: true }),
  weapon: string({ pattern: /^weapon_/, required: true }),
  bpammo: integer({ min: 1, required: true }),
  knockback: { ...positiveNumber(), required: true },
});

const customWeaponEntrySchema = object({
  key: string({ nonEmpty: true, required: true }),
  name: string({ nonEmpty: true, required: true }),
  base_weapon: string({ pattern: /^weapon_/, required: true }),
  damage_mult: positiveNumber(),
  knockback_mult: nonNegativeNumber(),
  bpammo: nonNegativeInteger(),
  cost: nonNegativeNumber(),
  alt_fire: string(),
  alt_cooldown: nonNegativeNumber(),
  enabled: boolean(),
  view_model: string(),
  world_model: string(),
  view_body: nonNegativeInteger(),
  skin: nonNegativeInteger(),
});

const weaponSkinEntrySchema = object({
  key: string({ nonEmpty: true, required: true }),
  name: string({ nonEmpty: true, required: true }),
  weapon: string({ pattern: /^weapon_/, required: true }),
  view_model: string(),
  world_model: string(),
  view_body: nonNegativeInteger(),
  skin: nonNegativeInteger(),
  vip_only: boolean(),
  min_level: nonNegativeInteger(),
  enabled: boolean(),
});

const itemOverrideSchema = object({
  enabled: { ...boolean(), required: true },
  cost: { ...nonNegativeNumber(), required: true },
  cooldown: { ...nonNegativeNumber(), required: true },
  limit_per_round: { ...nonNegativeInteger(), required: true },
  limit_per_map: { ...nonNegativeInteger(), required: true },
  limit_global_round: { ...nonNegativeInteger(), required: true },
});

const rpgNodeSchema = object({
  id: string({ nonEmpty: true, required: true }),
  kind: string({ oneOf: ["hub", "core", "notable", "keystone"], required: true }),
  x: number({ required: true }),
  y: number({ required: true }),
  cost: { ...nonNegativeNumber(), required: true },
  reqLevel: number({ min: 1 }),
  edges: { ...array(string({ nonEmpty: true, required: true })), required: true },
  stats: { ...record(number()), required: true },
  reqFeat: string(),
});

const precacheSchema = object({
  enabled: boolean(),
  log_actions: boolean(),
  block_models: array(string()),
  block_sounds: array(string()),
  block_generic: array(string()),
  replace_models: record(string()),
  replace_sounds: record(string()),
  replace_generic: record(string()),
});

const stripperModifyEntrySchema = object({
  match: { ...record(string()), required: true },
  delete: array(string({ nonEmpty: true })),
  replace: record(string()),
  insert: record(string()),
});

const stripperSchema = object({
  enabled: boolean(),
  log_actions: boolean(),
  filter: array(record(string())),
  modify: array(stripperModifyEntrySchema),
  add: array(record(string())),
});

const questPoolEntrySchema = object({
  id: string({ nonEmpty: true, required: true }),
  name: string({ nonEmpty: true, required: true }),
  metric: string({ nonEmpty: true, required: true }),
  target: { ...positiveNumber(), required: true },
  reward_ap: nonNegativeNumber(),
  reward_xp: nonNegativeNumber(),
});

const happyHourWindowSchema = object({
  id: string({ nonEmpty: true, required: true }),
  name: string({ nonEmpty: true, required: true }),
  days: array(integer({ min: 0, max: 6 })),
  start_hour: number({ min: 0, max: 24 }),
  end_hour: number({ min: 0, max: 24 }),
  free_vip_flags: string(),
  xp_mult: positiveNumber(),
  ap_mult: positiveNumber(),
});

const retentionSchema = object({
  quests: object({
    enabled: boolean(),
    daily_count: nonNegativeInteger(),
    weekly_count: nonNegativeInteger(),
    notify_progress: boolean(),
    daily_pool: array(questPoolEntrySchema),
    weekly_pool: array(questPoolEntrySchema),
  }),
  happy_hour: object({
    enabled: boolean(),
    timezone_offset_hours: number({ min: -12, max: 14 }),
    announce: boolean(),
    windows: array(happyHourWindowSchema),
  }),
  discord: object({
    enabled: boolean(),
    server_name: string(),
    events: object({
      map_start: boolean(),
      escape_win: boolean(),
      boss_kill: boolean(),
      happy_hour: boolean(),
      admin_alert: boolean(),
      player_report: boolean(),
    }),
    cooldown_seconds: nonNegativeNumber(),
    max_queue_files: integer({ min: 1 }),
    report: object({
      enabled: boolean(),
      cooldown_seconds: nonNegativeNumber(),
      min_reason_len: integer({ min: 1 }),
      max_reason_len: integer({ min: 8, max: 512 }),
      history_window_sec: nonNegativeNumber(),
      max_history_entries: integer({ min: 1, max: 50 }),
    }),
    link: object({
      enabled: boolean(),
      code_ttl_seconds: integer({ min: 30, max: 86400 }),
      code_length: integer({ min: 6, max: 32 }),
      free_vip_flags: string(),
    }),
  }),
});

const nextclientHudSpriteSchema = object({
  enabled: boolean(),
  channel: nonNegativeInteger(),
  sprite: string(),
  x: number(),
  y: number(),
  scale_x: nonNegativeNumber(),
  scale_y: nonNegativeNumber(),
  alpha: number({ min: 0, max: 255 }),
  render_mode: integer({ min: 0, max: 5 }),
});

const nextclientPrivateAssetSchema = object({
  path: string({ nonEmpty: true, required: true }),
  ncl_path: string({ nonEmpty: true, required: true }),
  replace: boolean(),
});

const nextclientSchema = object({
  enabled: boolean(),
  welcome_message: boolean(),
  bonus_xp_mult: nonNegativeNumber(),
  verified_free_vip_flags: string(),
  hwid_bans_enabled: boolean(),
  cvar_sandbox: record(string()),
  boss_hud_sprite: nextclientHudSpriteSchema,
  materia_hud_sprite: nextclientHudSpriteSchema,
  private_assets: array(nextclientPrivateAssetSchema),
});

export const rootConfigSchema = object({
  core: object({
    min_players: integer({ min: 1 }),
    warmup_seconds: nonNegativeNumber(),
    round_end_delay: nonNegativeNumber(),
    first_zombie_ratio: probability(),
    first_zombie_min: integer({ min: 1 }),
    first_zombie_max: integer({ min: 1 }),
    default_human_hp: positiveNumber(),
    default_human_armor: nonNegativeNumber(),
    default_zombie_hp: positiveNumber(),
    default_first_zombie_hp: positiveNumber(),
    countdown_sounds: boolean(),
    auto_join_team: boolean(),
    block_team_change: boolean(),
    disable_cs_buyzone: boolean(),
    sounds: object({
      infect: string(),
      humanize: string(),
      countdown_blip: string(),
      escape_win: string(),
      zombie_win: string(),
    }),
  }),
  round: object({
    countdown_seconds: positiveNumber(),
    freeze_until_seconds: nonNegativeNumber(),
  }),
  modes: object({
    special_enabled: boolean(),
    classic: object({
      first_zombie_ratio: probability(),
      min_first: integer({ min: 1 }),
      max_first: integer({ min: 1 }),
    }),
    multi: object({
      first_zombie_ratio: probability(),
      min_first: integer({ min: 1 }),
      max_first: integer({ min: 1 }),
    }),
    nemesis: object({
      base_hp: positiveNumber(),
      hp_per_human: nonNegativeNumber(),
      speed_mul: positiveNumber(),
      gravity_mul: positiveNumber(),
      kb_mul: positiveNumber(),
    }),
    lowgrav: object({
      gravity_scale: positiveNumber(),
      speed_mul: positiveNumber(),
    }),
  }),
  movement: object({
    human_double_jump: boolean(),
    double_jump_velocity: number(),
    double_jump_max_air: nonNegativeInteger(),
    air_accelerate: nonNegativeNumber(),
    fast_bhop: boolean(),
    no_jump_slowdown: boolean(),
    bhop_max_speed: nonNegativeNumber(),
  }),
  infection: object({
    first_zombie_spawn_mode: string({ oneOf: ["teleport_spawn", "in_place_freeze"] }),
    first_zombie_freeze_seconds: nonNegativeNumber(),
  }),
  weapons: object({
    infinite_clip: boolean(),
    infinite_bpammo: boolean(),
    auto_open_menu: boolean(),
    one_equip_per_round: boolean(),
    primary: array(weaponEntrySchema),
    secondary: array(weaponEntrySchema),
    knockback: record(positiveNumber()),
    custom_weapons: array(customWeaponEntrySchema),
    skins: array(weaponSkinEntrySchema),
  }),
  classes: object({
    model_batch_per_tick: integer({ min: 1, max: 32 }),
    allow_menu: boolean(),
    default_human: string(),
    default_zombie: string(),
    default_first_zombie: string(),
    default_boss: string(),
    humans: array(classEntrySchema),
    zombies: array(classEntrySchema),
  }),
  items: object({
    overrides: record(itemOverrideSchema),
  }),
  combat: object({
    block_friendly_fire: boolean(),
    block_pre_active_damage: boolean(),
    knockback: object({
      enabled: boolean(),
      base_scale: nonNegativeNumber(),
      reference_damage: positiveNumber(),
      duck_mult: nonNegativeNumber(),
      airborne_mult: nonNegativeNumber(),
      falloff_min_dist: nonNegativeNumber(),
      falloff_max_dist: nonNegativeNumber(),
      falloff_min_mult: probability(),
      z_boost: number(),
      max_velocity: positiveNumber(),
      max_z_velocity: nonNegativeNumber(),
      pain_shock: nonNegativeNumber(),
      weapons: record(nonNegativeNumber()),
      hitgroup: record(nonNegativeNumber()),
    }),
    infection: object({
      armor_protects: boolean(),
      armor_drain_mult: nonNegativeNumber(),
      armor_drain_per_hit: nonNegativeNumber(),
      boss_kills_human: boolean(),
      last_human_kill: boolean(),
      spawn_grace: nonNegativeNumber(),
      humanize_grace: nonNegativeNumber(),
    }),
    assist: object({ min_ratio: probability() }),
    grenades: object({
      block_human_flash: boolean(),
      trail_sprite: string(),
    }),
  }),
  grenades: object({
    give_on_spawn: boolean(),
    zombie_free_jumpbomb: boolean(),
    napalm: object({
      radius: nonNegativeNumber(),
      duration: nonNegativeNumber(),
      dps: nonNegativeNumber(),
      slow_mul: nonNegativeNumber(),
    }),
    frost: object({
      radius: nonNegativeNumber(),
      duration: nonNegativeNumber(),
      speed: number(),
    }),
    flare: object({ duration: nonNegativeNumber(), radius: nonNegativeNumber() }),
    infect_bomb: object({ radius: nonNegativeNumber() }),
    jumpbomb: object({
      radius: nonNegativeNumber(),
      up_vel: number(),
      push_vel: number(),
    }),
  }),
  director: object({
    semiclip: object({
      enabled: boolean(),
      mode: string({ oneOf: ["off", "humans", "all"] }),
      humans_only: boolean(),
    }),
    unstuck: object({ enabled: boolean(), cooldown: nonNegativeNumber() }),
    late_join: object({ enabled: boolean(), grace_seconds: nonNegativeNumber() }),
    afk: object({
      enabled: boolean(),
      ignore_bots: boolean(),
      seconds: nonNegativeNumber(),
      warn_seconds: nonNegativeNumber(),
      action: string({ oneOf: ["infect", "spec"] }),
    }),
    triggers: object({
      announce_buttons: boolean(),
      announce_triggers: boolean(),
      button_cooldown: nonNegativeNumber(),
      auto_parse_game_text: boolean(),
      rules: array(),
    }),
    defend: object({ default_label: string() }),
    bosses: array(),
    escape_zones: array(),
  }),
  economy: object({
    currency_name: string(),
    starting_credits: nonNegativeNumber(),
    max_credits: nonNegativeNumber(),
    vault_name: string(),
    save_enabled: boolean(),
    notify_rewards: boolean(),
    damage_threshold: nonNegativeNumber(),
    damage: nonNegativeNumber(),
    rewards: record(nonNegativeNumber()),
    xp: record(nonNegativeNumber()),
  }),
  shop: object({
    enabled: boolean(),
    allow_during_countdown: boolean(),
    allow_during_active: boolean(),
  }),
  hud: object({
    enabled: boolean(),
    refresh_hz: integer({ min: 1, max: 60 }),
    show_dhud: boolean(),
    show_defend_bar: boolean(),
    show_boss_bar: boolean(),
    color_human: array(integer({ min: 0, max: 255 }), { length: 3 }),
    color_zombie: array(integer({ min: 0, max: 255 }), { length: 3 }),
  }),
  stage_hud: object({
    enabled: boolean(),
    show_banner: boolean(),
    show_stage_line: boolean(),
    show_next: boolean(),
    show_defend_bar: boolean(),
    banner_hold: nonNegativeNumber(),
  }),
  los: object({
    enabled: boolean(),
    sample_step: positiveNumber(),
    test_duck_hull: boolean(),
    test_stand_hull: boolean(),
    max_dist: positiveNumber(),
  }),
  lasers: object({
    enabled: boolean(),
    duration_normal: nonNegativeNumber(),
    duration_cataclysm: nonNegativeNumber(),
    telegraph_seconds: nonNegativeNumber(),
    damage_normal: nonNegativeNumber(),
    damage_cataclysm: nonNegativeNumber(),
    hit_zombies: boolean(),
    dodge_reward_ap: nonNegativeInteger(),
    dodge_reward_xp: nonNegativeInteger(),
  }),
  bosses: object({
    enabled: boolean(),
    hit_zombies: boolean(),
    hurt_grace_sec: nonNegativeNumber(),
    spawn_intro_sec: nonNegativeNumber(),
    ability_cooldown_sec: positiveNumber(),
    kill_reward_ap: nonNegativeInteger(),
    kill_reward_xp: nonNegativeInteger(),
    top_damager_bonus_ap: nonNegativeInteger(),
    top_damager_bonus_xp: nonNegativeInteger(),
    zones: array(),
  }),
  escalation: object({
    enabled: boolean(),
    auto_lasers: boolean(),
    fallback_wipes: nonNegativeInteger(),
    reset_after_clear: boolean(),
    clear_bonus_ap: nonNegativeInteger(),
    clear_bonus_xp: nonNegativeInteger(),
    lightning_enabled: boolean(),
    barricades: array(),
  }),
  radar_pings: object({
    enabled: boolean(),
    objective_radar: boolean(),
    alert_radar: boolean(),
    blood_scent: boolean(),
    ping_cooldown: nonNegativeNumber(),
    ping_duration: nonNegativeNumber(),
  }),
  materia: object({ use_key_activate: boolean() }),
  leader: object({ vote_ratio: probability() }),
  admin: object({
    flag: string({ nonEmpty: true }),
    config_flag: string({ nonEmpty: true }),
    flag_general: string(),
    steamids: array(string()),
    admins: array(string()),
    allow_local_host: boolean(),
    password_field: string(),
    allow_name_no_password: boolean(),
  }),
  mapvote: object({
    enabled: boolean(),
    rtv_ratio: probability(),
    rtv_min_players: integer({ min: 1 }),
    rtv_delay_sec: nonNegativeNumber(),
    vote_duration_sec: positiveNumber(),
    max_nominations: integer({ min: 1 }),
    max_vote_options: integer({ min: 2 }),
    change_delay_sec: nonNegativeNumber(),
    maps: array(string()),
  }),
  i18n: object({
    default_lang: string({ nonEmpty: true }),
    allow_player_override: boolean(),
    enabled_langs: array(string({ nonEmpty: true })),
  }),
  ez_compat: object({
    enabled: boolean(),
    sync_coins_to_credits: boolean(),
    sync_levels_to_economy: boolean(),
    expose_items_in_shop: boolean(),
    ranks: array(object({
      min_level: integer({ min: 1, required: true }),
      name: string({ nonEmpty: true, required: true }),
    })),
  }),
  bots: object({
    brain: object({ enabled: boolean() }),
    backend: string({ oneOf: ["yapb", "native"] }),
    target_total: integer({ min: 0, max: 32 }),
    seeding: object({
      preset: string({ oneOf: ["transparent_dead_hour", "human_triggered", "off"] }),
      join_after_player: boolean(),
      transparent_bot_tag: boolean(),
      forbid_fake_ping: boolean(),
      name_prefix: string(),
    }),
    behavior: object({
      follow_percent: nonNegativeNumber(),
      max_followers: nonNegativeInteger(),
      preferred_personality: string(),
      difficulty: integer({ min: 0, max: 4 }),
      camping_allowed: boolean(),
      walking_allowed: boolean(),
      team_semiclip: boolean(),
      think_fps: positiveNumber(),
      human_speed_multiplier: positiveNumber(),
      press_escape_buttons: boolean(),
      button_use_radius: nonNegativeNumber(),
      chat_mode: string({ oneOf: ["auto", "manual", "off"] }),
      radio_mode: integer({ min: 0, max: 2 }),
      bot_buy: boolean(),
      check_darkness: boolean(),
      path_smooth: boolean(),
      breakable_health_limit: nonNegativeNumber(),
    }),
    tactics: object({
      enabled: boolean(),
      defender_ratio: probability(),
      fallback_lead_sec: nonNegativeNumber(),
      goal_reassert_sec: positiveNumber(),
      zombie_director: boolean(),
      obey_leader_markers: boolean(),
      callout_cooldown_sec: nonNegativeNumber(),
      use_role_loadouts: boolean(),
    }),
    hazards: object({
      stuck_recovery: boolean(),
      stuck_reroute_sec: positiveNumber(),
      stuck_unstuck_sec: positiveNumber(),
      vehicle_boarding: boolean(),
      boss_combat: boolean(),
      boss_burst_damage: nonNegativeNumber(),
      laser_dodge: boolean(),
      laser_dodge_chance: probability(),
    }),
  }),
  rpg: object({
    enabled: boolean(),
    sp_per_level: nonNegativeInteger(),
    feat_bonus_sp: nonNegativeInteger(),
    respec: object({
      free_until_level: nonNegativeInteger(),
      node_cost_ap: nonNegativeInteger(),
      full_reset_cost_ap: nonNegativeInteger(),
      allow_mid_round: boolean(),
    }),
    web: object({ enabled: boolean(), base_url: string(), allow_http_ip: boolean() }),
    identity: object({
      allow_lan_name_fallback: boolean(),
      auto_login_setinfo_key: string(),
      min_password_len: integer({ min: 1 }),
    }),
    caps: record(number()),
    feats: array(object({
      id: string({ nonEmpty: true, required: true }),
    })),
    trees: object({
      human: array(rpgNodeSchema),
      zombie: array(rpgNodeSchema),
    }),
  }),
  map_profiler: object({ enabled: boolean() }),
  precache: precacheSchema,
  stripper: stripperSchema,
  retention: retentionSchema,
  nextclient: nextclientSchema,
});
