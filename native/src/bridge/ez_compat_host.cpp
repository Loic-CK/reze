#include "bridge/ez_compat_host.h"

#include <algorithm>
#include <array>
#include <cctype>
#include <cstdio>
#include <cstring>

namespace reze::ez_compat {

namespace {

// Safe copy into fixed char buffer, always NUL-terminated. Returns bytes written (excluding NUL).
int CopyStr(char* dst, int dstCap, const char* src) {
    if (!dst || dstCap <= 0) return 0;
    if (!src) {
        dst[0] = '\0';
        return 0;
    }
    const size_t len = std::strlen(src);
    const size_t copyLen = std::min(len, static_cast<size_t>(dstCap - 1));
    if (copyLen > 0) {
        std::memcpy(dst, src, copyLen);
    }
    dst[copyLen] = '\0';
    return static_cast<int>(copyLen);
}

std::string UpperCopy(const char* s) {
    std::string out;
    if (!s) return out;
    out.reserve(std::strlen(s));
    for (const unsigned char* p = reinterpret_cast<const unsigned char*>(s); *p; ++p) {
        out.push_back(static_cast<char>(std::toupper(*p)));
    }
    return out;
}

bool StrEq(const char* a, const char* b) {
    if (!a || !b) return false;
    return std::strcmp(a, b) == 0;
}

struct WeaponModelSlot {
    bool hasView = false;
    bool hasWorld = false;
    std::string viewModel;
    std::string worldModel;
};

struct HostState {
    bool bridgeAttached = false;
    RezeEzBridgeCallbacks bridge{};
    ActionDispatcher dispatcher{};

    std::vector<RezeEzItemRecord> items;
    std::array<int, kRezeEzMaxPlayers + 1> playerPurchases{};

    std::vector<RezeEzHumanClassRecord> humanClasses;
    std::vector<RezeEzZombieClassRecord> zombieClasses;

    std::vector<std::string> gamemodes;
    int defaultGamemode = kZeGameInvalid;
    int currentGamemode = kZeGameInvalid;
    int nextGamemode = kZeGameInvalid;

    std::vector<AmbienceTrack> ambience;
    std::array<std::string, 3> menuText{};

    std::array<std::array<WeaponModelSlot, kRezeEzMaxWeapons + 1>, kRezeEzMaxPlayers + 1> weaponModels{};
    RezeEzXVars xvars{};

    void ResetPerMapState() {
        items.clear();
        playerPurchases.fill(0);
        humanClasses.clear();
        zombieClasses.clear();
        gamemodes.clear();
        defaultGamemode = kZeGameInvalid;
        currentGamemode = kZeGameInvalid;
        nextGamemode = kZeGameInvalid;
        ambience.clear();
        for (auto& s : menuText) s.clear();
        for (auto& playerSlots : weaponModels) {
            for (auto& slot : playerSlots) {
                slot.hasView = false;
                slot.hasWorld = false;
                slot.viewModel.clear();
                slot.worldModel.clear();
            }
        }
        xvars = RezeEzXVars{};
    }

