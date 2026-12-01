"use strict";

/* ---------- Tree paths ---------- */
function respecInfo() {
  var r = (STATE && STATE.respec) || {};
  var lvl = Number(econ().level || 1);
  var fullCost = r.fullCostAp != null ? Number(r.fullCostAp) : (r.fullResetCostAp != null ? Number(r.fullResetCostAp) : 250);
  var nodeCost = r.nodeCostAp != null ? Number(r.nodeCostAp) : 50;
  var freeUntil = r.freeUntilLevel != null ? Number(r.freeUntilLevel) : 10;
  var effFull = (lvl < freeUntil || fullCost <= 0) ? 0 : fullCost;
  var effNode = (lvl < freeUntil || nodeCost <= 0) ? 0 : nodeCost;
  return { lvl: lvl, fullCost: fullCost, nodeCost: nodeCost, freeUntil: freeUntil, effFull: effFull, effNode: effNode };
}

/* ---------- BFS all minimum-hop paths from the allocated set ----------
   Level-order BFS from every allocated node (dist 0). Every neighbor found
   at exactly dist[cur] + 1 is recorded as an additional parent, so ALL
   minimum-hop predecessors (left/right/center/top/bottom) are kept. */
function bfsAllMinPaths(key, targetId) {
  var nodes = tree(key).nodes || [];
  var adj = {}, byId = {}, alloc = {}, i, j;
  for (i = 0; i < nodes.length; i++) {
    byId[nodes[i].id] = nodes[i];
    adj[nodes[i].id] = nodes[i].edges || [];
    if (nodes[i].allocated) alloc[nodes[i].id] = true;
  }
  var result = { edgeSet: {}, nodeSet: {}, paths: [], minSp: 0, hops: 0 };
  if (!byId[targetId]) return result;
  if (alloc[targetId]) {
    result.nodeSet[targetId] = 1;
    result.paths = [[targetId]];
    result.minSp = 0;
    return result;
  }
  var dist = {}, parents = {}, q = [];
  for (var a in alloc) {
    if (!has(alloc, a)) continue;
    dist[a] = 0;
    parents[a] = [];
    q.push(a);
  }
  var targetDist = -1, qi = 0;
  while (qi < q.length) {
    var cur = q[qi++];
    // Once the target's level is known, stop expanding at/beyond it; nodes
    // below that level still run so every equal-hop parent is collected.
    if (targetDist >= 0 && dist[cur] >= targetDist) continue;
    var es = adj[cur] || [];
    for (j = 0; j < es.length; j++) {
      var nb = es[j];
      if (!byId[nb]) continue;
      if (!has(dist, nb)) {
        dist[nb] = dist[cur] + 1;
        parents[nb] = [cur];
        q.push(nb);
        if (nb === targetId && targetDist < 0) targetDist = dist[nb];
      } else if (dist[nb] === dist[cur] + 1) {
        parents[nb].push(cur);
      }
    }
  }
  if (!has(dist, targetId)) return result;
  targetDist = dist[targetId];
  result.hops = targetDist;
  // Backtrack from the target through ALL parents: every node/edge touched
  // here lies on at least one minimum-hop path.
  var edgeSet = {}, nodeSet = {}, stack = [targetId];
  nodeSet[targetId] = 1;
  while (stack.length > 0) {
    var n = stack.pop();
    var ps = parents[n] || [];
    for (i = 0; i < ps.length; i++) {
      var p = ps[i];
      edgeSet[p < n ? p + "|" + n : n + "|" + p] = 1;
      if (!nodeSet[p]) { nodeSet[p] = 1; stack.push(p); }
    }
  }
  result.edgeSet = edgeSet;
  result.nodeSet = nodeSet;
  // Collect up to 6 concrete routes (allocated root -> target).
  var paths = [];
  var MAX_PATHS = 6;
  function backtrack(n, tail) {
    if (paths.length >= MAX_PATHS) return;
    var ps = parents[n] || [];
    if (ps.length === 0) { paths.push(tail.slice()); return; }
    for (var k = 0; k < ps.length && paths.length < MAX_PATHS; k++) {
      backtrack(ps[k], [ps[k]].concat(tail));
    }
  }
  backtrack(targetId, [targetId]);
  result.paths = paths;
  if (paths.length > 0) {
    var minSp = pathSp(key, paths[0]);
    for (i = 1; i < paths.length; i++) {
      var s = pathSp(key, paths[i]);
      if (s < minSp) minSp = s;
    }
    result.minSp = minSp;
  }
  return result;
}
/* Compatibility wrapper: first concrete minimum-hop route, or null. */
function bfsPath(key, targetId) {
  var all = bfsAllMinPaths(key, targetId);
  return (all.paths.length > 0 ? all.paths[0] : null) || null;
}
function pathSp(key, path) {
  var sp = 0;
  for (var i = 0; i < path.length; i++) {
    var n = nodeById(key, path[i]);
    if (n && !n.allocated) sp += Number(n.cost || 0);
  }
  return sp;
}
function pathNames(key, path) {
  var names = [];
  for (var i = 0; i < path.length; i++) {
    var n = nodeById(key, path[i]);
    names.push(n ? n.name : String(path[i]));
  }
  return names;
}
