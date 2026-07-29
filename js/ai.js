/* MindLocal — 本地启发式 AI 引擎
   全部离线运行：一句话生成、AI 续写、总结、找缺失分支、重构。
   （接入真实本地/云端 LLM 时，替换本文件中的实现即可。） */
(function () {
  'use strict';
  const ML = window.ML;
  const n = (t, c) => ML.node(t, c);

  // ---- 主题识别词表 ----
  const SCHEMES = [
    {
      test: /需求|产品|功能|规划|PRD/,
      branches: (topic) => [
        n('用户调研', [n('用户访谈'), n('竞品拆解')]),
        n('核心痛点', [n('痛点：性能'), n('痛点：协作'), n('痛点：数据安全')]),
        n('方案假设', [n('假设 1：本地优先'), n('假设 2：AI 辅助')]),
        n('里程碑', [n('M1 核心可用'), n('M2 增强上线'), n('M3 打磨发布')]),
      ],
    },
    {
      test: /会议|周会|例会|复盘|同步会/,
      branches: () => [
        n('议题', [n('进展同步'), n('风险讨论')]),
        n('结论', [n('结论 1'), n('结论 2')]),
        n('待办', [n('待办 · 负责人 · 截止时间')]),
        n('下次跟进', []),
      ],
    },
    {
      test: /学习|课程|笔记|考试|章节|读书/,
      branches: () => [
        n('核心概念', [n('概念 1'), n('概念 2')]),
        n('重点内容', [n('重点 1'), n('重点 2')]),
        n('疑问', [n('待确认…')]),
        n('复习计划', [n('第一遍通读'), n('错题回顾')]),
      ],
    },
    {
      test: /旅行|行程|旅游|出行/,
      branches: () => [
        n('目的地', [n('候选 1'), n('候选 2')]),
        n('交通住宿', [n('机票'), n('酒店')]),
        n('行程安排', [n('Day 1'), n('Day 2')]),
        n('预算清单', [n('大项支出')]),
      ],
    },
    {
      test: /风暴|创意|点子|brainstorm|想法/i,
      branches: () => [
        n('方向 A', [n('想法 1'), n('想法 2')]),
        n('方向 B', [n('想法 3')]),
        n('方向 C', [n('想法 4')]),
        n('待聚类', []),
      ],
    },
  ];

  const GENERIC = () => [
    n('背景', [n('现状'), n('目标')]),
    n('关键问题', [n('问题 1'), n('问题 2')]),
    n('方案', [n('方案 A'), n('方案 B')]),
    n('行动计划', [n('近期'), n('远期')]),
  ];

  // 从句子里提取主题词（去掉常见指令性前后缀）
  function extractTopic(sentence) {
    let t = sentence
      .replace(/^(请|帮我|帮忙|给我|我想|我要|做一个|梳理|整理|生成|创建|规划|列出|设计)+/g, '')
      .replace(/(的思维导图|思维导图|的导图|导图|的脑图|脑图)$/g, '')
      .replace(/[，。！？,.!?]/g, ' ')
      .trim();
    if (t.length > 24) t = t.slice(0, 24);
    return t || sentence.slice(0, 16) || '新主题';
  }

  /** 一句话生成：返回完整 root 节点树 */
  ML.ai = {};
  ML.ai.generate = function (sentence, depth) {
    depth = depth || 3;
    const topic = extractTopic(sentence);
    const scheme = SCHEMES.find(s => s.test.test(sentence)) || { branches: GENERIC };
    const branches = scheme.branches(topic);
    if (depth < 3) branches.forEach(b => { b.children = []; });
    if (depth > 3) branches.forEach(b => b.children.forEach(c => {
      if (!c.children.length) c.children = [n('细化 1'), n('细化 2')];
    }));
    return n(topic, branches);
  };

  // ---- AI 续写：为某节点建议 2 个子节点 ----
  const CONT_RULES = [
    { test: /痛点|问题|风险/, out: ['影响范围与证据', '优先级评估'] },
    { test: /方案|假设|设计/, out: ['默认离线，云为可选', '冲突走本地时间线合并'] },
    { test: /调研|访谈|用户/, out: ['样本与方法', '关键发现'] },
    { test: /里程碑|计划|排期/, out: ['验收标准', '负责人与时间'] },
    { test: /目标|指标/, out: ['量化口径', '基线与预期'] },
    { test: /竞品/, out: ['结构层对比', '速度对比'] },
  ];
  ML.ai.suggestChildren = function (node) {
    const r = CONT_RULES.find(r => r.test.test(node.text));
    if (r) return r.out.slice();
    return [node.text.slice(0, 6) + '：关键点', '下一步行动'];
  };

  // ---- 总结这张图 ----
  ML.ai.summarize = function (doc) {
    const branches = doc.root.children;
    const total = ML.countNodes(doc.root);
    const items = branches.slice(0, 5).map((b, i) => ({
      title: b.text + '（' + b.children.length + ' 项）',
      sub: b.children.slice(0, 3).map(c => c.text).join('、') || '暂无子节点',
    }));
    return {
      lead: `这张图共 ${branches.length} 个分支、${total} 个节点，核心内容：`,
      items,
      actions: null,
    };
  };

  // ---- 找出缺失分支 ----
  const EXPECT = ['背景', '目标', '风险', '待办', '结论', '里程碑', '验收标准'];
  ML.ai.findMissing = function (doc) {
    const have = new Set();
    ML.walk(doc.root, nd => { EXPECT.forEach(k => { if (nd.text.includes(k)) have.add(k); }); });
    const missing = EXPECT.filter(k => !have.has(k)).slice(0, 3);
    return {
      lead: missing.length ? '对照常见结构，这张图可能缺少以下分支：' : '结构比较完整，没有发现明显缺失。',
      items: missing.map(m => ({ title: m, sub: '建议补充为一级分支' })),
      apply: missing.length ? { type: 'addBranches', branches: missing } : null,
    };
  };

  // ---- 生成会议结论 ----
  ML.ai.conclusions = function (doc) {
    const leaves = [];
    ML.walk(doc.root, (nd, d) => { if (d >= 2 && !nd.children.length) leaves.push(nd.text); });
    const pick = leaves.slice(0, 3);
    return {
      lead: '根据当前导图，可以提炼出以下结论：',
      items: pick.map((t, i) => ({ title: '结论 ' + (i + 1) + '：' + t, sub: '来自「' + doc.root.text + '」' })),
      apply: pick.length ? { type: 'addBranchWithChildren', branch: '会议结论', children: pick.map(t => '✓ ' + t) } : null,
    };
  };

  // ---- 重构选中分支（按文字长度近似“影响面”排序） ----
  ML.ai.restructure = function (doc, node) {
    const target = node || doc.root;
    const sorted = target.children.slice().sort((a, b) => ML.countNodes(b) - ML.countNodes(a));
    return {
      lead: `按信息量重排「${target.text}」的 ${sorted.length} 个子节点，并保留原文：`,
      items: sorted.map((c, i) => ({ title: String(i + 1).padStart(2, '0') + ' ' + c.text, sub: ML.countNodes(c) - 1 + ' 个子节点' })),
      apply: sorted.length > 1 ? { type: 'reorder', nodeId: target.id, order: sorted.map(c => c.id) } : null,
    };
  };

  // ---- 通用问答（输入框自由输入时） ----
  ML.ai.freeform = function (doc, text, selNode) {
    if (/总结|概括/.test(text)) return ML.ai.summarize(doc);
    if (/缺失|缺少|补充/.test(text)) return ML.ai.findMissing(doc);
    if (/结论/.test(text)) return ML.ai.conclusions(doc);
    if (/重构|重排|排序|分组/.test(text)) return ML.ai.restructure(doc, selNode);
    if (/续写|扩展|展开/.test(text) && selNode) {
      const sugg = ML.ai.suggestChildren(selNode);
      return {
        lead: `为「${selNode.text}」续写 ${sugg.length} 个子节点：`,
        items: sugg.map(s => ({ title: s, sub: '本地模型建议' })),
        apply: { type: 'addChildren', nodeId: selNode.id, children: sugg },
      };
    }
    // 默认：把输入当作新想法挂到选中节点 / 根节点
    const target = selNode || doc.root;
    return {
      lead: `可以把这句话整理成节点挂到「${target.text}」下：`,
      items: [{ title: text.slice(0, 40), sub: '作为新的子节点' }],
      apply: { type: 'addChildren', nodeId: target.id, children: [text.slice(0, 40)] },
    };
  };

  // ---- 实时听记：模拟逐条转写 ----
  ML.ai.transcript = [
    { who: '林工', color: '#3D4FB8', text: '…那我们先别做多人实时，先把本地打开速度做到 0.2 秒。' },
    { who: 'Ada', color: '#D8563C', text: '同步开关就放设置里，默认关掉，别打扰新用户。' },
    { who: '我', color: '#16806B', text: '好，那这条记成会议共识，挂到方案假设下面。' },
    { who: '林工', color: '#3D4FB8', text: '大文件那个问题，先用本地索引加增量渲染验证一版。' },
    { who: 'Ada', color: '#D8563C', text: '记一个待办：这周把 12k 节点的帧率数据量出来。' },
  ];
  ML.ai.liveNodes = [
    { branch: '方案假设', text: '会议共识：默认离线' },
    { branch: '方案假设', text: '同步开关放设置里' },
    { branch: '里程碑', text: '待办：量 12k 节点帧率' },
  ];
})();