    void ResetPlayerWeaponModels(int playerId) {
        if (playerId < 1 || playerId > kRezeEzMaxPlayers) return;
        for (auto& slot : weaponModels[static_cast<size_t>(playerId)]) {
            slot.hasView = false;
            slot.hasWorld = false;
            slot.viewModel.clear();
            slot.worldModel.clear();
        }
    }
};

HostState& State() {
    static HostState s;
    return s;
}

void NotifyRegistryChanged(const char* kind, int id) {
    auto& st = State();
    st.xvars.maxItems = static_cast<int>(st.items.size());
    st.xvars.numGames = static_cast<int>(st.gamemodes.size());
    if (st.bridgeAttached && st.bridge.sync_xvars) {
        st.bridge.sync_xvars(&st.xvars);
    }
    if (st.dispatcher.onRegistryChanged) {
        st.dispatcher.onRegistryChanged(kind, id);
    }
}

// ----------------------------------------------------------------------------
// C ABI Entrypoints invoked by reze_ez_amxx_i386.so
// ----------------------------------------------------------------------------

int Api_AttachBridge(const RezeEzBridgeCallbacks* cbs) {
    if (!cbs || cbs->abiVersion != kRezeEzCompatAbiVersion) return 0;
    auto& st = State();
    st.bridge = *cbs;
    st.bridgeAttached = true;
    if (st.bridge.sync_xvars) {
        st.bridge.sync_xvars(&st.xvars);
    }
    return 1;
}

void Api_DetachBridge() {
    auto& st = State();
    st.bridgeAttached = false;
    st.bridge = RezeEzBridgeCallbacks{};
}

void Api_OnAmxxPluginsLoaded() {
    auto& st = State();
    st.xvars.maxItems = static_cast<int>(st.items.size());
    st.xvars.numGames = static_cast<int>(st.gamemodes.size());
    if (st.bridgeAttached && st.bridge.sync_xvars) {
        st.bridge.sync_xvars(&st.xvars);
    }
    if (st.dispatcher.onRegistryChanged) {
        st.dispatcher.onRegistryChanged("plugins_loaded", 0);
    }
}

void Api_OnAmxxPluginsUnloaded() {
    State().ResetPerMapState();
}

int Api_CallInt(const char* op, int p1, int p2, int p3, float f1, const char* s1) {
    auto& st = State();
    if (!op || !st.dispatcher.callInt) return 0;
    return st.dispatcher.callInt(op, p1, p2, p3, f1, s1 ? s1 : "");
}

float Api_CallFloat(const char* op, int p1, int p2, float f1, const char* s1) {
    auto& st = State();
    if (!op || !st.dispatcher.callFloat) return 0.0f;
    return st.dispatcher.callFloat(op, p1, p2, f1, s1 ? s1 : "");
}

int Api_CallString(const char* op, int p1, int p2, const char* s1, char* outBuf, int outLen) {
    auto& st = State();
    if (!outBuf || outLen <= 0) return 0;
    outBuf[0] = '\0';
    if (!op || !st.dispatcher.callString) return 0;
    return st.dispatcher.callString(op, p1, p2, s1 ? s1 : "", outBuf, outLen);
}

// --- Items ---

int Api_ItemRegister(const char* name, int cost, int limit, int level, int glimit) {
    if (!name || !name[0]) return kZeItemWrong;
    auto& st = State();
    if (static_cast<int>(st.items.size()) >= kRezeEzMaxItems) return kZeItemWrong;
    for (const auto& it : st.items) {
        if (StrEq(it.name, name)) return kZeItemWrong;
    }
    RezeEzItemRecord rec{};
    CopyStr(rec.name, kRezeEzMaxNameLen, name);
    rec.cost = std::max(0, cost);
    rec.limit = std::max(0, limit);
    rec.level = std::max(0, level);
    rec.globalLimit = std::max(0, glimit);
    const int id = static_cast<int>(st.items.size());
    st.items.push_back(rec);
    NotifyRegistryChanged("item_add", id);
    return id;
}

int Api_ItemIsValid(int itemId) {
    const auto& st = State();
    return (itemId >= 0 && itemId < static_cast<int>(st.items.size())) ? 1 : 0;
}

int Api_ItemGetIndex(const char* name) {
    if (!name || !name[0]) return kZeItemWrong;
    const auto& st = State();
    for (size_t i = 0; i < st.items.size(); ++i) {
        if (StrEq(st.items[i].name, name)) return static_cast<int>(i);
    }
    return kZeItemWrong;
}

int Api_ItemGetInfo(int itemId, RezeEzItemRecord* outRec) {
    if (!outRec || !Api_ItemIsValid(itemId)) return 0;
    *outRec = State().items[static_cast<size_t>(itemId)];
    return 1;
}

int Api_ItemSetName(int itemId, const char* name) {
    if (!Api_ItemIsValid(itemId) || !name || !name[0]) return 0;
    auto& st = State();
    for (size_t i = 0; i < st.items.size(); ++i) {
        if (static_cast<int>(i) != itemId && StrEq(st.items[i].name, name)) return 0;
    }
    const int written = CopyStr(st.items[static_cast<size_t>(itemId)].name, kRezeEzMaxNameLen, name);
    NotifyRegistryChanged("item_update", itemId);
    return written;
}

int Api_ItemSetField(int itemId, int field, int value) {
    if (!Api_ItemIsValid(itemId)) return 0;
    auto& rec = State().items[static_cast<size_t>(itemId)];
    const int clamped = std::max(0, value);
    switch (field) {
        case 0: rec.cost = clamped; break;
        case 1: rec.limit = clamped; break;
        case 2: rec.level = clamped; break;
        case 3: rec.globalLimit = clamped; break;
        case 4: rec.vipFlags = value; break;
        default: return 0;
    }
    NotifyRegistryChanged("item_update", itemId);
    return 1;
}

int Api_ItemGetPurchases(int playerId) {
    if (playerId < 1 || playerId > kRezeEzMaxPlayers) return -1;
    return State().playerPurchases[static_cast<size_t>(playerId)];
}

int Api_ItemSetPurchases(int playerId, int value, int add) {
    if (playerId < 1 || playerId > kRezeEzMaxPlayers) return 0;
    auto& cur = State().playerPurchases[static_cast<size_t>(playerId)];
    // Note: ze_items_manager.inc documents bAdd: true = Set value | false = Add value in doc comment,
    // while ze_items_manager.sma implements `if (get_param(3)) g_iPurchases[id] += val else = val`.
    // Match the runtime .sma behavior: add != 0 adds, add == 0 sets.
    cur = std::max(0, add ? (cur + value) : value);
    return 1;
}

// --- Human Classes ---

int Api_HClassRegister(const RezeEzHumanClassRecord* rec) {
    if (!rec || !rec->name[0]) return kZeClassInvalid;
    auto& st = State();
    if (static_cast<int>(st.humanClasses.size()) >= kRezeEzMaxClasses) return kZeClassInvalid;
    for (const auto& c : st.humanClasses) {
        if (StrEq(c.name, rec->name)) return kZeClassInvalid;
    }
    RezeEzHumanClassRecord copy = *rec;
    copy.name[kRezeEzMaxNameLen - 1] = '\0';
    copy.desc[kRezeEzMaxDescLen - 1] = '\0';
    copy.model[kRezeEzMaxNameLen - 1] = '\0';
    copy.level = std::max(0, copy.level);
    const int id = static_cast<int>(st.humanClasses.size());
    st.humanClasses.push_back(copy);
    NotifyRegistryChanged("hclass_add", id);
    return id;
}

int Api_HClassIsValid(int classId) {
    const auto& st = State();
    return (classId >= 0 && classId < static_cast<int>(st.humanClasses.size())) ? 1 : 0;
}

int Api_HClassGetIndex(const char* name) {
    if (!name || !name[0]) return kZeClassInvalid;
    const auto& st = State();
    for (size_t i = 0; i < st.humanClasses.size(); ++i) {
        if (StrEq(st.humanClasses[i].name, name)) return static_cast<int>(i);
    }
    return kZeClassInvalid;
}

int Api_HClassGetInfo(int classId, RezeEzHumanClassRecord* outRec) {
    if (!outRec || !Api_HClassIsValid(classId)) return 0;
    *outRec = State().humanClasses[static_cast<size_t>(classId)];
    return 1;
}

int Api_HClassSetStr(int classId, int field, const char* val) {
    if (!Api_HClassIsValid(classId) || !val) return 0;
    auto& st = State();
    auto& rec = st.humanClasses[static_cast<size_t>(classId)];
    if (field == 0) {
        if (!val[0]) return 0;
        for (size_t i = 0; i < st.humanClasses.size(); ++i) {
            if (static_cast<int>(i) != classId && StrEq(st.humanClasses[i].name, val)) return 0;
        }
        CopyStr(rec.name, kRezeEzMaxNameLen, val);
    } else if (field == 1) {
        CopyStr(rec.desc, kRezeEzMaxDescLen, val);
    } else {
        return 0;
    }
    NotifyRegistryChanged("hclass_update", classId);
    return 1;
}

int Api_HClassSetNum(int classId, int field, float val) {
    if (!Api_HClassIsValid(classId)) return 0;
    auto& rec = State().humanClasses[static_cast<size_t>(classId)];
    switch (field) {
        case 0: rec.health = std::max(1.0f, val); break;
        case 1: rec.armor = std::max(0.0f, val); break;
        case 2: rec.speedFactor = (val != 0.0f) ? 1 : 0; break;
        case 3: rec.speed = val; break;
        case 4: rec.gravity = val; break;
        case 5: rec.level = std::max(0, static_cast<int>(val)); break;
        default: return 0;
    }
    NotifyRegistryChanged("hclass_update", classId);
    return 1;
}

// --- Zombie Classes ---

int Api_ZClassRegister(const RezeEzZombieClassRecord* rec) {
    if (!rec || !rec->name[0]) return kZeClassInvalid;
    auto& st = State();
    if (static_cast<int>(st.zombieClasses.size()) >= kRezeEzMaxClasses) return kZeClassInvalid;
    for (const auto& c : st.zombieClasses) {
        if (StrEq(c.name, rec->name)) return kZeClassInvalid;
    }
    RezeEzZombieClassRecord copy = *rec;
    copy.name[kRezeEzMaxNameLen - 1] = '\0';
    copy.desc[kRezeEzMaxDescLen - 1] = '\0';
    copy.model[kRezeEzMaxNameLen - 1] = '\0';
    copy.melee[kRezeEzMaxPathLen - 1] = '\0';
    copy.level = std::max(0, copy.level);
    const int id = static_cast<int>(st.zombieClasses.size());
    st.zombieClasses.push_back(copy);
    NotifyRegistryChanged("zclass_add", id);
    return id;
}

int Api_ZClassIsValid(int classId) {
    const auto& st = State();
    return (classId >= 0 && classId < static_cast<int>(st.zombieClasses.size())) ? 1 : 0;
}

int Api_ZClassGetIndex(const char* name) {
    if (!name || !name[0]) return kZeClassInvalid;
    const auto& st = State();
    for (size_t i = 0; i < st.zombieClasses.size(); ++i) {
        if (StrEq(st.zombieClasses[i].name, name)) return static_cast<int>(i);
    }
    return kZeClassInvalid;
}

int Api_ZClassGetInfo(int classId, RezeEzZombieClassRecord* outRec) {
    if (!outRec || !Api_ZClassIsValid(classId)) return 0;
    *outRec = State().zombieClasses[static_cast<size_t>(classId)];
    return 1;
}

int Api_ZClassSetStr(int classId, int field, const char* val) {
    if (!Api_ZClassIsValid(classId) || !val) return 0;
    auto& st = State();
    auto& rec = st.zombieClasses[static_cast<size_t>(classId)];
    if (field == 0) {
        if (!val[0]) return 0;
        for (size_t i = 0; i < st.zombieClasses.size(); ++i) {
            if (static_cast<int>(i) != classId && StrEq(st.zombieClasses[i].name, val)) return 0;
        }
        CopyStr(rec.name, kRezeEzMaxNameLen, val);
    } else if (field == 1) {
        CopyStr(rec.desc, kRezeEzMaxDescLen, val);
    } else {
        return 0;
    }
    NotifyRegistryChanged("zclass_update", classId);
    return 1;
}

int Api_ZClassSetNum(int classId, int field, float val) {
    if (!Api_ZClassIsValid(classId)) return 0;
    auto& rec = State().zombieClasses[static_cast<size_t>(classId)];
    switch (field) {
        case 0: rec.health = std::max(1.0f, val); break;
        case 1: rec.speed = val; break;
        case 2: rec.gravity = val; break;
        case 3: rec.knockback = std::max(0.0f, val); break;
        case 4: rec.level = std::max(0, static_cast<int>(val)); break;
        default: return 0;
    }
    NotifyRegistryChanged("zclass_update", classId);
    return 1;
}

// --- Gamemodes ---

int Api_GamemodeRegister(const char* name) {
    if (!name || !name[0]) return kZeGameInvalid;
    auto& st = State();
    if (static_cast<int>(st.gamemodes.size()) >= kRezeEzMaxGamemodes) return kZeGameInvalid;
    for (const auto& g : st.gamemodes) {
        if (g == name) return kZeGameInvalid;
    }
    const int id = static_cast<int>(st.gamemodes.size());
    st.gamemodes.emplace_back(name);
    NotifyRegistryChanged("gamemode_add", id);
    return id;
}

int Api_GamemodeIsValid(int gameId) {
    const auto& st = State();
    return (gameId >= 0 && gameId < static_cast<int>(st.gamemodes.size())) ? 1 : 0;
}

int Api_GamemodeGetIndex(const char* name) {
    if (!name || !name[0]) return kZeGameInvalid;
    const auto& st = State();
    for (size_t i = 0; i < st.gamemodes.size(); ++i) {
        if (st.gamemodes[i] == name) return static_cast<int>(i);
    }
    return kZeGameInvalid;
}

int Api_GamemodeGetName(int gameId, char* outBuf, int outLen) {
    if (!Api_GamemodeIsValid(gameId)) return 0;
    return CopyStr(outBuf, outLen, State().gamemodes[static_cast<size_t>(gameId)].c_str());
}

int Api_GamemodeGetCount() {
    return static_cast<int>(State().gamemodes.size());
}

int Api_GamemodeSetDefault(int gameId) {
    if (!Api_GamemodeIsValid(gameId)) return 0;
    State().defaultGamemode = gameId;
    NotifyRegistryChanged("gamemode_default", gameId);
    return 1;
}

int Api_GamemodeGetCurrent() {
    return State().currentGamemode;
}

int Api_GamemodeGetNext() {
    return State().nextGamemode;
}

int Api_GamemodeSetNext(int gameId) {
    if (!Api_GamemodeIsValid(gameId)) return 0;
    State().nextGamemode = gameId;
    NotifyRegistryChanged("gamemode_next", gameId);
    return 1;
}

// --- Menu text ---

int Api_MenuAddText(int kind, const char* text) {
    if (kind < 0 || kind > 2 || !text) return 0;
    auto& buf = State().menuText[static_cast<size_t>(kind)];
    buf.append(text);
    if (buf.size() > 192) buf.resize(192);
    return static_cast<int>(buf.size());
}

// --- Weapon Models ---

int Api_WeaponModelSet(int playerId, int weaponId, int isWorldModel, const char* model) {
    return SetWeaponModelOverride(playerId, weaponId, isWorldModel != 0, model ? model : "") ? 1 : 0;
}

int Api_WeaponModelRemove(int playerId, int weaponId, int isWorldModel) {
    return RemoveWeaponModelOverride(playerId, weaponId, isWorldModel != 0) ? 1 : 0;
}

// --- Ambience ---

int Api_AmbienceRegister(const char* modeName, const char* soundPath, int lengthSec) {
    if (!modeName || !modeName[0] || !soundPath) return -1;
    auto& st = State();
    const int id = static_cast<int>(st.ambience.size());
    st.ambience.push_back(AmbienceTrack{UpperCopy(modeName), soundPath, std::max(0, lengthSec)});
    NotifyRegistryChanged("ambience_add", id);
    return id;
}

int Api_AmbiencePlayByHandle(int handle, int loop) {
    const auto& st = State();
    if (handle < 0 || handle >= static_cast<int>(st.ambience.size())) return 0;
    const auto& tr = st.ambience[static_cast<size_t>(handle)];
    return Api_CallInt("ambience_play", handle, loop ? 1 : 0, tr.lengthSec, 0.0f, tr.soundPath.c_str());
}

int Api_AmbiencePlayByName(const char* modeName, int loop) {
    if (!modeName || !modeName[0]) return 0;
    const std::string key = UpperCopy(modeName);
    const auto& st = State();
    std::vector<int> matches;
    for (size_t i = 0; i < st.ambience.size(); ++i) {
        if (st.ambience[i].modeName == key && !st.ambience[i].soundPath.empty()) {
            matches.push_back(static_cast<int>(i));
        }
    }
    if (matches.empty()) return 0;
    // Rotate deterministically/pseudo-randomly among registered tracks for this mode
    static uint32_t s_rng = 0x9e3779b9u;
    s_rng = s_rng * 1664525u + 1013904223u;
    const int pick = matches[static_cast<size_t>(s_rng % matches.size())];
    return Api_AmbiencePlayByHandle(pick, loop);
}

const RezeEzCompatHostApi kHostApi = {
    kRezeEzCompatAbiVersion,
    &Api_AttachBridge,
    &Api_DetachBridge,
    &Api_OnAmxxPluginsLoaded,
    &Api_OnAmxxPluginsUnloaded,
    &Api_CallInt,
    &Api_CallFloat,
    &Api_CallString,
    &Api_ItemRegister,
    &Api_ItemIsValid,
    &Api_ItemGetIndex,
    &Api_ItemGetInfo,
    &Api_ItemSetName,
    &Api_ItemSetField,
    &Api_ItemGetPurchases,
    &Api_ItemSetPurchases,
    &Api_HClassRegister,
    &Api_HClassIsValid,
    &Api_HClassGetIndex,
    &Api_HClassGetInfo,
    &Api_HClassSetStr,
    &Api_HClassSetNum,
    &Api_ZClassRegister,
    &Api_ZClassIsValid,
    &Api_ZClassGetIndex,
    &Api_ZClassGetInfo,
    &Api_ZClassSetStr,
    &Api_ZClassSetNum,
    &Api_GamemodeRegister,
    &Api_GamemodeIsValid,
    &Api_GamemodeGetIndex,
    &Api_GamemodeGetName,
    &Api_GamemodeGetCount,
    &Api_GamemodeSetDefault,
    &Api_GamemodeGetCurrent,
    &Api_GamemodeGetNext,
    &Api_GamemodeSetNext,
    &Api_MenuAddText,
    &Api_WeaponModelSet,
    &Api_WeaponModelRemove,
    &Api_AmbienceRegister,
    &Api_AmbiencePlayByHandle,
    &Api_AmbiencePlayByName,
};

} // namespace

__attribute__((weak))
void ApplyImmediateWeaponModel(int /*playerId*/, int /*weaponId*/, bool /*isWorldModel*/,
                               const char* /*model*/, bool /*remove*/) {}

void OnMapEnd() {
    State().ResetPerMapState();
}

void OnPlayerPutInServer(int playerId) {
    State().ResetPlayerWeaponModels(playerId);
    if (playerId >= 1 && playerId <= kRezeEzMaxPlayers) {
        State().playerPurchases[static_cast<size_t>(playerId)] = 0;
    }
}

void OnPlayerDisconnect(int playerId) {
    State().ResetPlayerWeaponModels(playerId);
    if (playerId >= 1 && playerId <= kRezeEzMaxPlayers) {
        State().playerPurchases[static_cast<size_t>(playerId)] = 0;
    }
}

void Shutdown() {
    auto& st = State();
    st.dispatcher = ActionDispatcher{};
    st.bridgeAttached = false;
    st.bridge = RezeEzBridgeCallbacks{};
    st.ResetPerMapState();
}

bool ApplyWeaponModelOverrides(int playerId, int weaponId, std::string& viewModel, std::string& weaponModel) {
    if (playerId < 1 || playerId > kRezeEzMaxPlayers || weaponId < 1 || weaponId > kRezeEzMaxWeapons) {
        return false;
    }
    const auto& slot = State().weaponModels[static_cast<size_t>(playerId)][static_cast<size_t>(weaponId)];
    bool changed = false;
    if (slot.hasView) {
        viewModel = slot.viewModel;
        changed = true;
    }
    if (slot.hasWorld) {
        weaponModel = slot.worldModel;
        changed = true;
    }
    return changed;
}

bool SetWeaponModelOverride(int playerId, int weaponId, bool isWorldModel, const char* model) {
    if (playerId < 1 || playerId > kRezeEzMaxPlayers || weaponId < 1 || weaponId > kRezeEzMaxWeapons) {
        return false;
    }
    auto& slot = State().weaponModels[static_cast<size_t>(playerId)][static_cast<size_t>(weaponId)];
    if (isWorldModel) {
        slot.hasWorld = true;
        slot.worldModel = model ? model : "";
    } else {
        slot.hasView = true;
        slot.viewModel = model ? model : "";
    }
    ApplyImmediateWeaponModel(playerId, weaponId, isWorldModel, model ? model : "", false);
    return true;
}

bool RemoveWeaponModelOverride(int playerId, int weaponId, bool isWorldModel) {
    if (playerId < 1 || playerId > kRezeEzMaxPlayers || weaponId < 1 || weaponId > kRezeEzMaxWeapons) {
        return false;
    }
    auto& slot = State().weaponModels[static_cast<size_t>(playerId)][static_cast<size_t>(weaponId)];
    if (isWorldModel) {
        if (!slot.hasWorld) return true;
        slot.hasWorld = false;
        slot.worldModel.clear();
    } else {
        if (!slot.hasView) return true;
        slot.hasView = false;
        slot.viewModel.clear();
    }
    ApplyImmediateWeaponModel(playerId, weaponId, isWorldModel, "", true);
    return true;
}

bool IsBridgeAttached() {
    return State().bridgeAttached;
}

void SetActionDispatcher(ActionDispatcher dispatcher) {
    State().dispatcher = std::move(dispatcher);
}

void ClearActionDispatcher() {
    State().dispatcher = ActionDispatcher{};
}

const RezeEzBridgeCallbacks* GetBridgeCallbacks() {
    auto& st = State();
    return st.bridgeAttached ? &st.bridge : nullptr;
}

std::vector<RezeEzItemRecord> GetItemsSnapshot() {
    return State().items;
}

std::vector<RezeEzHumanClassRecord> GetHumanClassesSnapshot() {
    return State().humanClasses;
}

std::vector<RezeEzZombieClassRecord> GetZombieClassesSnapshot() {
    return State().zombieClasses;
}

std::vector<std::string> GetGamemodesSnapshot() {
    return State().gamemodes;
}

int GetDefaultGamemodeId() {
    return State().defaultGamemode;
}

int GetCurrentGamemodeId() {
    return State().currentGamemode;
}

int GetNextGamemodeId() {
    return State().nextGamemode;
}

void SetCurrentGamemodeId(int gameId) {
    State().currentGamemode = gameId;
}

void SetNextGamemodeId(int gameId) {
    State().nextGamemode = gameId;
}

std::vector<AmbienceTrack> GetAmbienceSnapshot() {
    return State().ambience;
}

void ClearMenuText(int kind) {
    if (kind < 0 || kind > 2) return;
    State().menuText[static_cast<size_t>(kind)].clear();
}

std::string ConsumeMenuText(int kind) {
    if (kind < 0 || kind > 2) return {};
    std::string out = std::move(State().menuText[static_cast<size_t>(kind)]);
    State().menuText[static_cast<size_t>(kind)].clear();
    return out;
}

void SyncXVars(const RezeEzXVars& xvars) {
    auto& st = State();
    st.xvars = xvars;
    st.xvars.maxItems = static_cast<int>(st.items.size());
    st.xvars.numGames = static_cast<int>(st.gamemodes.size());
    if (st.bridgeAttached && st.bridge.sync_xvars) {
        st.bridge.sync_xvars(&st.xvars);
    }
}

RezeEzXVars GetXVarsSnapshot() {
    return State().xvars;
}

const RezeEzCompatHostApi* GetHostApi() {
    return &kHostApi;
}

} // namespace reze::ez_compat

extern "C" {

__attribute__((visibility("default")))
const RezeEzCompatHostApi* Reze_GetEzCompatHost(int abiVersion) {
    if (abiVersion != kRezeEzCompatAbiVersion) return nullptr;
    return reze::ez_compat::GetHostApi();
}

} // extern "C"
