/* MindLocal — 数据层：文档模型、本地持久化、模板 */
(function () {
  'use strict';
  const ML = (window.ML = window.ML || {});

  // 分支主色（按设计稿）
  ML.COLORS = ['#D8563C', '#3D4FB8', '#16806B', '#B8801E', '#7E4C97'];
  ML.COLOR_TEXT = { '#D8563C': '#A33D26', '#3D4FB8': '#33409B', '#16806B': '#106354', '#B8801E': '#8E6110', '#7E4C97': '#6B3F82' };
  ML.NOTE_STYLES = [
    { bg: 'linear-gradient(#F7DE8B,#F2D267)', fg: '#4A3B12' },
    { bg: 'linear-gradient(#C9CEF2,#B9C0EE)', fg: '#252C63' },
    { bg: 'linear-gradient(#BFE3D8,#A9DACB)', fg: '#0F4A3D' },
  ];

  let _seq = 0;
  ML.uid = () => 'n' + Date.now().toString(36) + (_seq++).toString(36);

  ML.node = (text, children) => ({ id: ML.uid(), text: text || '新节点', collapsed: false, children: children || [] });

  ML.newDoc = (name, root, folder) => ({
    id: ML.uid(),
    name: name || '未命名',
    folder: folder || '未分类',
    starred: false,
    created: Date.now(),
    updated: Date.now(),
    root: root || ML.node(name || '中心主题'),
    notes: [],     // {id,text,styleIdx,x,y,author,attachedTo}
    comments: [],  // {id,nodeId,author,text,time,resolved,replies:[{author,text}]}
    history: [],   // {time,label,snapshot}
  });

  /** 拼进 innerHTML 的用户数据一律先过这里。
   *  能用 textContent 就别拼字符串；实在要拼（比如带图标的复合结构）就用 esc()。 */
  const ESC = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
  ML.esc = v => String(v == null ? '' : v).replace(/[&<>"']/g, c => ESC[c]);

  /** 颜色只允许 #hex，挡住 `red;background:url(...)` 这类样式注入 */
  ML.safeColor = (v, dflt) => (typeof v === 'string' && /^#[0-9a-fA-F]{3,8}$/.test(v) ? v : (dflt || '#8A857A'));

  /** 导入的 .mind 完全不可信：字段可能缺、类型可能不对，
   *  也可能带着能注入 DOM 的字符串。这里逐字段重建一份干净文档，
   *  只保留认识的字段，并把旧节点 id 映射到新 id，让评论还能挂得住。 */
  ML.sanitizeDoc = function (raw, fallbackName) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('不是有效的 .mind 文件');
    const CTRL = /[\u0000-\u001F\u007F]/g;
    const str = (v, max) => (typeof v === 'string' ? v : '').replace(CTRL, '').slice(0, max || 200);
    const num = (v, d) => (typeof v === 'number' && isFinite(v) ? v : d);
    const color = v => (typeof v === 'string' && /^#[0-9a-f]{3,8}$/i.test(v) ? v : undefined);

    const idMap = new Map();
    let count = 0;
    const MAX_NODES = 50000, MAX_DEPTH = 200;

    function node(n, depth) {
      if (!n || typeof n !== 'object') return null;
      if (++count > MAX_NODES) throw new Error('文件节点过多（超过 5 万），已中止');
      if (depth > MAX_DEPTH) throw new Error('文件层级过深（超过 200 层），已中止');
      const id = ML.uid();
      if (typeof n.id === 'string') idMap.set(n.id, id);
      const out = { id, text: str(n.text, 200) || '未命名', children: [] };
      const c = color(n.color); if (c) out.color = c;
      if (n.collapsed === true) out.collapsed = true;
      const kids = Array.isArray(n.children) ? n.children : [];
      for (const k of kids) { const cn = node(k, depth + 1); if (cn) out.children.push(cn); }
      return out;
    }

    const root = node(raw.root, 0);
    if (!root) throw new Error('不是有效的 .mind 文件：缺少 root');

    const doc = ML.newDoc(str(raw.name, 80) || fallbackName || '导入的导图', root, str(raw.folder, 40) || '未分类');
    doc.created = num(raw.created, Date.now());
    doc.updated = num(raw.updated, Date.now());
    doc.starred = raw.starred === true;

    doc.notes = (Array.isArray(raw.notes) ? raw.notes : []).slice(0, 500).map(nt => ({
      id: ML.uid(),
      text: str(nt && nt.text, 500),
      styleIdx: Math.max(0, Math.min(ML.NOTE_STYLES.length - 1, num(nt && nt.styleIdx, 0) | 0)),
      x: num(nt && nt.x, 40), y: num(nt && nt.y, 40),
      author: str(nt && nt.author, 20) || '我',
      attachedTo: str(nt && nt.attachedTo, 60),
    })).filter(nt => nt.text);

    // 评论按 id 映射迁移，不再一刀切清空
    doc.comments = (Array.isArray(raw.comments) ? raw.comments : []).slice(0, 1000).map(cm => {
      const nodeId = idMap.get(cm && cm.nodeId);
      if (!nodeId) return null;                       // 挂在已不存在的节点上，丢弃
      return {
        id: ML.uid(), nodeId,
        author: str(cm.author, 20) || '我',
        text: str(cm.text, 1000),
        time: num(cm.time, Date.now()),
        resolved: cm.resolved === true,
        replies: (Array.isArray(cm.replies) ? cm.replies : []).slice(0, 50).map(r => ({
          author: str(r && r.author, 20) || '我', text: str(r && r.text, 1000),
        })).filter(r => r.text),
      };
    }).filter(cm => cm && cm.text);

    doc.history = [];   // 历史快照里是旧 id，留着只会误导，不迁移
    return doc;
  };

  /** 整体替换 root（恢复历史版本、语音撤销）之后，
   *  原来挂在已不存在节点上的评论会变成永远看不见的孤儿数据。 */
  ML.pruneOrphanComments = function (doc) {
    if (!doc || !doc.comments || !doc.comments.length) return 0;
    const alive = new Set();
    ML.walk(doc.root, n => { alive.add(n.id); });
    const before = doc.comments.length;
    doc.comments = doc.comments.filter(c => alive.has(c.nodeId));
    return before - doc.comments.length;
  };

  // ---- 树工具 ----
  // 递归版在几千层深的树上会直接栈溢出，这里用显式栈。
  // 遍历顺序与原来一致（前序、子节点从左到右）。
  ML.walk = function (root, fn, depth0, parent0) {
    if (!root) return;
    const stack = [[root, depth0 || 0, parent0]];
    while (stack.length) {
      const [node, depth, parent] = stack.pop();
      if (fn(node, depth, parent) === false) return false;
      const kids = node.children || [];
      for (let i = kids.length - 1; i >= 0; i--) stack.push([kids[i], depth + 1, node]);
    }
  };

  /** 一次遍历建出「节点 id → 所属一级分支颜色」的表。
   *  原来每渲染一个节点都调 branchColor，而它内部又要把每个分支走一遍，
   *  12k 节点时光配色归属就要 ~1 秒，而且一次渲染里会重复算好几遍。 */
  ML.branchColorMap = function (doc) {
    const map = new Map();
    const r = doc.root;
    map.set(r.id, null);
    r.children.forEach((b, i) => {
      const color = b.color || ML.COLORS[i % ML.COLORS.length];
      ML.walk(b, nd => { map.set(nd.id, color); });
    });
    return map;
  };
  ML.findNode = function (root, id) {
    let hit = null;
    ML.walk(root, (n, d, p) => { if (n.id === id) { hit = { node: n, parent: p, depth: d }; return false; } });
    return hit;
  };
  ML.countNodes = function (root) { let c = 0; ML.walk(root, () => { c++; }); return c; };
  ML.branchColor = function (doc, id) {
    // 节点颜色 = 其所属一级分支的颜色
    const r = doc.root;
    if (id === r.id) return null;
    for (let i = 0; i < r.children.length; i++) {
      let found = false;
      ML.walk(r.children[i], n => { if (n.id === id) { found = true; return false; } });
      if (found) return r.children[i].color || ML.COLORS[i % ML.COLORS.length];
    }
    return ML.COLORS[0];
  };

  // 持久化在 js/store.js（IndexedDB）

  // ---- 示例文档（与设计稿一致） ----
  ML.sampleDoc = function () {
    const n = ML.node;
    const root = n('产品需求梳理 Q3', [
      n('用户调研', [n('访谈 8 位重度用户'), n('竞品拆解：结构 vs 速度')]),
      n('核心痛点', [n('大文件打开就卡'), n('云端同步冲突频繁')]),
      n('方案假设', [n('本地索引 + 增量渲染')]),
      n('里程碑', [n('M1 本地内核可用'), n('M2 AI 续写上线'), n('M3 可选云同步')]),
    ]);
    const doc = ML.newDoc('产品需求梳理 Q3', root, 'Q3');
    const painPoint = root.children[1].children[1]; // 云端同步冲突频繁
    doc.comments = [
      { id: ML.uid(), nodeId: painPoint.id, author: 'Ada', text: '这条要不要拆成「冲突频繁」和「冲突不可读」两点？后者才是用户真正抱怨的。', time: Date.now() - 2 * 3600e3, resolved: false, replies: [{ author: '我', text: '同意，我让 Copilot 按证据重排一次' }] },
      { id: ML.uid(), nodeId: root.children[3].id, author: '林工', text: 'M1 的「本地内核可用」需要写清验收标准，不然没法排期。', time: Date.now() - 26 * 3600e3, resolved: false, replies: [] },
      { id: ML.uid(), nodeId: root.children[0].children[0].id, author: '我', text: '访谈样本量是否足够？', time: Date.now() - 50 * 3600e3, resolved: true, replies: [] },
    ];
    doc.notes = [
      { id: ML.uid(), text: '别忘了：M1 之前先量一次 12k 节点的帧率，拿到数字再写结论。', styleIdx: 0, x: 20, y: 470, author: '我', attachedTo: '里程碑' },
      { id: ML.uid(), text: '竞品这块只看结构层就够了，交互细节不用抄。', styleIdx: 1, x: 780, y: 80, author: 'Ada', attachedTo: '用户调研' },
      { id: ML.uid(), text: '离线冲突用时间线，不要弹窗', styleIdx: 2, x: 780, y: 560, author: '我', attachedTo: '' },
    ];
    doc.history = [
      { time: Date.now() - 3600e3 * 0.2, label: 'AI 补全「方案假设」3 项', snapshot: null },
      { time: Date.now() - 3600e3 * 1.5, label: '手动整理分支顺序', snapshot: null },
      { time: Date.now() - 3600e3 * 4, label: '从会议记录一句话生成', snapshot: null },
    ];
    return doc;
  };

  // ---- 模板 ----
  ML.TEMPLATES = [
    {
      key: 'req', name: '需求梳理', desc: '调研 → 痛点 → 假设 → 里程碑', color: '#D8563C',
      make: () => ML.node('新产品需求', [
        ML.node('用户调研', [ML.node('用户访谈'), ML.node('竞品分析')]),
        ML.node('核心痛点', [ML.node('痛点 1'), ML.node('痛点 2')]),
        ML.node('方案假设', [ML.node('假设 1')]),
        ML.node('里程碑', [ML.node('M1'), ML.node('M2')]),
      ]),
    },
    {
      key: 'meeting', name: '会议记录', desc: '议题 · 结论 · 待办（自动派人）', color: '#3D4FB8',
      make: () => ML.node('会议记录', [
        ML.node('议题', [ML.node('议题 1')]),
        ML.node('结论', [ML.node('结论 1')]),
        ML.node('待办', [ML.node('待办 · 负责人')]),
      ]),
    },
    {
      key: 'class', name: '课堂笔记', desc: '左侧速记，右侧 AI 提炼要点', color: '#16806B',
      make: () => ML.node('课堂笔记', [
        ML.node('速记', [ML.node('要点…')]),
        ML.node('AI 提炼', [ML.node('核心概念'), ML.node('易错点')]),
        ML.node('问题', []),
      ]),
    },
    {
      key: 'brainstorm', name: '头脑风暴', desc: '发散优先，AI 事后聚类归并', color: '#B8801E',
      make: () => ML.node('头脑风暴', [
        ML.node('想法 1'), ML.node('想法 2'), ML.node('想法 3'), ML.node('想法 4'),
      ]),
    },
    {
      key: 'journey', name: '用户旅程', desc: '阶段横向排列，情绪曲线可选', color: '#7E4C97',
      make: () => ML.node('用户旅程', [
        ML.node('认知', [ML.node('触点')]),
        ML.node('考虑', [ML.node('对比')]),
        ML.node('使用', [ML.node('首次体验')]),
        ML.node('留存', [ML.node('回访动机')]),
      ]),
    },
  ];

  ML.fmtTime = function (t) {
    const d = new Date(t);
    return String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0');
  };
  ML.fmtAgo = function (t) {
    const s = (Date.now() - t) / 1000;
    if (s < 60) return '刚刚';
    if (s < 3600) return Math.floor(s / 60) + ' 分钟前';
    if (s < 86400) return Math.floor(s / 3600) + ' 小时前';
    if (s < 172800) return '昨天';
    return Math.floor(s / 86400) + ' 天前';
  };
})();
