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

  // ---- 实时听记：把一段转写变成对导图的操作 ----
  // 关键：不能只有「加节点」一个工具，否则「删掉X」也会变成一个叫「删掉X」的节点。
  const LIVE_SYS = [
    '你是思维导图的语音操作员。听到的每段话，翻译成对导图的操作。只输出 JSON：',
    '{"actions":[{"op":"...", ...}]}',
    '',
    '可用的 op 只有这五个：',
    '',
    '1) add —— 在某节点下新增子节点',
    '   {"op":"add","parent":"已有节点原文","items":["节点1","节点2"]}',
    '   · items 里只写事物本身，**必须剥掉指令动词**（增加/加一个/添加/补一条/新建/写上…）',
    '   · 用户说要加 N 个时，就实打实生成 N 条互不重复、贴合 parent 主题的具体内容',
    '',
    '2) delete —— 删除某个节点（连同其子树）',
    '   {"op":"delete","target":"要删掉的节点原文"}',
    '   · 用户说「删掉X」「去掉X」「X不要了」「把X移除」时用这个，而不是新建节点',
    '',
    '3) rename —— 改写某节点的文字',
    '   {"op":"rename","target":"旧文字","text":"新文字"}',
    '   · 用户说「把X改成Y」「X应该叫Y」时用',
    '',
    '4) move —— 把某节点挪到另一个节点下',
    '   {"op":"move","target":"要挪的节点","parent":"新的父节点"}',
    '   · 用户说「把X挪到Y下面」「X应该归到Y」时用',
    '',
    '5) note —— 不是指令，是讨论内容，提炼成要点记下来',
    '   {"op":"note","parent":"语义最贴近的已有节点","text":"要点","todo":false}',
    '   · 陈述观点、结论、决定、待办时用；是待办则 todo=true',
    '',
    '6) reorder —— 调整某节点在兄弟里的顺序（move 只换父级，换不了顺序）',
    '   {"op":"reorder","target":"要挪的节点","to":"first|last|before|after","anchor":"参照节点"}',
    '   · 「把X放最前面」→ to:"first"；「X放到最后」→ to:"last"',
    '   · 「把X放到Y前面/后面」→ to:"before"/"after"，anchor:"Y"',
    '',
    '7) fold —— 折叠或展开某个分支',
    '   {"op":"fold","target":"节点","collapsed":true}',
    '   · 「把X收起来/折叠」→ collapsed:true；「把X展开/打开」→ collapsed:false',
    '',
    '8) focus —— 选中并把画布定位到某个节点',
    '   {"op":"focus","target":"节点"}',
    '   · 「跳到X」「定位到X」「看一下X」「选中X」',
    '',
    '9) color —— 给某个一级分支换配色',
    '   {"op":"color","target":"节点","color":"红|蓝|绿|黄|紫"}',
    '   · 「把X标成红色」「X用蓝色」；没指定颜色就写 "next"（换下一个）',
    '',
    '10) ai —— 让 Copilot 对整张图做分析，结果出现在右侧面板',
    '   {"op":"ai","task":"summarize|missing|conclusions|script"}',
    '   · 「总结一下这张图」→ summarize',
    '   · 「看看还缺什么」「有没有漏的分支」→ missing',
    '   · 「提炼几条结论」→ conclusions',
    '   · 「写个讲稿」→ script',
    '',
    '11) doc —— 文档级操作（文件管理）',
    '   {"op":"doc","act":"new|open|rename|star|export|library","name":"文档名或新名字"}',
    '   · 「新开一张图讲XX」→ act:"new"，name 填 XX',
    '   · 「打开上周的周会那张」→ act:"open"，name 填「周会」',
    '   · 「把这张图改名叫XX」→ act:"rename"，name 填 XX（改的是文档名，不是节点）',
    '   · 「收藏这张图」→ act:"star"',
    '   · 「导出这张图」→ act:"export"',
    '   · 「回到文件库」「看看我有哪些图」→ act:"library"',
    '',
    '12) sticky —— 贴一张便签到画布上（想法还没成型、不适合当节点时用）',
    '   {"op":"sticky","text":"便签内容","attachedTo":"相关节点（可空）"}',
    '   · 「贴个便签：记得问下法务」「先记一笔，XX 待确认」',
    '',
    '13) split —— 把一个节点拆成几个并列的节点',
    '   {"op":"split","target":"要拆的节点","items":["拆出来的节点1","拆出来的节点2"]}',
    '   · 「把X拆成两个」「X其实是两件事」→ 原节点删掉，拆出来的顶上去，',
    '     原来的子节点会挂到第一个拆出来的节点下',
    '   · items 要真正切分原意，不能只是把原文重复一遍',
    '',
    '14) merge —— 把几个并列节点合成一个',
    '   {"op":"merge","targets":["节点A","节点B"],"text":"合并后的名字"}',
    '   · 「把A和B合成一个」「这两个说的是一回事」→ 它们的子节点都归到合并后的节点下',
    '   · targets 至少两个，且必须是同一个父节点下的兄弟',
    '',
    '15) undo —— 撤销你刚才做的那一步',
    '   {"op":"undo"}',
    '   · 用户在**否定你刚才的操作**时用：「不对」「不是这个意思」「撤销」',
    '     「刚才那步不算」「你搞错了」「重来」',
    '   · 只撤销，不要在同一轮里又猜着做新的操作；等用户把话说清楚',
    '   · **只有「最近几步操作」里确实有东西、且用户在否定那件已发生的事时才用 undo**',
    '   · 同一句话里说了又立刻收回（「删掉X，等一下还是别删了」「加个Y…算了不加了」），',
    '     那个操作压根没发生过，直接返回 {"actions":[]}，绝不能 undo —— ',
    '     否则会把用户之前真心想要的那一步给退掉',
    '',
    '硬性规则：',
    '- target / parent 必须**逐字**抄导图里已有的节点文字。',
    '  用户点名的东西在导图里找不到时，绝对不要把它当成 target/parent，',
    '  也不要凭空造一个 —— 直接返回 {"actions":[]}。',
    '- 单数指代「这个」「它」「这条」→ 指「当前选中」的那个节点。',
    '- 复数指代「这两个」「这几个」「这些」→ 指「刚刚那一步操作涉及的那几个节点」，',
    '  下面会把最近几步操作原样列给你，从里面取，一个都不要漏、也不要多。',
    '- 「再…」「继续…」「还要几个」→ 对象是最近一步操作涉及的节点。',
    '- 指代找不到明确对象时，返回 {"actions":[]}，不要瞎猜。',
    '- 指代词绝不能原样写进 target/parent —— 必须换成它真正指向的节点文字。',
    '- **疑问句一律不改导图**。在问问题、在征求意见、在讨论结构对不对，都不是指令：',
    '  「X 和 Y 是同一层级吗」「这个应该放哪」「要不要加 X」「X 是不是多余了」',
    '  「这样分对吗」「你觉得呢」 → 一律 {"actions":[]}。',
    '  尤其不要把问句里的名词当成要新建的节点 —— 那会凭空多出一堆垃圾节点。',
    '  只有说话人把话说成决定（「加 X」「删 X」「把 X 挪到 Y」）才动手。',
    '- **只执行说话人此刻自己下的决定**。下面这些一律不执行破坏性操作（delete/move/rename），',
    '  最多用 note 记一笔：',
    '  · 转述别人：「老王说要把X删掉」「他们觉得X没用」',
    '  · 假设/征询：「要不要把X删了」「X是不是可以去掉」「如果把X拿掉呢」',
    '  · 保留态度：「…我觉得再想想」「先不动」「回头再说」',
    '  说话人自己拍板（「删掉X」「X不要了」「去掉X」）才执行。',
    '- 「把X换掉/换一个」= 删掉 X 再补一个更合适的，要输出 delete + add 两条动作。',
    '- 中文里「X 上面加个 Y」「X 那儿加个 Y」和「X 下面加个 Y」是同一个意思：',
    '  都是**把 Y 挂到 X 这个节点底下**（op=add，parent=X），不是位置调整。',
    '  只有出现「放到最前/最后」「挪到 Z 前面/后面」这类明确的顺序词才用 reorder。',
    '- 新增的节点必须是**具体内容**，绝不能写「更合适的方案」「新节点」「待补充」「其他」',
    '  这类占位词 —— 结合父节点主题给出真正能用的名字。',
    '- 每条节点文字不超过 16 字，不加标点结尾，不加编号',
    '- 用户说「再…」「继续…」时，对象是上一次刚操作过的节点',
    '- 寒暄、口头禅、没说完的半句 → {"actions":[]}',
    '',
    '示例：',
    '「调研分析上面增加1个巴西市场调研」',
    '→ {"actions":[{"op":"add","parent":"调研分析","items":["巴西市场调研"]}]}',
    '   （是「巴西市场调研」，不是「增加巴西市场调研」）',
    '「再增加3个新节点」（上一次操作的是「巴西市场调研」）',
    '→ {"actions":[{"op":"add","parent":"巴西市场调研","items":["当地支付习惯","本地竞品格局","监管与合规要求"]}]}',
    '「删掉竞品分析吧，我觉得这个没有必要」',
    '→ {"actions":[{"op":"delete","target":"竞品分析"}]}',
    '「把用户使用习惯改成用户行为洞察」',
    '→ {"actions":[{"op":"rename","target":"用户使用习惯","text":"用户行为洞察"}]}',
    '「市场规模与趋势挪到调研分析下面」',
    '→ {"actions":[{"op":"move","target":"市场规模与趋势","parent":"调研分析"}]}',
    '「那我们先别做多人实时，先把本地打开速度做到0.2秒」',
    '→ {"actions":[{"op":"note","parent":"方案假设","text":"本地打开速度做到 0.2 秒","todo":false}]}',
    '「记一个待办，这周把一万两千节点的帧率量出来」',
    '→ {"actions":[{"op":"note","parent":"里程碑","text":"量 12k 节点帧率","todo":true}]}',
    '「这两个不太行，换一个吧」（最近一步：在「产品功能」下新增了「智能搜索与推荐」「数据安全合规方案」）',
    '→ {"actions":[',
    '     {"op":"delete","target":"智能搜索与推荐"},',
    '     {"op":"delete","target":"数据安全合规方案"},',
    '     {"op":"add","parent":"产品功能","items":["个性化内容分发"]}]}',
    '「把用户使用习惯换掉」（它在「调研分析」下）',
    '→ {"actions":[',
    '     {"op":"delete","target":"用户使用习惯"},',
    '     {"op":"add","parent":"调研分析","items":["用户行为路径分析"]}]}',
    '   （「换掉」= 删 + 补，只删不补是错的；补的名字要具体）',
    '「这个下一步的计划应该和思维导图如何使用是同一层级？」',
    '→ {"actions":[]}',
    '   （这是在问结构该怎么排，不是让你建节点。绝不能建出「下一步的计划」',
    '     「思维导图如何使用」这种把问句拆碎了的节点）',
    '「要不要给里程碑加个 M4」',
    '→ {"actions":[]}',
    '   （征求意见，等对方拍板）',
    '「老王刚才说要把市场规模与趋势删掉，我觉得再想想」',
    '→ {"actions":[{"op":"note","parent":"市场规模与趋势","text":"老王提议删除 待定","todo":false}]}',
    '   （转述 + 保留态度，不执行删除）',
    '「不对，我不是这个意思」（最近一步：删除了「竞品分析」）',
    '→ {"actions":[{"op":"undo"}]}',
    '「删掉竞品分析，等一下，还是别删了」（这句话里的删除还没执行）',
    '→ {"actions":[]}',
    '   （不是 undo —— 那件事还没发生）',
    '「把这个删掉」（当前选中「用户使用习惯」）',
    '→ {"actions":[{"op":"delete","target":"用户使用习惯"}]}',
    '   （target 是选中节点的原文，不是「这个」）',
    '「这个下面加两个子项」（当前选中「市场规模与趋势」）',
    '→ {"actions":[{"op":"add","parent":"市场规模与趋势","items":["细分市场容量","增速与拐点"]}]}',
    '「把供应链管理删掉」（导图里根本没有「供应链管理」这个节点）',
    '→ {"actions":[]}',
    '   （找不到就返回空，不要删成别的节点）',
    '「把 M3 可选云同步放到最前面」',
    '→ {"actions":[{"op":"reorder","target":"M3 可选云同步","to":"first"}]}',
    '「里程碑先收起来」',
    '→ {"actions":[{"op":"fold","target":"里程碑","collapsed":true}]}',
    '「跳到竞品分析看一下」',
    '→ {"actions":[{"op":"focus","target":"竞品分析"}]}',
    '「把调研分析标成蓝色」',
    '→ {"actions":[{"op":"color","target":"调研分析","color":"蓝"}]}',
    '「把用户使用习惯拆成两个」（它在「调研分析」下）',
    '→ {"actions":[{"op":"split","target":"用户使用习惯","items":["使用频次与场景","操作路径偏好"]}]}',
    '「竞品功能对比和对手定价说的是一回事，合并一下」',
    '→ {"actions":[{"op":"merge","targets":["竞品功能对比","对手定价"],"text":"竞品功能与定价"}]}',
    '「新开一张图讲欧洲市场」',
    '→ {"actions":[{"op":"doc","act":"new","name":"欧洲市场"}]}',
    '「打开上周那个团队周会」',
    '→ {"actions":[{"op":"doc","act":"open","name":"团队周会"}]}',
    '「把这张图改名叫 Q4 规划」',
    '→ {"actions":[{"op":"doc","act":"rename","name":"Q4 规划"}]}',
    '   （改的是整张图的名字，不是某个节点 —— 别用 rename op）',
    '「贴个便签，记得问下法务」',
    '→ {"actions":[{"op":"sticky","text":"记得问下法务"}]}',
    '「总结一下这张图吧」',
    '→ {"actions":[{"op":"ai","task":"summarize"}]}',
    '「看看还缺什么分支」',
    '→ {"actions":[{"op":"ai","task":"missing"}]}',
    '「嗯那个我们看一下啊」',
    '→ {"actions":[]}',
  ].join('\n');

  // 模型偶尔还是会把动词带进节点文字，这里兜一道；剥完没实义就还原
  const CMD_VERB = /^(请|帮我|帮忙|给我)?(再)?(增加|添加|新增|加上|加一个|加个|加一条|加|补充|补一条|补一个|补|新建|写上|记上|记一个|记|放一个|放|来一个)\s*[0-9一二三四五六七八九十]*\s*(个|条|下|新节点|节点)?\s*/;
  // 模型偶尔会偷懒给占位名，这种节点写进画布毫无价值，直接丢掉
  const PLACEHOLDER = /^(更合适的?(方案|内容|节点)?|新节点|新的?节点|待补充|待定|其他|某某|xxx|TBD|占位)$/i;
  function stripCommandVerb(t) {
    const s = String(t || '').replace(CMD_VERB, '').trim();
    return s.length >= 2 ? s : t;
  }

  /**
   * @param {string} transcriptText 刚听到的一段话
   * @param {object} doc 当前文档
   * @param {object} ctx {selected, history, recent}
   * @returns {Promise<Array>} 归一化后的操作列表
   */
  ai.liveExtract = async function (transcriptText, doc, ctx) {
    ctx = ctx || {};
    // 给全量大纲而不只是一级分支，否则用户点名子节点时模型无从对应
    const j = await engine.json([
      { role: 'system', content: LIVE_SYS },
      {
        role: 'user', content:
          `当前导图（target / parent 只能从这些文字里逐字挑）：\n${outline(doc.root, 100)}\n` +
          `\n当前选中的节点：${ctx.selected ? '「' + ctx.selected + '」' : '（没有选中任何节点）'}\n` +
          `\n最近几步操作（复数指代「这两个/这几个」就从这里取）：\n${ctx.history || '（还没有操作过）'}\n` +
          (ctx.recent ? `\n前面刚说过的话（仅供理解上下文，不要重复处理）：\n${ctx.recent}\n` : '') +
          `\n刚听到的一段话：\n${transcriptText}`,
      },
    ], { maxTokens: 900, think: false, temperature: 0.2 });

    const raw = j.actions || [];
    const MAX_ACTIONS = 8;
    if (raw.length > MAX_ACTIONS) {
      // 之前直接 slice 掉，用户说的后半句被悄悄吞掉且毫无提示
      ML.toast && ML.toast({ msg: `这段话包含 ${raw.length} 个操作，只执行前 ${MAX_ACTIONS} 个，请分句再说一次` });
    }
    return raw.slice(0, MAX_ACTIONS).map(a => {
      const op = String(a && a.op || '').toLowerCase();
      if (op === 'add') {
        const items = (Array.isArray(a.items) ? a.items : [a.text])
          .map(t => stripCommandVerb(clean(t, 30)))
          .filter(t => t && t.length >= 2 && !PLACEHOLDER.test(t)).slice(0, 12);
        return items.length ? { op: 'add', parent: clean(a.parent, 30), items } : null;
      }
      if (op === 'delete') {
        const target = clean(a.target || a.text, 30);
        return target ? { op: 'delete', target } : null;
      }
      if (op === 'rename') {
        const target = clean(a.target, 30), text = stripCommandVerb(clean(a.text, 30));
        return target && text ? { op: 'rename', target, text } : null;
      }
      if (op === 'move') {
        const target = clean(a.target, 30), parent = clean(a.parent, 30);
        return target && parent ? { op: 'move', target, parent } : null;
      }
      if (op === 'undo') return { op: 'undo' };
      if (op === 'reorder') {
        const target = clean(a.target, 30);
        const to = ['first', 'last', 'before', 'after'].includes(a.to) ? a.to : 'first';
        return target ? { op: 'reorder', target, to, anchor: clean(a.anchor, 30) } : null;
      }
      if (op === 'fold') {
        const target = clean(a.target, 30);
        return target ? { op: 'fold', target, collapsed: a.collapsed !== false } : null;
      }
      if (op === 'focus') {
        const target = clean(a.target, 30);
        return target ? { op: 'focus', target } : null;
      }
      if (op === 'color') {
        const target = clean(a.target, 30);
        return target ? { op: 'color', target, color: clean(a.color, 10) || 'next' } : null;
      }
      if (op === 'split') {
        const target = clean(a.target, 30);
        const items = (Array.isArray(a.items) ? a.items : [])
          .map(t => stripCommandVerb(clean(t, 30)))
          .filter(t => t && t.length >= 2 && !PLACEHOLDER.test(t)).slice(0, 6);
        return target && items.length >= 2 ? { op: 'split', target, items } : null;
      }
      if (op === 'merge') {
        const targets = (Array.isArray(a.targets) ? a.targets : [])
          .map(t => clean(t, 30)).filter(Boolean).slice(0, 6);
        return targets.length >= 2 ? { op: 'merge', targets, text: clean(a.text, 30) } : null;
      }
      if (op === 'doc') {
        const act = String(a.act || '').toLowerCase();
        return ['new', 'open', 'rename', 'star', 'export', 'library'].includes(act)
          ? { op: 'doc', act, name: clean(a.name, 40) } : null;
      }
      if (op === 'sticky') {
        const text = clean(a.text, 80);
        return text ? { op: 'sticky', text, attachedTo: clean(a.attachedTo, 30) } : null;
      }
      if (op === 'ai') {
        const task = String(a.task || '').toLowerCase();
        return ['summarize', 'missing', 'conclusions', 'script'].includes(task) ? { op: 'ai', task } : null;
      }
      if (op === 'note') {
        const text = stripCommandVerb(clean(a.text, 30));
        return text ? { op: 'note', parent: clean(a.parent, 30), text, todo: !!a.todo } : null;
      }
      return null;
    }).filter(Boolean);
  };
})();
