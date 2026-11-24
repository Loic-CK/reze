/**
 * ReZE Native v2 — Zero-Config Map Profiler contract (`types/mapprofile.d.ts`)
 *
 * Pure-JS contract for `modules/mapprofile.js`: the MapProfile schema produced by
 * analyzing the native BSP v30 entity graph (`reze.bsp.getMapData()`), plus the
 * derived rule shapes consumed by `modules/director.js`.
 *
 * Precedence rule (consumers MUST respect): hand-written map JSON
 * (`configs/reze/maps/<map>.json`) always overrides profile-derived values;
 * the profile only fills gaps (zero-config fallback).
 */

declare module "reze-mapprofile" {
  import type { Vec3 } from "reze";

  export interface MapProfileStage {
    order: number;
    targetname: string;
    classname: string;
    label: string;
    position: Vec3;
    defendSeconds: number;
    isEscape: boolean;
    hasBrushBounds: boolean;
    mins: Vec3 | null;
    maxs: Vec3 | null;
  }

  export interface MapProfileBreakable {
    bspIndex: number;
    targetname: string;
    health: number;
    centroid: Vec3;
    /** Heuristic boss candidate (high health or boss-like targetname). */
    isBossCandidate: boolean;
  }

  export interface MapProfileTeleport {
    targetname: string;
    target: string;
    destinationName: string;
  }

  export interface MapProfileSpawns {
    human: Vec3[];
    zombie: Vec3[];
    count: number;
  }

  export interface MapProfileEscapeZone {
    label: string;
    mins: Vec3;
    maxs: Vec3;
  }

  export type WinCondition = "escape" | "defend" | "boss" | "mixed" | "unknown";

  export interface MapProfileBalance {
    winCondition: WinCondition;
    totalDefendSeconds: number;
    stageCount: number;
    escapeCount: number;
    mapDiameter: number;
    spawnCount: number;
    totalBreakableHp: number;
    difficultyScore: number;
  }

  export interface MapProfile {
    schemaVersion: 1;
    mapName: string;
    valid: boolean;
    bspVersion: number;
    parseTimeMs: number;
    entityCount: number;
    generatedAtMs: number;
    stages: MapProfileStage[];
    breakables: MapProfileBreakable[];
    teleports: MapProfileTeleport[];
    spawns: MapProfileSpawns;
    escapeZones: MapProfileEscapeZone[];
    balance: MapProfileBalance;
    worldspawn: Record<string, string>;
  }

  /** Director-compatible trigger rule derived from the BSP objective graph. */
  export interface ProfileTriggerRule {
    targetname: string;
    label: string;
    defendSeconds: number;
    stage: number;
    stageName: string;
    isEscape: boolean;
    oncePerRound: boolean;
    cooldown: number;
    reward: number;
    source: "bsp";
  }

  export interface ProfileBossRule {
    targetname: string;
    name: string;
    baseHp: number;
    hpPerHuman: number;
    source: "bsp";
  }
}
