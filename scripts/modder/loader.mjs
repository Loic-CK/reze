/**
 * Node.js ESM module loader hook for offline ReZE plugin testing.
 *
 * Maps bare `"reze"` -> in-memory `globalThis.__REZE_MOCK__` bridge and
 * `"reze/sdk"` -> `native/scripts/sdk/index.js`, while marking `.js` modules
 * under `native/scripts/` as ES modules without modifying root configs.
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, "..", "..");
const NATIVE_SCRIPTS_ROOT = path.join(REPO_ROOT, "native", "scripts");
const SDK_ENTRY_URL = pathToFileURL(path.join(NATIVE_SCRIPTS_ROOT, "sdk", "index.js")).href;

const REZE_MOCK_SOURCE = `
const m = () => globalThis.__REZE_MOCK__;

export const CsTeam = { Unassigned: 0, Terrorist: 1, CT: 2, Spectator: 3 };
export const ArmorType = { None: 0, Kevlar: 1, VestHelm: 2 };
export const GiveType = { Append: 0, Replace: 1, DropAndReplace: 2 };
export const WinStatus = { None: 0, CTs: 1, Terrorists: 2, Draw: 3 };
export const GrenadeSlot = { HE: 0, Flash: 1, Smoke: 2 };

export const on = (...a) => m().on(...a);
export const off = (...a) => m().off(...a);
export const registerCommand = (...a) => m().registerCommand(...a);
export const registerServerCommand = (...a) => m().registerCommand(...a);
export const setTimeout = (...a) => m().setTimeout(...a);
export const setInterval = (...a) => m().setInterval(...a);
export const clearTimer = (...a) => m().clearTimer(...a);

const ns = (key) => new Proxy({}, {
  get(_, prop) {
    const obj = m()?.[key];
    if (!obj) return undefined;
    const val = obj[prop];
    return typeof val === "function" ? val.bind(obj) : val;
  },
  set(_, prop, val) {
    const obj = m()?.[key];
    if (!obj) return false;
    obj[prop] = val;
    return true;
  },
  has(_, prop) {
    const obj = m()?.[key];
    return obj ? (prop in obj) : false;
  },
  ownKeys() {
    const obj = m()?.[key];
    return obj ? Reflect.ownKeys(obj) : [];
  },
  getOwnPropertyDescriptor(_, prop) {
    const obj = m()?.[key];
    return obj ? Reflect.getOwnPropertyDescriptor(obj, prop) : undefined;
  },
});

export const server = ns("server");
export const cvar = ns("cvar");
export const players = ns("players");
export const entities = ns("entities");
export const hud = ns("hud");
export const sound = ns("sound");
export const fx = ns("fx");
export const vec = ns("vec");
export const bsp = ns("bsp");
export const state = ns("state");
export const storage = ns("storage");
export const perf = ns("perf");
export const lasers = ns("lasers");
export const bossMotor = ns("bossMotor");
export const bots = ns("bots");
export const hide = ns("hide");
export const semiclip = ns("semiclip");
export const physics = ns("physics");
export const lighting = ns("lighting");
export const worldUi = ns("worldUi");
export const radar = ns("radar");
export const ezCompat = ns("ezCompat");
`;

export async function resolve(specifier, context, nextResolve) {
  if (specifier === "reze") {
    return { shortCircuit: true, url: "reze:mock" };
  }
  if (specifier === "reze/sdk") {
    return { shortCircuit: true, url: SDK_ENTRY_URL };
  }
  return nextResolve(specifier, context);
}

export async function load(url, context, nextLoad) {
  if (url === "reze:mock") {
    return {
      shortCircuit: true,
      format: "module",
      source: REZE_MOCK_SOURCE,
    };
  }
  if (url.startsWith("file://") && url.endsWith(".js")) {
    const fsPath = fileURLToPath(url);
    const rel = path.relative(NATIVE_SCRIPTS_ROOT, fsPath);
    const isNativeScripts = (!rel.startsWith("..") && !path.isAbsolute(rel))
      || fsPath.includes(`${path.sep}native${path.sep}scripts${path.sep}`);
    if (isNativeScripts) {
      const source = await fs.promises.readFile(fsPath, "utf8");
      return {
        shortCircuit: true,
        format: "module",
        source,
      };
    }
  }
  return nextLoad(url, context);
}
