#include "bridge/regame_internal.h"
#include "bridge/ez_compat_host.h"

namespace reze::regame_bridge {

// ============================================================================
// ReGameDLL Weapon Hookchain Handlers
// ============================================================================

BOOL Hook_CBasePlayerWeapon_DefaultDeploy(IReGameHook_CBasePlayerWeapon_DefaultDeploy* chain,
                                          CBasePlayerWeapon* pWeapon, char* szViewModel,
                                          char* szWeaponModel, int iAnim, char* szAnimExt, int skiplocal) {
    if (pWeapon && pWeapon->m_pPlayer) {
        const int id = IndexOfEnt(pWeapon->m_pPlayer);
        const int weapEnt = IndexOfEnt(pWeapon);
        const std::string origVm = szViewModel ? szViewModel : "";
        const std::string origWm = szWeaponModel ? szWeaponModel : "";
        const int origBody = pWeapon->pev ? pWeapon->pev->body : 0;
        const int origSkin = pWeapon->pev ? pWeapon->pev->skin : 0;
        std::string vm = origVm;
        std::string wm = origWm;
        int viewBody = origBody;
        int skin = origSkin;

        const auto res = reze::events::OnWeaponDeploy(id, weapEnt, pWeapon->m_iId, vm, wm, viewBody, skin);
        if (res == reze::HookResult::Supercede) {
            return FALSE;
        }
        if (pWeapon->pev && (viewBody != origBody || skin != origSkin)) {
            pWeapon->pev->body = viewBody;
            pWeapon->pev->skin = skin;
        }
        const bool ezOverridden = reze::ez_compat::ApplyWeaponModelOverrides(id, pWeapon->m_iId, vm, wm);
        if (res == reze::HookResult::Handled || ezOverridden || vm != origVm || wm != origWm) {
            // vm/wm are stack-local std::string buffers; intern overrides via
            // pfnAllocString so callNext receives engine-pool pointers.
            char* nextVm = (vm != origVm) ? InternEngineString(vm) : szViewModel;
            char* nextWm = (wm != origWm) ? InternEngineString(wm) : szWeaponModel;
            return chain->callNext(pWeapon, nextVm, nextWm, iAnim, szAnimExt, skiplocal);
        }
    }
    return chain->callNext(pWeapon, szViewModel, szWeaponModel, iAnim, szAnimExt, skiplocal);
}

int Hook_CBasePlayerWeapon_DefaultReload(IReGameHook_CBasePlayerWeapon_DefaultReload* chain,
                                         CBasePlayerWeapon* pWeapon, int iClipSize, int iAnim, float fDelay) {
    const int ret = chain->callNext(pWeapon, iClipSize, iAnim, fDelay);
    if (ret && pWeapon && pWeapon->m_pPlayer) {
        reze::events::OnWeaponReload(IndexOfEnt(pWeapon->m_pPlayer), IndexOfEnt(pWeapon), pWeapon->m_iId);
    }
    return ret;
}

bool Hook_CBasePlayerWeapon_DefaultShotgunReload(IReGameHook_CBasePlayerWeapon_DefaultShotgunReload* chain,
                                                 CBasePlayerWeapon* pWeapon, int iShellId, int iMaxClip,
                                                 float fDelay, float fDelay2,
                                                 const char* pszReloadSound1, const char* pszReloadSound2) {
    const bool ret = chain->callNext(pWeapon, iShellId, iMaxClip, fDelay, fDelay2, pszReloadSound1, pszReloadSound2);
    if (ret && pWeapon && pWeapon->m_pPlayer) {
        reze::events::OnWeaponReload(IndexOfEnt(pWeapon->m_pPlayer), IndexOfEnt(pWeapon), pWeapon->m_iId);
    }
    return ret;
}

void Hook_CBasePlayerWeapon_SendWeaponAnim(IReGameHook_CBasePlayerWeapon_SendWeaponAnim* chain,
                                           CBasePlayerWeapon* pWeapon, int iAnim, int skiplocal) {
    // Force server-side SVC_WEAPONANIM when a custom viewmodel submodel body
    // is active so client prediction (cl_lw) cannot reset the body to 0.
    if (pWeapon && pWeapon->pev && pWeapon->pev->body > 0) {
        chain->callNext(pWeapon, iAnim, 0);
        return;
    }
    chain->callNext(pWeapon, iAnim, skiplocal);
}

} // namespace reze::regame_bridge
