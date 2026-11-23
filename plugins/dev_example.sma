#include <amxmodx>
#include <reapi>

#pragma semicolon 1

new const PLUGIN_NAME[]    = "Dev Example (ReAPI)";
new const PLUGIN_VERSION[] = "1.0.0";
new const PLUGIN_AUTHOR[]  = "CS-Server Dev";

public plugin_init()
{
    register_plugin(PLUGIN_NAME, PLUGIN_VERSION, PLUGIN_AUTHOR);

    // Modern ReGameDLL hook via ReAPI (replaces legacy Ham_Spawn)
    RegisterHookChain(RG_CBasePlayer_Spawn, "OnPlayerSpawn_Post", true);

    register_clcmd("say /devinfo", "CmdDevInfo");
}

public OnPlayerSpawn_Post(const id)
{
    if (!is_user_alive(id))
    {
        return;
    }

    // Example ReAPI member write: ensure player has kevlar + helmet on spawn
    set_member(id, m_iKevlar, ARMOR_VESTHELM);
    rg_set_user_armor(id, 100, ARMOR_VESTHELM);
}

public CmdDevInfo(const id)
{
    new szMap[64];
    get_mapname(szMap, charsmax(szMap));

    client_print_color(
        id,
        print_team_default,
        "^4[DEV]^1 ReHLDS + ReGameDLL + AMXX %s | Map: ^3%s^1 | Players: ^3%d/%d",
        AMXX_VERSION_STR,
        szMap,
        get_playersnum(),
        MaxClients
    );

    return PLUGIN_HANDLED;
}
