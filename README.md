# CS 1.6 Base Server Reference (For AI Agents)

Concise specification of this workspace's Counter-Strike 1.6 plugin development environment.

## Architecture & Versions

- **Server Root**: `hlds/` (mod directory: `hlds/cstrike/`)
- **Base HLDS**: SteamCMD AppID `90`, branch `-beta steam_legacy`
  - **Critical constraint**: ReHLDS requires the pre-25th Anniversary `libsteam_api.so` (`SteamGameServer_Init`). Do **not** update AppID `90` without `-beta steam_legacy` (see `update.sh`), or `engine_i486.so` will fail to load with `undefined symbol: SteamGameServer_Init`.
  - Running `update.sh` validates `steam_legacy` and will overwrite `engine_i486.so`, `hlds_linux`, `cs.so`, `liblist.gam`, and `server.cfg` if Valve files differ—back up or re-apply ReHLDS/ReGameDLL_CS afterward.
- **Engine**: ReHLDS `3.15.0.896` (`hlds/engine_i486.so`, `hlds/hlds_linux`)
- **Game DLL**: ReGameDLL_CS `5.30.0.814` (`hlds/cstrike/dlls/cs.so`)
- **Metamod**: Metamod-R `1.3.0.149` (`hlds/cstrike/addons/metamod/metamod_i386.so`, hooked in `hlds/cstrike/liblist.gam`)
- **AMX Mod X**: `1.10.0-git5488` (`hlds/cstrike/addons/amxmodx/dlls/amxmodx_mm_i386.so`, JIT+ASM32)
- **ReAPI**: `5.29.0.358` (`hlds/cstrike/addons/amxmodx/modules/reapi_amxx_i386.so`, declared in `hlds/cstrike/addons/amxmodx/configs/modules.ini`)
- **Bots**: YaPB `4.4.957` (`hlds/cstrike/addons/yapb/bin/yapb.so`, loaded via `hlds/cstrike/addons/metamod/plugins.ini`)

## Configuration & Precedence

- **Config load order**: `game_init.cfg` → `game.cfg` (ReGameDLL defaults) → `amxx.cfg` → `server.cfg`.
  - `server.cfg` sets `mapchangecfgfile "server.cfg"` so its overrides survive `changelevel` instead of being reset by `game.cfg`.
- **Engine / Network (`hlds/cstrike/server.cfg` & `start.sh`)**:
  - `start.sh` launches `./hlds_run` with `-pingboost 3 -strictportbind -norestart -debug +sys_ticrate 1000 +map de_dust2` (configurable via `MAP`, `PORT`, `MAXPLAYERS`, `TICRATE`, `IP` env vars).
  - `server.cfg` sets `sys_ticrate 1000`, `fps_max 1000`, `sv_rehlds_hull_caching 1`, `sv_maxrate 100000`, `sv_minrate 25000`, `sv_maxupdaterate 102`, `sv_maxcmdrate 102`, `sv_voicecodec voice_silk`, `sv_lan 0`, `rcon_password "devrcon"`.
- **Gameplay Dev Defaults (`hlds/cstrike/server.cfg`)**:
  - `mp_timelimit 0`, `mp_freezetime 0`, `mp_buytime -1`, `mp_startmoney 16000`, `mp_autoteambalance 0`, `mp_limitteams 0`, `log on`, `mp_logdetail 3`.
- **AMXX (`hlds/cstrike/addons/amxmodx/configs/`)**:
  - `amxx.cfg`: `amx_debug 1` and `amx_perflog_ms 1.0` (logs functions exceeding 1 ms).
  - `plugins.ini`: Register custom `.amxx` plugins at the bottom with the `debug` flag (e.g., `my_plugin.amxx debug`).
  - Logs live in `hlds/cstrike/addons/amxmodx/logs/`. Note: `GameConfig CRC mismatch` lines for `engine_i486.so` at startup are normal when running ReHLDS.
- **Bots (`hlds/cstrike/addons/yapb/conf/yapb.cfg` & `game_init.cfg`)**:
  - `bot_enable "0"` (ReGameDLL ZBot off) and `yb_quota "0"` (YaPB starts idle with 0 bots).
  - Spawn YaPB bots during tests via console commands `yb add` or `yb quota <n>`. On a map's first boot, YaPB runs `Rebuilding vistable...` in the background (~15–20s).

## Plugin Development Workflow

- **Source directory**: `plugins/` (includes `dev_example.sma` and `plugins/include` symlink → `../hlds/cstrike/addons/amxmodx/scripting/include`).
- **SDK headers**: `sdk/rehlds/` (HLSDK) and `sdk/regamedll/` (CSSDK) for looking up ReAPI hooks/member names (`get_member`/`set_member`).
- **Compile**:
  ```bash
  ./compile.sh                  # compiles all plugins/*.sma with -d2 into hlds/cstrike/addons/amxmodx/plugins/
  ./compile.sh my_plugin.sma    # compiles a single plugin
  ```
  (`compile.sh` exports `LD_LIBRARY_PATH` to `scripting/` so `amxxpc` can load `amxxpc32.so`.)
- **Verify non-interactively**: Pipe console commands (`meta list`, `amxx modules`, `amxx plugins`, `stats`, `yb add`, `quit`) to `./start.sh` stdin and inspect stdout + `hlds/cstrike/addons/amxmodx/logs/`.
