const FORBIDDEN_KEYS = new Set(["__proto__", "constructor", "prototype"]);

const number = (options = {}) => ({ type: "number", ...options });
const integer = (options = {}) => ({ type: "number", integer: true, ...options });
const boolean = () => ({ type: "boolean" });
const string = (options = {}) => ({ type: "string", ...options });
const object = (properties = {}) => ({ type: "object", properties });
const record = (value) => ({ type: "object", values: value });
const array = (items = null, options = {}) => ({ type: "array", items, ...options });
const optionalString = () => string();

function isPlainObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

const positiveNumber = () => number({ minExclusive: 0 });
const nonNegativeNumber = () => number({ min: 0 });
const nonNegativeInteger = () => integer({ min: 0 });
const probability = () => number({ min: 0, max: 1 });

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

const schema = object({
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
    zombie_respawn: object({
      enabled: boolean(),
      delay: nonNegativeNumber(),
      infect_dead_humans: boolean(),
    }),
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
    first_zombie_spawn_mode: string({ nonEmpty: true }),
    first_zombie_freeze_seconds: nonNegativeNumber(),
  }),
  weapons: object({
    infinite_clip: boolean(),
    infinite_bpammo: boolean(),
    auto_open_menu: boolean(),
    primary: array(weaponEntrySchema),
    secondary: array(weaponEntrySchema),
    knockback: record(positiveNumber()),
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
      seconds: nonNegativeNumber(),
      action: string(),
    }),
    triggers: object({
      announce_buttons: boolean(),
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
    backend: string(),
    target_total: integer({ min: 0, max: 32 }),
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
    web: object({ enabled: boolean(), base_url: string() }),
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
});

function clone(value) {
  if (value === null || typeof value !== "object") return value;
  if (Array.isArray(value)) return value.map(clone);
  const copy = {};
  for (const key of Object.keys(value)) {
    if (!FORBIDDEN_KEYS.has(key)) copy[key] = clone(value[key]);
  }
  return copy;
}

function expectedType(rule) {
  if (rule.type === "number" && rule.integer) return "integer";
  return rule.type;
}

function describe(value) {
  if (value === null) return "null";
  if (Array.isArray(value)) return "array";
  return typeof value;
}

function validateScalar(value, rule) {
  if (rule.type === "boolean") {
    return typeof value === "boolean" ? null : "expected boolean";
  }
  if (rule.type === "string") {
    if (typeof value !== "string") return "expected string";
    if (rule.nonEmpty && value.length === 0) return "must not be empty";
    if (rule.pattern && !rule.pattern.test(value)) {
      return `must match ${rule.pattern}`;
    }
    if (rule.oneOf && !rule.oneOf.includes(value)) {
      return `must be one of ${rule.oneOf.join(", ")}`;
    }
    return null;
  }
  if (rule.type === "number") {
    if (typeof value !== "number" || !Number.isFinite(value)) {
      return "expected finite number";
    }
    if (rule.integer && !Number.isInteger(value)) return "expected integer";
    if (rule.min !== undefined && value < rule.min) return `must be >= ${rule.min}`;
    if (rule.minExclusive !== undefined && value <= rule.minExclusive) {
      return `must be > ${rule.minExclusive}`;
    }
    if (rule.max !== undefined && value > rule.max) return `must be <= ${rule.max}`;
    if (rule.oneOf && !rule.oneOf.includes(value)) {
      return `must be one of ${rule.oneOf.join(", ")}`;
    }
    return null;
  }
  return null;
}

function originFor(path, origins) {
  let current = path;
  while (current) {
    const exact = origins instanceof Map ? origins.get(current) : origins?.[current];
    if (exact) return exact;
    const dot = current.lastIndexOf(".");
    if (dot < 0) break;
    current = current.slice(0, dot);
  }
  return undefined;
}

const customSchemas = new Map();

export function getSchemaRuleBuilders() {
  return {
    number,
    integer,
    boolean,
    string,
    object,
    record,
    array,
    positiveNumber,
    nonNegativeNumber,
    nonNegativeInteger,
    probability,
  };
}

