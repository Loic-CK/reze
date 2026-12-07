#include "js_bindings/internal.h"

namespace reze::vm_internal {

JSValue Entity_getId(JSContext* ctx, JSValueConst tv) { return JS_NewInt32(ctx, GetEntityId(tv)); }
JSValue Entity_getValid(JSContext* ctx, JSValueConst tv) { return JS_NewBool(ctx, engine::IsValidEntity(GetEntityId(tv))); }
JSValue Entity_getClassname(JSContext* ctx, JSValueConst tv) { return JS_NewString(ctx, engine::GetEntityClassname(GetEntityId(tv)).c_str()); }
JSValue Entity_getTargetname(JSContext* ctx, JSValueConst tv) { return JS_NewString(ctx, engine::GetEntityTargetname(GetEntityId(tv)).c_str()); }
JSValue Entity_getTarget(JSContext* ctx, JSValueConst tv) { return JS_NewString(ctx, engine::GetEntityTarget(GetEntityId(tv)).c_str()); }
JSValue Entity_getModel(JSContext* ctx, JSValueConst tv) { return JS_NewString(ctx, engine::GetEntityModel(GetEntityId(tv)).c_str()); }
JSValue Entity_getMessage(JSContext* ctx, JSValueConst tv) { return JS_NewString(ctx, engine::GetEntityMessage(GetEntityId(tv)).c_str()); }

JSValue Entity_getOrigin(JSContext* ctx, JSValueConst tv) { return MakeVec3Object(ctx, engine::GetEntityOrigin(GetEntityId(tv))); }
JSValue Entity_setOrigin(JSContext* ctx, JSValueConst tv, JSValueConst val) {
    if (IsReloadCandidateForeignEntity(ctx, GetEntityId(tv))) return RejectReloadCandidateMutation(ctx, "entity mutation");
    Vec3 v{};
    if (ReadVec3Object(ctx, val, v)) engine::SetEntityOrigin(GetEntityId(tv), v);
    return JS_UNDEFINED;
}

JSValue Entity_getVelocity(JSContext* ctx, JSValueConst tv) { return MakeVec3Object(ctx, engine::GetEntityVelocity(GetEntityId(tv))); }
JSValue Entity_setVelocity(JSContext* ctx, JSValueConst tv, JSValueConst val) {
    if (IsReloadCandidateForeignEntity(ctx, GetEntityId(tv))) return RejectReloadCandidateMutation(ctx, "entity mutation");
    Vec3 v{};
    if (ReadVec3Object(ctx, val, v)) engine::SetEntityVelocity(GetEntityId(tv), v);
    return JS_UNDEFINED;
}

JSValue Entity_getAngles(JSContext* ctx, JSValueConst tv) { return MakeVec3Object(ctx, engine::GetEntityAngles(GetEntityId(tv))); }
JSValue Entity_setAngles(JSContext* ctx, JSValueConst tv, JSValueConst val) {
    if (IsReloadCandidateForeignEntity(ctx, GetEntityId(tv))) return RejectReloadCandidateMutation(ctx, "entity mutation");
    Vec3 v{};
    if (ReadVec3Object(ctx, val, v)) engine::SetEntityAngles(GetEntityId(tv), v);
    return JS_UNDEFINED;
}

JSValue Entity_getMins(JSContext* ctx, JSValueConst tv) { return MakeVec3Object(ctx, engine::GetEntityMins(GetEntityId(tv))); }
JSValue Entity_getMaxs(JSContext* ctx, JSValueConst tv) { return MakeVec3Object(ctx, engine::GetEntityMaxs(GetEntityId(tv))); }

JSValue Entity_getHealth(JSContext* ctx, JSValueConst tv) { return JS_NewFloat64(ctx, engine::GetEntityHealth(GetEntityId(tv))); }
JSValue Entity_setHealth(JSContext* ctx, JSValueConst tv, JSValueConst val) {
    if (IsReloadCandidateForeignEntity(ctx, GetEntityId(tv))) return RejectReloadCandidateMutation(ctx, "entity mutation");
    engine::SetEntityHealth(GetEntityId(tv), static_cast<float>(ToDouble(ctx, val, 0.0)));
    return JS_UNDEFINED;
}

JSValue Entity_getMaxHealth(JSContext* ctx, JSValueConst tv) { return JS_NewFloat64(ctx, engine::GetEntityMaxHealth(GetEntityId(tv))); }
JSValue Entity_setMaxHealth(JSContext* ctx, JSValueConst tv, JSValueConst val) {
    if (IsReloadCandidateForeignEntity(ctx, GetEntityId(tv))) return RejectReloadCandidateMutation(ctx, "entity mutation");
    engine::SetEntityMaxHealth(GetEntityId(tv), static_cast<float>(ToDouble(ctx, val, 0.0)));
    return JS_UNDEFINED;
}

JSValue Entity_getOwner(JSContext* ctx, JSValueConst tv) { return JS_NewInt32(ctx, engine::GetEntityOwner(GetEntityId(tv))); }
JSValue Entity_setOwner(JSContext* ctx, JSValueConst tv, JSValueConst val) {
    if (IsReloadCandidateForeignEntity(ctx, GetEntityId(tv))) return RejectReloadCandidateMutation(ctx, "entity mutation");
    engine::SetEntityOwner(GetEntityId(tv), ToInt32(ctx, val, 0));
    return JS_UNDEFINED;
}

JSValue Entity_getSolid(JSContext* ctx, JSValueConst tv) { return JS_NewInt32(ctx, engine::GetEntitySolid(GetEntityId(tv))); }
JSValue Entity_setSolid(JSContext* ctx, JSValueConst tv, JSValueConst val) {
    if (IsReloadCandidateForeignEntity(ctx, GetEntityId(tv))) return RejectReloadCandidateMutation(ctx, "entity mutation");
    engine::SetEntitySolid(GetEntityId(tv), ToInt32(ctx, val, 0));
    return JS_UNDEFINED;
}

JSValue Entity_getMoveType(JSContext* ctx, JSValueConst tv) { return JS_NewInt32(ctx, engine::GetEntityMoveType(GetEntityId(tv))); }
JSValue Entity_setMoveType(JSContext* ctx, JSValueConst tv, JSValueConst val) {
    if (IsReloadCandidateForeignEntity(ctx, GetEntityId(tv))) return RejectReloadCandidateMutation(ctx, "entity mutation");
    engine::SetEntityMoveType(GetEntityId(tv), ToInt32(ctx, val, 0));
    return JS_UNDEFINED;
}

JSValue Entity_setBounds(JSContext* ctx, JSValueConst tv, int argc, JSValueConst* argv) {
    if (IsReloadCandidateForeignEntity(ctx, GetEntityId(tv))) return RejectReloadCandidateMutation(ctx, "entity mutation");
    Vec3 mins{}, maxs{};
    if (argc >= 2 && ReadVec3Object(ctx, argv[0], mins) && ReadVec3Object(ctx, argv[1], maxs)) {
        engine::SetEntityBounds(GetEntityId(tv), mins, maxs);
    }
    return JS_UNDEFINED;
}

JSValue Entity_getIntUser(JSContext* ctx, JSValueConst tv, int argc, JSValueConst* argv) {
    const int slot = argc >= 1 ? ToInt32(ctx, argv[0], 1) : 1;
    return JS_NewInt32(ctx, engine::GetEntityIntUser(GetEntityId(tv), slot));
}

JSValue Entity_setIntUser(JSContext* ctx, JSValueConst tv, int argc, JSValueConst* argv) {
    if (IsReloadCandidateForeignEntity(ctx, GetEntityId(tv))) return RejectReloadCandidateMutation(ctx, "entity mutation");
    const int slot = argc >= 1 ? ToInt32(ctx, argv[0], 1) : 1;
    const int val = argc >= 2 ? ToInt32(ctx, argv[1], 0) : 0;
    engine::SetEntityIntUser(GetEntityId(tv), slot, val);
    return JS_UNDEFINED;
}

JSValue Entity_setNextThink(JSContext* ctx, JSValueConst tv, int argc, JSValueConst* argv) {
    if (IsReloadCandidateForeignEntity(ctx, GetEntityId(tv))) return RejectReloadCandidateMutation(ctx, "entity mutation");
    const float t = static_cast<float>(argc >= 1 ? ToDouble(ctx, argv[0], 0.0) : 0.0);
    engine::SetEntityNextThink(GetEntityId(tv), t);
    return JS_UNDEFINED;
}

JSValue Entity_remove(JSContext* ctx, JSValueConst tv, int /*argc*/, JSValueConst* /*argv*/) {
    const int entityId = GetEntityId(tv);
    if (IsReloadCandidateForeignEntity(ctx, entityId)) {
        return RejectReloadCandidateMutation(ctx, "entity removal");
    }
    engine::RemoveEntity(entityId);
    ReleaseOwnedEntity(ctx, entityId);
    return JS_UNDEFINED;
}

JSValue Entity_setRendering(JSContext* ctx, JSValueConst tv, int argc, JSValueConst* argv) {
    if (IsReloadCandidateForeignEntity(ctx, GetEntityId(tv))) return RejectReloadCandidateMutation(ctx, "entity mutation");
    const int fx = argc >= 1 ? ToInt32(ctx, argv[0], 0) : 0;
    const ColorRgb c = argc >= 2 ? ReadColorRgb(ctx, argv[1]) : ColorRgb{};
    const int mode = argc >= 3 ? ToInt32(ctx, argv[2], 0) : 0;
    const int amt = argc >= 4 ? ToInt32(ctx, argv[3], 255) : 255;
    engine::SetEntityRendering(GetEntityId(tv), fx, c, mode, amt);
    return JS_UNDEFINED;
}

JSValue Entity_setAnim(JSContext* ctx, JSValueConst tv, int argc, JSValueConst* argv) {
    if (IsReloadCandidateForeignEntity(ctx, GetEntityId(tv))) return RejectReloadCandidateMutation(ctx, "entity mutation");
    const int sequence = argc >= 1 ? ToInt32(ctx, argv[0], 0) : 0;
    const float framerate = static_cast<float>(argc >= 2 ? ToDouble(ctx, argv[1], 1.0) : 1.0);
    const bool forceRestart = argc >= 3 ? ToBool(ctx, argv[2], false) : false;
    engine::SetEntityAnim(GetEntityId(tv), sequence, framerate, forceRestart);
    return JS_UNDEFINED;
}

JSValue Entity_getDmgtime(JSContext* ctx, JSValueConst tv) { return JS_NewFloat64(ctx, engine::GetEntityDmgtime(GetEntityId(tv))); }
JSValue Entity_setDmgtime(JSContext* ctx, JSValueConst tv, JSValueConst val) {
    if (IsReloadCandidateForeignEntity(ctx, GetEntityId(tv))) return RejectReloadCandidateMutation(ctx, "entity mutation");
    engine::SetEntityDmgtime(GetEntityId(tv), static_cast<float>(ToDouble(ctx, val, 0.0)));
    return JS_UNDEFINED;
}

JSValue Entity_getBody(JSContext* ctx, JSValueConst tv) { return JS_NewInt32(ctx, engine::GetEntityBody(GetEntityId(tv))); }
JSValue Entity_setBody(JSContext* ctx, JSValueConst tv, JSValueConst val) {
    if (IsReloadCandidateForeignEntity(ctx, GetEntityId(tv))) return RejectReloadCandidateMutation(ctx, "entity mutation");
    engine::SetEntityBody(GetEntityId(tv), ToInt32(ctx, val, 0));
    return JS_UNDEFINED;
}

JSValue Entity_getSkin(JSContext* ctx, JSValueConst tv) { return JS_NewInt32(ctx, engine::GetEntitySkin(GetEntityId(tv))); }
JSValue Entity_setSkin(JSContext* ctx, JSValueConst tv, JSValueConst val) {
    if (IsReloadCandidateForeignEntity(ctx, GetEntityId(tv))) return RejectReloadCandidateMutation(ctx, "entity mutation");
    engine::SetEntitySkin(GetEntityId(tv), ToInt32(ctx, val, 0));
    return JS_UNDEFINED;
}

} // namespace reze::vm_internal
