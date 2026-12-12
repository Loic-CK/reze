#include "js_bindings/internal.h"

namespace reze::vm_internal {

JSValue MakeBspEntityObject(JSContext* ctx, const BspEntityInfo& e) {
    JSValue obj = JS_NewObject(ctx);
    JS_SetPropertyStr(ctx, obj, "bspIndex", JS_NewInt32(ctx, e.bspIndex));
    JS_SetPropertyStr(ctx, obj, "classname", JS_NewString(ctx, e.classname.c_str()));
    JS_SetPropertyStr(ctx, obj, "targetname", JS_NewString(ctx, e.targetname.c_str()));
    JS_SetPropertyStr(ctx, obj, "target", JS_NewString(ctx, e.target.c_str()));
    JS_SetPropertyStr(ctx, obj, "message", JS_NewString(ctx, e.message.c_str()));
    JS_SetPropertyStr(ctx, obj, "model", JS_NewString(ctx, e.model.c_str()));
    JS_SetPropertyStr(ctx, obj, "spawnflags", JS_NewInt32(ctx, e.spawnflags));
    JS_SetPropertyStr(ctx, obj, "wait", JS_NewFloat64(ctx, e.wait));
    JS_SetPropertyStr(ctx, obj, "delay", JS_NewFloat64(ctx, e.delay));
    JS_SetPropertyStr(ctx, obj, "health", JS_NewFloat64(ctx, e.health));
    JS_SetPropertyStr(ctx, obj, "origin", MakeVec3Object(ctx, e.origin));
    JS_SetPropertyStr(ctx, obj, "mins", MakeVec3Object(ctx, e.mins));
    JS_SetPropertyStr(ctx, obj, "maxs", MakeVec3Object(ctx, e.maxs));
    JS_SetPropertyStr(ctx, obj, "centroid", MakeVec3Object(ctx, e.centroid));
    JS_SetPropertyStr(ctx, obj, "hasBrushBounds", JS_NewBool(ctx, e.hasBrushBounds));

    JSValue outputs = JS_NewArray(ctx);
    for (size_t i = 0; i < e.outputs.size(); ++i) {
        JSValue link = JS_NewObject(ctx);
        JS_SetPropertyStr(ctx, link, "target", JS_NewString(ctx, e.outputs[i].target.c_str()));
        JS_SetPropertyStr(ctx, link, "delaySec", JS_NewFloat64(ctx, e.outputs[i].delaySec));
        JS_SetPropertyUint32(ctx, outputs, static_cast<uint32_t>(i), link);
    }
    JS_SetPropertyStr(ctx, obj, "outputs", outputs);

    JSValue revActs = JS_NewArray(ctx);
    for (size_t i = 0; i < e.reverseActivators.size(); ++i) {
        JS_SetPropertyUint32(ctx, revActs, static_cast<uint32_t>(i), JS_NewInt32(ctx, e.reverseActivators[i]));
    }
    JS_SetPropertyStr(ctx, obj, "reverseActivators", revActs);

    JSValue props = JS_NewObject(ctx);
    for (const auto& [k, v] : e.props) {
        JS_SetPropertyStr(ctx, props, k.c_str(), JS_NewString(ctx, v.c_str()));
    }
    JS_SetPropertyStr(ctx, obj, "props", props);
    return obj;
}

const char* BspActivationMethodToString(BspActivationMethod m) {
    switch (m) {
        case BspActivationMethod::Shoot: return "shoot";
        case BspActivationMethod::Touch: return "touch";
        case BspActivationMethod::Trigger: return "trigger";
        case BspActivationMethod::Use:
        default: return "use";
    }
}

const char* BspBreakableKindToString(BspBreakableKind k) {
    switch (k) {
        case BspBreakableKind::DenialBridge: return "denial_bridge";
        case BspBreakableKind::Boss: return "boss";
        case BspBreakableKind::Obstacle:
        default: return "obstacle";
    }
}

JSValue MakeBspActivatorArray(JSContext* ctx, const std::vector<BspActivatorLink>& list) {
    JSValue arr = JS_NewArray(ctx);
    for (size_t i = 0; i < list.size(); ++i) {
        const auto& a = list[i];
        JSValue o = JS_NewObject(ctx);
        JS_SetPropertyStr(ctx, o, "activatorBspIndex", JS_NewInt32(ctx, a.activatorBspIndex));
        JS_SetPropertyStr(ctx, o, "activatorClassname", JS_NewString(ctx, a.activatorClassname.c_str()));
        JS_SetPropertyStr(ctx, o, "activatorTargetname", JS_NewString(ctx, a.activatorTargetname.c_str()));
        JS_SetPropertyStr(ctx, o, "activatorPos", MakeVec3Object(ctx, a.activatorPos));
        JS_SetPropertyStr(ctx, o, "method", JS_NewString(ctx, BspActivationMethodToString(a.method)));
        JS_SetPropertyStr(ctx, o, "totalDelaySec", JS_NewFloat64(ctx, a.totalDelaySec));
        JS_SetPropertyStr(ctx, o, "waitSec", JS_NewFloat64(ctx, a.waitSec));
        JS_SetPropertyStr(ctx, o, "depth", JS_NewInt32(ctx, a.depth));
        JS_SetPropertyUint32(ctx, arr, static_cast<uint32_t>(i), o);
    }
    return arr;
}

JSValue MakeIntArray(JSContext* ctx, const std::vector<int>& vals) {
    JSValue arr = JS_NewArray(ctx);
    for (size_t i = 0; i < vals.size(); ++i) {
        JS_SetPropertyUint32(ctx, arr, static_cast<uint32_t>(i), JS_NewInt32(ctx, vals[i]));
    }
    return arr;
}

JSValue MakeBspCausalObject(JSContext* ctx, const BspCausalGraph& c) {
    JSValue root = JS_NewObject(ctx);

    JSValue doors = JS_NewArray(ctx);
    for (size_t i = 0; i < c.doors.size(); ++i) {
        const auto& d = c.doors[i];
        JSValue o = JS_NewObject(ctx);
        JS_SetPropertyStr(ctx, o, "bspIndex", JS_NewInt32(ctx, d.bspIndex));
        JS_SetPropertyStr(ctx, o, "classname", JS_NewString(ctx, d.classname.c_str()));
        JS_SetPropertyStr(ctx, o, "targetname", JS_NewString(ctx, d.targetname.c_str()));
        JS_SetPropertyStr(ctx, o, "model", JS_NewString(ctx, d.model.c_str()));
        JS_SetPropertyStr(ctx, o, "centroid", MakeVec3Object(ctx, d.centroid));
        JS_SetPropertyStr(ctx, o, "mins", MakeVec3Object(ctx, d.mins));
        JS_SetPropertyStr(ctx, o, "maxs", MakeVec3Object(ctx, d.maxs));
        JS_SetPropertyStr(ctx, o, "startOpen", JS_NewBool(ctx, d.startOpen));
        JS_SetPropertyStr(ctx, o, "toggleable", JS_NewBool(ctx, d.toggleable));
        JS_SetPropertyStr(ctx, o, "useOnly", JS_NewBool(ctx, d.useOnly));
        JS_SetPropertyStr(ctx, o, "passable", JS_NewBool(ctx, d.passable));
        JS_SetPropertyStr(ctx, o, "waitSec", JS_NewFloat64(ctx, d.waitSec));
        JS_SetPropertyStr(ctx, o, "activators", MakeBspActivatorArray(ctx, d.activators));
        JS_SetPropertyUint32(ctx, doors, static_cast<uint32_t>(i), o);
    }
    JS_SetPropertyStr(ctx, root, "doors", doors);

    JSValue breakables = JS_NewArray(ctx);
    for (size_t i = 0; i < c.breakables.size(); ++i) {
        const auto& b = c.breakables[i];
        JSValue o = JS_NewObject(ctx);
        JS_SetPropertyStr(ctx, o, "bspIndex", JS_NewInt32(ctx, b.bspIndex));
        JS_SetPropertyStr(ctx, o, "targetname", JS_NewString(ctx, b.targetname.c_str()));
        JS_SetPropertyStr(ctx, o, "model", JS_NewString(ctx, b.model.c_str()));
        JS_SetPropertyStr(ctx, o, "centroid", MakeVec3Object(ctx, b.centroid));
        JS_SetPropertyStr(ctx, o, "mins", MakeVec3Object(ctx, b.mins));
        JS_SetPropertyStr(ctx, o, "maxs", MakeVec3Object(ctx, b.maxs));
        JS_SetPropertyStr(ctx, o, "health", JS_NewFloat64(ctx, b.health));
        JS_SetPropertyStr(ctx, o, "triggerOnly", JS_NewBool(ctx, b.triggerOnly));
        JS_SetPropertyStr(ctx, o, "kind", JS_NewString(ctx, BspBreakableKindToString(b.kind)));
        JS_SetPropertyStr(ctx, o, "activators", MakeBspActivatorArray(ctx, b.activators));
        JS_SetPropertyUint32(ctx, breakables, static_cast<uint32_t>(i), o);
    }
    JS_SetPropertyStr(ctx, root, "breakables", breakables);

    JSValue vehicles = JS_NewArray(ctx);
    for (size_t i = 0; i < c.vehicles.size(); ++i) {
        const auto& v = c.vehicles[i];
        JSValue o = JS_NewObject(ctx);
        JS_SetPropertyStr(ctx, o, "bspIndex", JS_NewInt32(ctx, v.bspIndex));
        JS_SetPropertyStr(ctx, o, "classname", JS_NewString(ctx, v.classname.c_str()));
        JS_SetPropertyStr(ctx, o, "targetname", JS_NewString(ctx, v.targetname.c_str()));
        JS_SetPropertyStr(ctx, o, "model", JS_NewString(ctx, v.model.c_str()));
        JS_SetPropertyStr(ctx, o, "boardingOrigin", MakeVec3Object(ctx, v.boardingOrigin));
        JS_SetPropertyStr(ctx, o, "finalDestination", MakeVec3Object(ctx, v.finalDestination));
        JS_SetPropertyStr(ctx, o, "mins", MakeVec3Object(ctx, v.mins));
        JS_SetPropertyStr(ctx, o, "maxs", MakeVec3Object(ctx, v.maxs));
        JS_SetPropertyStr(ctx, o, "safeDeckMins", MakeVec3Object(ctx, v.safeDeckMins));
        JS_SetPropertyStr(ctx, o, "safeDeckMaxs", MakeVec3Object(ctx, v.safeDeckMaxs));
        JS_SetPropertyStr(ctx, o, "speed", JS_NewFloat64(ctx, v.speed));
        JS_SetPropertyStr(ctx, o, "totalTravelDist", JS_NewFloat64(ctx, v.totalTravelDist));
        JS_SetPropertyStr(ctx, o, "isEscapeVehicle", JS_NewBool(ctx, v.isEscapeVehicle));

        JSValue wps = JS_NewArray(ctx);
        for (size_t j = 0; j < v.waypoints.size(); ++j) {
            const auto& wp = v.waypoints[j];
            JSValue wo = JS_NewObject(ctx);
            JS_SetPropertyStr(ctx, wo, "bspIndex", JS_NewInt32(ctx, wp.bspIndex));
            JS_SetPropertyStr(ctx, wo, "targetname", JS_NewString(ctx, wp.targetname.c_str()));
            JS_SetPropertyStr(ctx, wo, "origin", MakeVec3Object(ctx, wp.origin));
            JS_SetPropertyStr(ctx, wo, "speed", JS_NewFloat64(ctx, wp.speed));
            JS_SetPropertyStr(ctx, wo, "fireTarget", JS_NewString(ctx, wp.fireTarget.c_str()));
            JS_SetPropertyStr(ctx, wo, "isStop", JS_NewBool(ctx, wp.isStop));
            JS_SetPropertyUint32(ctx, wps, static_cast<uint32_t>(j), wo);
        }
        JS_SetPropertyStr(ctx, o, "waypoints", wps);
        JS_SetPropertyStr(ctx, o, "activators", MakeBspActivatorArray(ctx, v.activators));
        JS_SetPropertyUint32(ctx, vehicles, static_cast<uint32_t>(i), o);
    }
    JS_SetPropertyStr(ctx, root, "vehicles", vehicles);

    JSValue teleports = JS_NewArray(ctx);
    for (size_t i = 0; i < c.teleports.size(); ++i) {
        const auto& t = c.teleports[i];
        JSValue o = JS_NewObject(ctx);
        JS_SetPropertyStr(ctx, o, "triggerBspIndex", JS_NewInt32(ctx, t.triggerBspIndex));
        JS_SetPropertyStr(ctx, o, "targetname", JS_NewString(ctx, t.targetname.c_str()));
        JS_SetPropertyStr(ctx, o, "destName", JS_NewString(ctx, t.destName.c_str()));
        JS_SetPropertyStr(ctx, o, "model", JS_NewString(ctx, t.model.c_str()));
        JS_SetPropertyStr(ctx, o, "triggerOrigin", MakeVec3Object(ctx, t.triggerOrigin));
        JS_SetPropertyStr(ctx, o, "triggerMins", MakeVec3Object(ctx, t.triggerMins));
        JS_SetPropertyStr(ctx, o, "triggerMaxs", MakeVec3Object(ctx, t.triggerMaxs));
        JS_SetPropertyStr(ctx, o, "destOrigin", MakeVec3Object(ctx, t.destOrigin));
        JS_SetPropertyStr(ctx, o, "destAngles", MakeVec3Object(ctx, t.destAngles));
        JS_SetPropertyStr(ctx, o, "hasDestination", JS_NewBool(ctx, t.hasDestination));
        JS_SetPropertyStr(ctx, o, "startsDisabled", JS_NewBool(ctx, t.startsDisabled));
        JS_SetPropertyStr(ctx, o, "activators", MakeBspActivatorArray(ctx, t.activators));
        JS_SetPropertyUint32(ctx, teleports, static_cast<uint32_t>(i), o);
    }
    JS_SetPropertyStr(ctx, root, "teleports", teleports);

    JSValue buttons = JS_NewArray(ctx);
    for (size_t i = 0; i < c.buttons.size(); ++i) {
        const auto& b = c.buttons[i];
        JSValue o = JS_NewObject(ctx);
        JS_SetPropertyStr(ctx, o, "bspIndex", JS_NewInt32(ctx, b.bspIndex));
        JS_SetPropertyStr(ctx, o, "classname", JS_NewString(ctx, b.classname.c_str()));
        JS_SetPropertyStr(ctx, o, "targetname", JS_NewString(ctx, b.targetname.c_str()));
        JS_SetPropertyStr(ctx, o, "target", JS_NewString(ctx, b.target.c_str()));
        JS_SetPropertyStr(ctx, o, "model", JS_NewString(ctx, b.model.c_str()));
        JS_SetPropertyStr(ctx, o, "position", MakeVec3Object(ctx, b.position));
        JS_SetPropertyStr(ctx, o, "mins", MakeVec3Object(ctx, b.mins));
        JS_SetPropertyStr(ctx, o, "maxs", MakeVec3Object(ctx, b.maxs));
        JS_SetPropertyStr(ctx, o, "method", JS_NewString(ctx, BspActivationMethodToString(b.method)));
        JS_SetPropertyStr(ctx, o, "waitSec", JS_NewFloat64(ctx, b.waitSec));
        JS_SetPropertyStr(ctx, o, "delaySec", JS_NewFloat64(ctx, b.delaySec));
        JS_SetPropertyStr(ctx, o, "targetBspIndices", MakeIntArray(ctx, b.targetBspIndices));
        JS_SetPropertyUint32(ctx, buttons, static_cast<uint32_t>(i), o);
    }
    JS_SetPropertyStr(ctx, root, "buttons", buttons);
    return root;
}

JSValue MakeBspObjectiveObject(JSContext* ctx, const BspObjectiveInfo& o) {
    JSValue obj = JS_NewObject(ctx);
    JS_SetPropertyStr(ctx, obj, "bspIndex", JS_NewInt32(ctx, o.bspIndex));
    JS_SetPropertyStr(ctx, obj, "classname", JS_NewString(ctx, o.classname.c_str()));
    JS_SetPropertyStr(ctx, obj, "targetname", JS_NewString(ctx, o.targetname.c_str()));
    JS_SetPropertyStr(ctx, obj, "label", JS_NewString(ctx, o.label.c_str()));
    JS_SetPropertyStr(ctx, obj, "position", MakeVec3Object(ctx, o.position));
    JS_SetPropertyStr(ctx, obj, "defendSeconds", JS_NewFloat64(ctx, o.defendSeconds));
    JS_SetPropertyStr(ctx, obj, "isEscape", JS_NewBool(ctx, o.isEscape));
    JS_SetPropertyStr(ctx, obj, "order", JS_NewInt32(ctx, o.order));
    return obj;
}

JSValue MakeBspMapDataObject(JSContext* ctx, const BspMapData& data) {
    JSValue obj = JS_NewObject(ctx);
    JS_SetPropertyStr(ctx, obj, "mapName", JS_NewString(ctx, data.mapName.c_str()));
    JS_SetPropertyStr(ctx, obj, "bspPath", JS_NewString(ctx, data.bspPath.c_str()));
    JS_SetPropertyStr(ctx, obj, "valid", JS_NewBool(ctx, data.valid));
    JS_SetPropertyStr(ctx, obj, "bspVersion", JS_NewInt32(ctx, data.bspVersion));
    JS_SetPropertyStr(ctx, obj, "parseTimeMs", JS_NewFloat64(ctx, data.parseTimeMs));

    JSValue ents = JS_NewArray(ctx);
    for (size_t i = 0; i < data.entities.size(); ++i) {
        JS_SetPropertyUint32(ctx, ents, static_cast<uint32_t>(i), MakeBspEntityObject(ctx, data.entities[i]));
    }
    JS_SetPropertyStr(ctx, obj, "entities", ents);

    JSValue objs = JS_NewArray(ctx);
    for (size_t i = 0; i < data.objectives.size(); ++i) {
        JS_SetPropertyUint32(ctx, objs, static_cast<uint32_t>(i), MakeBspObjectiveObject(ctx, data.objectives[i]));
    }
    JS_SetPropertyStr(ctx, obj, "objectives", objs);
    JS_SetPropertyStr(ctx, obj, "causal", MakeBspCausalObject(ctx, data.causal));
    return obj;
}

void ReadModelBoundsArray(JSContext* ctx, JSValueConst arrVal, std::vector<BspModelBounds>& outBounds) {
    outBounds.clear();
    if (!JS_IsArray(arrVal)) return;
    JSValue lenVal = JS_GetPropertyStr(ctx, arrVal, "length");
    const int32_t rawLen = ToInt32(ctx, lenVal, 0);
    JS_FreeValue(ctx, lenVal);
    if (rawLen <= 0) return;
    // Cap the accepted length so a hostile/huge `length` cannot drive a giant
    // reserve/iteration. 4096 model bounds is far beyond any real map.
    constexpr int32_t kMaxModelBounds = 4096;
    const uint32_t len = static_cast<uint32_t>(std::min(rawLen, kMaxModelBounds));
    outBounds.reserve(len);
    for (uint32_t i = 0; i < len; ++i) {
        JSValue item = JS_GetPropertyUint32(ctx, arrVal, i);
        BspModelBounds mb{};
        if (JS_IsObject(item)) {
            JSValue vMin = JS_GetPropertyStr(ctx, item, "mins");
            ReadVec3Object(ctx, vMin, mb.mins);
            JS_FreeValue(ctx, vMin);

            JSValue vMax = JS_GetPropertyStr(ctx, item, "maxs");
            ReadVec3Object(ctx, vMax, mb.maxs);
            JS_FreeValue(ctx, vMax);

            JSValue vOrig = JS_GetPropertyStr(ctx, item, "origin");
            ReadVec3Object(ctx, vOrig, mb.origin);
            JS_FreeValue(ctx, vOrig);
        }
        JS_FreeValue(ctx, item);
        outBounds.push_back(mb);
    }
}

JSValue Bsp_getMapData(JSContext* ctx, JSValueConst /*tv*/, int /*argc*/, JSValueConst* /*argv*/) {
    return MakeBspMapDataObject(ctx, bsp::GetCurrent());
}

JSValue Bsp_getCausalGraph(JSContext* ctx, JSValueConst /*tv*/, int /*argc*/, JSValueConst* /*argv*/) {
    return MakeBspCausalObject(ctx, bsp::GetCurrent().causal);
}

JSValue Bsp_parseSynthetic(JSContext* ctx, JSValueConst /*tv*/, int argc, JSValueConst* argv) {
    if (argc < 1) return JS_NULL;
    const std::string entityText = ToStdString(ctx, argv[0]);
    std::vector<BspModelBounds> bounds;
    if (argc >= 2) {
        ReadModelBoundsArray(ctx, argv[1], bounds);
    }
    const std::string mapName = argc >= 3 ? ToStdString(ctx, argv[2], "synthetic") : "synthetic";
    const BspMapData data = bsp::ParseEntityText(entityText, bounds, mapName);
    return MakeBspMapDataObject(ctx, data);
}

JSValue Bsp_getEntities(JSContext* ctx, JSValueConst /*tv*/, int argc, JSValueConst* argv) {
    const BspMapData& data = bsp::GetCurrent();
    const std::string filter = (argc >= 1 && !JS_IsUndefined(argv[0]) && !JS_IsNull(argv[0]))
                                   ? LowerStr(ToStdString(ctx, argv[0]))
                                   : "";
    JSValue arr = JS_NewArray(ctx);
    uint32_t idx = 0;
    for (const auto& e : data.entities) {
        if (!filter.empty() && LowerStr(e.classname) != filter) continue;
        JS_SetPropertyUint32(ctx, arr, idx++, MakeBspEntityObject(ctx, e));
    }
    return arr;
}

JSValue Bsp_getObjectives(JSContext* ctx, JSValueConst /*tv*/, int /*argc*/, JSValueConst* /*argv*/) {
    const BspMapData& data = bsp::GetCurrent();
    JSValue arr = JS_NewArray(ctx);
    for (size_t i = 0; i < data.objectives.size(); ++i) {
        JS_SetPropertyUint32(ctx, arr, static_cast<uint32_t>(i), MakeBspObjectiveObject(ctx, data.objectives[i]));
    }
    return arr;
}


} // namespace reze::vm_internal
