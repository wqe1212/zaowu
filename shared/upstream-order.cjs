'use strict';

// 新建合成节点按接线顺序剪辑。旧项目及参考图仍沿用原画布位置顺序。
function orderedUpstream(nodes, edges, targetId) {
  const ids = new Set(edges.filter(e => e.target === targetId).map(e => e.source));
  const byId = new Map(nodes.map(node => [node.id, node]));
  const sources = Array.from(ids, id => byId.get(id)).filter(Boolean);
  if (byId.get(targetId)?.data?.clipOrder === 'connections') return sources;
  return sources.sort((a, b) => (Number(a.position?.y) || 0) - (Number(b.position?.y) || 0)
    || (Number(a.position?.x) || 0) - (Number(b.position?.x) || 0));
}

module.exports = { orderedUpstream };
