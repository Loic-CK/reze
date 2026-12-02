import { FL_FROZEN, RENDER_FX_GLOWSHELL, RENDER_FX_NONE, RENDER_NORMAL } from "../../core/constants.js";

export { FL_FROZEN, RENDER_FX_GLOWSHELL, RENDER_FX_NONE, RENDER_NORMAL };

export const SPR_LASERBEAM = "sprites/laserbeam.spr";
export const SPR_SHOCKWAVE = "sprites/shockwave.spr";
export const SPR_GLOW = "sprites/glow01.spr";

export const SND_BELL = "buttons/bell1.wav";
export const SND_PICKUP = "items/gunpickup2.wav";
export const SND_FLAME = "ambience/flameburst1.wav";
export const SND_BLIP = "buttons/blip1.wav";
export const SND_BEAM = "debris/beamstart7.wav";

export const WALL_WIDTH = 160;
export const WALL_THICK = 28;
export const WALL_HEIGHT = 112;
export const WALL_AHEAD = 96;

export const HEAL_PULSE = 25;
export const HEAL_TICK = 15;
export const HEAL_TICK_EVERY = 0.5;
export const HEAL_ARMOR = 25;
export const HEAL_SPEED_MOD = 1.15;
export const HEAL_SPEED_DUR = 3.0;

export const WIND_FORCE = 750;
export const WIND_Z = 180;

export const GRAVITY_AHEAD = 180;
export const GRAVITY_PULL = 240;
export const GRAVITY_SLOW = 0.65;

export const FIRE_BURST = 150;
export const FIRE_BURN_PER_TICK = 60;
export const FIRE_TICK_EVERY = 0.5;
export const FIRE_SLOW = 0.78;

export const AMMO_TICK_EVERY = 0.5;

export const MATERIA_TYPES = ["heal", "wind", "gravity", "wall", "frost", "fire", "ammo"];

export const MATERIA_PRESETS = Object.freeze({
  heal: Object.freeze({ type: "heal", name: "Heal", code: "HEAL", color: Object.freeze({ r: 60, g: 255, b: 120 }), team: "human", cooldown: 55, radius: 260, duration: 5.0, maxUses: 0 }),
  wind: Object.freeze({ type: "wind", name: "Wind", code: "WIND", color: Object.freeze({ r: 120, g: 245, b: 255 }), team: "human", cooldown: 50, radius: 340, duration: 0, maxUses: 0 }),
  gravity: Object.freeze({ type: "gravity", name: "Gravity", code: "GRAV", color: Object.freeze({ r: 185, g: 80, b: 255 }), team: "human", cooldown: 60, radius: 260, duration: 5.0, maxUses: 0 }),
  wall: Object.freeze({ type: "wall", name: "Earth Wall", code: "WALL", color: Object.freeze({ r: 240, g: 185, b: 60 }), team: "human", cooldown: 65, radius: 160, duration: 7.0, maxUses: 0 }),
  frost: Object.freeze({ type: "frost", name: "Frost", code: "FROST", color: Object.freeze({ r: 70, g: 165, b: 255 }), team: "human", cooldown: 55, radius: 280, duration: 4.0, maxUses: 0 }),
  fire: Object.freeze({ type: "fire", name: "Fire", code: "FIRE", color: Object.freeze({ r: 255, g: 95, b: 30 }), team: "human", cooldown: 50, radius: 260, duration: 4.0, maxUses: 0 }),
  ammo: Object.freeze({ type: "ammo", name: "Ammo", code: "AMMO", color: Object.freeze({ r: 255, g: 240, b: 90 }), team: "human", cooldown: 55, radius: 240, duration: 7.0, maxUses: 0 }),
});
