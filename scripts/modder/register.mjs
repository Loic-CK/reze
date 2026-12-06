/**
 * Node.js `--import` preload helper for running custom ReZE plugin tests
 * directly via `node --import ./scripts/modder/register.mjs --test ...`.
 */

import { register } from "node:module";
import { createRezeMock } from "./mock_reze.mjs";

if (!globalThis.__REZE_MOCK__) {
  globalThis.__REZE_MOCK__ = createRezeMock();
}
if (!globalThis.__REZE_LOADER_REGISTERED__) {
  register("./loader.mjs", import.meta.url);
  globalThis.__REZE_LOADER_REGISTERED__ = true;
}
