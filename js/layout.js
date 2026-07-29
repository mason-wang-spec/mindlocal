/* MindLocal — 布局：从左到右的整齐树布局 + 连线路径 */
(function () {
  'use strict';
  const ML = window.ML;

  const NODE_H = { 0: 68, 1: 46, other: 42 };
  const LEVEL_GAP = 70;   // 水平间距
  const V_GAP = { 1: 26, other: 14 }; // 兄弟垂直间距

  ML.nodeHeight = d => (d === 0 ? NODE_H[0] : d === 1 ? NODE_H[1] : NODE_H.other);

  // 估算节点宽度（中文按 14px 计）
  ML.nodeWidth = function (node, depth) {
    const text = node.text || '';
    let w = 0;
    for (const ch of text) w += ch.charCodeAt(0) > 255 ? (depth === 0 ? 17 : depth === 1 ? 15 : 13.5) : (depth === 0 ? 10 : 8);
    const pad = depth === 0 ? 40 : depth === 1 ? 30 : 28;
    let extra = 0;
    if (depth >= 1 && node.collapsed && node.children.length) extra = 30;
    return Math.max(depth === 0 ? 200 : depth === 1 ? 150 : 120, w + pad + extra);
  };

  /**
   * 布局：返回 { positions: Map(id -> {x,y,w,h,depth}), width, height }
   * 根在左侧垂直居中，子树向右展开。
   */
  ML.layout = function (doc) {
    const positions = new Map();
    const root = doc.root;

    // 每层的最大宽度，用于对齐列
    const colWidth = [];
    (function measure(n, d) {
      const w = ML.nodeWidth(n, d);
      colWidth[d] = Math.max(colWidth[d] || 0, w);
      if (!n.collapsed) n.children.forEach(c => measure(c, d + 1));
    })(root, 0);

    const colX = [40];
    for (let i = 1; i < colWidth.length; i++) colX[i] = colX[i - 1] + colWidth[i - 1] + LEVEL_GAP;

    // 子树高度
    function subH(n, d) {
      const h = ML.nodeHeight(d);
      if (n.collapsed || !n.children.length) return h;
      const gap = d === 0 ? V_GAP[1] : V_GAP.other;
      let sum = 0;
      n.children.forEach((c, i) => { sum += subH(c, d + 1) + (i ? gap : 0); });
      return Math.max(h, sum);
    }

    function place(n, d, top) {
      const h = ML.nodeHeight(d);
      const sh = subH(n, d);
      const y = top + (sh - h) / 2;
      positions.set(n.id, { x: colX[d], y, w: ML.nodeWidth(n, d), h, depth: d });
      if (!n.collapsed && n.children.length) {
        const gap = d === 0 ? V_GAP[1] : V_GAP.other;
        let cy = top;
        // 子树整体相对本子树垂直居中
        let total = 0;
        n.children.forEach((c, i) => { total += subH(c, d + 1) + (i ? gap : 0); });
        cy = top + (sh - total) / 2;
        for (const c of n.children) {
          place(c, d + 1, cy);
          cy += subH(c, d + 1) + gap;
        }
      }
    }

    const totalH = subH(root, 0);
    place(root, 0, 60);

    let maxX = 0, maxY = 0;
    positions.forEach(p => { maxX = Math.max(maxX, p.x + p.w); maxY = Math.max(maxY, p.y + p.h); });
    return { positions, width: maxX + 120, height: Math.max(totalH + 120, maxY + 80) };
  };

  /** 连线：从父节点右侧到子节点左侧的三次贝塞尔（手绘感） */
  ML.edgePath = function (p1, p2, style) {
    const x1 = p1.x + p1.w, y1 = p1.y + p1.h / 2;
    const x2 = p2.x, y2 = p2.y + p2.h / 2;
    if (style === '直线') return `M${x1},${y1} L${x2},${y2}`;
    if (style === '折线') {
      const mx = (x1 + x2) / 2;
      return `M${x1},${y1} L${mx},${y1} L${mx},${y2} L${x2},${y2}`;
    }
    // 手绘（默认）：类似设计稿的先弯后直
    const dx = x2 - x1;
    return `M${x1},${y1} C${x1 + dx * 0.45},${y1} ${x2 - dx * 0.55},${y2} ${x2},${y2}`;
  };
})();
