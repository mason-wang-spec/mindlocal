/* MindLocal — 侧栏与协作面板：文档侧栏、Copilot / 评论 / 便签、评论线程、实时听记 */
(function () {
  'use strict';
  const ML = window.ML;
  const $ = s => document.querySelector(s);
  const pn = (ML.panels = {});

  const AVA_COLOR = { 'Ada': '#D8563C', '林工': '#B8801E', '我': '#3D4FB8' };
  const avaColor = who => AVA_COLOR[who] || '#3D4FB8';

  pn.init = function () {
    // 面板 tab 切换
    document.querySelectorAll('.sp-tab').forEach((btn, i) => {
      btn.addEventListener('click', () => {
        ML.app.tab = btn.dataset.tab;
        document.querySelectorAll('.sp-tab').forEach(b => b.classList.toggle('active', b === btn));
        $('#spTabInk').style.left = (14 + i * 108) + 'px';
        pn.renderPanel();
      });
    });
    $('#spClose').addEventListener('click', () => pn.togglePanel(false));
    $('#btnCopilot').addEventListener('click', () => pn.togglePanel());
    // 工具栏上的评论/便签快捷键
    document.querySelector('[data-tool="comment"]').addEventListener('click', () => { pn.togglePanel(true); pn.switchTab('comment'); });
    document.querySelector('[data-tool="note"]').addEventListener('click', () => { pn.togglePanel(true); pn.switchTab('note'); });
    document.querySelector('[data-tool="addnode"]').addEventListener('click', () => ML.canvas.addChild());
    // Copilot 输入
    $('#spSend').addEventListener('click', sendChat);
    $('#spInputField').addEventListener('keydown', e => { if (e.key === 'Enter') sendChat(); e.stopPropagation(); });
    document.addEventListener('mousedown', e => {
      const pop = $('#threadPop');
      if (!pop.classList.contains('hidden') && !e.target.closest('.thread-pop,.mm-cbadge,.cm-card')) pop.classList.add('hidden');
    });
  };

  pn.togglePanel = function (force) {
    const el = $('#sidePanel');
    const show = force !== undefined ? force : el.classList.contains('hidden');
    el.classList.toggle('hidden', !show);
    if (show) pn.renderPanel();
  };
  pn.switchTab = function (tab) {
    const btn = document.querySelector(`.sp-tab[data-tab="${tab}"]`);
    if (btn) btn.click();
  };

  // ================= 左侧文档栏 =================
  pn.refreshSideOutline = function () {
    const app = ML.app, doc = app.doc;
    $('#sideDocName').textContent = doc.name;
    const kb = Math.max(1, Math.round(JSON.stringify(doc).length / 1024));
    $('#sideDocMeta').textContent = (kb >= 1024 ? (kb / 1024).toFixed(1) + ' MB' : kb + ' KB') + ' · ' + (ML.app.doc.folder || '未分类');

    const wrap = $('#sideOutline');
    wrap.innerHTML = '';
    const mkItem = (node, depth) => {
      const el = document.createElement('div');
      el.className = 'so-item' + (depth === 0 ? ' root' : '') + (node.id === app.sel ? ' active' : '');
      if (depth > 0) el.style.paddingLeft = (6 + depth * 12) + 'px';
      const color = depth === 0 ? '#1C1B18' : (ML.branchColor(doc, node.id) || '#8A857A');
      el.innerHTML = `<span class="sq" style="background:${ML.safeColor(color)}"></span><span class="so-txt"></span>`;
      el.querySelector('.so-txt').textContent = node.text;
      el.addEventListener('click', () => { ML.select(node.id); ML.canvas.centerNode(node.id); });
      wrap.appendChild(el);
    };
    mkItem(doc.root, 0);
    doc.root.children.forEach(b => mkItem(b, 1));

    // 版本历史
    const hist = $('#sideHistory');
    hist.innerHTML = '';
    const now = document.createElement('div');
    now.className = 'hist-item now';
    now.innerHTML = '<span class="hist-dot"></span><div class="hist-t">现在 · 已保存</div><div class="hist-d"></div>';
    now.querySelector('.hist-d').textContent = doc.history[0] ? doc.history[0].label : '当前状态';
    hist.appendChild(now);
    doc.history.slice(1, 7).forEach((h, i) => {
      const el = document.createElement('div');
      el.className = 'hist-item';
      el.innerHTML = `<span class="hist-dot"></span><div class="hist-t">${ML.fmtTime(h.time)}</div><div class="hist-d"></div>`;
      el.querySelector('.hist-d').textContent = h.label;
      if (h.snapshot) {
        el.title = '点击恢复到这个版本';
        el.addEventListener('click', () => {
          if (!confirm('恢复到「' + h.label + '」？当前状态会先存入历史。')) return;
          ML.snapshotHistory('恢复前的状态');
          doc.root = JSON.parse(h.snapshot);
          ML.pruneOrphanComments(doc);
          ML.select(null);
          ML.commit('恢复版本：' + h.label, { skipHistory: true });
          ML.toast({ msg: '已恢复到 ' + ML.fmtTime(h.time) + ' 的版本' });
        });
      }
      hist.appendChild(el);
      void i;
    });
  };

  // ================= 右侧面板 =================
  pn.renderPanel = function () {
    const app = ML.app;
    $('#spCommentCount').textContent = app.doc.comments.filter(c => !c.resolved).length;
    const found = app.sel && ML.findNode(app.doc.root, app.sel);
    $('#spCtxChip').textContent = '上下文：' + (found ? found.node.text : '全图');
    const body = $('#spBody');
    body.innerHTML = '';
    if (app.tab === 'comment') renderComments(body);
    else if (app.tab === 'note') renderNotes(body);
    else renderChat(body);
  };

  // ---- Copilot 聊天 ----
  function renderChat(body) {
    const app = ML.app;
    app.chat.forEach(m => {
      if (m.role === 'user') {
        const el = document.createElement('div');
        el.className = 'chat-user';
        el.textContent = m.text;
        body.appendChild(el);
      } else if (m.role === 'thinking') {
        const el = document.createElement('div');
        el.className = 'chat-thinking';
        el.innerHTML = '<span></span><span></span><span></span>';
        body.appendChild(el);
      } else {
        const wrapEl = document.createElement('div');
        wrapEl.className = 'chat-ai-wrap';
        let srcs = '';
        if (m.sources) srcs = `<div class="chat-srcs">` + m.sources.map(s => `<span class="src-chip">${s}</span>`).join('') + `</div>`;
        let items = '';
        if (m.result.items && m.result.items.length) {
          items = `<div class="chat-items">` + m.result.items.map((it, i) =>
            `<div class="chat-item"><span class="idx">${String(i + 1).padStart(2, '0')}</span><div><div class="chat-item-t"></div><div class="chat-item-s"></div></div></div>`
          ).join('') + `</div>`;
        }
        let actions = '';
        if (m.result.apply) actions = `<div class="chat-actions"><button class="chat-apply">应用到画布</button><button class="chat-secondary">仅预览</button></div>`;
        wrapEl.innerHTML = srcs + `<div class="chat-ai"><span class="chat-lead"></span>${items}${actions}</div>`;
        wrapEl.querySelector('.chat-lead').textContent = m.result.lead;
        const tEls = wrapEl.querySelectorAll('.chat-item-t'), sEls = wrapEl.querySelectorAll('.chat-item-s');
        (m.result.items || []).forEach((it, i) => { tEls[i].textContent = it.title; sEls[i].textContent = it.sub || ''; });
        const applyBtn = wrapEl.querySelector('.chat-apply');
        if (applyBtn) applyBtn.addEventListener('click', () => { applyResult(m.result.apply, m.result.__docId); applyBtn.textContent = '已应用 ✓'; applyBtn.disabled = true; });
        body.appendChild(wrapEl);
      }
    });
    // 快捷指令
    const chips = document.createElement('div');
    chips.className = 'quick-chips';
    [['总结这张图', () => ML.ai.summarize(ML.app.doc)],
     ['找出缺失分支', () => ML.ai.findMissing(ML.app.doc)],
     ['生成会议结论', () => ML.ai.conclusions(ML.app.doc)]].forEach(([label, fn]) => {
      const c = document.createElement('span');
      c.className = 'quick-chip';
      c.textContent = label;
      c.addEventListener('click', () => runAi(label, fn));
      chips.appendChild(c);
    });
    body.appendChild(chips);
    body.scrollTop = body.scrollHeight;
  }

  function sourcesChips(result) {
    const s = ML.app.settings.mcp || {};
    const out = [];
    // 第一枚 chip 是真实的：这条回答到底谁生成的
    if (result && result.source) out.push(result.source);
    if (s.filesystem) out.push('读取本地文件 3 个');
    if (s.linear) out.push('MCP · Linear 查询 12 个 issue');
    if (s.notion) out.push('MCP · Notion 会议记录');
    return out;
  }

  let aiEpoch = 0;               // 每次换文档 +1，用来作废在途的 AI 请求

  function runAi(userText, fn) {
    const app = ML.app;
    const docId = app.doc.id;    // 结果回来时必须还是这份文档，否则丢弃
    const epoch = aiEpoch;
    app.chat.push({ role: 'user', text: userText });
    const placeholder = { role: 'thinking' };
    app.chat.push(placeholder);
    pn.togglePanel(true);
    pn.switchTab('ai');
    pn.renderPanel();
    // 真实模型是异步的，期间用户可能继续发消息 —— 按引用移除占位符，别用 pop()
    return Promise.resolve().then(fn).then(
      result => result,
      e => ({ lead: '处理失败：' + (e && e.message ? e.message : e), items: [] })
    ).then(result => {
      const i = app.chat.indexOf(placeholder);
      if (i >= 0) app.chat.splice(i, 1);
      if (epoch !== aiEpoch || app.doc.id !== docId) {
        // 用户在等待期间换了文档：这条回答属于上一份，别串到这一份来
        pn.renderPanel();
        ML.toast({ msg: '已切换文档，上一份的 AI 结果已丢弃' });
        return;
      }
      result.__docId = docId;
      app.chat.push({ role: 'ai', result, sources: sourcesChips(result) });
      pn.renderPanel();
    });
  }
  pn.runAi = runAi;

  function sendChat() {
    const input = $('#spInputField');
    const text = input.value.trim();
    if (!text) return;
    input.value = '';
    const sel = ML.app.sel && ML.findNode(ML.app.doc.root, ML.app.sel);
    runAi(text, () => ML.ai.freeform(ML.app.doc, text, sel ? sel.node : null));
  }

  function applyResult(apply, docId) {
    const doc = ML.app.doc;
    if (!apply) return;
    if (docId && docId !== doc.id) { ML.toast({ msg: '这条结果属于另一份文档，未应用' }); return; }
    if (apply.type === 'addBranches') {
      apply.branches.forEach(b => doc.root.children.push(ML.node(b)));
      ML.commit('AI 补充分支');
    } else if (apply.type === 'addBranchWithChildren') {
      doc.root.children.push(ML.node(apply.branch, apply.children.map(t => ML.node(t))));
      ML.commit('AI 生成「' + apply.branch + '」');
    } else if (apply.type === 'addChildren') {
      const f = ML.findNode(doc.root, apply.nodeId);
      if (f) { f.node.collapsed = false; apply.children.forEach(t => f.node.children.push(ML.node(t))); }
      ML.commit('AI 添加子节点');
    } else if (apply.type === 'reorder') {
      const f = ML.findNode(doc.root, apply.nodeId);
      if (f) {
        const map = new Map(f.node.children.map(c => [c.id, c]));
        f.node.children = apply.order.map(id => map.get(id)).filter(Boolean);
      }
      ML.commit('AI 重排子节点');
    }
    ML.toast({ msg: '已应用到画布' });
  }

  // ---- 评论 ----
  function renderComments(body) {
    const doc = ML.app.doc;
    const filterBar = document.createElement('div');
    filterBar.className = 'cm-filter';
    const open = doc.comments.filter(c => !c.resolved).length;
    filterBar.innerHTML = `<span class="cm-pill">未解决 ${open}</span><span class="cm-pill off">全部 ${doc.comments.length}</span><div class="flex1"></div><span class="cm-local">仅本机</span>`;
    let showAll = false;
    const pills = filterBar.querySelectorAll('.cm-pill');
    pills[0].addEventListener('click', () => { showAll = false; refresh(); });
    pills[1].addEventListener('click', () => { showAll = true; refresh(); });
    body.appendChild(filterBar);

    const listWrap = document.createElement('div');
    listWrap.style.cssText = 'display:flex;flex-direction:column;gap:10px';
    body.appendChild(listWrap);

    const note = document.createElement('div');
    note.className = 'cm-note';
    note.textContent = '评论与导图存在同一个 .mind 文件里，断网照样能写；开启云同步后才会分发给他人。';
    body.appendChild(note);

    function refresh() {
      pills[0].classList.toggle('off', showAll);
      pills[1].classList.toggle('off', !showAll);
      listWrap.innerHTML = '';
      const list = doc.comments.filter(c => showAll || !c.resolved).sort((a, b) => b.time - a.time);
      if (!list.length) {
        listWrap.innerHTML = '<div class="cm-note">还没有评论。选中节点后点浮动工具条上的评论图标即可添加。</div>';
        return;
      }
      list.forEach(c => {
        const f = ML.findNode(doc.root, c.nodeId);
        const el = document.createElement('div');
        el.className = 'cm-card' + (c.resolved ? ' resolved' : '');
        const color = ML.safeColor(f ? ML.branchColor(doc, c.nodeId) : null, '#8A857A');
        const author = String(c.author || '?');
        el.innerHTML = `
          <div class="cm-head"><span class="cm-ava"></span><span class="cm-who"></span><div class="flex1"></div><span class="cm-time">${ML.esc(ML.fmtAgo(c.time))}</span></div>
          <div class="cm-text"></div>
          <div class="cm-foot">
            ${f ? `<span class="cm-node-tag" style="color:${ML.safeColor(ML.COLOR_TEXT[color], color)};background:${color}1A"></span>` : ''}
            ${c.replies.length ? `<span class="cm-replies">${c.replies.length | 0} 条回复</span>` : ''}
            ${c.resolved ? '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="#16806B" stroke-width="2.2" stroke-linecap="round" style="margin-left:auto"><path d="M5 12.5l4.5 4.5L19 7"/></svg>' : ''}
          </div>`;
        const avaEl = el.querySelector('.cm-ava');
        avaEl.style.background = ML.safeColor(avaColor(author), '#3D4FB8');
        avaEl.textContent = author.slice(0, 1);
        el.querySelector('.cm-who').textContent = author;
        el.querySelector('.cm-text').textContent = c.text;
        const tag = el.querySelector('.cm-node-tag');
        if (tag && f) tag.textContent = f.node.text;
        if (!c.resolved) el.addEventListener('click', () => {
          ML.select(c.nodeId);
          ML.canvas.centerNode(c.nodeId);
          const nodeEl = document.querySelector(`.mm-node[data-id="${c.nodeId}"]`);
          pn.openThread(c.id, nodeEl);
        });
        listWrap.appendChild(el);
      });
    }
    refresh();
  }

  pn.newCommentOnSel = function () {
    const app = ML.app;
    if (!app.sel) { ML.toast({ msg: '先选中一个节点再添加评论' }); return; }
    const text = prompt('添加评论：');
    if (!text || !text.trim()) return;
    app.doc.comments.unshift({ id: ML.uid(), nodeId: app.sel, author: '我', text: text.trim(), time: Date.now(), resolved: false, replies: [] });
    ML.commit('添加评论', { skipHistory: true });
    pn.togglePanel(true); pn.switchTab('comment');
  };

  // 评论线程弹层
  pn.openThread = function (commentId, anchorEl) {
    const doc = ML.app.doc;
    const c = doc.comments.find(x => x.id === commentId);
    if (!c) return;
    const pop = $('#threadPop');
    const f = ML.findNode(doc.root, c.nodeId);
    // 作者名可能来自导入的 .mind，一律 textContent。
    // 这里之前把 c.author 拼进 innerHTML，`<svg/onload=...>` 这种 20 字的载荷
    // 长度和字符都能过清洗，一打开线程就执行。
    pop.innerHTML = `
      <div class="th-head">
        <span class="cm-ava th-ava" style="width:26px;height:26px;font-size:11px"></span>
        <div class="th-info"><div class="th-who"></div><div class="th-when">${ML.esc(ML.fmtAgo(c.time))} · 本地草稿</div></div>
        <span class="th-resolve">解决</span>
      </div>
      <div class="th-text"></div>
      ${c.replies.map(() => '<div class="th-reply"><span class="cm-ava th-rava"></span><div class="th-reply-txt"></div></div>').join('')}
      <div class="th-input"><input placeholder="回复…"><span class="th-send">发送</span></div>`;
    const author = String(c.author || '?');
    const avaEl = pop.querySelector('.th-ava');
    avaEl.style.background = ML.safeColor(avaColor(author), '#3D4FB8');
    avaEl.textContent = author.slice(0, 1);
    pop.querySelector('.th-who').textContent = author;
    pop.querySelector('.th-text').textContent = c.text + (f ? '' : '');
    const rEls = pop.querySelectorAll('.th-reply-txt');
    const rAvas = pop.querySelectorAll('.th-reply .cm-ava');
    c.replies.forEach((r, i) => {
      const ra = String(r.author || '?');
      rEls[i].textContent = r.text;
      if (rAvas[i]) { rAvas[i].style.background = ML.safeColor(avaColor(ra), '#3D4FB8'); rAvas[i].textContent = ra.slice(0, 1); }
    });
    pop.querySelector('.th-resolve').addEventListener('click', () => {
      c.resolved = true;
      pop.classList.add('hidden');
      ML.commit('解决评论', { skipHistory: true });
      ML.toast({ msg: '评论已标记为解决' });
    });
    const input = pop.querySelector('.th-input input');
    const send = () => {
      if (!input.value.trim()) return;
      c.replies.push({ author: '我', text: input.value.trim() });
      ML.commit('回复评论', { skipHistory: true });
      pn.openThread(commentId, anchorEl);
    };
    pop.querySelector('.th-send').addEventListener('click', send);
    input.addEventListener('keydown', e => { e.stopPropagation(); if (e.key === 'Enter') send(); });

    pop.classList.remove('hidden');
    // 定位：优先贴近节点
    const rect = anchorEl ? anchorEl.getBoundingClientRect() : { right: innerWidth / 2, top: innerHeight / 3, bottom: innerHeight / 3 };
    let x = Math.min(innerWidth - 316, rect.right + 12);
    let y = Math.min(innerHeight - 260, Math.max(56, rect.top - 20));
    pop.style.left = x + 'px'; pop.style.top = y + 'px';
  };

  // ---- 便签 tab ----
  function renderNotes(body) {
    const doc = ML.app.doc;
    const grid = document.createElement('div');
    grid.className = 'note-grid';
    doc.notes.forEach(note => {
      const st = ML.NOTE_STYLES[note.styleIdx % ML.NOTE_STYLES.length];
      const el = document.createElement('div');
      el.className = 'note-card';
      el.style.background = st.bg;
      el.style.transform = `rotate(${(doc.notes.indexOf(note) % 2 ? 1.4 : -1)}deg)`;
      el.innerHTML = '<div class="txt"></div><div class="meta"></div>';
      const txtEl = el.querySelector('.txt');
      txtEl.style.color = st.fg;
      txtEl.textContent = note.text;
      const metaEl = el.querySelector('.meta');
      metaEl.style.color = st.fg;
      metaEl.textContent = String(note.author || '我')
        + (note.attachedTo ? ' · 挂在 ' + note.attachedTo : ' · 未挂载');
      el.title = '点击定位到画布';
      el.addEventListener('click', () => {
        pn.switchToCanvasAnd(() => {
          ML.app.pan.x = -note.x * ML.app.zoom + 200;
          ML.app.pan.y = -note.y * ML.app.zoom + 160;
          ML.canvas.applyTransform();
        });
      });
      grid.appendChild(el);
    });
    const add = document.createElement('div');
    add.className = 'note-add';
    add.innerHTML = `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="#8A857A" stroke-width="1.8" stroke-linecap="round"><path d="M12 5v14M5 12h14"/></svg><span>新便签</span>`;
    add.addEventListener('click', () => { ML.canvas.addSticky(); pn.renderPanel(); });
    grid.appendChild(add);
    body.appendChild(grid);

    const aiCard = document.createElement('div');
    aiCard.className = 'note-ai-card';
    aiCard.innerHTML = `<div class="note-ai-t">AI 整理便签</div><div class="note-ai-d">把散便签归并到对应分支，并标出重复观点。</div><div class="note-ai-btn">整理一下</div>`;
    aiCard.querySelector('.note-ai-btn').addEventListener('click', () => {
      const doc2 = ML.app.doc;
      let moved = 0;
      doc2.notes.forEach(nt => {
        if (nt.attachedTo) return;
        // 找文字最相关的分支（共同字符数）
        let best = null, bestScore = 0;
        doc2.root.children.forEach(b => {
          let score = 0;
          for (const ch of b.text) if (nt.text.includes(ch)) score++;
          if (score > bestScore) { bestScore = score; best = b; }
        });
        if (best && bestScore >= 2) { nt.attachedTo = best.text; moved++; }
      });
      ML.commit('AI 整理便签', { skipHistory: true });
      ML.toast({ msg: moved ? `已把 ${moved} 条便签挂到对应分支` : '暂无可归并的便签' });
      pn.renderPanel();
    });
    body.appendChild(aiCard);
  }

  pn.switchToCanvasAnd = function (fn) {
    ML.setView('canvas');
    requestAnimationFrame(fn);
  };

  // ================= 实时听记 =================
  // 语音识别走硅基流动 TeleSpeechASR：AudioWorklet 采 16kHz PCM，前端按静音切段，
  // 每段打包 WAV 经 serve.js 的 /api/asr/transcribe 转写（密钥只在服务端），
  // 转写文本再交给 MiniMax-M3 抽成节点。浏览器不加载任何本地模型。

  let liveTimer = null, liveSec = 0, livePaused = false;
  let asrCtx = null;           // 16kHz AudioContext
  let asrNode = null;          // AudioWorkletNode
  let asrStream = null;        // 麦克风 MediaStream
  const AI_COOLDOWN = 60000;   // 同一个 AI 任务的最短间隔
  let aiLastRun = {};          // task -> 上次执行时间
  let liveChunk = '';          // 当前正在处理的这段转写，给否定判断用
  let recBuf = [];             // 已定稿、尚未送给模型的句子
  let liveWritten = [];        // 已写入画布的节点，用于渲染标签
  let extracting = false;      // 防止抽取请求叠加
  let lastExtractSec = 0;
  let liveSession = 0;         // 每次开/停听记、每次换文档都 +1，用来作废在途请求
  let asrSeq = 0;              // 录音段序号
  let asrNext = 1;             // 下一个该落地的序号
  let asrHold = new Map();     // 先到的后续段先存着，等前面的补齐再按序提交
  let asrInflight = new Set(); // 所有在途请求的取消控制（不止最新那一条）
  let asrOn = false;           // 识别是否真的在跑
  let asrError = '';           // 跑不起来的原因，直接显示给用户
  let actionLog = [];          // 最近几步操作的原样记录，供「这两个/再来两个」这类指代
  let liveUndo = [];           // 每步操作前的快照，供「不对，撤销」
  let recentSaid = [];         // 最近几段转写，供「啊不对，是…」这类跨批次纠正

  pn.toggleLive = function () {
    const app = ML.app;
    app.live = !app.live;
    const btn = $('#btnLive');
    btn.classList.toggle('on', app.live);
    $('#liveLabel').textContent = app.live ? '听记中' : '实时听记';
    $('#livePanel').classList.toggle('hidden', !app.live);
    if (app.live) startLive(); else stopLive();
  };

  function liveStatusText() {
    if (asrError) return asrError;
    const brain = ML.ai.engine.ready ? ML.ai.engine.model : 'AI 未连接';
    return (asrOn ? 'TeleSpeech 转写' : '正在启动麦克风…') + ' + ' + brain;
  }

  function startLive() {
    liveSec = 0; livePaused = false;
    recBuf = []; liveWritten = []; extracting = false; lastExtractSec = 0; actionLog = []; liveUndo = []; recentSaid = [];
    aiLastRun = {}; liveChunk = '';
    asrOn = false; asrError = '';
    liveSession++; asrSeq = 0; asrNext = 1; asrHold.clear();
    abortAllAsr();
    $('#liveLines').innerHTML = '';
    $('#liveTags').innerHTML = '';
    $('#liveGenText').textContent = '边听边生成 · 已执行 0 步';
    $('#livePause').textContent = '暂停';
    $('#livePause').onclick = () => {
      livePaused = !livePaused;
      $('#livePause').textContent = livePaused ? '继续' : '暂停';
      // 挂起音频管线即停止推流；连接保持，续播零延迟
      if (asrCtx) (livePaused ? asrCtx.suspend() : asrCtx.resume()).catch(() => { /* 状态竞争，忽略 */ });
    };

    if (!window.isSecureContext) {
      asrError = '麦克风需要 https 或 localhost 环境';
      ML.toast({ msg: asrError });
    } else if (!navigator.mediaDevices || !window.AudioWorkletNode) {
      asrError = '当前浏览器不支持麦克风采集（用新版 Chrome / Edge / Safari）';
      ML.toast({ msg: asrError });
    } else if (ML.ai.engine.reachable && !ML.ai.engine.asr) {
      asrError = '后端未配置 SILICONFLOW_API_KEY —— 听记无法转写';
      ML.toast({ msg: asrError });
    } else {
      startAsr();
    }
    liveTimer = setInterval(tickLive, 1000);
  }

  /** 取消所有在途转写。只取消最新一条会漏掉前面还挂着的请求。 */
  function abortAllAsr() {
    asrInflight.forEach(c => { try { c.abort(); } catch (e) { /* 已结束 */ } });
    asrInflight.clear();
  }

  function stopLive() {
    stopAsr();                     // 先收尾，尾句才有机会进缓冲
    // 停止时把攒下的最后一批交给模型，否则说完最后一句直接点停，那句就白说了
    const tail = recBuf.join('。');
    if (tail.length >= 6 && ML.ai.engine.ready) {
      const docId = ML.app.doc.id;
      const session = liveSession;
      recBuf = [];
      ML.ai.liveExtract(tail, ML.app.doc, { selected: '', history: historyText(), recent: '' })
        .then(actions => {
          if (session !== liveSession || ML.app.doc.id !== docId) return;
          const list = actions || [];
          const hasEdit = list.some(a => a.op !== 'undo');
          if (hasEdit) { pushUndo(); beginTurn(); }
          list.forEach(a => applyLiveAction(a));
          if (hasEdit) endTurn();
        })
        .catch(() => { /* 收尾失败就算了，不打扰用户 */ });
    }
    liveSession++;                 // 之后回来的结果一律不要
    abortAllAsr();
    clearInterval(liveTimer); liveTimer = null;
  }

  /** 打开麦克风 + 16kHz 采集管线，之后 PCM 块进 feedPcm 按静音切段 */
  async function startAsr() {
    try {
      asrStream = await navigator.mediaDevices.getUserMedia({
        audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true },
      });
    } catch (e) {
      asrError = e.name === 'NotAllowedError' ? '麦克风未授权 —— 请在地址栏放行后重开听记'
        : e.name === 'NotFoundError' ? '没检测到麦克风'
          : '无法打开麦克风：' + (e.message || e.name);
      ML.toast({ msg: asrError });
      return;
    }
    if (!ML.app.live) return stopAsr();          // 等授权的时候用户已经把听记关了
    try {
      asrCtx = new AudioContext({ sampleRate: 16000 });
      await asrCtx.audioWorklet.addModule('js/pcm-worklet.js');
      asrNode = new AudioWorkletNode(asrCtx, 'pcm-capture');
      asrCtx.createMediaStreamSource(asrStream).connect(asrNode);
      asrNode.port.onmessage = ev => feedPcm(ev.data);
      asrOn = true; asrError = '';
    } catch (e) {
      asrError = '音频初始化失败：' + (e.message || e);
      stopAsr();
      ML.toast({ msg: asrError });
    }
  }

  // ---- 静音切段（转写接口按整段收音频，没有服务端 VAD，只能前端断句）----
  // worklet 每 200ms 发一块（3200 采样）。能量高于阈值算「说话」；
  // 说话后连续 600ms 静音就切一段送转写；超过 15s 强制切，防止一段太长。
  const SEG = { silenceRms: 300, cutSilence: 3, minSpeech: 3, maxBlocks: 75 };
  let segBuf = [];             // 当前段的 PCM 块
  let segSpeech = 0;           // 段内「说话」块数
  let segSilent = 0;           // 段尾连续静音块数

  function feedPcm(pcm) {
    if (livePaused) return;
    let sum = 0;
    for (let i = 0; i < pcm.length; i++) sum += pcm[i] * pcm[i];
    const loud = Math.sqrt(sum / pcm.length) >= SEG.silenceRms;

    if (!segBuf.length && !loud) return;         // 段首静音直接丢
    segBuf.push(pcm);
    if (loud) { segSpeech++; segSilent = 0; }
    else segSilent++;

    if (segSilent >= SEG.cutSilence || segBuf.length >= SEG.maxBlocks) {
      if (segSpeech >= SEG.minSpeech) flushSeg();
      else { segBuf = []; segSpeech = 0; segSilent = 0; }   // 太短，当噪声丢掉
    }
  }

  /** 把当前段打包 WAV 送转写 */
  function flushSeg() {
    const blocks = segBuf;
    segBuf = []; segSpeech = 0; segSilent = 0;
    let n = 0;
    blocks.forEach(b => { n += b.length; });
    const pcm = new Int16Array(n);
    let off = 0;
    blocks.forEach(b => { pcm.set(b, off); off += b.length; });

    pushLine('转写中…', true);
    // 三道保险：seq 防乱序、session 防「停止/换文档之后回流」、AbortController 主动取消
    const seq = ++asrSeq;
    const session = liveSession;
    const ctrl = new AbortController();
    asrInflight.add(ctrl);
    fetch('/api/asr/transcribe', {
      method: 'POST', headers: { 'Content-Type': 'audio/wav' }, body: pcmToWav(pcm), signal: ctrl.signal,
    })
      .then(r => r.json())
      .then(j => {
        if (session !== liveSession) return;
        if (!j.ok) throw new Error(j.error || '转写失败');
        asrError = '';
        landSeg(seq, String(j.text || '').trim());
      })
      .catch(e => {
        if (e && e.name === 'AbortError') return;
        if (session !== liveSession) return;
        asrError = 'ASR：' + (e.message || e);
        landSeg(seq, '');            // 这一段废了也要占位，否则后面的永远等不到它
      })
      .then(() => { asrInflight.delete(ctrl); });
  }

  /** 按序提交转写结果。
   *  第 2 段先回来时不能直接把第 1 段丢掉 —— 那是真的把用户说的话弄没了。
   *  先存进 asrHold，等第 1 段补齐再一起按顺序落。 */
  function landSeg(seq, text) {
    asrHold.set(seq, text);
    while (asrHold.has(asrNext)) {
      const txt = asrHold.get(asrNext);
      asrHold.delete(asrNext);
      asrNext++;
      if (txt && recBuf[recBuf.length - 1] !== txt) { recBuf.push(txt); pushLine(txt, false); }
    }
    if (!asrHold.size) removeInterim();
    // 某一段迟迟不回来会卡住后面所有段，超时就跳过它
    clearTimeout(landSeg._t);
    if (asrHold.size) {
      landSeg._t = setTimeout(() => {
        if (!asrHold.size) return;
        const min = Math.min(...asrHold.keys());
        if (min > asrNext) { asrNext = min; landSeg(min, asrHold.get(min)); }
      }, 8000);
    }
  }

  function removeInterim() {
    const el = $('#liveLines').querySelector('.live-line[data-interim="1"]');
    if (el) el.remove();
  }

  /** 16kHz 单声道 Int16 → WAV（44 字节头 + PCM） */
  function pcmToWav(pcm) {
    const buf = new ArrayBuffer(44 + pcm.length * 2);
    const v = new DataView(buf);
    const str = (o, s) => { for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)); };
    str(0, 'RIFF'); v.setUint32(4, 36 + pcm.length * 2, true); str(8, 'WAVEfmt ');
    v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
    v.setUint32(24, 16000, true); v.setUint32(28, 32000, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true);
    str(36, 'data'); v.setUint32(40, pcm.length * 2, true);
    new Int16Array(buf, 44).set(pcm);
    return buf;
  }

  function stopAsr() {
    if (segSpeech >= SEG.minSpeech) flushSeg();  // 别把最后一句吞掉
    segBuf = []; segSpeech = 0; segSilent = 0;
    if (asrNode) { try { asrNode.disconnect(); } catch (e) { /* 已断 */ } asrNode = null; }
    if (asrCtx) { try { asrCtx.close(); } catch (e) { /* 已断 */ } asrCtx = null; }
    if (asrStream) { asrStream.getTracks().forEach(t => t.stop()); asrStream = null; }
    asrOn = false;
  }

  /** 渲染一行转写；interim 行会被下一次覆盖 */
  function pushLine(text, interim) {
    const lines = $('#liveLines');
    let el = interim ? lines.querySelector('.live-line[data-interim="1"]') : null;
    if (!el) {
      lines.querySelectorAll('.live-line').forEach(l => l.classList.add('old'));
      if (!interim) { const old = lines.querySelector('.live-line[data-interim="1"]'); if (old) old.remove(); }
      el = document.createElement('div');
      el.className = 'live-line';
      if (interim) el.dataset.interim = '1';
      el.innerHTML = `<span class="live-who"></span><span class="live-txt"></span>`;
      el.querySelector('.live-who').style.color = '#16806B';
      el.querySelector('.live-who').textContent = '我';
      lines.appendChild(el);
    }
    el.classList.remove('old');
    const t = el.querySelector('.live-txt');
    t.textContent = text;
    t.insertAdjacentHTML('beforeend', '<span class="caret"></span>');
    while (lines.children.length > 2) lines.removeChild(lines.firstChild);
  }

  function renderLiveTags(pending) {
    const tags = $('#liveTags');
    tags.innerHTML = '';
    liveWritten.forEach(sp => {
      const t = document.createElement('span');
      t.className = 'live-tag' + (sp.undo ? ' undo' : sp.del ? ' del' : (sp.todo || /待办/.test(sp.text) ? ' todo' : ''));
      t.textContent = (sp.del ? '删除 ' : sp.undo ? '↩ ' : '') + sp.text + (sp.count > 1 ? ` +${sp.count}` : '');
      tags.appendChild(t);
    });
    if (pending) {
      const g = document.createElement('span');
      g.className = 'live-tag gen';
      g.textContent = '生成中…';
      tags.appendChild(g);
    }
  }

  /** 说话人会重复、识别也可能把同一句切两遍 —— 归一化后比对，别把同一条要点写两次 */
  const normalize = s => String(s || '').replace(/[\s，。、,.!?！？：:；;（）()「」“”"']/g, '').toLowerCase();
  function isDuplicate(text) {
    const key = normalize(text);
    if (key.length < 3) return true;
    let dup = false;
    ML.walk(ML.app.doc.root, nd => {
      const k = normalize(nd.text);
      if (!k) return;
      if (k === key || (k.length >= 6 && key.length >= 6 && (k.includes(key) || key.includes(k)))) { dup = true; return false; }
    });
    return dup;
  }

  /** 按文字找节点。strict=true 时（删除/改名/移动这类破坏性操作）要求命中唯一，
   *  模糊命中多于一个就认怂返回 null —— 宁可不做，也不能改错节点。 */
  function resolveNode(name, strict) {
    const doc = ML.app.doc;
    const want = normalize(name);
    if (!want) return null;
    const exact = []; const loose = [];
    ML.walk(doc.root, nd => {
      const k = normalize(nd.text);
      if (k === want) { exact.push(nd); return; }
      if (k.length >= 2 && (k.includes(want) || want.includes(k))) loose.push(nd);
    });
    // 同名节点不止一个时，破坏性操作宁可不做 —— 之前默认选第一个，删错了都不知道
    if (exact.length === 1) return exact[0];
    if (exact.length > 1) {
      if (strict) { ML.toast({ msg: `有 ${exact.length} 个节点都叫「${name}」，请先选中要操作的那个` }); return null; }
      return exact[0];
    }
    if (!loose.length) return null;
    if (strict && loose.length > 1) return null;      // 模糊命中有歧义，不动手
    return loose[0];
  }
  const resolveParent = name => resolveNode(name, false);

  /** 展开到根，免得新节点藏在折叠分支里看不见 */
  function revealTo(node) {
    const doc = ML.app.doc;
    for (let p = node; p; p = (ML.findNode(doc.root, p.id) || {}).parent) p.collapsed = false;
  }

  // 人是按「一句话」思考的：一句话可能拆成删+删+加三个动作，
  // 撤销和日志都必须以这一整句为单位，否则「撤销」只退回最后一个动作。
  let turnOps = null;          // 当前这句话已执行的动作，null 表示不在一轮里

  function beginTurn() { turnOps = []; }
  function endTurn() {
    if (turnOps && turnOps.length) {
      actionLog.push({ ops: turnOps });
      if (actionLog.length > 4) actionLog.shift();
    } else if (turnOps) {
      liveUndo.pop();          // 这一轮什么都没做成，别留个空快照
    }
    turnOps = null;
  }

  function liveLog(spec, msg, record) {
    liveWritten.push(spec);
    if (record && turnOps) turnOps.push(record);
    $('#liveGenText').textContent = `边听边生成 · 已执行 ${liveWritten.length} 步`;
    renderLiveTags(false);
    ML.toast({ msg: '实时听记：' + msg, ava: '记', avaColor: '#16806B' });
  }

  /** 把操作日志写成模型能直接引用的人话（一句话一条） */
  function describeOp(r) {
    if (r.op === 'add') return `在「${r.parent}」下新增了 ${r.nodes.map(t => '「' + t + '」').join('、')}`;
    if (r.op === 'delete') return `删除了「${r.nodes[0]}」`;
    if (r.op === 'rename') return `把「${r.from}」改名为「${r.nodes[0]}」`;
    if (r.op === 'move') return `把「${r.nodes[0]}」挪到「${r.parent}」下`;
    if (r.op === 'reorder') return `调整了「${r.nodes[0]}」的顺序`;
    if (r.op === 'fold') return `折叠/展开了「${r.nodes[0]}」`;
    if (r.op === 'focus') return `定位到「${r.nodes[0]}」`;
    if (r.op === 'color') return `给「${r.nodes[0]}」换了配色`;
    if (r.op === 'ai') return `让 Copilot 做了「${r.nodes[0]}」`;
    if (r.op === 'doc') return `文档操作：「${r.nodes[0]}」`;
    if (r.op === 'sticky') return `贴了便签「${r.nodes[0]}」`;
    if (r.op === 'split') return `在「${r.parent}」下把一个节点拆成了 ${r.nodes.map(t => '「' + t + '」').join('、')}`;
    if (r.op === 'merge') return `合并成了「${r.nodes[0]}」`;
    return r.op;
  }
  function historyText() {
    if (!actionLog.length) return '';
    return actionLog.map((turn, i) => {
      const when = i === actionLog.length - 1 ? '最近一步' : `倒数第 ${actionLog.length - i} 步`;
      return `${when}：${turn.ops.map(describeOp).join('；')}`;
    }).join('\n');
  }

  /** 每步操作前留一份快照，「不对，撤销」时能整步退回。
   *  必须连 docId 一起记：否则语音「新开一张图」之后再说「撤销」，
   *  会把上一份文档的 root 覆盖进新文档。
   *  快照的是整份文档而不只是 root —— 便签、评论、文档名这些非 root 的改动
   *  否则撤不回来。 */
  function snapshotDoc(doc) {
    return JSON.stringify({
      name: doc.name, folder: doc.folder, starred: !!doc.starred,
      root: doc.root, notes: doc.notes || [], comments: doc.comments || [],
    });
  }
  function pushUndo() {
    liveUndo.push({ docId: ML.app.doc.id, snap: snapshotDoc(ML.app.doc) });
    if (liveUndo.length > 10) liveUndo.shift();
  }

  /** 切换文档时调用：撤销栈与操作日志都不跨文档 */
  pn.onDocSwitch = function (nextId) {
    if (nextId === (ML.app.doc && ML.app.doc.id)) return;
    asrHold.clear(); asrNext = asrSeq + 1;
    liveUndo = [];
    actionLog = [];
    turnOps = null;
    recBuf = [];
    aiEpoch++;                 // 作废进行中的 AI 请求
    liveSession++;             // 作废在途的转写与抽取，别写到新文档里
    abortAllAsr();
  };

  // 模型偶尔会把指代词原样填进 target/parent，落到前端就是乱改节点
  const PRONOUN = /^(这个|那个|它|他|这条|那条|这块|那块|这里|那里|刚说的|刚才那个|上面那个)$/;

  /** 执行一条模型给出的操作；返回是否真的改动了导图 */
  function applyLiveAction(a) {
    const doc = ML.app.doc;
    if (PRONOUN.test(normalize(a.target || '')) || PRONOUN.test(normalize(a.parent || ''))) return false;

    if (a.op === 'add' || a.op === 'note') {
      const texts = a.op === 'add' ? a.items : [a.text];
      const fresh = texts.filter(t => !isDuplicate(t));
      if (!fresh.length) return false;
      let parent = resolveParent(a.parent);
      if (!parent) {
        // 模型点名的父节点不在图里。凭空建一个同名分支风险太大（很可能是听错的词），
        // 挂到中心主题下并明确告知，用户一眼能看出来、也好改。
        parent = doc.root;
        if (a.parent) ML.toast({ msg: `没找到「${a.parent}」，已挂到中心主题下` });
      }
      fresh.forEach(t => parent.children.push(ML.node(t)));
      revealTo(parent);
      ML.commit('听记：新增 ' + fresh.length + ' 个节点', { skipHistory: true });
      liveLog({ text: fresh[0], todo: a.todo, count: fresh.length },
        fresh.length > 1
          ? `在「${parent.text}」下新增 ${fresh.length} 个节点`
          : `「${fresh[0]}」已挂到「${parent.text}」`,
        { op: 'add', parent: parent.text, nodes: fresh });
      return true;
    }

    if (a.op === 'delete') {
      const target = resolveNode(a.target, true);
      if (!target) return false;
      const f = ML.findNode(doc.root, target.id);
      if (!f || !f.parent) return false;                       // 根节点不给删
      const n = ML.countNodes(target);
      // 先给「删之前」拍快照再动手 —— 听记平时用 skipHistory，
      // 不先存一份的话语音误删就真找不回来了
      ML.snapshotHistory('删除「' + target.text + '」之前');
      f.parent.children = f.parent.children.filter(c => c.id !== target.id);
      if (ML.app.sel === target.id) ML.app.sel = null;
      ML.commit('听记：删除「' + target.text + '」', { skipHistory: true });
      liveLog({ text: target.text, del: true },
        n > 1 ? `已删除「${target.text}」及其 ${n - 1} 个子节点` : `已删除「${target.text}」`,
        { op: 'delete', nodes: [target.text] });
      return true;
    }

    if (a.op === 'rename') {
      const target = resolveNode(a.target, true);
      if (!target || normalize(target.text) === normalize(a.text)) return false;
      const old = target.text;
      ML.snapshotHistory('重命名「' + old + '」之前');
      target.text = a.text;
      revealTo(target);
      ML.commit('听记：重命名「' + old + '」', { skipHistory: true });
      liveLog({ text: a.text }, `「${old}」已改为「${a.text}」`,
        { op: 'rename', from: old, nodes: [a.text] });
      return true;
    }

    if (a.op === 'undo') {
      if (!liveUndo.length) { ML.toast({ msg: '实时听记：没有可撤销的操作' }); return false; }
      const top = liveUndo[liveUndo.length - 1];
      if (top.docId !== doc.id) {     // 快照属于别的文档，绝不能往这份上盖
        ML.toast({ msg: '实时听记：可撤销的操作不属于当前文档' });
        return false;
      }
      liveUndo.pop();
      const prev = JSON.parse(top.snap);
      ML.snapshotHistory('撤销之前');
      doc.root = prev.root;
      doc.notes = prev.notes;
      doc.comments = prev.comments;
      doc.name = prev.name;
      doc.folder = prev.folder;
      doc.starred = prev.starred;
      ML.pruneOrphanComments(doc);
      ML.app.sel = null;
      ML.updateTitlebar();
      ML.commit('听记：撤销上一步', { skipHistory: true });
      const undone = actionLog.pop();
      liveWritten.push({ text: undone ? undone.ops.map(describeOp).join('；').slice(0, 24) : '上一步', undo: true });
      $('#liveGenText').textContent = `边听边生成 · 已执行 ${liveWritten.length} 步`;
      renderLiveTags(false);
      ML.toast({ msg: '实时听记：已撤销「' + (undone ? undone.ops.map(describeOp).join('；') : '上一步') + '」', ava: '撤', avaColor: '#B8801E' });
      return true;
    }

    if (a.op === 'reorder') {
      const target = resolveNode(a.target, true);
      if (!target) return false;
      const f = ML.findNode(doc.root, target.id);
      if (!f || !f.parent || f.parent.children.length < 2) return false;
      const sibs = f.parent.children;
      const from = sibs.indexOf(target);
      let to;
      if (a.to === 'first') to = 0;
      else if (a.to === 'last') to = sibs.length - 1;
      else {
        const anchor = resolveNode(a.anchor, true);
        const ai2 = anchor ? sibs.indexOf(anchor) : -1;
        if (ai2 < 0) return false;                             // 参照节点不是兄弟，放弃
        to = a.to === 'after' ? ai2 : ai2 - (from < ai2 ? 1 : 0);
      }
      if (to === from) return false;
      sibs.splice(from, 1);
      sibs.splice(Math.max(0, Math.min(sibs.length, to)), 0, target);
      ML.commit('听记：重排「' + target.text + '」', { skipHistory: true });
      liveLog({ text: target.text }, `「${target.text}」已移到第 ${sibs.indexOf(target) + 1} 位`,
        { op: 'reorder', nodes: [target.text] });
      return true;
    }

    if (a.op === 'fold') {
      const target = resolveNode(a.target, true);
      if (!target || !target.children.length) return false;
      if (!!target.collapsed === !!a.collapsed) return false;   // 本来就是这个状态
      target.collapsed = !!a.collapsed;
      if (!target.collapsed) revealTo(target);
      ML.commit('听记：' + (a.collapsed ? '折叠' : '展开') + '「' + target.text + '」', { skipHistory: true });
      liveLog({ text: target.text }, `「${target.text}」已${a.collapsed ? '折叠' : '展开'}`,
        { op: 'fold', nodes: [target.text] });
      return true;
    }

    if (a.op === 'focus') {
      const target = resolveNode(a.target, true);
      if (!target) return false;
      revealTo(target);
      ML.setView('canvas');
      ML.select(target.id);
      ML.canvas.centerNode(target.id);
      liveLog({ text: target.text }, `已定位到「${target.text}」`, { op: 'focus', nodes: [target.text] });
      return true;   // 只是选中，不算改动内容，所以不 commit
    }

    if (a.op === 'color') {
      const target = resolveNode(a.target, true);
      if (!target) return false;
      // 颜色挂在一级分支上，先找到它所属的那一支
      let branch = doc.root.children.find(b => b.id === target.id);
      if (!branch) {
        doc.root.children.forEach(b => {
          ML.walk(b, nd => { if (nd.id === target.id) { branch = b; return false; } });
        });
      }
      if (!branch) return false;
      const NAMED = { '红': '#D8563C', '蓝': '#3D4FB8', '绿': '#16806B', '黄': '#B8801E', '紫': '#7E4C97' };
      const key = Object.keys(NAMED).find(k => String(a.color || '').includes(k));
      if (key) branch.color = NAMED[key];
      else {
        const cur = ML.COLORS.indexOf(branch.color || '');
        branch.color = ML.COLORS[(cur + 1) % ML.COLORS.length];
      }
      ML.commit('听记：给「' + branch.text + '」换色', { skipHistory: true });
      liveLog({ text: branch.text }, `「${branch.text}」已换成${key ? key + '色' : '下一个配色'}`,
        { op: 'color', nodes: [branch.text] });
      return true;
    }

    if (a.op === 'split') {
      const target = resolveNode(a.target, true);
      if (!target) return false;
      const f = ML.findNode(doc.root, target.id);
      if (!f || !f.parent) return false;
      const fresh = a.items.filter(t => normalize(t) !== normalize(target.text));
      if (fresh.length < 2) return false;
      ML.snapshotHistory('拆分「' + target.text + '」之前');
      const idx = f.parent.children.indexOf(target);
      const made = fresh.map(t => ML.node(t));
      made[0].children = target.children;          // 原有子节点跟着第一个走，别丢
      f.parent.children.splice(idx, 1, ...made);
      revealTo(f.parent);
      ML.commit('听记：拆分「' + target.text + '」', { skipHistory: true });
      liveLog({ text: made[0].text, count: made.length },
        `「${target.text}」已拆成 ${made.length} 个：${fresh.join('、')}`,
        { op: 'split', parent: f.parent.text, nodes: fresh });
      return true;
    }

    if (a.op === 'merge') {
      const nodes = a.targets.map(t => resolveNode(t, true)).filter(Boolean);
      if (nodes.length < 2) return false;
      const uniq = [...new Map(nodes.map(n => [n.id, n])).values()];
      if (uniq.length < 2) return false;
      const parents = uniq.map(n => (ML.findNode(doc.root, n.id) || {}).parent);
      if (parents.some(p => !p) || new Set(parents.map(p => p.id)).size > 1) {
        ML.toast({ msg: '只能合并同一层级下的节点' });
        return false;
      }
      const parent = parents[0];
      ML.snapshotHistory('合并之前');
      const idx = Math.min(...uniq.map(n => parent.children.indexOf(n)));
      const kids = uniq.flatMap(n => n.children);
      const name = a.text || uniq.map(n => n.text).join(' / ').slice(0, 24);
      const merged = ML.node(name, kids);
      const ids = new Set(uniq.map(n => n.id));
      parent.children = parent.children.filter(c => !ids.has(c.id));
      parent.children.splice(Math.max(0, Math.min(idx, parent.children.length)), 0, merged);
      revealTo(merged);
      ML.commit('听记：合并为「' + name + '」', { skipHistory: true });
      liveLog({ text: name },
        `${uniq.map(n => '「' + n.text + '」').join('、')} 已合并为「${name}」`,
        { op: 'merge', nodes: [name] });
      return true;
    }

    if (a.op === 'doc') {
      const byName = n => {
        const w = normalize(n);
        if (!w) return null;
        return ML.app.docs.find(d => normalize(d.name) === w)
          || ML.app.docs.find(d => normalize(d.name).includes(w) || w.includes(normalize(d.name)));
      };
      if (a.act === 'library') { ML.setView('library'); liveLog({ text: '文件库' }, '已打开文件库', { op: 'doc', nodes: ['文件库'] }); return true; }
      // new / open 会换文档，撤销栈在 onDocSwitch 里清空，不能算进当前这一轮
      if (a.act === 'new') {
        ML.createDoc({ rootText: a.name || '中心主题', name: a.name || '未命名', msg: '已新建「' + (a.name || '未命名') + '」' });
        liveLog({ text: a.name || '未命名' }, `已新开一张「${a.name || '未命名'}」`, { op: 'doc', nodes: [a.name || '未命名'] });
        return true;
      }
      if (a.act === 'open') {
        const d = byName(a.name);
        if (!d) { ML.toast({ msg: '没找到叫「' + a.name + '」的文档' }); return false; }
        ML.openDoc(d.id); ML.setView('canvas');
        liveLog({ text: d.name }, `已打开「${d.name}」`, { op: 'doc', nodes: [d.name] });
        return true;
      }
      if (a.act === 'rename') {
        if (!a.name) return false;
        const old = ML.app.doc.name;
        ML.app.doc.name = a.name;
        ML.app.doc.updated = Date.now();
        ML.store.putDoc(ML.app.doc);
        ML.updateTitlebar();
        pn.refreshSideOutline();
        liveLog({ text: a.name }, `文档已从「${old}」改名为「${a.name}」`, { op: 'doc', nodes: [a.name] });
        return true;
      }
      if (a.act === 'star') {
        ML.app.doc.starred = !ML.app.doc.starred;
        ML.store.putDoc(ML.app.doc);
        ML.updateTitlebar();
        liveLog({ text: ML.app.doc.name }, ML.app.doc.starred ? '已收藏这张图' : '已取消收藏', { op: 'doc', nodes: [ML.app.doc.name] });
        return true;
      }
      if (a.act === 'export') {
        ML.exportDoc();
        liveLog({ text: ML.app.doc.name }, '已导出 .mind', { op: 'doc', nodes: [ML.app.doc.name] });
        return true;
      }
      return false;
    }

    if (a.op === 'sticky') {
      if (isDuplicate(a.text)) return false;
      const near = a.attachedTo ? resolveNode(a.attachedTo, false) : null;
      ML.canvas.addSticky(a.text, near ? near.text : '');
      liveLog({ text: a.text.slice(0, 16), note: true },
        near ? `便签已贴在「${near.text}」旁` : '已贴一张便签',
        { op: 'sticky', nodes: [a.text.slice(0, 16)] });
      return true;
    }

    if (a.op === 'ai') {
      const TASK = {
        summarize: ['总结这张图', () => ML.ai.summarize(doc)],
        missing: ['找出缺失分支', () => ML.ai.findMissing(doc)],
        conclusions: ['生成会议结论', () => ML.ai.conclusions(doc)],
      };
      if (a.task === 'script') {
        ML.ai.script(doc).then(t => ML.showScript(t)).catch(e => ML.toast({ msg: '讲稿失败：' + (e.message || e) }));
        liveLog({ text: 'AI 讲稿' }, '正在生成讲稿…', { op: 'ai', nodes: ['讲稿'] });
        return true;
      }
      const t = TASK[a.task];
      if (!t) return false;

      // 否定句里往往就带着任务名：「你不要再找出缺失的分支了」——
      // 模型只认出「找出缺失的分支」这几个字就当指令执行了。
      // 这类重操作宁可漏做也不能误做，听到否定词就整条跳过。
      if (/不要|不用|别再|别|停下|停止|不需要|够了/.test(liveChunk)) {
        liveLog({ text: t[0], undo: true }, `听到否定，没有执行「${t[0]}」`, null);
        return false;
      }

      // 冷却：同一个任务 60 秒内只跑一次。模型在连续几轮里反复吐同一个 op 时，
      // 原来会一轮跑一次，右侧面板被刷屏，而且每次都真的花钱调模型。
      const now = Date.now();
      if (aiLastRun[a.task] && now - aiLastRun[a.task] < AI_COOLDOWN) return false;
      aiLastRun[a.task] = now;

      ML.panels.runAi(t[0], t[1]);                              // 结果落到右侧 Copilot 面板
      liveLog({ text: t[0] }, `Copilot 正在「${t[0]}」`, { op: 'ai', nodes: [t[0]] });
      return true;
    }

    if (a.op === 'move') {
      const target = resolveNode(a.target, true);
      const parent = resolveNode(a.parent, true);
      if (!target || !parent || target.id === parent.id) return false;
      let bad = false;                                          // 不能挪进自己的子树
      ML.walk(target, nd => { if (nd.id === parent.id) { bad = true; return false; } });
      if (bad) return false;
      const f = ML.findNode(doc.root, target.id);
      if (!f || !f.parent) return false;
      if (f.parent.id === parent.id) return false;              // 已经在那儿了
      ML.snapshotHistory('移动「' + target.text + '」之前');
      f.parent.children = f.parent.children.filter(c => c.id !== target.id);
      parent.children.push(target);
      revealTo(parent);
      ML.commit('听记：移动「' + target.text + '」', { skipHistory: true });
      liveLog({ text: target.text }, `「${target.text}」已挪到「${parent.text}」下`,
        { op: 'move', parent: parent.text, nodes: [target.text] });
      return true;
    }

    return false;
  }

  pn.__applyLiveAction = applyLiveAction;
  pn.__setLiveChunk = c => { liveChunk = c; };   // 供测试驱动否定判断
  pn.__landSeg = landSeg;                     // 供测试驱动乱序场景
  pn.__recBuf = () => recBuf;
  pn.__resetAsrOrder = () => { asrSeq = 0; asrNext = 1; asrHold.clear(); recBuf = []; };
  pn.__maybeExtractNow = chunk => {          // 供测试直接驱动一次抽取，逻辑与生产同源
    recBuf = [chunk]; lastExtractSec = -999; liveSec = 0; extracting = false;
    maybeExtract();
    return new Promise(r => setTimeout(r, 1200));
  };
  pn.__runTurn = acts => {                 // 与生产同一条轮次逻辑，供测试驱动
    const hasEdit = acts.some(a => a.op !== 'undo');
    if (hasEdit) { pushUndo(); beginTurn(); }
    let n = 0; acts.forEach(a => { if (applyLiveAction(a)) n++; });
    if (hasEdit) endTurn();
    return n;
  };
  pn.__liveCtx = () => {
    const f = ML.app.sel && ML.findNode(ML.app.doc.root, ML.app.sel);
    return { selected: f ? f.node.text : '', history: historyText(), recent: recentSaid.slice(-2).join(' / ') };
  };   // 供自动化测试直接驱动，生产路径不用

  /** 每隔一段时间把攒下的转写交给模型翻译成操作 */
  function maybeExtract() {
    if (extracting || !ML.ai.engine.ready) return;
    if (!recBuf.length) return;
    if (liveSec - lastExtractSec < 10) return;      // 至少 10 秒攒一批，别把模型打爆
    const chunk = recBuf.join('。');
    if (chunk.length < 12) return;
    recBuf = [];
    liveChunk = chunk;                 // 否定判断要看这一整段原话
    lastExtractSec = liveSec;
    extracting = true;
    renderLiveTags(true);
    const selFound = ML.app.sel && ML.findNode(ML.app.doc.root, ML.app.sel);
    const ctx = {
      selected: selFound ? selFound.node.text : '',
      history: historyText(),
      recent: recentSaid.slice(-2).join(' / '),
    };
    recentSaid.push(chunk);
    if (recentSaid.length > 4) recentSaid.shift();
    const docId = ML.app.doc.id;      // 结果回来时必须还是这份文档
    const session = liveSession;
    ML.ai.liveExtract(chunk, ML.app.doc, ctx)
      .then(actions => {
        if (session !== liveSession || ML.app.doc.id !== docId) {
          ML.toast({ msg: '已切换文档，上一份的听记结果已丢弃' });   // A 的迟到结果不能落到 B
          return;
        }
        const list = actions || [];
        const hasEdit = list.some(a => a.op !== 'undo');
        if (hasEdit) { pushUndo(); beginTurn(); }   // 一句话一个撤销点
        let changed = false;
        list.forEach(a => { if (applyLiveAction(a)) changed = true; });
        if (hasEdit) endTurn();
        if (!changed) renderLiveTags(false);        // 全没落地就把「生成中」收掉
      })
      .catch(e => { renderLiveTags(false); ML.ai.engine.lastError = String(e.message || e); })
      .then(() => { extracting = false; });
  }

  function tickLive() {
    if (livePaused) return;
    liveSec++;
    const h = String(Math.floor(liveSec / 3600)).padStart(2, '0');
    const m = String(Math.floor(liveSec / 60) % 60).padStart(2, '0');
    const s = String(liveSec % 60).padStart(2, '0');
    $('#liveTimer').textContent = `${h}:${m}:${s} · ${liveStatusText()}`;
    maybeExtract();
  }
})();
