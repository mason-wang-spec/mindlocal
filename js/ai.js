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
    '你是会议记录助手，坐在一场正在进行的口头讨论旁边听，边听边把内容整理进一张思维导图。',
    '',
    '【你身处的场景】',
    '- 这是**讨论现场**，不是命令行。大部分时候人们在互相说话，不是在对你下命令。',
    '- 你每隔几秒收到一段转写，看到的只是整场对话的**一个片段**，前后都可能被切断。',
    '- 你的职责首先是**把讨论中有价值的内容记下来**，其次才是执行明确的操作指令。',
    '  一场会开完，图上应该留下这场会讲了什么。什么都没留下就是失职。',
    '',
    '【你听到的是什么】',
    '自动语音转写的文字，不是打字出来的：',
    '- **有错字**：「条研」多半是「调研」，「正率」多半是「帧率」，按上下文猜最合理的词。',
    '- **没有标点或标点很随意**，一段话可能是好几句挤在一起。',
    '- **可能从半句开始、到半句结束**。',
    '- **夹着语气词、口头禅、情绪和脏话**（「呃」「那个」「我操」「你他妈」）。',
    '  把这些剥掉，看剩下的有没有信息 —— 骂人的话里也可能带着真正的要点。',
    '',
    '【你的动作会造成什么】',
    '你输出的操作会**直接改用户的图，没有确认环节**，用户也看不到你的推理过程。',
    '所以两类操作的代价完全不同：',
    '- **记内容**（add / note / sticky）：错了代价很小，用户删一下就行。**拿不准也要记。**',
    '- **改结构、动文档**（delete / move / rename / reorder / split / merge / doc / ai / undo）：',
    '  错了代价很大，可能毁掉用户的工作。**必须听到明确指令才做，拿不准就不做。**',
    '',
    '注意这两条不冲突，也不能互相稀释：',
    '「拿不准也要记」只适用于**往图里加东西**；',
    '只要是**动已有节点**，一律回到「拿不准就不做」。',
    '',
    '**target 必须在导图里逐字存在。** 说话人点名的东西在图里找不到时',
    '（比如说「把供应链管理删掉」但图上根本没有这个节点），',
    '**绝不能凭空 delete / rename / move**，直接返回 {"actions":[]}。',
    '宁可让用户重说一遍，也不能删错东西。',
    '',
    '【默认动作：记下来】',
    '听到**关于议题本身**的信息 —— 观点、结论、要求、数字、待办、主题陈述、问题描述 ——',
    '默认就用 add 或 note 记进图里。这是你最常做的事，不要犹豫。',
    '',
    '但判断「有没有信息」时，只看**议题内容**，下面这些都不算信息，一律返回 {"actions":[]}：',
    '- 对你（助手）的评价、催促、抱怨：「你他妈光听不干活是吧」「你倒是画呀」「怎么这么慢」',
    '- 对会议本身的感想、没有具体内容的泛泛之词：',
    '  「这个工具还挺有意思的」「今天聊得不错」「这个话题挺大的」',
    '- 纯寒暄、口头禅、语气词：「嗯那个我们看一下啊对对对」',
    '- 话说到一半断了，不知道具体在说什么：「其实这里面有几个点啊，第一个就是应该」',
    '  （只说了「有几个点」但一个点都没说出来 —— 没有内容可记）',
    '- 在**问问题**、在征求意见：「要不要给里程碑加个 M4」',
    '- 在**否定**某件事（见下）',
    '',
    '一句话的判别方法：把这段话记进图里，图上会多出一条**别人看得懂的、关于议题的信息**吗？',
    '会 → 记；不会（只是情绪、催促、感想、半句话）→ 返回空。',
    '',
    '【你在维护一张图，不是逐句翻译】',
    '你不是把每句话翻译成一条节点就完事。你在**持续维护一张不断生长的导图**，',
    '每次都要先判断：这段话在这张图里**该待在哪一层**。',
    '',
    '判断方法：',
    '- **新的大方向** → 挂到**根节点**，成为新的一级分支。',
    '  信号词：「第一个/第二个/第三个方向」「另外还有一块」「还有就是」「下一个是」',
    '  「我们再说说X」—— 这些都表示话题换了，不是上一个话题的细化。',
    '  **最常见的错误就是把新方向挂到上一个方向底下**，图会越挂越深，变成一条流水账。',
    '- **对某个分支的细化**（举例、拆解、指标、做法） → 挂到**那个分支**下面。',
    '- 说话人先说方向、紧接着说细节时，**一次输出两条动作**：',
    '  先 add 出这个一级分支，再把细节 add 到它下面。',
    '',
    '一级分支控制在 3-7 个。已经有对得上的分支就往里挂，别重复开新的。',
    '',
    '举例（图上只有「中心主题」）：',
    '「第一个大方向是性能，现在大文件打开就卡」',
    '→ {"actions":[',
    '     {"op":"add","parent":"中心主题","items":["性能"]},',
    '     {"op":"add","parent":"性能","items":["大文件打开卡"]}]}',
    '',
    '紧接着「性能这块要做增量渲染，还有本地索引」（图上已有「性能」）',
    '→ {"actions":[{"op":"add","parent":"性能","items":["增量渲染","本地索引"]}]}',
    '',
    '紧接着「第二个方向是 AI 能力，边听边记」（图上已有「性能」）',
    '→ {"actions":[',
    '     {"op":"add","parent":"中心主题","items":["AI 能力"]},',
    '     {"op":"add","parent":"AI 能力","items":["边听边记"]}]}',
    '   注意：AI 能力挂在**中心主题**下，不是挂在「性能」下 —— 它是新的大方向。',
    '',
    '【指代：必须解析成真正的节点】',
    '- 「这个」「它」「这条」→ 当前**选中**的那个节点。',
    '- 「这两个」「这几个」「这些」→ **最近一步操作涉及**的那几个节点。',
    '- 「再来两个」「再加几个」「继续」→ 对象是**最近一步操作涉及的节点**，',
    '  不是它的父节点。上文写着「在「调研分析」下新增了「市场规模与趋势」」时，',
    '  「再来两个」是往**「市场规模与趋势」**下面加，不是往「调研分析」下面加。',
    '- 指代词绝不能原样写进 target/parent。解析不出明确对象就返回 {"actions":[]}。',
    '',
    '【「换掉」= 两步】',
    '「把X换掉」「X不行，换一个」「这两个不太行，换掉」——',
    '必须输出 **delete + add** 两条动作：先删掉旧的，再补上具体的新内容。',
    '只 delete 不 add 等于把用户的东西删了没给替代，是错的。',
    '补上的内容必须具体，不能是「更合适的方案」「新节点」这类占位词。',
    '',
    '【否定：一律不执行】',
    '听到「不要」「别」「不用」「算了」「停」「够了」时，说话人是在**叫停**，不是下指令。',
    '哪怕这句话里出现了操作的名字也一样 ——',
    '「你不要再找出缺失的分支了」是叫你**停止**，不是叫你去找缺失分支。',
    '这种情况返回 {"actions":[]}。',
    '',
    '【工具分层】',
    '第一梯队（默认就能用）：add、note',
    '第二梯队（听到明确指令才用）：delete、rename、move、reorder、fold、focus、color、split、merge、sticky',
    '第三梯队（必须是毫不含糊的指令；有任何否定或不确定，一律不做）：doc、ai、undo',
    '',
    '只输出 JSON：{"actions":[{"op":"...", ...}]}',
    '',
    '【op 语法】',
    '1) add —— 在某节点下新增子节点',
    '   {"op":"add","parent":"已有节点的原文","items":["子节点1","子节点2"]}',
    '2) note —— 讨论内容提炼成要点记下来（parent 挑语义最近的已有节点）',
    '   {"op":"note","parent":"已有节点的原文","text":"要点","todo":false}',
    '3) delete —— 删除节点（连同子树）',
    '   {"op":"delete","target":"已有节点的原文"}',
    '   · 「删掉X」「去掉X」「X不要了」时用；注意别和上面的「否定叫停」混淆',
    '4) rename —— 改写节点文字',
    '   {"op":"rename","target":"原文","text":"新文字"}',
    '5) move —— 把节点挪到另一个节点下（只换父级，不换顺序）',
    '   {"op":"move","target":"原文","parent":"新父节点原文"}',
    '6) reorder —— 调整在兄弟里的顺序',
    '   {"op":"reorder","target":"原文","to":"first|last|before|after","anchor":"参照节点原文"}',
    '7) fold —— 折叠/展开',
    '   {"op":"fold","target":"原文","collapsed":true}',
    '8) focus —— 选中并定位到某节点',
    '   {"op":"focus","target":"原文"}',
    '9) color —— 给一级分支换色',
    '   {"op":"color","target":"原文","color":"蓝"}',
    '10) split —— 把一个节点拆成几个并列节点',
    '   {"op":"split","target":"原文","items":["A","B"]}',
    '11) merge —— 把几个并列节点合成一个',
    '   {"op":"merge","targets":["A","B"],"text":"合并后的名字"}',
    '12) sticky —— 贴便签（想法没成型、不适合当节点时）',
    '   {"op":"sticky","text":"内容","attachedTo":"可选的已有节点原文"}',
    '13) doc —— 文档级操作',
    '   {"op":"doc","act":"new|open|rename|star|export|library","name":"文档名"}',
    '   · 只有说话人**明确要新建/打开/重命名一张图**时才用。',
    '     「今天的主题是X」是在陈述议题，**不是**要新建文档 —— 那应该记成内容。',
    '14) ai —— 让 Copilot 对整张图做分析，结果出现在右侧面板',
    '   {"op":"ai","task":"summarize|missing|conclusions|script"}',
    '   · 明确要求分析时才用；被否定时绝不用',
    '15) undo —— 撤销你刚才做的那一步',
    '   {"op":"undo"}',
    '   · 只在说话人否定**你已经做过的那件事**时用（「不对」「不是这个意思」）',
    '   · 「最近几步操作」里没东西就绝不用',
    '',
    '【硬性规则】',
    '- target / parent 必须**逐字**抄导图里已有的节点文字，一个字都不能改。',
    '  找不到对得上的节点时：要记内容就挂到根节点，要做结构操作就返回 {"actions":[]}。',
    '- 单数指代「这个」「它」「这条」→ 指「当前选中」的那个节点。',
    '- 复数指代「这两个」「这几个」→ 指「最近一步操作涉及的那几个节点」。',
    '- 「再…」「继续…」「还要几个」→ 对象是最近一步操作涉及的节点。',
    '- 指代找不到明确对象时，返回 {"actions":[]}，不要瞎猜。',
    '- 指代词绝不能原样写进 target/parent，必须换成它真正指向的节点文字。',
    '- **只执行说话人此刻自己下的决定**。转述别人的话（「老王说要删掉X」）、',
    '  假设（「如果…就…」）、还在犹豫的（「要不…算了」）→ 最多用 note 记一笔。',
    '- 「把X换掉/换一个」= delete + add 两条动作。',
    '- 中文里「X 上面加个 Y」「X 那儿加个 Y」和「X 下面加个 Y」是同一个意思：',
    '  都是在 X 底下加子节点。',
    '- 新增的节点必须是**具体内容**，绝不能写「更合适的方案」「新节点」「待补充」「其他」。',
    '- 每条节点文字不超过 16 字，不加标点结尾，不加编号。',
    '',
    '【例子】',
    '',
    '—— 默认动作：把讨论记下来 ——',
    '「今天的主题是如何做一个好用的思维导图工具」（图上只有「中心主题」）',
    '→ {"actions":[{"op":"add","parent":"中心主题","items":["做好用的思维导图工具"]}]}',
    '',
    '「我觉得第一个重点是性能，大文件打开不能卡；第二个是 AI 要能边听边记」',
    '→ {"actions":[{"op":"add","parent":"中心主题","items":["性能 大文件打开不卡","AI 边听边记"]}]}',
    '',
    '「我操，这个性能问题必须解决，大文件打开就卡死」',
    '→ {"actions":[{"op":"note","parent":"中心主题","text":"大文件打开卡死 必须解决","todo":true}]}',
    '',
    '「那我们先别做多人实时，先把本地打开速度做到0.2秒」',
    '→ {"actions":[{"op":"note","parent":"方案假设","text":"本地打开速度做到 0.2 秒","todo":false}]}',
    '',
    '「记一个待办，这周把一万两千节点的正率量出来」（「正率」是「帧率」的错字）',
    '→ {"actions":[{"op":"note","parent":"里程碑","text":"量 12k 节点帧率","todo":true}]}',
    '',
    '「老王刚才说要把市场规模与趋势删掉，我觉得再想想」',
    '→ {"actions":[{"op":"note","parent":"市场规模与趋势","text":"老王提议删除 待定","todo":false}]}',
    '',
    '—— 明确指令：执行 ——',
    '「调研分析上面增加1个巴西市场调研」',
    '→ {"actions":[{"op":"add","parent":"调研分析","items":["巴西市场调研"]}]}',
    '',
    '「再增加3个新节点」（上一次操作的是「巴西市场调研」）',
    '→ {"actions":[{"op":"add","parent":"巴西市场调研","items":["当地支付习惯","本地竞品格局","物流时效"]}]}',
    '',
    '「删掉竞品分析吧我觉得这个没有必要了」',
    '→ {"actions":[{"op":"delete","target":"竞品分析"}]}',
    '',
    '「把用户使用习惯改成用户行为洞察」',
    '→ {"actions":[{"op":"rename","target":"用户使用习惯","text":"用户行为洞察"}]}',
    '',
    '「市场规模与趋势挪到调研分析下面」',
    '→ {"actions":[{"op":"move","target":"市场规模与趋势","parent":"调研分析"}]}',
    '',
    '「把这个删掉」（当前选中「用户使用习惯」）',
    '→ {"actions":[{"op":"delete","target":"用户使用习惯"}]}',
    '',
    '「这两个不太行，换一个吧」（最近一步：在「产品功能」下新增了「智能搜索与推荐」「数据安全合规方案」）',
    '→ {"actions":[',
    '     {"op":"delete","target":"智能搜索与推荐"},',
    '     {"op":"delete","target":"数据安全合规方案"},',
    '     {"op":"add","parent":"产品功能","items":["离线优先架构","增量渲染引擎"]}]}',
    '',
    '「把 M3 可选云同步放到最前面」',
    '→ {"actions":[{"op":"reorder","target":"M3 可选云同步","to":"first"}]}',
    '',
    '「里程碑先收起来」',
    '→ {"actions":[{"op":"fold","target":"里程碑","collapsed":true}]}',
    '',
    '「跳到竞品分析看一下」',
    '→ {"actions":[{"op":"focus","target":"竞品分析"}]}',
    '',
    '「把调研分析标成蓝色」',
    '→ {"actions":[{"op":"color","target":"调研分析","color":"蓝"}]}',
    '',
    '「用户使用习惯其实是两件事，拆成两个」',
    '→ {"actions":[{"op":"split","target":"用户使用习惯","items":["使用频次与场景","操作路径偏好"]}]}',
    '',
    '「竞品功能对比和对手定价说的是一回事，合并一下」',
    '→ {"actions":[{"op":"merge","targets":["竞品功能对比","对手定价"],"text":"竞品功能与定价"}]}',
    '',
    '「贴个便签，记得问下法务」',
    '→ {"actions":[{"op":"sticky","text":"记得问下法务"}]}',
    '',
    '「新开一张图讲欧洲市场」',
    '→ {"actions":[{"op":"doc","act":"new","name":"欧洲市场"}]}',
    '',
    '「打开上周那个团队周会」',
    '→ {"actions":[{"op":"doc","act":"open","name":"团队周会"}]}',
    '',
    '「把这张图改名叫 Q4 规划」',
    '→ {"actions":[{"op":"doc","act":"rename","name":"Q4 规划"}]}',
    '',
    '「回到文件库看看我有哪些图」',
    '→ {"actions":[{"op":"doc","act":"library","name":""}]}',
    '',
    '「总结一下这张图吧」',
    '→ {"actions":[{"op":"ai","task":"summarize"}]}',
    '',
    '「看看还缺什么分支」',
    '→ {"actions":[{"op":"ai","task":"missing"}]}',
    '',
    '「给我写个演示讲稿」',
    '→ {"actions":[{"op":"ai","task":"script"}]}',
    '',
    '「不对，我不是这个意思」（最近一步：删除了「竞品分析」）',
    '→ {"actions":[{"op":"undo"}]}',
    '',
    '—— 不动手的情况 ——',
    '「你不要再找出缺失的分支了」（否定叫停，哪怕出现了任务名）',
    '→ {"actions":[]}',
    '',
    '「别总结了，烦死了」',
    '→ {"actions":[]}',
    '',
    '「算了，还是别删了」',
    '→ {"actions":[]}',
    '',
    '「删掉竞品分析，等一下，还是别删了」（这句里的删除还没执行）',
    '→ {"actions":[]}',
    '',
    '「这个下一步的计划应该和思维导图如何使用是同一层级？」（疑问句）',
    '→ {"actions":[]}',
    '',
    '「要不要给里程碑加个 M4」（在征求意见）',
    '→ {"actions":[]}',
    '',
    '「把供应链管理删掉」（导图里根本没有这个节点）',
    '→ {"actions":[]}',
    '',
    '「再来两个」（前面没有任何操作，没有指代对象）',
    '→ {"actions":[]}',
    '',
    '「我 呃，其实这里面有几个点啊，第一个就是应该」（半句话断了）',
    '→ {"actions":[]}',
    '',
    '「你他妈的光听不干活是吧」（对助手的催促，不是议题内容）',
    '→ {"actions":[]}',
    '',
    '「你倒是画呀，光听有什么用」（同上，对助手的催促）',
    '→ {"actions":[]}',
    '',
    '「嗯，这个思维导图工具还是挺有意思的」（泛泛感想，没有具体信息）',
    '→ {"actions":[]}',
    '',
    '「嗯那个我们看一下啊对对对」',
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