export function registerConfigSchema(namespace, rule) {
  const ns = String(namespace || "").trim();
  if (!ns || FORBIDDEN_KEYS.has(ns)) {
    throw new TypeError("Config schema namespace must be a safe non-empty string");
  }
  if (!isPlainObject(rule)) {
    throw new TypeError(`Config schema for '${ns}' must be an object`);
  }
  const normalizedRule = rule.type ? rule : object(rule);
  customSchemas.set(ns, normalizedRule);
  return () => {
    if (customSchemas.get(ns) === normalizedRule) {
      customSchemas.delete(ns);
    }
  };
}

export function unregisterConfigSchema(namespace) {
  const ns = String(namespace || "").trim();
  return ns ? customSchemas.delete(ns) : false;
}

export function clearCustomConfigSchemas() {
  customSchemas.clear();
}

function serializeRule(rule) {
  if (rule === null || typeof rule !== "object") return rule;
  if (rule instanceof RegExp) return rule.source;
  if (Array.isArray(rule)) return rule.map(serializeRule);
  const out = {};
  for (const key of Object.keys(rule)) {
    out[key] = serializeRule(rule[key]);
  }
  return out;
}

export function getConfigSchemaDefinition() {
  return serializeRule(schema);
}

export function validateEffectiveConfig(config, origins = new Map()) {
  const effective = clone(config);
  const diagnostics = [];

  function issue(path, rule, value, reason) {
    diagnostics.push({
      path,
      file: originFor(path, origins),
      code: "invalid-effective-config",
      message: `${path}: ${reason} (got ${describe(value)}); ignored and consumer fallback applies`,
      expected: expectedType(rule),
    });
  }

  function validate(value, rule, path) {
    if (rule.type === "object") {
      if (!isPlainObject(value)) {
        issue(path, rule, value, "expected object");
        return undefined;
      }
      const output = {};
      for (const key of Object.keys(value)) {
        if (!FORBIDDEN_KEYS.has(key)) output[key] = clone(value[key]);
      }
      for (const [key, childRule] of Object.entries(rule.properties || {})) {
        if (!(key in value)) {
          if (childRule.required) {
            diagnostics.push({
              path: path ? `${path}.${key}` : key,
              file: originFor(path, origins),
              code: "invalid-effective-config",
              message: `${path ? `${path}.${key}` : key}: required setting is missing`,
              expected: expectedType(childRule),
            });
          }
          continue;
        }
        const childPath = path ? `${path}.${key}` : key;
        const childValue = validate(value[key], childRule, childPath);
        if (childValue === undefined) delete output[key];
        else output[key] = childValue;
      }
      if (rule.values) {
        for (const [key, child] of Object.entries(value)) {
          if (rule.properties?.[key]) continue;
          const childPath = path ? `${path}.${key}` : key;
          const childValue = validate(child, rule.values, childPath);
          if (childValue === undefined) delete output[key];
          else output[key] = childValue;
        }
      }
      return output;
    }

    if (rule.type === "array") {
      if (!Array.isArray(value)) {
        issue(path, rule, value, "expected array");
        return undefined;
      }
      if (rule.length !== undefined && value.length !== rule.length) {
        issue(path, rule, value, `expected exactly ${rule.length} entries`);
        return undefined;
      }
      if (!rule.items) return clone(value);
      const output = [];
      for (let index = 0; index < value.length; index++) {
        const itemPath = `${path}.${index}`;
        const item = validate(value[index], rule.items, itemPath);
        if (item !== undefined) output.push(item);
        else {
          diagnostics.push({
            path: itemPath,
            file: originFor(path, origins),
            code: "invalid-effective-config-entry",
            message: `${itemPath}: invalid array entry ignored`,
          });
        }
      }
      return output;
    }

    const error = validateScalar(value, rule);
    if (error) {
      issue(path, rule, value, error);
      return undefined;
    }
    return value;
  }

  const sanitized = validate(effective, schema, "");
  const resultConfig = sanitized || {};

  for (const [namespace, rule] of customSchemas.entries()) {
    if (isPlainObject(resultConfig.custom) && namespace in resultConfig.custom) {
      const validated = validate(
        resultConfig.custom[namespace],
        rule,
        `custom.${namespace}`
      );
      if (validated === undefined) delete resultConfig.custom[namespace];
      else resultConfig.custom[namespace] = validated;
    } else if (namespace in resultConfig) {
      const validated = validate(resultConfig[namespace], rule, namespace);
      if (validated === undefined) delete resultConfig[namespace];
      else resultConfig[namespace] = validated;
    }
  }

  return { config: resultConfig, diagnostics };
}
