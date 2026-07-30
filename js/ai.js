/* MindLocal — AI 引擎（纯云端）
   所有能力都调用 MiniMax-M3，没有本地模型、没有规则引擎兜底。
   模型调用一律经由后端 /api/ai/chat 转发，API Key 只存在于服务端，
   不进前端代码、不进 localStorage。 */
(function () {
  'use strict';
  const ML = window.ML;
  const n = (t, c) => ML.node(t, c);

  const engine = {
    ready: false,        // 后端配好密钥、可以调用
    reachable: false,    // 能连上后端（file:// 直接打开时为 false）
    provider: '',
    model: '',
    lastError: '',
    asr: false,          // 后端配好 ASR 密钥，实时听记可转写
    asrModel: '',
  };

  engine.probe = async function () {
    if (!/^https?:$/.test(location.protocol)) {
      engine.reachable = false;
      engine.ready = false;
      engine.lastError = '需要通过 http(s) 打开，file:// 无法调用后端';
      return engine;
    }
    try {
      const r = await fetch('/api/ai/status', { cache: 'no-store' });
      const j = await r.json();
      engine.reachable = true;
      engine.ready = !!j.enabled;
      engine.provider = j.provider || '';
      engine.model = j.model || '';
      engine.asr = !!(j.asr && j.asr.enabled);
      engine.asrModel = (j.asr && j.asr.model) || '';
      if (!engine.ready) engine.lastError = '后端未配置 MINIMAX_API_KEY';
    } catch (e) {
      engine.reachable = false;
      engine.ready = false;
      engine.asr = false;
      engine.lastError = String(e.message || e);
    }
    return engine;
  };

  engine.label = () => (engine.ready ? engine.model : 'AI 未连接');

  function unavailable() {
    return new Error(engine.reachable ? (engine.lastError || 'AI 未连接') : 'AI 服务连不上：' + (engine.lastError || '未知原因'));
  }

  engine.chat = async function (messages, opts) {
    opts = opts || {};
    if (!engine.ready) throw unavailable();
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), opts.timeout || 60000);
    try {
      const r = await fetch('/api/ai/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          messages,
          json: !!opts.json,
          think: opts.think !== false,
          maxTokens: opts.maxTokens,
          temperature: opts.temperature,
        }),
        signal: ctrl.signal,
      });
      const j = await r.json();
      if (!j.ok) throw new Error(j.error || '模型调用失败');
      return j.content;
    } catch (e) {
      if (e.name === 'AbortError') throw new Error('模型响应超时');
      throw e;
    } finally { clearTimeout(timer); }
  };

  engine.json = async function (messages, opts) {
    return parseJson(await engine.chat(messages, Object.assign({ json: true }, opts)));
  };

  function parseJson(raw) {
    const s = String(raw || '').trim().replace(/^```(?:json)?\s*|\s*```$/g, '');
    try { return JSON.parse(s); } catch (e) { /* 继续尝试截取 */ }
    const a = s.indexOf('{'), b = s.lastIndexOf('}');
    if (a >= 0 && b > a) { try { return JSON.parse(s.slice(a, b + 1)); } catch (e) { /* fallthrough */ } }
    throw new Error('模型返回的不是合法 JSON');
  }

  // ---- 导图 → 紧凑文本，喂给模型当上下文 ----
  function outline(root, maxLines) {
    const lines = [];
    ML.walk(root, (nd, d) => {
      if (lines.length >= (maxLines || 120)) return;
      lines.push('  '.repeat(d) + (d ? '- ' : '# ') + nd.text);
    });
    return lines.join('\n');
  }

  const clean = (t, max) => String(t == null ? '' : t).replace(/\s+/g, ' ').trim().slice(0, max || 40);

  /** 模型返回的 {text, children} 树 → ML 节点，带深度与数量兜底 */
  function toNodes(raw, depth, level) {
    level = level || 1;
    return (Array.isArray(raw) ? raw : []).slice(0, level === 1 ? 7 : 6).map(item => {
      const text = clean(item && item.text, 40) || '未命名';
      return n(text, level < depth ? toNodes(item && item.children, depth, level + 1) : []);
    }).filter(x => x.text);
  }

  const ai = { engine };
  ML.ai = ai;

  const SYS = '你是「MindLocal」思维导图助手。回答必须简短、结构化、可直接落成导图节点。节点文字不超过 16 个字，不要标点结尾，不要编号前缀。只输出要求的 JSON，不要任何解释文字。';
  const tag = (r, extra) => (r && typeof r === 'object' && !Array.isArray(r) && (r.source = engine.model), Object.assign(r, extra || {}));

  // ---- 一句话生成 ----
  ai.generate = async function (sentence, depth, opts) {
    depth = depth || 3;
    opts = opts || {};
    const j = await engine.json([
      { role: 'system', content: SYS + ' 输出格式：{"text":"根节点标题","children":[{"text":"一级分支","children":[{"text":"子节点"}]}]}' },
      {
        role: 'user', content:
          `请把下面这句话展开成一张思维导图。\n需求：${sentence}\n` +
          `要求：共 ${depth} 层（根节点算第 1 层）；4-5 个一级分支；每个一级分支 2-4 个子节点；` +
          `语气${opts.tone || '简洁'}；根节点标题不超过 16 字，能概括主题。`,
      },
    ], { maxTokens: 2400, think: false, temperature: 0.75 });
    const children = toNodes(j && j.children, depth);
    if (!children.length) throw new Error('模型未返回分支');
    const root = n(clean(j && j.text, 30) || clean(sentence, 20), children);
    root.source = engine.model;
    return root;
  };

  // ---- AI 续写 ----
  ai.suggestChildren = async function (node, doc) {
    const j = await engine.json([
      { role: 'system', content: SYS + ' 输出格式：{"children":["子节点1","子节点2"]}' },
      {
        role: 'user', content:
          (doc ? `这是当前思维导图：\n${outline(doc.root, 60)}\n\n` : '') +
          `请为节点「${node.text}」续写 2 个最有价值的子节点，不要与图中已有节点重复。`,
      },
    ], { maxTokens: 400, think: false, temperature: 0.8 });
    const out = (j && Array.isArray(j.children) ? j.children : []).map(t => clean(t, 24)).filter(Boolean).slice(0, 3);
    if (!out.length) throw new Error('模型未返回建议');
    return out;
  };

  // ---- 总结这张图 ----
  ai.summarize = async function (doc) {
    const j = await engine.json([
      { role: 'system', content: SYS + ' 输出格式：{"lead":"一句话总述","items":[{"title":"要点","sub":"补充说明"}]}' },
      { role: 'user', content: `请总结这张思维导图，给出 1 句总述和 3-5 条要点：\n\n${outline(doc.root)}` },
    ], { maxTokens: 1200, think: false });
    return tag({
      lead: clean(j.lead, 120) || '这张图的核心内容：',
      items: (j.items || []).slice(0, 5).map(it => ({ title: clean(it.title, 40), sub: clean(it.sub, 60) })).filter(x => x.title),
      apply: null,
    });
  };

  // ---- 找出缺失分支 ----
  ai.findMissing = async function (doc) {
    const j = await engine.json([
      { role: 'system', content: SYS + ' 输出格式：{"lead":"一句话说明","missing":[{"text":"缺失分支名","why":"为什么该补"}]}' },
      { role: 'user', content: `以专业评审的眼光，指出这张思维导图缺少哪些关键分支（最多 3 个，若已完整则返回空数组）：\n\n${outline(doc.root)}` },
    ], { maxTokens: 900 });
    const miss = (j.missing || []).slice(0, 3)
      .map(m => ({ text: clean(m && m.text, 20), why: clean(m && m.why, 50) }))
      .filter(m => m.text);
    return tag({
      lead: clean(j.lead, 120) || (miss.length ? '这张图可能缺少以下分支：' : '结构比较完整。'),
      items: miss.map(m => ({ title: m.text, sub: m.why || '建议补充为一级分支' })),
      apply: miss.length ? { type: 'addBranches', branches: miss.map(m => m.text) } : null,
    });
  };

  // ---- 生成会议结论 ----
  ai.conclusions = async function (doc) {
    const j = await engine.json([
      { role: 'system', content: SYS + ' 输出格式：{"lead":"一句话说明","conclusions":[{"text":"结论","sub":"依据"}]}' },
      { role: 'user', content: `根据这张思维导图提炼 3 条可执行的结论/共识，每条不超过 20 字：\n\n${outline(doc.root)}` },
    ], { maxTokens: 900, think: false });
    const list = (j.conclusions || []).slice(0, 4)
      .map(c => ({ text: clean(c && c.text, 30), sub: clean(c && c.sub, 50) }))
      .filter(c => c.text);
    return tag({
      lead: clean(j.lead, 120) || '根据当前导图，可以提炼出以下结论：',
      items: list.map((c, i) => ({ title: '结论 ' + (i + 1) + '：' + c.text, sub: c.sub || '来自「' + doc.root.text + '」' })),
      apply: list.length ? { type: 'addBranchWithChildren', branch: '会议结论', children: list.map(c => '✓ ' + c.text) } : null,
    });
  };

  // ---- 重排子节点 ----
  ai.restructure = async function (doc, node) {
    const target = node || doc.root;
    if (target.children.length < 2) {
      return tag({ lead: `「${target.text}」下不足两个子节点，没有可重排的内容。`, items: [], apply: null });
    }
    const list = target.children.map((c, i) => `${i}. ${c.text}`).join('\n');
    const j = await engine.json([
      { role: 'system', content: SYS + ' 输出格式：{"lead":"一句话说明重排逻辑","order":[0,2,1],"notes":["每项一句理由"]}' },
      {
        role: 'user', content:
          `下面是「${target.text}」的子节点。请按「读者理解顺序」重排（只改顺序，不改文字），` +
          `order 用原序号表示新顺序，必须包含全部 ${target.children.length} 个序号且不重复：\n${list}`,
      },
    ], { maxTokens: 800 });
    const seen = new Set();
    const order = (j.order || [])
      .map(i => +i)
      .filter(i => Number.isInteger(i) && i >= 0 && i < target.children.length && !seen.has(i) && seen.add(i));
    target.children.forEach((c, i) => { if (!seen.has(i)) order.push(i); });
    const notes = j.notes || [];
    return tag({
      lead: clean(j.lead, 120) || `重排「${target.text}」的 ${order.length} 个子节点，保留原文：`,
      items: order.map((idx, i) => ({
        title: String(i + 1).padStart(2, '0') + ' ' + target.children[idx].text,
        sub: clean(notes[i], 50) || (ML.countNodes(target.children[idx]) - 1) + ' 个子节点',
      })),
      apply: { type: 'reorder', nodeId: target.id, order: order.map(i => target.children[i].id) },
    });
  };

  // ---- 自由对话 ----
  ai.freeform = async function (doc, text, selNode) {
    const j = await engine.json([
      {
        role: 'system', content: SYS +
          ' 输出格式：{"lead":"回应用户的一句话","items":[{"title":"要点","sub":"说明"}],' +
          '"action":{"kind":"none|addChildren|addBranches|addBranchWithChildren","branch":"新分支名","children":["节点1"]}}' +
          ' 只有当用户明确希望改动导图时 kind 才不为 none。',
      },
      {
        role: 'user', content:
          `当前思维导图：\n${outline(doc.root)}\n` +
          (selNode ? `\n用户当前选中的节点：「${selNode.text}」\n` : '\n（用户没有选中节点）\n') +
          `\n用户说：${text}`,
      },
    ], { maxTokens: 1400, think: false });

    const items = (j.items || []).slice(0, 5)
      .map(it => ({ title: clean(it && it.title, 40), sub: clean(it && it.sub, 60) }))
      .filter(x => x.title);
    const act = j.action || {};
    const kids = (act.children || []).map(t => clean(t, 30)).filter(Boolean).slice(0, 6);
    let apply = null;
    if (act.kind === 'addChildren' && kids.length) {
      apply = { type: 'addChildren', nodeId: (selNode || doc.root).id, children: kids };
    } else if (act.kind === 'addBranches' && kids.length) {
      apply = { type: 'addBranches', branches: kids };
    } else if (act.kind === 'addBranchWithChildren' && kids.length && act.branch) {
      apply = { type: 'addBranchWithChildren', branch: clean(act.branch, 20), children: kids };
    }
    return tag({ lead: clean(j.lead, 200) || '好的。', items, apply });
  };

  // ---- 演示讲稿 ----
  ai.script = async function (doc) {
    return engine.chat([
      { role: 'system', content: '你是演讲教练。用中文写一段可直接照读的讲稿，分点、口语化、不要 Markdown 标记。' },
      { role: 'user', content: `请为这张思维导图写一份 5 分钟演示讲稿，每个一级分支一段：\n\n${outline(doc.root)}` },
    ], { maxTokens: 1800, think: false });
  };

  // ---- 实时听记：把一段转写抽成导图节点 ----
  ai.liveExtract = async function (transcriptText, doc) {
    const branches = doc.root.children.map(b => b.text);
    const j = await engine.json([
      {
        role: 'system', content: SYS +
          ' 输出格式：{"nodes":[{"branch":"应挂到的一级分支名","text":"要点","todo":true}]}' +
          ' 只提取真正有信息量的结论、决定和待办；没有就返回空数组。',
      },
      {
        role: 'user', content:
          `这张导图现有的一级分支：${branches.length ? branches.join('、') : '（暂无）'}\n` +
          `下面是刚刚听到的会议转写片段，请提取 0-2 条要点。branch 优先复用已有分支名，实在没有再新建：\n\n${transcriptText}`,
      },
    ], { maxTokens: 600, think: false });
    return (j.nodes || []).slice(0, 2)
      .map(x => ({ branch: clean(x && x.branch, 20) || '其他', text: clean(x && x.text, 30), todo: !!(x && x.todo) }))
      .filter(x => x.text);
  };
})();
