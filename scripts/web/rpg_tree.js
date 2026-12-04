/* ReZE RPG Skill Tree entrypoint. Component scripts are loaded by rpg_tree.html. */
(function () {
  "use strict";
  var STAT_META = {
    dmg_mult: { label: "Weapon Damage", fmt: "pct", lowerIsBetter: false, icon: "sword" },
    boss_dmg: { label: "Boss Damage", fmt: "pct", lowerIsBetter: false, icon: "crown" },
    kb_dealt: { label: "Knockback Dealt", fmt: "pct", lowerIsBetter: false, icon: "wind" },
    materia_cd_red: { label: "Materia Cooldown Reduction", fmt: "pct", lowerIsBetter: false, icon: "crystal" },
    dmg_taken: { label: "Damage Taken", fmt: "pct", lowerIsBetter: true, icon: "shield" },
    max_hp: { label: "Max Health", fmt: "int", unit: " HP", lowerIsBetter: false, icon: "heart" },
    spawn_armor: { label: "Spawn Armor", fmt: "int", unit: " AP", lowerIsBetter: false, icon: "shield" },
    speed: { label: "Move Speed", fmt: "int", unit: " u/s", lowerIsBetter: false, icon: "bolt" },
    gravity: { label: "Gravity", fmt: "pct", lowerIsBetter: true, icon: "feather" },
    ap_mult: { label: "AP Gain", fmt: "pct", lowerIsBetter: false, icon: "gem" },
    xp_mult: { label: "XP Gain", fmt: "pct", lowerIsBetter: false, icon: "star" },
    hp_mult: { label: "Max Health", fmt: "pct", lowerIsBetter: false, icon: "heart" },
    kb_taken: { label: "Knockback Taken", fmt: "pct", lowerIsBetter: true, icon: "anchor" },
    regen_hps: { label: "Health Regeneration", fmt: "num", unit: " HP/s", lowerIsBetter: false, icon: "bio" },
    armor_shred: { label: "Armor Shred", fmt: "pct", lowerIsBetter: false, icon: "claw" }
  };
  window.STAT_META = STAT_META;
  if (window.addEventListener) window.addEventListener("load", function () { init(); });
  else if (window.attachEvent) window.attachEvent("onload", function () { init(); });
})();
