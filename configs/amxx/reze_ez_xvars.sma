/**
 * ReZE Escapers-Zone Compatibility — XVar Publisher Plugin
 *
 * Optional tiny AMX Mod X companion plugin for third-party Escapers-Zone
 * plugins that read Escapers-Zone XVars via `get_xvar_id("x_...")`.
 *
 * `reze_ez_amxx_i386.so` automatically discovers this plugin on map load and
 * mirrors live ReZE Native state into every public `x_*` variable below.
 *
 * Compile with AMXX 1.9+ / 1.10+:
 *   amxxpc reze_ez_xvars.sma -o../plugins/reze_ez_xvars.amxx
 * and list `reze_ez_xvars.amxx` near the top of `addons/amxmodx/configs/plugins.ini`
 * (above any Escapers-Zone extra items / extra gameplay plugins).
 */
#include <amxmodx>

public x_iRoundNum
public x_iRoundTime
public x_bFixSpawn
public x_bGameStarted
public x_bGameChosen
public x_bRespawnAsZombie
public x_bUpdateAvailable
public x_bBlockInfectEff
public x_i3DSkyEnt
public x_bFreezeZombie
public x_bWeaponsDisabled
public x_iMaxItems
public x_bItemsDisabled
public x_iNumGames

public plugin_init()
{
    register_plugin("[ReZE] Escapers-Zone XVars Bridge", "1.0", "ReZE Dev")
}

public _reze_ez_sync_xvars(
    roundNum, roundTime, fixSpawn, gameStarted, gameChosen,
    respawnAsZombie, updateAvailable, blockInfectEff, sky3dEnt, freezeZombie,
    weaponsDisabled, maxItems, itemsDisabled, numGames
)
{
    x_iRoundNum        = roundNum
    x_iRoundTime       = roundTime
    x_bFixSpawn        = fixSpawn
    x_bGameStarted     = gameStarted
    x_bGameChosen      = gameChosen
    x_bRespawnAsZombie = respawnAsZombie
    x_bUpdateAvailable = updateAvailable
    x_bBlockInfectEff  = blockInfectEff
    x_i3DSkyEnt        = sky3dEnt
    x_bFreezeZombie    = freezeZombie
    x_bWeaponsDisabled = weaponsDisabled
    x_iMaxItems        = maxItems
    x_bItemsDisabled   = itemsDisabled
    x_iNumGames        = numGames
}
