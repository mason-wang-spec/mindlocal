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
    $('#sideDocMeta').textContent = (kb >= 1024 ? (kb / 1024).toFixed(1) + ' MB' : kb + ' KB') + ' · 本地 · 无冲突';

    const wrap = $('#sideOutline');
    wrap.innerHTML = '';
    const mkItem = (node, depth) => {
      const el = document.createElement('div');
      el.className = 'so-item' + (depth === 0 ? ' root' : '') + (node.id === app.sel ? ' active' : '');
      if (depth > 0) el.style.paddingLeft = (6 + depth * 12) + 'px';
      const color = depth === 0 ? '#1C1B18' : (ML.branchColor(doc, node.id) || '#8A857A');
      el.innerHTML = `<span class="sq" style="background:${color}"></span><span class="so-txt"></span>`;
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
    now.innerHTML = `<span class="hist-dot"></span><div class="hist-t">现在 · 已保存</div><div class="hist-d">${doc.history[0] ? doc.history[0].label : '当前状态'}</div>`;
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
        if (applyBtn) applyBtn.addEventListener('click', () => { applyResult(m.result.apply); applyBtn.textContent = '已应用 ✓'; applyBtn.disabled = true; });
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

  function sourcesChips() {
    const s = ML.app.settings.mcp;
    const out = [];
    if (s.filesystem) out.push('读取本地文件 3 个');
    if (s.linear) out.push('MCP · Linear 查询 12 个 issue');
    if (s.notion) out.push('MCP · Notion 会议记录');
    return out;
  }

  function runAi(userText, fn) {
    const app = ML.app;
    app.chat.push({ role: 'user', text: userText });
    app.chat.push({ role: 'thinking' });
    pn.togglePanel(true);
    pn.switchTab('ai');
    pn.renderPanel();
    setTimeout(() => {
      app.chat.pop();
      let result;
      try { result = fn(); } catch (e) { result = { lead: '处理失败：' + e.message, items: [] }; }
      app.chat.push({ role: 'ai', result, sources: sourcesChips() });
      pn.renderPanel();
    }, 500 + Math.random() * 400);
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

  function applyResult(apply) {
    const doc = ML.app.doc;
    if (!apply) return;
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
        const color = f ? (ML.branchColor(doc, c.nodeId) || '#3D4FB8') : '#8A857A';
        el.innerHTML = `
          <div class="cm-head"><span class="cm-ava" style="background:${avaColor(c.author)}">${c.author[0]}</span><span class="cm-who">${c.author}</span><div class="flex1"></div><span class="cm-time">${ML.fmtAgo(c.time)}</span></div>
          <div class="cm-text"></div>
          <div class="cm-foot">
            ${f ? `<span class="cm-node-tag" style="color:${ML.COLOR_TEXT[color] || color};background:${color}1A"></span>` : ''}
            ${c.replies.length ? `<span class="cm-replies">${c.replies.length} 条回复</span>` : ''}
            ${c.resolved ? '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="#16806B" stroke-width="2.2" stroke-linecap="round" style="margin-left:auto"><path d="M5 12.5l4.5 4.5L19 7"/></svg>' : ''}
          </div>`;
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
    pop.innerHTML = `
      <div class="th-head">
        <span class="cm-ava" style="background:${avaColor(c.author)};width:26px;height:26px;font-size:11px">${c.author[0]}</span>
        <div class="th-info"><div class="th-who">${c.author}</div><div class="th-when">${ML.fmtAgo(c.time)} · 本地草稿</div></div>
        <span class="th-resolve">解决</span>
      </div>
      <div class="th-text"></div>
      ${c.replies.map(r => `<div class="th-reply"><span class="cm-ava" style="background:${avaColor(r.author)}">${r.author[0]}</span><div class="th-reply-txt"></div></div>`).join('')}
      <div class="th-input"><input placeholder="回复…"><span class="th-send">发送</span></div>`;
    pop.querySelector('.th-text').textContent = c.text + (f ? '' : '');
    const rEls = pop.querySelectorAll('.th-reply-txt');
    c.replies.forEach((r, i) => { rEls[i].textContent = r.text; });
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
      el.innerHTML = `<div class="txt" style="color:${st.fg}"></div><div class="meta" style="color:${st.fg}">${note.author}${note.attachedTo ? ' · 挂在 ' + note.attachedTo : ' · 未挂载'}</div>`;
      el.querySelector('.txt').textContent = note.text;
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
  let liveTimer = null, liveSec = 0, liveIdx = 0, liveNodeIdx = 0, livePaused = false;
  pn.toggleLive = function () {
    const app = ML.app;
    app.live = !app.live;
    const btn = $('#btnLive');
    btn.classList.toggle('on', app.live);
    $('#liveLabel').textContent = app.live ? '听记中' : '实时听记';
    $('#livePanel').classList.toggle('hidden', !app.live);
    if (app.live) startLive(); else stopLive();
  };

  function startLive() {
    liveSec = 0; liveIdx = 0; liveNodeIdx = 0; livePaused = false;
    $('#liveLines').innerHTML = '';
    $('#liveTags').innerHTML = '';
    $('#liveGenText').textContent = '边听边生成 · 已写入 0 个节点';
    $('#livePause').textContent = '暂停';
    $('#livePause').onclick = () => { livePaused = !livePaused; $('#livePause').textContent = livePaused ? '继续' : '暂停'; };
    liveTimer = setInterval(tickLive, 1000);
  }
  function stopLive() { clearInterval(liveTimer); liveTimer = null; }

  function tickLive() {
    if (livePaused) return;
    liveSec++;
    const h = String(Math.floor(liveSec / 3600)).padStart(2, '0');
    const m = String(Math.floor(liveSec / 60) % 60).padStart(2, '0');
    const s = String(liveSec % 60).padStart(2, '0');
    $('#liveTimer').textContent = `${h}:${m}:${s} · 本机转写 + 本地 LLM`;

    // 每 4 秒出一条转写
    if (liveSec % 4 === 1 && liveIdx < ML.ai.transcript.length) {
      const t = ML.ai.transcript[liveIdx++];
      const lines = $('#liveLines');
      lines.querySelectorAll('.live-line').forEach(l => l.classList.add('old'));
      const el = document.createElement('div');
      el.className = 'live-line';
      el.innerHTML = `<span class="live-who" style="color:${t.color}">${t.who}</span><span class="live-txt"></span>`;
      el.querySelector('.live-txt').innerHTML = '';
      el.querySelector('.live-txt').textContent = t.text;
      el.querySelector('.live-txt').insertAdjacentHTML('beforeend', '<span class="caret"></span>');
      lines.appendChild(el);
      while (lines.children.length > 2) lines.removeChild(lines.firstChild);
    }
    // 每 8 秒生成一个节点
    if (liveSec % 8 === 0 && liveNodeIdx < ML.ai.liveNodes.length) {
      const spec = ML.ai.liveNodes[liveNodeIdx++];
      const doc = ML.app.doc;
      let branch = doc.root.children.find(b => b.text.includes(spec.branch) || spec.branch.includes(b.text));
      if (!branch) { branch = ML.node(spec.branch); doc.root.children.push(branch); }
      branch.children.push(ML.node(spec.text));
      branch.collapsed = false;
      ML.commit('实时听记写入节点', { skipHistory: true });
      $('#liveGenText').textContent = `边听边生成 · 已写入 ${liveNodeIdx} 个节点`;
      const tags = $('#liveTags');
      tags.innerHTML = '';
      ML.ai.liveNodes.slice(0, liveNodeIdx).forEach(sp => {
        const t = document.createElement('span');
        t.className = 'live-tag' + (/待办/.test(sp.text) ? ' todo' : '');
        t.textContent = sp.text;
        tags.appendChild(t);
      });
      if (liveNodeIdx < ML.ai.liveNodes.length) {
        const g = document.createElement('span');
        g.className = 'live-tag gen';
        g.textContent = '生成中…';
        tags.appendChild(g);
      }
      ML.toast({ msg: '实时听记：新节点已挂到「' + spec.branch + '」', ava: '记', avaColor: '#16806B' });
    }
  }
})();
