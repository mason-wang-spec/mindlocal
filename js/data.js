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
    folder: folder || 'Q3',
    created: Date.now(),
    updated: Date.now(),
    root: root || ML.node(name || '中心主题'),
    notes: [],     // {id,text,styleIdx,x,y,author,attachedTo}
    comments: [],  // {id,nodeId,author,text,time,resolved,replies:[{author,text}]}
    history: [],   // {time,label,snapshot}
  });

  // ---- 树工具 ----
  ML.walk = function (node, fn, depth, parent) {
    depth = depth || 0;
    if (fn(node, depth, parent) === false) return false;
    for (const c of node.children) if (ML.walk(c, fn, depth + 1, node) === false) return false;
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

  // ---- 持久化 ----
  const LS_DOCS = 'mindlocal.docs';
  const LS_CUR = 'mindlocal.currentDoc';
  const LS_SET = 'mindlocal.settings';

  ML.store = {
    loadDocs() {
      try { return JSON.parse(localStorage.getItem(LS_DOCS) || '[]'); } catch (e) { return []; }
    },
    saveDocs(docs) { localStorage.setItem(LS_DOCS, JSON.stringify(docs)); },
    loadSettings() {
      try { return Object.assign({ cloud: false, aiMode: 'local-first', linkStyle: '手绘', mcp: { filesystem: true, linear: true, notion: true, github: false } }, JSON.parse(localStorage.getItem(LS_SET) || '{}')); }
      catch (e) { return { cloud: false, aiMode: 'local-first', linkStyle: '手绘', mcp: { filesystem: true, linear: true, notion: true, github: false } }; }
    },
    saveSettings(s) { localStorage.setItem(LS_SET, JSON.stringify(s)); },
    getCurrentId() { return localStorage.getItem(LS_CUR); },
    setCurrentId(id) { localStorage.setItem(LS_CUR, id); },
  };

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
