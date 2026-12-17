#include "bridge/regame_internal.h"

using namespace reze::regame_bridge;

namespace reze::engine {

// --- HUD, DHUD, Chat, Menus, BarTime2, Scenario, ScreenFade & TempEntities ---

// AMXX client_print_color parity: GoldSrc SayText colors are control bytes
// (\x01 default, \x02, \x03 team, \x04 green) — translate ^1..^4 caret codes,
// otherwise clients render the literal "^4" text. Translation only shrinks
// the string (2 chars -> 1 byte), so the SayText size cap is preserved.
static size_t TranslateChatColorCodes(const char* in, char* out, size_t outSize) {
    size_t o = 0;
    for (size_t i = 0; in[i] != '\0' && o + 1 < outSize;) {
        if (in[i] == '^' && in[i + 1] >= '1' && in[i + 1] <= '4') {
            out[o++] = static_cast<char>(in[i + 1] - '0');
            i += 2;
        } else {
            out[o++] = in[i++];
        }
    }
    out[o] = '\0';
    return o;
}

void SendChat(int target, const char* text) {
    if (!text) return;
    if (!g_MsgIds.sayText) g_MsgIds.sayText = ResolveUserMsg("SayText");
    if (!g_MsgIds.sayText) return;

    // GoldSrc SayText caps payload around 190 bytes
    char buf[191];
    TranslateChatColorCodes(text, buf, sizeof(buf));

    const int sender = (target > 0) ? target : 1;
    if (!BeginMsgToTarget(target, g_MsgIds.sayText, true)) return;
    g_engfuncs.pfnWriteByte(sender);
    g_engfuncs.pfnWriteString(buf);
    g_engfuncs.pfnMessageEnd();
}

void SendCenterText(int target, const char* text) {
    if (!text) return;
    if (!g_MsgIds.textMsg) g_MsgIds.textMsg = ResolveUserMsg("TextMsg");
    if (!BeginMsgToTarget(target, g_MsgIds.textMsg, true)) return;
    g_engfuncs.pfnWriteByte(4 /* HUD_PRINTCENTER */);
    g_engfuncs.pfnWriteString(TruncateWireText(text, 190).c_str());
    g_engfuncs.pfnMessageEnd();
}

void SendConsolePrint(int target, const char* text) {
    if (!text) return;
    if (target == 0) {
        // Server console is not a wire message: keep it unlimited.
        ServerPrint(text);
        return;
    }
    if (!g_MsgIds.textMsg) g_MsgIds.textMsg = ResolveUserMsg("TextMsg");
    if (!BeginMsgToTarget(target, g_MsgIds.textMsg, true)) return;
    g_engfuncs.pfnWriteByte(2 /* HUD_PRINTCONSOLE */);
    g_engfuncs.pfnWriteString(TruncateWireText(text, 190).c_str());
    g_engfuncs.pfnMessageEnd();
}

void SendHudMessage(int target, const HudParams& p, const char* text) {
    if (!text || !g_engfuncs.pfnMessageBegin) return;
    if (target == 0) {
        g_engfuncs.pfnMessageBegin(MSG_BROADCAST, SVC_TEMPENTITY, nullptr, nullptr);
    } else {
        if (!IsPlayerConnected(target) || IsPlayerBot(target) || IsPlayerHltv(target)) return;
        edict_t* e = EdictOf(target);
        if (!e || !e->pvPrivateData) return;
        g_engfuncs.pfnMessageBegin(MSG_ONE_UNRELIABLE, SVC_TEMPENTITY, nullptr, e);
    }

    g_engfuncs.pfnWriteByte(TE_TEXTMESSAGE);
    // Channel 0 is reserved by the engine (it collides with the default
    // channel and overwrites other HUD text), so only honour explicit
    // channels 1-4 and cycle through 1-4 for anything else.
    static int s_NextHudChannel = 1;
    int channel;
    if (p.channel >= 1 && p.channel <= 4) {
        channel = p.channel;
    } else {
        channel = s_NextHudChannel;
        s_NextHudChannel = (s_NextHudChannel % 4) + 1;
    }
    g_engfuncs.pfnWriteByte(channel);
    g_engfuncs.pfnWriteShort(PackS16(p.x, static_cast<float>(1 << 13)));
    g_engfuncs.pfnWriteShort(PackS16(p.y, static_cast<float>(1 << 13)));
    g_engfuncs.pfnWriteByte(p.effects);
    g_engfuncs.pfnWriteByte(p.r);
    g_engfuncs.pfnWriteByte(p.g);
    g_engfuncs.pfnWriteByte(p.b);
    g_engfuncs.pfnWriteByte(0);
    g_engfuncs.pfnWriteByte(255);
    g_engfuncs.pfnWriteByte(255);
    g_engfuncs.pfnWriteByte(250);
    g_engfuncs.pfnWriteByte(0);
    g_engfuncs.pfnWriteShort(PackU16(p.fadeIn, 256.0f));
    g_engfuncs.pfnWriteShort(PackU16(p.fadeOut, 256.0f));
    g_engfuncs.pfnWriteShort(PackU16(p.holdTime, 256.0f));
    if (p.effects == 2) {
        g_engfuncs.pfnWriteShort(PackU16(p.fxTime, 256.0f));
    }
    g_engfuncs.pfnWriteString(TruncateWireText(text, 479).c_str());
    g_engfuncs.pfnMessageEnd();
}

void SendDhudMessage(int target, const DhudParams& p, const char* text) {
    if (!text || !g_engfuncs.pfnMessageBegin) return;

    // msg[128] caps the DRC_CMD_MESSAGE text at 127 bytes; the SVC_DIRECTOR
    // length byte is len + 31 <= 158 < 255, so the payload length byte is safe.
    char msg[128];
    std::snprintf(msg, sizeof(msg), "%s", text);
    const int len = static_cast<int>(std::strlen(msg));

    if (target == 0) {
        g_engfuncs.pfnMessageBegin(MSG_BROADCAST, SVC_DIRECTOR, nullptr, nullptr);
    } else {
        if (!IsPlayerConnected(target) || IsPlayerBot(target) || IsPlayerHltv(target)) return;
        edict_t* e = EdictOf(target);
        if (!e || !e->pvPrivateData) return;
        g_engfuncs.pfnMessageBegin(MSG_ONE_UNRELIABLE, SVC_DIRECTOR, nullptr, e);
    }

    auto floatBits = [](float f) -> int32_t {
        int32_t out = 0;
        std::memcpy(&out, &f, sizeof(out));
        return out;
    };

    const int32_t colorLong = (static_cast<int32_t>(p.r) << 16) |
                              (static_cast<int32_t>(p.g) << 8) |
                              static_cast<int32_t>(p.b);

    g_engfuncs.pfnWriteByte(len + 31);
    g_engfuncs.pfnWriteByte(DRC_CMD_MESSAGE);
    g_engfuncs.pfnWriteByte(p.effects);
    g_engfuncs.pfnWriteLong(colorLong);
    g_engfuncs.pfnWriteLong(floatBits(p.x));
    g_engfuncs.pfnWriteLong(floatBits(p.y));
    g_engfuncs.pfnWriteLong(floatBits(p.fadeIn));
    g_engfuncs.pfnWriteLong(floatBits(p.fadeOut));
    g_engfuncs.pfnWriteLong(floatBits(p.holdTime));
    g_engfuncs.pfnWriteLong(floatBits(p.fxTime));
    g_engfuncs.pfnWriteString(msg);
    g_engfuncs.pfnMessageEnd();
}

void SendBarTime2(int target, int durationSec, float startPercent) {
    if (!g_MsgIds.barTime2) g_MsgIds.barTime2 = ResolveUserMsg("BarTime2");
    if (!BeginMsgToTarget(target, g_MsgIds.barTime2, true)) return;
    g_engfuncs.pfnWriteShort(std::max(0, durationSec));
    g_engfuncs.pfnWriteShort(static_cast<int>(std::clamp(startPercent, 0.0f, 100.0f)));
    g_engfuncs.pfnMessageEnd();
}

void SendScenarioIcon(int target, bool active, const char* sprite, int alpha, int flashRate, int flashDelay) {
    if (!g_MsgIds.scenario) g_MsgIds.scenario = ResolveUserMsg("Scenario");
    if (!BeginMsgToTarget(target, g_MsgIds.scenario, true)) return;
    g_engfuncs.pfnWriteByte(active ? 1 : 0);
    if (active) {
        // Sprite field matches SendStatusIcon's 64-byte cap: 1 + (1+64) + 1 +
        // 4 (flash shorts) = 71 bytes, safely inside the 192-byte UserMsg cap.
        g_engfuncs.pfnWriteString(TruncateWireText(sprite, 64).c_str());
        g_engfuncs.pfnWriteByte(std::clamp(alpha, 0, 255));
        if (flashRate > 0) {
            g_engfuncs.pfnWriteShort(flashRate);
            g_engfuncs.pfnWriteShort(flashDelay);
        }
    }
    g_engfuncs.pfnMessageEnd();
}

void SendStatusIcon(int target, int status, const char* sprite, int r, int g, int b) {
    if (!sprite || !sprite[0]) return;
    if (!g_MsgIds.statusIcon) g_MsgIds.statusIcon = ResolveUserMsg("StatusIcon");
    if (!BeginMsgToTarget(target, g_MsgIds.statusIcon, true)) return;
    const int st = std::clamp(status, 0, 2);
    g_engfuncs.pfnWriteByte(st);
    g_engfuncs.pfnWriteString(TruncateWireText(sprite, 64).c_str());
    if (st != 0) {
        g_engfuncs.pfnWriteByte(std::clamp(r, 0, 255));
        g_engfuncs.pfnWriteByte(std::clamp(g, 0, 255));
        g_engfuncs.pfnWriteByte(std::clamp(b, 0, 255));
    }
    g_engfuncs.pfnMessageEnd();
}

void SendMoney(int target, int amount, bool flash) {
    if (!g_MsgIds.money) g_MsgIds.money = ResolveUserMsg("Money");
    if (!BeginMsgToTarget(target, g_MsgIds.money, true)) return;
    g_engfuncs.pfnWriteLong(std::clamp(amount, 0, 999999));
    g_engfuncs.pfnWriteByte(flash ? 1 : 0);
    g_engfuncs.pfnMessageEnd();
}

void SendScreenFade(int target, const ScreenFadeParams& p) {
    if (!g_MsgIds.screenFade) g_MsgIds.screenFade = ResolveUserMsg("ScreenFade");
    if (!BeginMsgToTarget(target, g_MsgIds.screenFade, false)) return;
    g_engfuncs.pfnWriteShort(PackU16(p.durationSec, static_cast<float>(1 << 12)));
    g_engfuncs.pfnWriteShort(PackU16(p.holdSec, static_cast<float>(1 << 12)));
    g_engfuncs.pfnWriteShort(p.flags);
    g_engfuncs.pfnWriteByte(p.r);
    g_engfuncs.pfnWriteByte(p.g);
    g_engfuncs.pfnWriteByte(p.b);
    g_engfuncs.pfnWriteByte(p.alpha);
    g_engfuncs.pfnMessageEnd();
}

void SendScreenShake(int target, const ScreenShakeParams& p) {
    if (!g_MsgIds.screenShake) g_MsgIds.screenShake = ResolveUserMsg("ScreenShake");
    if (!BeginMsgToTarget(target, g_MsgIds.screenShake, false)) return;
    g_engfuncs.pfnWriteShort(PackU16(std::clamp(p.amplitude, 0.0f, 15.9f), 4096.0f));
    g_engfuncs.pfnWriteShort(PackU16(std::clamp(p.durationSec, 0.0f, 15.9f), 4096.0f));
    g_engfuncs.pfnWriteShort(PackU16(std::clamp(p.frequency, 0.0f, 255.9f), 256.0f));
    g_engfuncs.pfnMessageEnd();
}

void SendStatusText(int target, int line, const char* text) {
    if (!text) return;
    if (!g_MsgIds.statusText) g_MsgIds.statusText = ResolveUserMsg("StatusText");
    if (!BeginMsgToTarget(target, g_MsgIds.statusText, false)) return;
    g_engfuncs.pfnWriteByte(line);
    g_engfuncs.pfnWriteString(TruncateWireText(text, 190).c_str());
    g_engfuncs.pfnMessageEnd();
}

void SendDeathMessage(int killer, int victim, bool headshot, const char* weaponName) {
    if (!g_MsgIds.deathMsg) g_MsgIds.deathMsg = ResolveUserMsg("DeathMsg");
    if (!BeginMsgToTarget(0, g_MsgIds.deathMsg, false)) return;
    g_engfuncs.pfnWriteByte(std::clamp(killer, 0, reze::kMaxPlayers));
    g_engfuncs.pfnWriteByte(std::clamp(victim, 0, reze::kMaxPlayers));
    g_engfuncs.pfnWriteByte(headshot ? 1 : 0);
    g_engfuncs.pfnWriteString(TruncateWireText(weaponName ? weaponName : "world", 64).c_str());
    g_engfuncs.pfnMessageEnd();
}

// --- CS 1.6 Radar Protocol ---
// Unreliable user messages (MSG_BROADCAST / MSG_ONE_UNRELIABLE via
// BeginMsgToTarget(..., false)); bots and HLTV are skipped automatically.

void SendRadarHostagePos(int target, int flag, int slotId, const Vec3& origin) {
    if (!g_MsgIds.hostagePos) g_MsgIds.hostagePos = ResolveUserMsg("HostagePos");
    if (!BeginMsgToTarget(target, g_MsgIds.hostagePos, false)) return;
    g_engfuncs.pfnWriteByte(flag ? 1 : 0);
    g_engfuncs.pfnWriteByte(std::clamp(slotId, 1, 20));
    g_engfuncs.pfnWriteCoord(origin.x);
    g_engfuncs.pfnWriteCoord(origin.y);
    g_engfuncs.pfnWriteCoord(origin.z);
    g_engfuncs.pfnMessageEnd();
}

void SendRadarHostageKill(int target, int slotId) {
    if (!g_MsgIds.hostageK) g_MsgIds.hostageK = ResolveUserMsg("HostageK");
    if (!BeginMsgToTarget(target, g_MsgIds.hostageK, false)) return;
    g_engfuncs.pfnWriteByte(std::clamp(slotId, 1, 20));
    g_engfuncs.pfnMessageEnd();
}

void SendRadarBombDrop(int target, const Vec3& origin, bool planted) {
    if (!g_MsgIds.bombDrop) g_MsgIds.bombDrop = ResolveUserMsg("BombDrop");
    if (!BeginMsgToTarget(target, g_MsgIds.bombDrop, false)) return;
    g_engfuncs.pfnWriteCoord(origin.x);
    g_engfuncs.pfnWriteCoord(origin.y);
    g_engfuncs.pfnWriteCoord(origin.z);
    g_engfuncs.pfnWriteByte(planted ? 1 : 0);
    g_engfuncs.pfnMessageEnd();
}

void SendRadarBombPickup(int target) {
    if (!g_MsgIds.bombPickup) g_MsgIds.bombPickup = ResolveUserMsg("BombPickup");
    if (!BeginMsgToTarget(target, g_MsgIds.bombPickup, false)) return;
    g_engfuncs.pfnMessageEnd();
}

// --- Lighting Styles ---

void SetLightStyle(int style, const char* pattern) {
    const int s = std::clamp(style, 0, 63);
    // pfnLightStyle stores the raw char* in sv.lightstyles[s] and reads it on
    // later frames: the sanitized pattern must live in persistent storage,
    // never in a stack-local buffer.
    static char g_LightStyles[64][64];
    SanitizeLightStyle(pattern, g_LightStyles[s]);
    if (g_engfuncs.pfnLightStyle) {
        g_engfuncs.pfnLightStyle(s, g_LightStyles[s]);
    }
}

void SetPlayerLightStyle(int playerId, int style, const char* pattern) {
    if (playerId == 0) {
        SetLightStyle(style, pattern);
        return;
    }
    if (!IsPlayerConnected(playerId) || IsPlayerBot(playerId) || IsPlayerHltv(playerId)) return;
    edict_t* e = EdictOf(playerId);
    if (!e || !e->pvPrivateData || !g_engfuncs.pfnMessageBegin) return;

    char sanitized[64];
    SanitizeLightStyle(pattern, sanitized);

    // SVC_LIGHTSTYLE (12): per-player light style, byte style + string pattern
    g_engfuncs.pfnMessageBegin(MSG_ONE, 12, nullptr, e);
    g_engfuncs.pfnWriteByte(std::clamp(style, 0, 63));
    g_engfuncs.pfnWriteString(sanitized);
    g_engfuncs.pfnMessageEnd();
}

void ResetLightStyle() {
    SetLightStyle(0, "m");
}

int ShowPlayerMenu(int target, const MenuSpec& spec) {
    if (!IsPlayerConnected(target) || IsPlayerBot(target) || IsPlayerHltv(target)) return 0;
    CloseMenuSlotSilent(target);
    // cs.so must never hold a stale VGUI menu latch while a ReZE menu is up.
    CBasePlayer* pl = GetBasePlayerSafe(target);
    if (pl) {
        pl->m_iMenu = Menu_OFF;
    }
    auto& m = g_PlayerMenus[target];
    m.active = true;
    m.menuId = g_NextMenuId++;
    m.spec = spec;
    m.page = 0;
    m.expireTime = (spec.timeoutSec > 0 && gpGlobals) ? (static_cast<double>(gpGlobals->time) + spec.timeoutSec) : 0.0;
    SendMenuPage(target, m);
    return m.menuId;
}

void ClosePlayerMenu(int target) {
    if (!IsPlayerValid(target)) return;
    CloseMenuSlotSilent(target);
    SendCloseMenuToClient(target);
}

// CS 1.6 MOTD window: optional ServerName title, then the MOTD body sent in
// <= 175-byte chunks (last chunk flagged with WriteByte(1)). Body is capped at
// MAX_MOTD_LENGTH bytes; after a custom title the ServerName is restored to the
// current "hostname" cvar so the scoreboard title stays intact.
bool ShowPlayerMotd(int target, const char* title, const char* content) {
    constexpr size_t MAX_MOTD_LENGTH = 1536;
    constexpr size_t MOTD_CHUNK_SIZE = 175;
    constexpr size_t MOTD_TITLE_MAX = 32;

    if (!IsPlayerConnected(target) || IsPlayerBot(target) || IsPlayerHltv(target)) return false;
    // An MOTD window would trap a latched ShowMenu behind it: always release
    // the client menu (and its keys) before opening the MOTD.
    if (target >= 1 && target <= reze::kMaxPlayers && g_PlayerMenus[target].active) {
        ClosePlayerMenu(target);
    }
    if (!g_MsgIds.motd) g_MsgIds.motd = ResolveUserMsg("MOTD");
    if (!g_MsgIds.serverName) g_MsgIds.serverName = ResolveUserMsg("ServerName");
    if (g_MsgIds.motd <= 0) return false;

    std::string text = content ? content : "";
    text.resize(Utf8ChunkLen(text, 0, MAX_MOTD_LENGTH));

    const bool hasTitle = (title && title[0] && g_MsgIds.serverName > 0);
    if (hasTitle) {
        std::string t = title;
        t.resize(Utf8ChunkLen(t, 0, MOTD_TITLE_MAX));
        if (BeginMsgToTarget(target, g_MsgIds.serverName, true)) {
            g_engfuncs.pfnWriteString(t.c_str());
            g_engfuncs.pfnMessageEnd();
        }
    }

    if (text.empty()) {
        if (BeginMsgToTarget(target, g_MsgIds.motd, true)) {
            g_engfuncs.pfnWriteByte(1);
            g_engfuncs.pfnWriteString("");
            g_engfuncs.pfnMessageEnd();
        }
    } else {
        size_t offset = 0;
        while (offset < text.size()) {
            const size_t chunkLen = Utf8ChunkLen(text, offset, MOTD_CHUNK_SIZE);
            const bool isLast = (offset + chunkLen >= text.size());
            const std::string chunk = text.substr(offset, chunkLen);
            if (BeginMsgToTarget(target, g_MsgIds.motd, true)) {
                g_engfuncs.pfnWriteByte(isLast ? 1 : 0);
                g_engfuncs.pfnWriteString(chunk.c_str());
                g_engfuncs.pfnMessageEnd();
            }
            offset += chunkLen;
        }
    }

    if (hasTitle && g_engfuncs.pfnCVarGetString) {
        const char* host = g_engfuncs.pfnCVarGetString("hostname");
        if (BeginMsgToTarget(target, g_MsgIds.serverName, true)) {
            g_engfuncs.pfnWriteString((host && host[0]) ? host : "Counter-Strike");
            g_engfuncs.pfnMessageEnd();
        }
    }
    return true;
}

void SendBeamCylinder(const Vec3& origin, float radius, int spriteIndex, int startFrame, int frameRate,
                      int lifeTenths, int width, int noise, ColorRgb color, int brightness, int speed) {
    if (!g_engfuncs.pfnMessageBegin) return;
    float pos[3] = {origin.x, origin.y, origin.z};
    g_engfuncs.pfnMessageBegin(MSG_PVS, SVC_TEMPENTITY, pos, nullptr);
    g_engfuncs.pfnWriteByte(TE_BEAMCYLINDER);
    g_engfuncs.pfnWriteCoord(origin.x);
    g_engfuncs.pfnWriteCoord(origin.y);
    g_engfuncs.pfnWriteCoord(origin.z);
    g_engfuncs.pfnWriteCoord(origin.x);
    g_engfuncs.pfnWriteCoord(origin.y);
    g_engfuncs.pfnWriteCoord(origin.z + radius);
    g_engfuncs.pfnWriteShort(spriteIndex);
    g_engfuncs.pfnWriteByte(startFrame);
    g_engfuncs.pfnWriteByte(frameRate);
    g_engfuncs.pfnWriteByte(lifeTenths);
    g_engfuncs.pfnWriteByte(width);
    g_engfuncs.pfnWriteByte(noise);
    g_engfuncs.pfnWriteByte(color.r);
    g_engfuncs.pfnWriteByte(color.g);
    g_engfuncs.pfnWriteByte(color.b);
    g_engfuncs.pfnWriteByte(brightness);
    g_engfuncs.pfnWriteByte(speed);
    g_engfuncs.pfnMessageEnd();
}

void SendBeamFollow(int ent, int spriteIndex, int lifeTenths, int width, ColorRgb color, int brightness) {
    if (!g_engfuncs.pfnMessageBegin) return;
    g_engfuncs.pfnMessageBegin(MSG_BROADCAST, SVC_TEMPENTITY, nullptr, nullptr);
    g_engfuncs.pfnWriteByte(TE_BEAMFOLLOW);
    g_engfuncs.pfnWriteShort(ent);
    g_engfuncs.pfnWriteShort(spriteIndex);
    g_engfuncs.pfnWriteByte(lifeTenths);
    g_engfuncs.pfnWriteByte(width);
    g_engfuncs.pfnWriteByte(color.r);
    g_engfuncs.pfnWriteByte(color.g);
    g_engfuncs.pfnWriteByte(color.b);
    g_engfuncs.pfnWriteByte(brightness);
    g_engfuncs.pfnMessageEnd();
}

void WriteBeamPointsMsg(int msgDest, const float* pvsOrigin, edict_t* targetEdict,
                        const Vec3& start, const Vec3& end, int spriteIndex, int lifeTenths,
                        int width, int noise, ColorRgb color, int brightness, int speed) {
    if (!g_BridgeServerActive || !g_engfuncs.pfnMessageBegin || spriteIndex <= 0) return;
    g_engfuncs.pfnMessageBegin(msgDest, SVC_TEMPENTITY, pvsOrigin, targetEdict);
    g_engfuncs.pfnWriteByte(TE_BEAMPOINTS);
    g_engfuncs.pfnWriteCoord(start.x);
    g_engfuncs.pfnWriteCoord(start.y);
    g_engfuncs.pfnWriteCoord(start.z);
    g_engfuncs.pfnWriteCoord(end.x);
    g_engfuncs.pfnWriteCoord(end.y);
    g_engfuncs.pfnWriteCoord(end.z);
    g_engfuncs.pfnWriteShort(spriteIndex);
    g_engfuncs.pfnWriteByte(0);
    g_engfuncs.pfnWriteByte(10);
    g_engfuncs.pfnWriteByte(std::clamp(lifeTenths, 1, 255));
    g_engfuncs.pfnWriteByte(std::clamp(width, 1, 255));
    g_engfuncs.pfnWriteByte(std::clamp(noise, 0, 255));
    g_engfuncs.pfnWriteByte(color.r);
    g_engfuncs.pfnWriteByte(color.g);
    g_engfuncs.pfnWriteByte(color.b);
    g_engfuncs.pfnWriteByte(std::clamp(brightness, 0, 255));
    g_engfuncs.pfnWriteByte(std::clamp(speed, 0, 255));
    g_engfuncs.pfnMessageEnd();
}

void SendBeamPoints(const Vec3& start, const Vec3& end, int spriteIndex, int lifeTenths, int width,
                    int noise, ColorRgb color, int brightness, int speed) {
    float pos[3] = {start.x, start.y, start.z};
    WriteBeamPointsMsg(MSG_PVS, pos, nullptr, start, end, spriteIndex, lifeTenths, width, noise, color, brightness, speed);
}

void SendBeamPointsTo(int target, const Vec3& start, const Vec3& end, int spriteIndex, int lifeTenths,
                      int width, int noise, ColorRgb color, int brightness, int speed) {
    if (target == 0) {
        SendBeamPoints(start, end, spriteIndex, lifeTenths, width, noise, color, brightness, speed);
        return;
    }
    if (!IsPlayerConnected(target) || IsPlayerBot(target) || IsPlayerHltv(target)) return;
    edict_t* e = EdictOf(target);
    if (!e || !e->pvPrivateData) return;
    WriteBeamPointsMsg(MSG_ONE_UNRELIABLE, nullptr, e, start, end, spriteIndex, lifeTenths, width, noise, color, brightness, speed);
}

void SendBeamEnts(int startEnt, int endEnt, int spriteIndex, int lifeTenths, int width,
                  int noise, ColorRgb color, int brightness, int speed) {
    if (!g_BridgeServerActive || !g_engfuncs.pfnMessageBegin) return;
    if (startEnt <= 0 || endEnt <= 0 || spriteIndex <= 0) return;
    g_engfuncs.pfnMessageBegin(MSG_BROADCAST, SVC_TEMPENTITY, nullptr, nullptr);
    g_engfuncs.pfnWriteByte(TE_BEAMENTS);
    g_engfuncs.pfnWriteShort(startEnt);
    g_engfuncs.pfnWriteShort(endEnt);
    g_engfuncs.pfnWriteShort(spriteIndex);
    g_engfuncs.pfnWriteByte(0); // startFrame
    g_engfuncs.pfnWriteByte(10); // frameRate
    g_engfuncs.pfnWriteByte(std::clamp(lifeTenths, 1, 255));
    g_engfuncs.pfnWriteByte(std::clamp(width, 1, 255));
    g_engfuncs.pfnWriteByte(std::clamp(noise, 0, 255));
    g_engfuncs.pfnWriteByte(color.r);
    g_engfuncs.pfnWriteByte(color.g);
    g_engfuncs.pfnWriteByte(color.b);
    g_engfuncs.pfnWriteByte(std::clamp(brightness, 0, 255));
    g_engfuncs.pfnWriteByte(std::clamp(speed, 0, 255));
    g_engfuncs.pfnMessageEnd();
}

void SendKillBeam(int ent) {
    if (!g_BridgeServerActive || !g_engfuncs.pfnMessageBegin || ent <= 0) return;
    g_engfuncs.pfnMessageBegin(MSG_BROADCAST, SVC_TEMPENTITY, nullptr, nullptr);
    g_engfuncs.pfnWriteByte(TE_KILLBEAM);
    g_engfuncs.pfnWriteShort(ent);
    g_engfuncs.pfnMessageEnd();
}

void SendDLight(const Vec3& origin, uint8_t radius, ColorRgb color, uint8_t lifeTenths, uint8_t decayRate) {
    if (!g_engfuncs.pfnMessageBegin) return;
    float pos[3] = {origin.x, origin.y, origin.z};
    g_engfuncs.pfnMessageBegin(MSG_PVS, SVC_TEMPENTITY, pos, nullptr);
    g_engfuncs.pfnWriteByte(TE_DLIGHT);
    g_engfuncs.pfnWriteCoord(origin.x);
    g_engfuncs.pfnWriteCoord(origin.y);
    g_engfuncs.pfnWriteCoord(origin.z);
    g_engfuncs.pfnWriteByte(radius);
    g_engfuncs.pfnWriteByte(color.r);
    g_engfuncs.pfnWriteByte(color.g);
    g_engfuncs.pfnWriteByte(color.b);
    g_engfuncs.pfnWriteByte(lifeTenths);
    g_engfuncs.pfnWriteByte(decayRate);
    g_engfuncs.pfnMessageEnd();
}

void SendTempSprite(const Vec3& origin, int spriteIndex, uint8_t scaleTenths, uint8_t brightness) {
    if (!g_engfuncs.pfnMessageBegin) return;
    float pos[3] = {origin.x, origin.y, origin.z};
    g_engfuncs.pfnMessageBegin(MSG_PVS, SVC_TEMPENTITY, pos, nullptr);
    g_engfuncs.pfnWriteByte(TE_SPRITE);
    g_engfuncs.pfnWriteCoord(origin.x);
    g_engfuncs.pfnWriteCoord(origin.y);
    g_engfuncs.pfnWriteCoord(origin.z);
    g_engfuncs.pfnWriteShort(spriteIndex);
    g_engfuncs.pfnWriteByte(scaleTenths);
    g_engfuncs.pfnWriteByte(brightness);
    g_engfuncs.pfnMessageEnd();
}

void SendSparks(const Vec3& origin) {
    if (!g_engfuncs.pfnMessageBegin) return;
    float pos[3] = {origin.x, origin.y, origin.z};
    g_engfuncs.pfnMessageBegin(MSG_PVS, SVC_TEMPENTITY, pos, nullptr);
    g_engfuncs.pfnWriteByte(TE_SPARKS);
    g_engfuncs.pfnWriteCoord(origin.x);
    g_engfuncs.pfnWriteCoord(origin.y);
    g_engfuncs.pfnWriteCoord(origin.z);
    g_engfuncs.pfnMessageEnd();
}


} // namespace reze::engine
