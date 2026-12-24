#include "js_bindings/internal.h"

namespace reze::vm_internal {

void InstallPlayerPrototype(JSContext* ctx) {
    JSValue proto = JS_NewObject(ctx);

    SetGetterSetter(ctx, proto, "id", Player_getId, nullptr);
    SetGetterSetter(ctx, proto, "connected", Player_getConnected, nullptr);
    SetGetterSetter(ctx, proto, "alive", Player_getAlive, nullptr);
    SetGetterSetter(ctx, proto, "bot", Player_getBot, nullptr);
    SetGetterSetter(ctx, proto, "isBot", Player_getBot, nullptr);
    SetGetterSetter(ctx, proto, "hltv", Player_getHltv, nullptr);
    SetGetterSetter(ctx, proto, "name", Player_getName, nullptr);
    SetGetterSetter(ctx, proto, "authId", Player_getAuthId, nullptr);
    SetGetterSetter(ctx, proto, "ip", Player_getIp, nullptr);
    SetGetterSetter(ctx, proto, "userId", Player_getUserId, nullptr);

    SetGetterSetter(ctx, proto, "team", Player_getTeam, Player_setTeamProp);
    SetGetterSetter(ctx, proto, "joined", Player_getJoined, nullptr);
    SetGetterSetter(ctx, proto, "health", Player_getHealth, Player_setHealth);
    SetGetterSetter(ctx, proto, "maxHealth", Player_getMaxHealth, Player_setMaxHealth);
    SetGetterSetter(ctx, proto, "armor", Player_getArmor, Player_setArmorProp);
    SetGetterSetter(ctx, proto, "armorType", Player_getArmorType, nullptr);
    SetGetterSetter(ctx, proto, "frags", Player_getFrags, Player_setFrags);
    SetGetterSetter(ctx, proto, "deaths", Player_getDeaths, Player_setDeaths);
    SetGetterSetter(ctx, proto, "account", Player_getAccount, Player_setAccount);
    SetGetterSetter(ctx, proto, "origin", Player_getOrigin, Player_setOrigin);
    SetGetterSetter(ctx, proto, "velocity", Player_getVelocity, Player_setVelocity);
    SetGetterSetter(ctx, proto, "viewAngles", Player_getViewAngles, Player_setViewAngles);
    SetGetterSetter(ctx, proto, "viewOfs", Player_getViewOfs, nullptr);
    SetGetterSetter(ctx, proto, "flags", Player_getFlags, Player_setFlags);
    SetGetterSetter(ctx, proto, "buttons", Player_getButtons, nullptr);
    SetGetterSetter(ctx, proto, "oldButtons", Player_getOldButtons, nullptr);
    SetGetterSetter(ctx, proto, "maxSpeed", Player_getMaxSpeed, Player_setMaxSpeed);
    SetGetterSetter(ctx, proto, "gravity", Player_getGravity, Player_setGravity);
    SetGetterSetter(ctx, proto, "nextAttack", Player_getNextAttack, Player_setNextAttack);
    SetMethod(ctx, proto, "setFixangle", Player_setFixangle, 1);
    SetGetterSetter(ctx, proto, "fov", Player_getFov, Player_setFov);
    SetGetterSetter(ctx, proto, "activeWeaponId", Player_getActiveWeaponId, nullptr);
    SetGetterSetter(ctx, proto, "activeWeaponEnt", Player_getActiveWeaponEnt, nullptr);
    SetGetterSetter(ctx, proto, "model", Player_getModel, nullptr);

    SetMethod(ctx, proto, "setTeam", Player_setTeam, 3);
    SetMethod(ctx, proto, "setArmor", Player_setArmor, 2);
    SetMethod(ctx, proto, "respawn", Player_respawn, 0);
    SetMethod(ctx, proto, "forceJoinTeam", Player_forceJoinTeam, 2);
    SetMethod(ctx, proto, "kill", Player_kill, 1);
    SetMethod(ctx, proto, "resetMaxSpeed", Player_resetMaxSpeed, 0);
    SetMethod(ctx, proto, "setModel", Player_setModel, 2);
    SetMethod(ctx, proto, "resetModel", Player_resetModel, 1);
    SetMethod(ctx, proto, "setViewModel", Player_setViewModel, 1);
    SetMethod(ctx, proto, "setWeaponModel", Player_setWeaponModel, 1);
    SetMethod(ctx, proto, "sendWeaponAnim", Player_sendWeaponAnim, 2);
    SetMethod(ctx, proto, "setRendering", Player_setRendering, 4);
    SetMethod(ctx, proto, "setNightVision", Player_setNightVision, 2);
    SetMethod(ctx, proto, "giveItem", Player_giveItem, 2);
    SetMethod(ctx, proto, "removeAllItems", Player_removeAllItems, 1);
    SetMethod(ctx, proto, "removeItem", Player_removeItem, 1);
    SetMethod(ctx, proto, "removeSlot", Player_removeSlot, 2);
    SetMethod(ctx, proto, "dropItem", Player_dropItem, 1);
    SetMethod(ctx, proto, "hasItem", Player_hasItem, 1);
    SetMethod(ctx, proto, "getBpAmmo", Player_getBpAmmo, 1);
    SetMethod(ctx, proto, "setBpAmmo", Player_setBpAmmo, 2);
    SetMethod(ctx, proto, "applyKnockback", Player_applyKnockback, 4);
    SetMethod(ctx, proto, "unstuck", Player_unstuck, 0);
    SetMethod(ctx, proto, "getInfoKey", Player_getInfoKey, 1);
    SetMethod(ctx, proto, "clientCommand", Player_clientCommand, 1);
    SetMethod(ctx, proto, "chat", Player_chat, 1);
    SetMethod(ctx, proto, "centerText", Player_centerText, 1);
    SetMethod(ctx, proto, "consolePrint", Player_consolePrint, 1);
    SetMethod(ctx, proto, "hud", Player_hud, 2);
    SetMethod(ctx, proto, "dhud", Player_dhud, 2);
    SetMethod(ctx, proto, "barTime2", Player_barTime2, 2);
    SetMethod(ctx, proto, "scenarioIcon", Player_scenarioIcon, 5);
    SetMethod(ctx, proto, "statusIcon", Player_statusIcon, 5);
    SetMethod(ctx, proto, "money", Player_money, 2);
    SetMethod(ctx, proto, "screenFade", Player_screenFade, 1);
    SetMethod(ctx, proto, "screenShake", Player_screenShake, 1);
    SetMethod(ctx, proto, "statusText", Player_statusText, 2);
    SetMethod(ctx, proto, "showMenu", Player_showMenu, 2);
    SetMethod(ctx, proto, "showMotd", Player_showMotd, 2);
    SetMethod(ctx, proto, "closeMenu", Player_closeMenu, 0);
    SetGetterSetter(ctx, proto, "nextClient", Player_getNextClient, nullptr);
    SetMethod(ctx, proto, "setSandboxCvars", Player_setSandboxCvars, 1);
    SetMethod(ctx, proto, "sendHudSprite", Player_sendHudSprite, 1);
    SetMethod(ctx, proto, "clearHudSprite", Player_clearHudSprite, 1);

    JS_SetClassProto(ctx, PlayerClassId(), proto);
}

void InstallEntityPrototype(JSContext* ctx) {
    JSValue proto = JS_NewObject(ctx);

    SetGetterSetter(ctx, proto, "id", Entity_getId, nullptr);
    SetGetterSetter(ctx, proto, "valid", Entity_getValid, nullptr);
    SetGetterSetter(ctx, proto, "classname", Entity_getClassname, nullptr);
    SetGetterSetter(ctx, proto, "targetname", Entity_getTargetname, nullptr);
    SetGetterSetter(ctx, proto, "target", Entity_getTarget, nullptr);
    SetGetterSetter(ctx, proto, "model", Entity_getModel, nullptr);
    SetGetterSetter(ctx, proto, "message", Entity_getMessage, nullptr);
    SetGetterSetter(ctx, proto, "origin", Entity_getOrigin, Entity_setOrigin);
    SetGetterSetter(ctx, proto, "velocity", Entity_getVelocity, Entity_setVelocity);
    SetGetterSetter(ctx, proto, "angles", Entity_getAngles, Entity_setAngles);
    SetGetterSetter(ctx, proto, "mins", Entity_getMins, nullptr);
    SetGetterSetter(ctx, proto, "maxs", Entity_getMaxs, nullptr);
    SetGetterSetter(ctx, proto, "health", Entity_getHealth, Entity_setHealth);
    SetGetterSetter(ctx, proto, "maxHealth", Entity_getMaxHealth, Entity_setMaxHealth);
    SetGetterSetter(ctx, proto, "owner", Entity_getOwner, Entity_setOwner);
    SetGetterSetter(ctx, proto, "solid", Entity_getSolid, Entity_setSolid);
    SetGetterSetter(ctx, proto, "moveType", Entity_getMoveType, Entity_setMoveType);

    SetMethod(ctx, proto, "setBounds", Entity_setBounds, 2);
    SetMethod(ctx, proto, "getIntUser", Entity_getIntUser, 1);
    SetMethod(ctx, proto, "setIntUser", Entity_setIntUser, 2);
    SetMethod(ctx, proto, "setNextThink", Entity_setNextThink, 1);
    SetMethod(ctx, proto, "setRendering", Entity_setRendering, 4);
    SetMethod(ctx, proto, "setAnim", Entity_setAnim, 3);
    SetGetterSetter(ctx, proto, "dmgtime", Entity_getDmgtime, Entity_setDmgtime);
    SetGetterSetter(ctx, proto, "body", Entity_getBody, Entity_setBody);
    SetGetterSetter(ctx, proto, "skin", Entity_getSkin, Entity_setSkin);
    SetMethod(ctx, proto, "remove", Entity_remove, 0);

    JS_SetClassProto(ctx, EntityClassId(), proto);
}

constexpr const char* kRezeExports[] = {
    "on", "off", "registerCommand", "registerServerCommand",
    "setTimeout", "setInterval", "clearTimer",
    "CsTeam", "ArmorType", "GiveType", "WinStatus", "GrenadeSlot",
    "players", "entities", "server", "cvar", "hud", "radar", "sound", "fx", "worldUi",
    "bsp", "hide", "semiclip", "physics",
    "lighting", "lasers", "bossMotor", "bots",
    "state", "storage", "perf", "vec", "ezCompat"
};

int InitRezeModule(JSContext* ctx, JSModuleDef* m) {
    InstallPlayerPrototype(ctx);
    InstallEntityPrototype(ctx);

    JS_SetModuleExport(ctx, m, "on", JS_NewCFunction(ctx, JsOn, "on", 2));
    JS_SetModuleExport(ctx, m, "off", JS_NewCFunction(ctx, JsOff, "off", 2));
    JS_SetModuleExport(ctx, m, "registerCommand", JS_NewCFunction(ctx, JsRegisterCommand, "registerCommand", 2));
    JS_SetModuleExport(ctx, m, "registerServerCommand", JS_NewCFunction(ctx, JsRegisterCommand, "registerServerCommand", 2));
    JS_SetModuleExport(ctx, m, "setTimeout", JS_NewCFunction(ctx, JsSetTimeout, "setTimeout", 2));
    JS_SetModuleExport(ctx, m, "setInterval", JS_NewCFunction(ctx, JsSetInterval, "setInterval", 2));
    JS_SetModuleExport(ctx, m, "clearTimer", JS_NewCFunction(ctx, JsClearTimer, "clearTimer", 1));

    // Enum objects
    JSValue csTeam = JS_NewObject(ctx);
    JS_SetPropertyStr(ctx, csTeam, "Unassigned", JS_NewInt32(ctx, 0));
    JS_SetPropertyStr(ctx, csTeam, "Terrorist", JS_NewInt32(ctx, 1));
    JS_SetPropertyStr(ctx, csTeam, "CT", JS_NewInt32(ctx, 2));
    JS_SetPropertyStr(ctx, csTeam, "Spectator", JS_NewInt32(ctx, 3));
    JS_SetModuleExport(ctx, m, "CsTeam", csTeam);

    JSValue armorType = JS_NewObject(ctx);
    JS_SetPropertyStr(ctx, armorType, "None", JS_NewInt32(ctx, 0));
    JS_SetPropertyStr(ctx, armorType, "Kevlar", JS_NewInt32(ctx, 1));
    JS_SetPropertyStr(ctx, armorType, "VestHelm", JS_NewInt32(ctx, 2));
    JS_SetModuleExport(ctx, m, "ArmorType", armorType);

    JSValue giveType = JS_NewObject(ctx);
    JS_SetPropertyStr(ctx, giveType, "Append", JS_NewInt32(ctx, 0));
    JS_SetPropertyStr(ctx, giveType, "Replace", JS_NewInt32(ctx, 1));
    JS_SetPropertyStr(ctx, giveType, "DropAndReplace", JS_NewInt32(ctx, 2));
    JS_SetModuleExport(ctx, m, "GiveType", giveType);

    JSValue winStatus = JS_NewObject(ctx);
    JS_SetPropertyStr(ctx, winStatus, "None", JS_NewInt32(ctx, 0));
    JS_SetPropertyStr(ctx, winStatus, "CTs", JS_NewInt32(ctx, 1));
    JS_SetPropertyStr(ctx, winStatus, "Terrorists", JS_NewInt32(ctx, 2));
    JS_SetPropertyStr(ctx, winStatus, "Draw", JS_NewInt32(ctx, 3));
    JS_SetModuleExport(ctx, m, "WinStatus", winStatus);

    JSValue grenadeSlot = JS_NewObject(ctx);
    JS_SetPropertyStr(ctx, grenadeSlot, "HE", JS_NewInt32(ctx, 0));
    JS_SetPropertyStr(ctx, grenadeSlot, "Flash", JS_NewInt32(ctx, 1));
    JS_SetPropertyStr(ctx, grenadeSlot, "Smoke", JS_NewInt32(ctx, 2));
    JS_SetModuleExport(ctx, m, "GrenadeSlot", grenadeSlot);

    // players
    JSValue players = JS_NewObject(ctx);
    SetMethod(ctx, players, "all", Players_all, 0);
    SetMethod(ctx, players, "alive", Players_alive, 0);
    SetMethod(ctx, players, "byId", Players_byId, 1);
    SetMethod(ctx, players, "count", Players_count, 0);
    JS_SetModuleExport(ctx, m, "players", players);

    // entities
    JSValue entities = JS_NewObject(ctx);
    SetMethod(ctx, entities, "byId", Entities_byId, 1);
    SetMethod(ctx, entities, "create", Entities_create, 1);
    SetMethod(ctx, entities, "createTriggerBox", Entities_createTriggerBox, 3);
    SetMethod(ctx, entities, "createSolidBox", Entities_createSolidBox, 4);
    SetMethod(ctx, entities, "useEntity", Entities_useEntity, 2);
    SetMethod(ctx, entities, "fireTargets", Entities_fireTargets, 2);
    SetMethod(ctx, entities, "createBoss", Entities_createBoss, 1);
    SetMethod(ctx, entities, "destroyBoss", Entities_destroyBoss, 1);
    SetMethod(ctx, entities, "findByClass", Entities_findByClass, 1);
    SetMethod(ctx, entities, "findInSphere", Entities_findInSphere, 2);
    SetMethod(ctx, entities, "isHullVacant", Entities_isHullVacant, 3);
    SetMethod(ctx, entities, "traceLine", Entities_traceLine, 4);
    SetMethod(ctx, entities, "traceHull", Entities_traceHull, 5);
    SetMethod(ctx, entities, "getWeaponClip", Entities_getWeaponClip, 1);
    SetMethod(ctx, entities, "setWeaponClip", Entities_setWeaponClip, 2);
    SetMethod(ctx, entities, "getWeaponMaxBpAmmo", Entities_getWeaponMaxBpAmmo, 1);
    SetMethod(ctx, entities, "getWeaponMaxClip", Entities_getWeaponMaxClip, 1);
    SetMethod(ctx, entities, "getWeaponIdByName", Entities_getWeaponIdByName, 1);
    JS_SetModuleExport(ctx, m, "entities", entities);

    // server
    JSValue server = JS_NewObject(ctx);
    SetGetterSetter(ctx, server, "version", Server_getVersion, nullptr);
    SetGetterSetter(ctx, server, "mapName", Server_getMapName, nullptr);
    SetGetterSetter(ctx, server, "cstrikeDir", Server_getCstrikeDir, nullptr);
    SetGetterSetter(ctx, server, "scriptsDir", Server_getScriptsDir, nullptr);
    SetGetterSetter(ctx, server, "gameTime", Server_getGameTime, nullptr);
    SetGetterSetter(ctx, server, "realTime", Server_getRealTime, nullptr);
    SetGetterSetter(ctx, server, "maxPlayers", Server_getMaxPlayers, nullptr);
    SetGetterSetter(ctx, server, "gameStarted", Server_getGameStarted, nullptr);
    SetGetterSetter(ctx, server, "freezePeriod", Server_getFreezePeriod, nullptr);
    SetGetterSetter(ctx, server, "roundElapsed", Server_getRoundElapsed, nullptr);
    SetGetterSetter(ctx, server, "apiVersions", Server_getApiVersions, nullptr);
    SetMethod(ctx, server, "print", Server_print, 1);
    SetMethod(ctx, server, "command", Server_command, 1);
    SetMethod(ctx, server, "changeMap", Server_changeMap, 2);
    SetMethod(ctx, server, "log", Server_log, 1);
    SetMethod(ctx, server, "error", Server_error, 1);
    SetMethod(ctx, server, "getCvarFloat", Server_getCvarFloat, 1);
    SetMethod(ctx, server, "getCvarString", Server_getCvarString, 1);
    SetMethod(ctx, server, "setCvarFloat", Server_setCvarFloat, 2);
    SetMethod(ctx, server, "setCvarString", Server_setCvarString, 2);
    SetMethod(ctx, server, "endRound", Server_endRound, 5);
    SetMethod(ctx, server, "precacheModel", Server_precacheModel, 1);
    SetMethod(ctx, server, "precacheSound", Server_precacheSound, 1);
    SetMethod(ctx, server, "precacheGeneric", Server_precacheGeneric, 1);
    SetMethod(ctx, server, "isPrecacheOpen", Server_isPrecacheOpen, 0);
    SetMethod(ctx, server, "precacheStats", Server_precacheStats, 0);
    SetMethod(ctx, server, "reloadPrecacheRules", Server_reloadPrecacheRules, 0);
    SetMethod(ctx, server, "stripperStats", Server_stripperStats, 0);
    SetMethod(ctx, server, "reloadStripperRules", Server_reloadStripperRules, 0);
    SetMethod(ctx, server, "radiusDamage", Server_radiusDamage, 6);
    SetMethod(ctx, server, "readFile", Server_readFile, 1);
    SetMethod(ctx, server, "writeFile", Server_writeFile, 2);
    SetMethod(ctx, server, "fileExists", Server_fileExists, 1);
    SetMethod(ctx, server, "writeFileAtomic", Server_writeFileAtomic, 3);
    SetMethod(ctx, server, "listDir", Server_listDir, 1);
    SetMethod(ctx, server, "deleteFile", Server_deleteFile, 1);
    SetMethod(ctx, server, "sha256", Server_sha256, 1);
    SetMethod(ctx, server, "hashPassword", Server_hashPassword, 3);
    SetMethod(ctx, server, "hashPasswordPbkdf2", Server_hashPasswordPbkdf2, 3);
    SetMethod(ctx, server, "hashPasswordPbkdf2Async", Server_hashPasswordPbkdf2Async, 3);
    SetMethod(ctx, server, "randomHex", Server_randomHex, 1);
    SetMethod(ctx, server, "vmStats", Server_vmStats, 0);
    SetMethod(ctx, server, "registerNextClientAsset", Server_registerNextClientAsset, 3);
    SetMethod(ctx, server, "nextClientStats", Server_nextClientStats, 0);
    JS_SetModuleExport(ctx, m, "server", server);

    // cvar convenience alias
    JSValue cvar = JS_NewObject(ctx);
    SetMethod(ctx, cvar, "getFloat", Server_getCvarFloat, 1);
    SetMethod(ctx, cvar, "getString", Server_getCvarString, 1);
    SetMethod(ctx, cvar, "setFloat", Server_setCvarFloat, 2);
    SetMethod(ctx, cvar, "setString", Server_setCvarString, 2);
    JS_SetModuleExport(ctx, m, "cvar", cvar);

    // hud
    JSValue hud = JS_NewObject(ctx);
    SetMethod(ctx, hud, "chat", Hud_chat, 2);
    SetMethod(ctx, hud, "centerText", Hud_centerText, 2);
    SetMethod(ctx, hud, "hud", Hud_hud, 3);
    SetMethod(ctx, hud, "dhud", Hud_dhud, 3);
    SetMethod(ctx, hud, "barTime2", Hud_barTime2, 3);
    SetMethod(ctx, hud, "scenarioIcon", Hud_scenarioIcon, 6);
    SetMethod(ctx, hud, "statusIcon", Hud_statusIcon, 6);
    SetMethod(ctx, hud, "money", Hud_money, 3);
    SetMethod(ctx, hud, "screenFade", Hud_screenFade, 2);
    SetMethod(ctx, hud, "screenShake", Hud_screenShake, 2);
    SetMethod(ctx, hud, "statusText", Hud_statusText, 3);
    SetMethod(ctx, hud, "deathMessage", Hud_deathMessage, 4);
    JS_SetModuleExport(ctx, m, "hud", hud);

    // radar
    JSValue radarObj = JS_NewObject(ctx);
    SetMethod(ctx, radarObj, "hostagePos", Radar_hostagePos, 4);
    SetMethod(ctx, radarObj, "hostageKill", Radar_hostageKill, 2);
    SetMethod(ctx, radarObj, "hostageAlert", Radar_hostageAlert, 3);
    SetMethod(ctx, radarObj, "bombDrop", Radar_bombDrop, 3);
    SetMethod(ctx, radarObj, "bombPickup", Radar_bombPickup, 1);
    JS_SetModuleExport(ctx, m, "radar", radarObj);

    // sound
    JSValue sound = JS_NewObject(ctx);
    SetMethod(ctx, sound, "emit", Sound_emit, 8);
    SetMethod(ctx, sound, "emitAt", Sound_emitAt, 6);
    SetMethod(ctx, sound, "sendAudio", Sound_sendAudio, 3);
    JS_SetModuleExport(ctx, m, "sound", sound);

    // fx
    JSValue fx = JS_NewObject(ctx);
    SetMethod(ctx, fx, "beamCylinder", Fx_beamCylinder, 4);
    SetMethod(ctx, fx, "beamEnts", Fx_beamEnts, 9);
    SetMethod(ctx, fx, "beamFollow", Fx_beamFollow, 6);
    SetMethod(ctx, fx, "beamPoints", Fx_beamPoints, 9);
    SetMethod(ctx, fx, "beamPointsTo", Fx_beamPointsTo, 10);
    SetMethod(ctx, fx, "killBeam", Fx_killBeam, 1);
    SetMethod(ctx, fx, "dlight", Fx_dlight, 5);
    SetMethod(ctx, fx, "tempSprite", Fx_tempSprite, 4);
    SetMethod(ctx, fx, "sparks", Fx_sparks, 1);
    JS_SetModuleExport(ctx, m, "fx", fx);

    // worldUi
    JSValue worldUiObj = JS_NewObject(ctx);
    SetMethod(ctx, worldUiObj, "precache", WorldUi_precache, 0);
    SetMethod(ctx, worldUiObj, "setBossBar", WorldUi_setBossBar, 5);
    SetMethod(ctx, worldUiObj, "removeBossBar", WorldUi_removeBossBar, 1);
    SetMethod(ctx, worldUiObj, "recordBossDamage", WorldUi_recordBossDamage, 4);
    SetMethod(ctx, worldUiObj, "setPlayerEnabled", WorldUi_setPlayerEnabled, 2);
    SetMethod(ctx, worldUiObj, "isPlayerEnabled", WorldUi_isPlayerEnabled, 1);
    SetMethod(ctx, worldUiObj, "clear", WorldUi_clear, 0);
    SetMethod(ctx, worldUiObj, "stats", WorldUi_stats, 0);
    JS_SetModuleExport(ctx, m, "worldUi", worldUiObj);

    // bsp
    JSValue bspObj = JS_NewObject(ctx);
    SetMethod(ctx, bspObj, "getMapData", Bsp_getMapData, 0);
    SetMethod(ctx, bspObj, "getEntities", Bsp_getEntities, 1);
    SetMethod(ctx, bspObj, "getObjectives", Bsp_getObjectives, 0);
    SetMethod(ctx, bspObj, "getCausalGraph", Bsp_getCausalGraph, 0);
    SetMethod(ctx, bspObj, "parseSynthetic", Bsp_parseSynthetic, 3);
    JS_SetModuleExport(ctx, m, "bsp", bspObj);

    // hide
    JSValue hideObj = JS_NewObject(ctx);
    SetMethod(ctx, hideObj, "setMode", Hide_setMode, 3);
    SetMethod(ctx, hideObj, "getMode", Hide_getMode, 1);
    SetMethod(ctx, hideObj, "setPlayerMode", Hide_setMode, 3);
    SetMethod(ctx, hideObj, "getPlayerMode", Hide_getMode, 1);
    SetMethod(ctx, hideObj, "setMask", Hide_setMask, 2);
    SetMethod(ctx, hideObj, "getMask", Hide_getMask, 1);
    SetMethod(ctx, hideObj, "refresh", Hide_refresh, 0);
    JS_SetModuleExport(ctx, m, "hide", hideObj);

    // semiclip
    JSValue semiclipObj = JS_NewObject(ctx);
    SetMethod(ctx, semiclipObj, "setMode", Semiclip_setMode, 1);
    SetMethod(ctx, semiclipObj, "getMode", Semiclip_getMode, 0);
    SetMethod(ctx, semiclipObj, "setPlayerTeam", Semiclip_setPlayerTeam, 2);
    JS_SetModuleExport(ctx, m, "semiclip", semiclipObj);

    // physics
    JSValue physicsObj = JS_NewObject(ctx);
    SetMethod(ctx, physicsObj, "setFastBhop", Physics_setFastBhop, 2);
    SetMethod(ctx, physicsObj, "isFastBhop", Physics_isFastBhop, 0);
    SetMethod(ctx, physicsObj, "getBhopMaxSpeed", Physics_getBhopMaxSpeed, 0);
    SetMethod(ctx, physicsObj, "setNoJumpSlowdown", Physics_setNoJumpSlowdown, 1);
    SetMethod(ctx, physicsObj, "isNoJumpSlowdown", Physics_isNoJumpSlowdown, 0);
    SetMethod(ctx, physicsObj, "setDoubleJump", Physics_setDoubleJump, 4);
    JS_SetModuleExport(ctx, m, "physics", physicsObj);

    // lighting
    JSValue lightingObj = JS_NewObject(ctx);
    SetMethod(ctx, lightingObj, "setGlobal", Lighting_setGlobal, 2);
    SetMethod(ctx, lightingObj, "setPlayer", Lighting_setPlayer, 3);
    SetMethod(ctx, lightingObj, "reset", Lighting_reset, 0);
    JS_SetModuleExport(ctx, m, "lighting", lightingObj);

    // lasers
    JSValue lasersObj = JS_NewObject(ctx);
    SetMethod(ctx, lasersObj, "spawn", Lasers_spawn, 1);
    SetMethod(ctx, lasersObj, "remove", Lasers_remove, 1);
    SetMethod(ctx, lasersObj, "clear", Lasers_clear, 0);
    SetMethod(ctx, lasersObj, "count", Lasers_count, 0);
    SetMethod(ctx, lasersObj, "list", Lasers_list, 0);
    JS_SetModuleExport(ctx, m, "lasers", lasersObj);

    // bossMotor
    JSValue bossMotorObj = JS_NewObject(ctx);
    SetMethod(ctx, bossMotorObj, "register", BossMotor_register, 2);
    SetMethod(ctx, bossMotorObj, "unregister", BossMotor_unregister, 1);
    SetMethod(ctx, bossMotorObj, "clear", BossMotor_clear, 0);
    SetMethod(ctx, bossMotorObj, "setCommand", BossMotor_setCommand, 2);
    SetMethod(ctx, bossMotorObj, "getState", BossMotor_getState, 1);
    SetMethod(ctx, bossMotorObj, "pushNearby", BossMotor_pushNearby, 3);
    JS_SetModuleExport(ctx, m, "bossMotor", bossMotorObj);

    // bots
    JSValue botsObj = JS_NewObject(ctx);
    SetMethod(ctx, botsObj, "setBackend", Bots_setBackend, 1);
    SetMethod(ctx, botsObj, "setNativeConfig", Bots_setNativeConfig, 4);
    SetMethod(ctx, botsObj, "backend", Bots_getBackend, 0);
    SetMethod(ctx, botsObj, "available", Bots_getAvailable, 0);
    SetMethod(ctx, botsObj, "version", Bots_getVersion, 0);
    SetMethod(ctx, botsObj, "list", Bots_list, 0);
    SetMethod(ctx, botsObj, "count", Bots_count, 0);
    SetMethod(ctx, botsObj, "isBot", Bots_isBot, 1);
    SetMethod(ctx, botsObj, "add", Bots_add, 1);
    SetMethod(ctx, botsObj, "kick", Bots_kick, 1);
    SetMethod(ctx, botsObj, "quota", Bots_quota, 0);
    SetMethod(ctx, botsObj, "setQuota", Bots_setQuota, 1);
    SetMethod(ctx, botsObj, "setGoal", Bots_setGoal, 2);
    SetMethod(ctx, botsObj, "setGoalNode", Bots_setGoalNode, 2);
    SetMethod(ctx, botsObj, "setMovement", Bots_setMovement, 2);
    SetMethod(ctx, botsObj, "setLookAt", Bots_setLookAt, 2);
    SetMethod(ctx, botsObj, "brainStatus", Bots_brainStatus, 0);
    SetMethod(ctx, botsObj, "setTestOverrides", Bots_setTestOverrides, 1);
    SetMethod(ctx, botsObj, "startTrace", Bots_startTrace, 1);
    SetMethod(ctx, botsObj, "stopTrace", Bots_stopTrace, 0);
    SetMethod(ctx, botsObj, "traceStatus", Bots_traceStatus, 0);
    SetMethod(ctx, botsObj, "startRecording", Bots_startRecording, 1);
    SetMethod(ctx, botsObj, "stopRecording", Bots_stopRecording, 1);
    SetMethod(ctx, botsObj, "setBrainProfile", Bots_setBrainProfile, 1);
    SetMethod(ctx, botsObj, "setBrainEnabled", Bots_setBrainEnabled, 1);
    SetMethod(ctx, botsObj, "setBrainHold", Bots_setBrainHold, 1);
    SetMethod(ctx, botsObj, "setCombatOverride", Bots_setCombatOverride, 2);
    SetMethod(ctx, botsObj, "getPathNode", Bots_getPathNode, 2);
    SetMethod(ctx, botsObj, "setDifficulty", Bots_setDifficulty, 2);
    SetMethod(ctx, botsObj, "setPersonality", Bots_setPersonality, 2);
    SetMethod(ctx, botsObj, "getState", Bots_getState, 1);
    SetMethod(ctx, botsObj, "hasGraph", Bots_hasGraph, 0);
    SetMethod(ctx, botsObj, "nodeCount", Bots_nodeCount, 0);
    SetMethod(ctx, botsObj, "findNearestNode", Bots_findNearestNode, 2);
    SetMethod(ctx, botsObj, "getNodeOrigin", Bots_getNodeOrigin, 1);
    SetMethod(ctx, botsObj, "getNodeFlags", Bots_getNodeFlags, 1);
    SetMethod(ctx, botsObj, "isNodeReachable", Bots_isNodeReachable, 2);
    SetMethod(ctx, botsObj, "getNodeDistance", Bots_getNodeDistance, 2);
    SetMethod(ctx, botsObj, "setChatMode", Bots_setChatMode, 2);
    SetMethod(ctx, botsObj, "getChatMode", Bots_getChatMode, 1);
    SetMethod(ctx, botsObj, "sendChat", Bots_sendChat, 4);
    JS_SetModuleExport(ctx, m, "bots", botsObj);

    // state
    JSValue stateObj = JS_NewObject(ctx);
    SetMethod(ctx, stateObj, "get", State_get, 1);
    SetMethod(ctx, stateObj, "set", State_set, 2);
    SetMethod(ctx, stateObj, "del", State_del, 1);
    SetMethod(ctx, stateObj, "has", State_has, 1);
    SetMethod(ctx, stateObj, "clear", State_clear, 0);
    JS_SetModuleExport(ctx, m, "state", stateObj);

    // storage
    JSValue storageObj = JS_NewObject(ctx);
    SetMethod(ctx, storageObj, "load", Storage_load, 2);
    SetMethod(ctx, storageObj, "save", Storage_save, 3);
    SetMethod(ctx, storageObj, "remove", Storage_remove, 2);
    SetMethod(ctx, storageObj, "get", Storage_load, 2);
    SetMethod(ctx, storageObj, "set", Storage_save, 3);
    SetMethod(ctx, storageObj, "del", Storage_remove, 2);
    JS_SetModuleExport(ctx, m, "storage", storageObj);

    // perf
    JSValue perfObj = JS_NewObject(ctx);
    SetMethod(ctx, perfObj, "nowMs", Perf_nowMs, 0);
    SetMethod(ctx, perfObj, "begin", Perf_begin, 1);
    SetMethod(ctx, perfObj, "end", Perf_end, 1);
    SetMethod(ctx, perfObj, "snapshot", Perf_snapshot, 0);
    SetMethod(ctx, perfObj, "reset", Perf_reset, 0);
    SetMethod(ctx, perfObj, "report", Perf_report, 0);
    SetMethod(ctx, perfObj, "vmStats", Server_vmStats, 0);
    JS_SetModuleExport(ctx, m, "perf", perfObj);

    // vec
    JSValue vecObj = JS_NewObject(ctx);
    SetMethod(ctx, vecObj, "add", Vec_add, 2);
    SetMethod(ctx, vecObj, "sub", Vec_sub, 2);
    SetMethod(ctx, vecObj, "scale", Vec_scale, 2);
    SetMethod(ctx, vecObj, "dot", Vec_dot, 2);
    SetMethod(ctx, vecObj, "length", Vec_length, 1);
    SetMethod(ctx, vecObj, "length2D", Vec_length2D, 1);
    SetMethod(ctx, vecObj, "distance", Vec_distance, 2);
    SetMethod(ctx, vecObj, "normalize", Vec_normalize, 1);
    JS_SetModuleExport(ctx, m, "vec", vecObj);

    // ezCompat (Escapers-Zone AMX Mod X compatibility bridge)
    JSValue ezCompatObj = JS_NewObject(ctx);
    SetMethod(ctx, ezCompatObj, "isAttached", EzCompat_isAttached, 0);
    SetMethod(ctx, ezCompatObj, "setActionHandler", EzCompat_setActionHandler, 1);
    SetMethod(ctx, ezCompatObj, "setRegistryHandler", EzCompat_setRegistryHandler, 1);
    SetMethod(ctx, ezCompatObj, "getItems", EzCompat_getItems, 0);
    SetMethod(ctx, ezCompatObj, "getHumanClasses", EzCompat_getHumanClasses, 0);
    SetMethod(ctx, ezCompatObj, "getZombieClasses", EzCompat_getZombieClasses, 0);
    SetMethod(ctx, ezCompatObj, "getGamemodes", EzCompat_getGamemodes, 0);
    SetMethod(ctx, ezCompatObj, "setGamemodeState", EzCompat_setGamemodeState, 2);
    SetMethod(ctx, ezCompatObj, "getAmbience", EzCompat_getAmbience, 0);
    SetMethod(ctx, ezCompatObj, "syncXVars", EzCompat_syncXVars, 1);
    SetMethod(ctx, ezCompatObj, "setWeaponModel", EzCompat_setWeaponModel, 4);
    SetMethod(ctx, ezCompatObj, "removeWeaponModel", EzCompat_removeWeaponModel, 3);
    SetMethod(ctx, ezCompatObj, "consumeMenuText", EzCompat_consumeMenuText, 1);
    SetMethod(ctx, ezCompatObj, "fireForward", EzCompat_fireForward, 1);
    JS_SetModuleExport(ctx, m, "ezCompat", ezCompatObj);

    return 0;
}


JSModuleDef* RegisterRezeModule(JSContext* ctx, const char* moduleName) {
    JSModuleDef* m = JS_NewCModule(ctx, moduleName, InitRezeModule);
    if (!m) return nullptr;
    for (const char* name : kRezeExports) {
        if (JS_AddModuleExport(ctx, m, name) < 0) {
            return nullptr;
        }
    }
    return m;
}


} // namespace reze::vm_internal
