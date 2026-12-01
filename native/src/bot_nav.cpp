// ReZE Native — Stage-Keyed Tactical Nav-Graph, 3D Walkable Flood-Fill & Precondition Solver (pure C++20)
//
// Includes ONLY "engine_api.h" (through the private split header) and C++20 stdlib headers.
// Combines BSP causal anchors (doors, breakables, vehicles, teleports, ladders,
// buttons) with a 3D TraceHull walkable floor flood-fill mesh on live maps,
// spawn-distance Dijkstra progression ordering, path string-pulling, and
// recursive GOAP-lite precondition solving.

#include "bots/bot_nav_private.h"

#ifndef REZE_BOT_SPLIT_BUILD
#include "bots/bot_nav_state.cpp"
#include "bots/bot_nav_geometry.cpp"
#include "bots/bot_nav_grid.cpp"
#include "bots/bot_nav_graph.cpp"
#include "bots/bot_nav_planner.cpp"
#include "bots/bot_nav_behavior.cpp"
#endif
