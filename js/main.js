/* MindLocal — 主入口：应用状态、视图切换、指令面板、一句话生成、快捷键、Toast */
(function () {
  'use strict';
  const ML = window.ML;
  const $ = s => document.querySelector(s);
  const t0 = performance.now();

  // ================= 应用状态 =================
  ML.app = {
    docs: [],          // 所有文档
    doc: null,         // 当前文档
    sel: null,         // 选中节点 id
    view: 'canvas',
    tab: 'ai',
    zoom: 1,
    pan: { x: 24, y: 24 },
    inline: null,      // AI 续写建议 {nodeId, suggestions, shown}
    chat: [],          // Copilot 对话
    live: false,
    settings: { linkStyle: '手绘', librarySort: 'updated' },   // boot 里从 store 覆盖
    dirty: false,
  };

  // ================= 事件 / 提交 =================
  // 防抖保存必须记住「当时改的是哪份文档」：
  // 编辑 A 之后 600ms 内切到 B，定时器一到就会把 B 写一遍、还提前显示已保存，
  // A 的改动就这么没了。所以这里锁定 doc 引用，切文档时先把待写的刷掉。
  let saveTimer = null;
  let pendingDoc = null;

  /** 丢弃某份文档的待写入（它被删了，再写回去就是「复活」） */
  function dropPending(docId) {
    if (pendingDoc && pendingDoc.id === docId) {
      pendingDoc = null;
      clearTimeout(saveTimer);
      saveTimer = null;
    }
  }

  function flushSave() {
    clearTimeout(saveTimer);
    saveTimer = null;
    const doc = pendingDoc;
    pendingDoc = null;
    if (!doc) return Promise.resolve();
    return ML.saveDoc(doc).then(() => {
      if (!pendingDoc) { ML.app.dirty = false; updateSaveChip(); }
    }).catch(() => {
      ML.app.dirty = true;      // 写失败就保持「未保存」，别让保存状态说谎
      updateSaveChip();
    });
  }
  ML.flushSave = flushSave;

  ML.commit = function (label, opts) {
    opts = opts || {};
    const app = ML.app;
    const doc = app.doc;
    doc.updated = Date.now();
    if (!opts.skipHistory) ML.snapshotHistory(label);
    app.dirty = true;
    updateSaveChip();
    // 切到了另一份文档：先把上一份落盘，别让它被这次的定时器顶掉
    if (pendingDoc && pendingDoc !== doc) flushSave();
    pendingDoc = doc;
    clearTimeout(saveTimer);
    saveTimer = setTimeout(flushSave, 600);
    if (!opts.skipRender) ML.render();
  };

  ML.snapshotHistory = function (label) {
    const doc = ML.app.doc;
    doc.history.unshift({ time: Date.now(), label: label || '编辑', snapshot: JSON.stringify(doc.root) });
    if (doc.history.length > 20) doc.history.length = 20;
  };

  /** 落指定文档（不依赖「当前打开的是谁」） */
  ML.saveDoc = function (doc) {
    if (!doc) return Promise.resolve();
    const app = ML.app;
    const i = app.docs.findIndex(d => d.id === doc.id);
    if (i >= 0) app.docs[i] = doc;
    return ML.store.putDoc(doc)
      .catch(e => { ML.toast({ msg: '保存失败：' + (e.message || e) }); throw e; });
  };

  /** 立刻保存当前文档；失败会 reject，调用方必须处理，别对用户谎报成功 */
  ML.saveAll = function () {
    const app = ML.app;
    return ML.saveDoc(app.doc).then(() => ML.store.setCurrentId(app.doc.id));
  };

  function updateSaveChip() {
    const chip = $('#tbSaveChip');
    chip.classList.toggle('dirty', ML.app.dirty);
    $('#tbSaveText').textContent = ML.app.dirty ? '保存中…' : '已保存 ' + ML.fmtTime(Date.now());
  }

  ML.select = function (id) {
    if (ML.app.sel === id) return;
    ML.app.sel = id;
    if (ML.app.inline && ML.app.inline.nodeId !== id) ML.app.inline = null;
    ML.render();
    if (!$('#sidePanel').classList.contains('hidden')) ML.panels.renderPanel();
  };

  /** 新建文档并打开 —— 文件库、模板页、一句话生成、Ctrl+N 共用这一条路径 */
  ML.createDoc = function (opts) {
    opts = opts || {};
    const root = opts.root || ML.node(opts.rootText || '中心主题');
    const doc = ML.newDoc(opts.name || root.text || '未命名', root, opts.folder || '未分类');
    if (opts.historyLabel) doc.history.unshift({ time: Date.now(), label: opts.historyLabel, snapshot: JSON.stringify(root) });
    ML.app.docs.push(doc);
    ML.store.putDoc(doc);
    // 千万别在 openDoc 之前先把 app.doc 改掉：
    // onDocSwitch 靠「新 id ≠ 当前 id」判断是否换了文档，提前赋值会让它认为没换，
    // 撤销栈 / 听记会话 / 在途 AI 请求就都不会作废，A 的东西会漏进 B。
    ML.openDoc(doc.id);
    ML.setView('canvas');
    ML.toast({ msg: opts.msg || '已新建「' + doc.name + '」' });
    if (opts.editRoot) setTimeout(() => ML.canvas.editNode(doc.root.id), 60);
    return doc;
  };

  ML.newBlankDoc = function () {
    return ML.createDoc({ rootText: '中心主题', name: '未命名', msg: '已新建空白导图，双击中心节点改标题', editRoot: true });
  };

  // ================= 视图切换 =================
  // 两个层级：
  //   PLACES —— 应用级的「地方」，对应左侧栏
  //   DOC_VIEWS —— 当前这一张导图的三种看法，对应标题栏的分段控件
  // 之前把两者平铺在同一条侧栏里，用户根本分不清自己是在切文档还是在切视图。
  const PLACES = ['library', 'templates', 'mcp', 'sync'];
  const DOC_VIEWS = ['canvas', 'outline', 'present'];

  ML.setView = function (v) {
    const app = ML.app;
    app.view = v;
    document.querySelectorAll('[data-view-panel]').forEach(el => {
      el.classList.toggle('hidden', el.dataset.viewPanel !== v);
    });

    const inDoc = DOC_VIEWS.includes(v);
    $('#tbBack').classList.toggle('hidden', !inDoc);
    $('#tbDocViews').classList.toggle('hidden', !inDoc);
    $('#tbDocSwitch').classList.toggle('hidden', !inDoc);
    $('#tbDocStar').classList.toggle('hidden', !inDoc);

    // 侧栏高亮：在文档里时不高亮任何「地方」
    const i = PLACES.indexOf(v);
    const thumb = $('#railThumb');
    thumb.style.opacity = i < 0 ? '0' : '1';
    if (i >= 0) thumb.style.top = (v === 'sync' ? railSyncTop() : 12 + i * 56) + 'px';
    document.querySelectorAll('.rail-btn').forEach(b => b.classList.toggle('on', b.dataset.view === v));

    // 文档视图分段控件
    if (inDoc) {
      const k = DOC_VIEWS.indexOf(v);
      $('#dvInk').style.left = (3 + k * 54) + 'px';
      document.querySelectorAll('.dv-btn').forEach(b => b.classList.toggle('active', b.dataset.docview === v));
    }

    if (v === 'outline') ML.views.renderOutline();
    if (v === 'present') { ML.views.presentReset(); ML.views.renderPresent(); }
    if (v === 'library') ML.views.renderLibrary();
    if (v === 'templates') ML.views.renderTemplates();
    if (v === 'mcp') ML.views.renderMcp();
    if (v === 'sync') ML.views.renderSync();
    if (v === 'canvas') ML.render();
  };
  function railSyncTop() {
    const rail = document.querySelector('.rail');
    return rail.clientHeight - 52 - 12;
  }

  ML.render = function () {
    if (ML.app.view === 'canvas') ML.canvas.render();
    updateTitlebar();
  };

  function updateTitlebar() {
    const doc = ML.app.doc;
    $('#tbDocName').textContent = doc.name;
    $('#tbDocFolder').textContent = doc.folder || '未分类';
    $('#tbDocStar').classList.toggle('on', !!doc.starred);
  }
  ML.updateTitlebar = updateTitlebar;

  ML.renameCurrentDoc = async function () {
    const d = ML.app.doc;
    const name = prompt('重命名文档', d.name);
    if (name == null) return;
    const t = name.trim();
    if (!t || t === d.name) return;
    d.name = t;
    d.updated = Date.now();
    await ML.store.putDoc(d);
    updateTitlebar();
    ML.panels.refreshSideOutline();
    ML.toast({ msg: '已重命名为「' + t + '」' });
  };

  // ---- 文档快速切换器（Ctrl+P）----
  const switcher = {
    open() {
      palette.open();
      $('#paletteInput').placeholder = '切换文档…';
      palette.docsOnly = true;
      palette.refresh('');
    },
  };
  ML.switcher = switcher;

  // ================= 文档管理 =================
  ML.openDoc = function (id) {
    const app = ML.app;
    const doc = app.docs.find(d => d.id === id);
    if (!doc) return;
    if (pendingDoc && !app.docs.some(d => d.id === pendingDoc.id)) dropPending(pendingDoc.id);
    flushSave();                       // 切走之前先把上一份的改动落盘
    ML.panels.onDocSwitch(doc.id);     // 撤销栈 / 进行中的 AI 请求都要跟着换文档
    app.doc = doc;
    app.sel = null;
    app.inline = null;
    app.chat = [];
    ML.store.setCurrentId(id);
    ML.canvas.resetView();
    ML.render();
    ML.panels.refreshSideOutline();
    if (!$('#sidePanel').classList.contains('hidden')) ML.panels.renderPanel();
  };

  ML.deleteDoc = async function (id) {
    const app = ML.app;
    const gone = app.docs.find(d => d.id === id);
    // 顺序很关键：先把这份文档的待写入丢掉，再删。
    // 否则删完之后切换文档触发 flushSave，又把它写回数据库 —— 内存里没了，库里却还在。
    dropPending(id);
    app.docs = app.docs.filter(d => d.id !== id);
    await ML.store.deleteDoc(id);
    if (!app.docs.length) {
      const blank = ML.newDoc('未命名', ML.node('中心主题'), '未分类');
      app.docs.push(blank);
      await ML.store.putDoc(blank);
    }
    if (app.doc.id === id) ML.openDoc(app.docs[0].id);
    if (gone) ML.toast({ msg: '已删除「' + gone.name + '」', action: null });
  };

  ML.exportDoc = function () {
    const doc = ML.app.doc;
    const blob = new Blob([JSON.stringify(doc, null, 2)], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = doc.name + '.mind';
    a.click();
    URL.revokeObjectURL(a.href);
    ML.toast({ msg: '已导出 ' + doc.name + '.mind' });
  };

  // ================= Toast =================
  ML.toast = function (opt) {
    const wrap = $('#toastWrap');
    const el = document.createElement('div');
    el.className = 'toast';
    el.innerHTML = `${opt.ava ? `<span class="toast-ava" style="background:${opt.avaColor || '#D8563C'}">${opt.ava}</span>` : ''}<span class="toast-msg"></span>${opt.action ? '<span class="toast-act">查看</span>' : ''}`;
    el.querySelector('.toast-msg').textContent = opt.msg;
    if (opt.action) el.addEventListener('click', () => { opt.action(); el.remove(); });
    wrap.appendChild(el);
    setTimeout(() => el.remove(), 5100);
  };

  // ================= 指令面板 (Ctrl+K) =================
  const palette = {
    docsOnly: false,
    open() {
      $('#paletteOverlay').classList.remove('hidden');
      const input = $('#paletteInput');
      input.value = '';
      input.placeholder = '搜索指令、文档或节点…';
      palette.docsOnly = false;
      palette.refresh('');
      setTimeout(() => input.focus(), 30);
    },
    close() { $('#paletteOverlay').classList.add('hidden'); },
    isOpen() { return !$('#paletteOverlay').classList.contains('hidden'); },
    hl: 0,
    items: [],
    refresh(q) {
      const app = ML.app;
      const selFound = app.sel && ML.findNode(app.doc.root, app.sel);
      const selName = selFound ? selFound.node.text : null;
      const all = [];
      // AI 操作
      all.push({ group: 'AI 操作', icon: '重', iconCls: 'green', t: '重构' + (selName ? '「' + selName + '」' : '分支结构'), s: '保留原文，只改层级与分组', run: () => ML.panels.runAi('重构分支结构', () => ML.ai.restructure(app.doc, selFound ? selFound.node : null)) });
      all.push({ group: 'AI 操作', icon: '总', t: '总结为 5 条结论', s: '', run: () => ML.panels.runAi('总结这张图', () => ML.ai.summarize(app.doc)) });
      all.push({ group: 'AI 操作', icon: '缺', t: '找出缺失分支', s: '', run: () => ML.panels.runAi('找出缺失分支', () => ML.ai.findMissing(app.doc)) });
      all.push({ group: 'AI 操作', icon: 'M', iconCls: 'purple', t: '从 Notion 会议记录补充证据', s: '经 MCP · 需确认', run: () => ML.panels.runAi('从会议记录补充证据', () => ML.ai.conclusions(app.doc)) });
      if (selFound) all.push({ group: 'AI 操作', icon: '续', iconCls: 'green', t: 'AI 续写「' + selName + '」', s: '生成 2 个子节点建议', run: () => { ML.setView('canvas'); ML.canvas.showInline(); } });
      // 操作
      all.push({ group: '操作', icon: '新', t: '新建空白导图', s: '从一个中心主题开始', rightMono: 'Ctrl N', run: () => ML.newBlankDoc() });
      all.push({ group: '操作', icon: '新', t: '一句话生成新导图', s: '', run: () => ML.gen.open() });
      all.push({ group: '操作', icon: '节', t: '在当前节点下添加子节点', s: '没选中就挂到中心主题', rightMono: 'Insert', run: () => { ML.setView('canvas'); ML.canvas.addChild(); } });
      all.push({ group: '操作', icon: '模', t: '从模板新建', s: '需求 / 会议 / 笔记 / 头脑风暴 / 用户旅程', run: () => ML.setView('templates') });
      all.push({ group: '操作', icon: '出', t: '导出当前文档 (.mind)', s: '', run: () => ML.exportDoc() });
      all.push({ group: '操作', icon: '签', t: '新建便签', s: '', run: () => { ML.setView('canvas'); ML.canvas.addSticky(); } });
      // 跳转：视图
      [['canvas', '画布'], ['outline', '大纲'], ['present', '演示'], ['library', '文件库'], ['templates', '模板'], ['mcp', 'MCP 连接'], ['sync', '存储与同步']].forEach(([v, name]) => {
        all.push({ group: '跳转', icon: '→', t: name, s: '切换视图', run: () => ML.setView(v) });
      });
      // 跳转：文档
      app.docs.slice().sort((a, b) => b.updated - a.updated).forEach(d => {
        if (d.id === app.doc.id) return;
        all.push({
          group: '文档', icon: d.starred ? '★' : '文', iconCls: d.starred ? 'gold' : '',
          t: d.name, s: (d.folder || '未分类') + ' · ' + ML.countNodes(d.root) + ' 节点',
          rightMono: ML.fmtAgo(d.updated),
          run: () => { ML.openDoc(d.id); ML.setView('canvas'); },
        });
      });
      // 搜索节点
      if (q) {
        ML.walk(app.doc.root, n => {
          if (n.text.toLowerCase().includes(q.toLowerCase())) {
            all.push({ group: '节点', icon: '·', t: n.text, s: '定位到画布', run: () => { ML.setView('canvas'); ML.select(n.id); ML.canvas.centerNode(n.id); } });
          }
        });
      }
      const pool = palette.docsOnly ? all.filter(x => x.group === '文档') : all;
      const list = q ? pool.filter(x => (x.t + (x.s || '') + x.group).toLowerCase().includes(q.toLowerCase()) || x.group === '节点') : pool;
      palette.items = list;
      palette.hl = 0;
      palette.renderList();
    },
    renderList() {
      const wrap = $('#paletteList');
      wrap.innerHTML = '';
      let lastGroup = null;
      palette.items.forEach((item, i) => {
        if (item.group !== lastGroup) {
          lastGroup = item.group;
          const lb = document.createElement('div');
          lb.className = 'pl-label';
          lb.textContent = item.group;
          wrap.appendChild(lb);
        }
        const el = document.createElement('div');
        el.className = 'pl-item' + (i === palette.hl ? ' hl' : '');
        el.innerHTML = `<span class="pl-icon ${ML.esc(item.iconCls || '')}"></span><div class="flex1"><div class="pl-t"></div>${item.s ? '<div class="pl-s"></div>' : ''}</div>${item.right ? '<span class="pl-right"></span>' : ''}${item.rightMono ? '<span class="pl-right mono"></span>' : ''}`;
        el.querySelector('.pl-icon').textContent = item.icon;
        const rightEl = el.querySelector('.pl-right');
        if (rightEl) rightEl.textContent = item.right || item.rightMono || '';
        el.querySelector('.pl-t').textContent = item.t;
        if (item.s) el.querySelector('.pl-s').textContent = item.s;
        el.addEventListener('click', () => { palette.close(); item.run(); });
        el.addEventListener('mouseenter', () => { palette.hl = i; palette.renderList(); });
        wrap.appendChild(el);
      });
      if (!palette.items.length) wrap.innerHTML = '<div class="pl-label">没有匹配的指令或节点</div>';
    },
  };
  ML.palette = palette;

  // ================= 一句话生成 =================
  const GEN_PLACEHOLDER = '帮我梳理 Q3 思维导图工具的产品需求，覆盖调研、痛点、方案和里程碑';
  const gen = (ML.gen = {
    draft: null,
    busy: false,
    timer: null,
    lastPrompt: '',      // 上一次真正送给模型的 prompt+深度，避免重复烧 token
    open(prefill) {
      $('#genOverlay').classList.remove('hidden');
      const input = $('#genInput');
      if (prefill) input.value = prefill;
      gen.lastPrompt = '';
      gen.draft = null;
      $('#genPreviewList').innerHTML = '';
      $('#genPreviewSvg').innerHTML = '';
      $('#genMapNote').textContent = '等待生成…';
      $('#genEta').textContent = ML.ai.engine.ready ? ML.ai.engine.model : (ML.ai.engine.lastError || 'AI 未连接');
      gen.schedule(300);
      setTimeout(() => input.focus(), 30);
    },
    close() { clearTimeout(gen.timer); $('#genOverlay').classList.add('hidden'); },
    isOpen() { return !$('#genOverlay').classList.contains('hidden'); },
    prompt() { return $('#genInput').value.trim() || GEN_PLACEHOLDER; },
    depth() { return +($('#genDepth').dataset.v || 3); },

    /** 停止输入 delay 毫秒后交给模型；没连上就直接把原因写在 eta 上 */
    schedule(delay) {
      clearTimeout(gen.timer);
      if (!ML.ai.engine.ready) { $('#genEta').textContent = ML.ai.engine.lastError || 'AI 未连接'; return; }
      gen.timer = setTimeout(() => gen.regenerate(), delay == null ? 900 : delay);
    },

    async regenerate() {
      const key = gen.prompt() + '|' + gen.depth() + '|' + ($('#genTone').dataset.v || '');
      if (gen.busy || key === gen.lastPrompt) return;
      gen.busy = true;
      gen.lastPrompt = key;
      $('#genEta').textContent = ML.ai.engine.model + ' 生成中…';
      $('#genRegen').disabled = true;
      try {
        const root = await ML.ai.generate(gen.prompt(), gen.depth(), { tone: $('#genTone').dataset.v });
        // 用户在等待期间又改了输入，就丢弃这次结果
        if (key === gen.prompt() + '|' + gen.depth() + '|' + ($('#genTone').dataset.v || '')) {
          gen.draft = root;
          gen.render();
        }
      } catch (e) {
        gen.lastPrompt = '';
        $('#genEta').textContent = '模型不可用：' + (e.message || e);
      } finally {
        gen.busy = false;
        $('#genRegen').disabled = false;
      }
    },

    render() {
      if (!gen.draft) return;
      $('#genEta').textContent = gen.draft.source || ML.ai.engine.label();
      // 预览列表
      const list = $('#genPreviewList');
      list.innerHTML = '';
      const rootLi = document.createElement('div');
      rootLi.className = 'gen-li root';
      rootLi.innerHTML = `<span class="sq" style="background:#1C1B18"></span><span></span>`;
      rootLi.lastChild.textContent = gen.draft.text;
      list.appendChild(rootLi);
      gen.draft.children.forEach((b, i) => {
        const color = ML.COLORS[i % ML.COLORS.length];
        const li = document.createElement('div');
        li.className = 'gen-li';
        li.style.paddingLeft = '18px';
        li.style.color = ML.COLOR_TEXT[color] || color;
        li.innerHTML = `<span class="sq" style="background:${ML.safeColor(color)}"></span><span></span><span class="cnt">${b.children.length | 0} 项</span>`;
        li.children[1].textContent = b.text;
        list.appendChild(li);
      });
      // 预览图
      const svg = $('#genPreviewSvg');
      const n = gen.draft.children.length;
      let s = '';
      gen.draft.children.forEach((b, i) => {
        const y = 75 + (i - (n - 1) / 2) * (n > 4 ? 26 : 32);
        const color = ML.COLORS[i % ML.COLORS.length];
        s += `<path d="M66,75 C88,75 88,${y} 110,${y}" stroke="${color}" stroke-width="2" fill="none" stroke-linecap="round"/>`;
        s += `<rect x="110" y="${y - 8.5}" width="${60 + (b.text.length % 4) * 8}" height="17" rx="5" fill="${color}40"/>`;
      });
      s += `<rect x="14" y="64" width="52" height="22" rx="7" fill="#1C1B18"/>`;
      svg.innerHTML = s;
      $('#genMapNote').textContent = ML.countNodes(gen.draft) + ' 个节点 · ' + n + ' 分支';
      $('#genSaveNote').textContent = '将保存为 ~/Documents/Mind/' + gen.draft.text + '.mind';
    },
    async accept() {
      clearTimeout(gen.timer);
      // 模型还在生成就等它，别把本地骨架当成结果写进去
      if (gen.busy) {
        $('#genAccept').disabled = true;
        $('#genAccept').textContent = '等待生成…';
        while (gen.busy) await new Promise(r => setTimeout(r, 120));
        $('#genAccept').disabled = false;
        $('#genAccept').textContent = '写入画布';
      }
      if (!gen.draft) { ML.toast({ msg: '还没有可写入的草稿，请先等模型生成' }); return; }
      const source = gen.draft.source;
      delete gen.draft.source;
      gen.close();
      const doc = ML.createDoc({
        root: gen.draft, folder: 'Q3',
        historyLabel: '从一句话生成（' + (source || ML.ai.engine.label()) + '）',
        msg: '「' + gen.draft.text + '」已写入画布并保存到本机',
      });
      void doc;
    },
  });

  // ================= 演示讲稿弹层 =================
  ML.showScript = function (text) {
    $('#scriptBody').textContent = text;
    $('#scriptSub').textContent = '由 ' + ML.ai.engine.label() + ' 根据当前导图生成，可直接照读。';
    $('#scriptOverlay').classList.remove('hidden');
  };

  // ================= AI 引擎状态 =================
  ML.refreshAiStatus = function () {
    const e = ML.ai.engine;
    const badge = $('#spBadge');
    if (badge) {
      badge.textContent = e.ready ? e.model : 'AI 未连接';
      badge.classList.toggle('off', !e.ready);
      badge.title = e.ready
        ? e.provider + ' · 经后端代理调用，密钥不进浏览器'
        : (e.lastError || 'AI 未连接');
    }
    const status = $('#aiStatusDesc');
    if (status) {
      status.textContent = e.ready
        ? `${e.provider} ${e.model} · 全部 AI 能力都走云端，浏览器不加载任何本地模型`
        : `未连接：${e.lastError || '未知原因'}`;
    }
    const dot = $('#aiStatusDot');
    if (dot) dot.classList.toggle('off', !e.ready);

    const asrDesc = $('#asrDesc');
    if (asrDesc) {
      asrDesc.textContent = !window.isSecureContext
        ? '麦克风需要 https 或 localhost 环境'
        : !e.reachable
          ? '连不上后端 —— 听记转写经 serve.js 代理调硅基流动'
          : !e.asr
            ? '后端未配置 SILICONFLOW_API_KEY —— 实时听记无法转写'
            : `硅基流动 ${e.asrModel}（云端转写）` + (e.ready ? ` · 转写交给 ${e.model} 抽成节点` : ' · 但 AI 未连接，转写不会被抽成节点');
    }
  };

  // ================= 快捷键 =================
  function bindKeys() {
    document.addEventListener('keydown', e => {
      // 面板/对话框优先
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        palette.isOpen() ? palette.close() : palette.open();
        return;
      }
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'p') {
        e.preventDefault();
        palette.isOpen() ? palette.close() : ML.switcher.open();
        return;
      }
      // Ctrl/Cmd+N 新建空白导图；加 Shift 走一句话生成
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'n') {
        e.preventDefault();
        palette.close(); gen.close();
        e.shiftKey ? gen.open() : ML.newBlankDoc();
        return;
      }
      if (palette.isOpen()) {
        if (e.key === 'Escape') palette.close();
        else if (e.key === 'ArrowDown') { e.preventDefault(); palette.hl = Math.min(palette.items.length - 1, palette.hl + 1); palette.renderList(); }
        else if (e.key === 'ArrowUp') { e.preventDefault(); palette.hl = Math.max(0, palette.hl - 1); palette.renderList(); }
        else if (e.key === 'Enter') {
          const item = palette.items[palette.hl];
          if (item) { palette.close(); item.run(); }
        }
        return;
      }
      if (gen.isOpen()) {
        if (e.key === 'Escape') gen.close();
        if (e.key === 'Enter' && e.target.id === 'genInput') { gen.lastPrompt = ''; gen.regenerate(); }
        return;
      }
      if (e.target.tagName === 'INPUT' || e.target.isContentEditable) return;

      const app = ML.app;
      if (app.view === 'present') {
        if (e.key === 'ArrowRight' || e.key === ' ' || e.key === 'PageDown') { e.preventDefault(); ML.views.presentNext(); }
        if (e.key === 'ArrowLeft' || e.key === 'PageUp') { e.preventDefault(); ML.views.presentPrev(); }
        if (e.key === 'Escape') ML.setView('canvas');
        return;
      }
      if (app.view !== 'canvas') {
        if (e.key === 'Escape') ML.setView('canvas');
        return;
      }
      // 画布快捷键
      if (e.key === 'Tab') {
        e.preventDefault();
        if (app.inline && app.inline.shown) ML.canvas.acceptInline();
        else if (app.sel) {
          const f = ML.findNode(app.doc.root, app.sel);
          if (f && f.depth > 0) ML.canvas.showInline();
          else ML.canvas.addChild();
        }
        return;
      }
      if (e.key === 'Enter' && app.sel) { e.preventDefault(); ML.canvas.addSibling(); return; }
      if (e.key === 'Insert' && app.sel) { e.preventDefault(); ML.canvas.addChild(); return; }
      if ((e.key === 'Delete' || e.key === 'Backspace') && app.sel) { e.preventDefault(); ML.canvas.deleteNode(); return; }
      if (e.key === 'F2' && app.sel) { e.preventDefault(); ML.canvas.editNode(app.sel); return; }
      if (e.key === 'Escape') {
        if (app.inline) ML.canvas.dismissInline();
        else if (app.sel) ML.select(null);
        return;
      }
      if (e.key.toLowerCase() === 'n' && !e.ctrlKey && !e.metaKey) { ML.canvas.addSticky(); return; }
      if (e.key.toLowerCase() === 'c' && !e.ctrlKey && !e.metaKey && app.sel) { ML.panels.newCommentOnSel(); return; }
      if ((e.ctrlKey || e.metaKey) && e.key === '0') { e.preventDefault(); ML.canvas.resetView(); return; }
      if ((e.ctrlKey || e.metaKey) && e.key === 's') {
        e.preventDefault();
        // 先别急着说「已保存」——写盘可能因为配额满、隐私模式等直接失败
        ML.saveAll().then(() => {
          app.dirty = false;
          updateSaveChip();
          ML.toast({ msg: '已保存' });
        }).catch(err => {
          app.dirty = true;
          updateSaveChip();
          ML.toast({ msg: '保存失败：' + (err && err.message ? err.message : err) + '，请导出备份' });
        });
        return;
      }
      if ((e.ctrlKey || e.metaKey) && e.key === 'e') { e.preventDefault(); ML.exportDoc(); return; }
    });
  }

  // ================= 启动 =================
  async function boot() {
    const app = ML.app;
    await ML.store.init();
    app.settings = await ML.store.loadSettings();
    app.docs = await ML.store.loadDocs();
    if (!app.docs.length) {
      app.docs = [ML.sampleDoc()];
      const meeting = ML.newDoc('7/22 团队周会', ML.TEMPLATES[1].make(), '会议');
      meeting.root.text = '7/22 团队周会';
      meeting.updated = Date.now() - 86400e3;
      const cls = ML.newDoc('认知心理学 第 4 章', ML.TEMPLATES[2].make(), '课程笔记');
      cls.root.text = '认知心理学 第 4 章';
      cls.updated = Date.now() - 3 * 86400e3;
      app.docs.push(meeting, cls);
      await ML.store.putDocs(app.docs);
    }
    const curId = await ML.store.getCurrentId();
    app.doc = app.docs.find(d => d.id === curId) || app.docs[0];

    ML.canvas.init();
    ML.panels.init();
    ML.views.initLibrary();
    ML.views.initSync();

    // 导航
    document.querySelectorAll('.rail-btn').forEach(btn => {
      btn.addEventListener('click', () => ML.setView(btn.dataset.view));
    });
    // 工具栏
    $('#btnPalette').addEventListener('click', () => palette.open());
    $('#btnGen').addEventListener('click', () => gen.open());
    $('#btnLive').addEventListener('click', () => ML.panels.toggleLive());
    $('#zoomChip').addEventListener('click', () => ML.canvas.resetView());
    $('#linkStyleChip').addEventListener('click', () => {
      const styles = ['手绘', '直线', '折线'];
      const s = ML.app.settings;
      s.linkStyle = styles[(styles.indexOf(s.linkStyle) + 1) % styles.length];
      ML.store.saveSettings(s);
      $('#linkStyleLabel').textContent = s.linkStyle;
      ML.render();
    });
    $('#linkStyleLabel').textContent = app.settings.linkStyle;
    document.querySelectorAll('.tool-btn').forEach(b => b.addEventListener('click', () => {
      document.querySelectorAll('.tool-btn').forEach(x => x.classList.toggle('active', x === b));
      setTimeout(() => { document.querySelectorAll('.tool-btn').forEach((x, i) => x.classList.toggle('active', i === 0)); }, 400);
    }));
    // 指令面板输入
    $('#paletteInput').addEventListener('input', e => palette.refresh(e.target.value.trim()));
    $('#paletteOverlay').addEventListener('mousedown', e => { if (e.target.id === 'paletteOverlay') palette.close(); });
    // 一句话生成
    $('#genInput').addEventListener('input', () => gen.schedule());
    $('#genRegen').addEventListener('click', () => { gen.lastPrompt = ''; gen.regenerate(); });
    $('#genAccept').addEventListener('click', () => gen.accept());
    $('#genOverlay').addEventListener('mousedown', e => { if (e.target.id === 'genOverlay') gen.close(); });
    $('#genDepth').addEventListener('click', () => {
      const el = $('#genDepth');
      const v = (+el.dataset.v % 4) + 2; // 2..5 循环: 3->4->5->2
      el.dataset.v = v > 5 ? 2 : v;
      el.textContent = '深度 ' + el.dataset.v + ' 层';
      gen.schedule(200);
    });
    $('#genTone').addEventListener('click', () => {
      const el = $('#genTone');
      const TONES = ['简洁', '详细', '专业', '轻松'];
      el.dataset.v = TONES[(TONES.indexOf(el.dataset.v) + 1) % TONES.length];
      el.textContent = '语气 ' + el.dataset.v;
      gen.schedule(200);
    });
    $('#brandHome').addEventListener('click', () => ML.setView('library'));
    $('#tbBack').addEventListener('click', () => ML.setView('library'));
    document.querySelectorAll('.dv-btn').forEach(b => {
      b.addEventListener('click', () => ML.setView(b.dataset.docview));
    });
    $('#tbDocSwitch').addEventListener('click', () => ML.switcher.open());
    $('#tbDocSwitch').addEventListener('dblclick', () => ML.renameCurrentDoc());
    $('#tbDocStar').addEventListener('click', async () => {
      const d = ML.app.doc;
      d.starred = !d.starred;
      await ML.store.putDoc(d);
      updateTitlebar();
      ML.toast({ msg: d.starred ? '已收藏「' + d.name + '」' : '已取消收藏' });
    });
    $('#scriptClose').addEventListener('click', () => $('#scriptOverlay').classList.add('hidden'));
    $('#scriptOverlay').addEventListener('mousedown', e => { if (e.target.id === 'scriptOverlay') $('#scriptOverlay').classList.add('hidden'); });
    $('#scriptCopy').addEventListener('click', () => {
      navigator.clipboard.writeText($('#scriptBody').textContent)
        .then(() => ML.toast({ msg: '讲稿已复制到剪贴板' }))
        .catch(() => ML.toast({ msg: '复制失败，请手动选择文本' }));
    });
    $('#btnAsrCheck').addEventListener('click', async () => {
      await ML.ai.engine.probe();
      ML.refreshAiStatus();
      const ok = ML.ai.engine.asr && window.isSecureContext && !!navigator.mediaDevices;
      ML.toast({ msg: ok ? '语音识别可用，点工具栏「实时听记」开始' : $('#asrDesc').textContent });
    });
    $('#pbNext').addEventListener('click', () => ML.views.presentNext());
    $('#pbPrev').addEventListener('click', () => ML.views.presentPrev());
    $('#pbScript').addEventListener('click', async () => {
      const btn = $('#pbScript');
      const label = btn.textContent;
      btn.textContent = '生成中…'; btn.disabled = true;
      try {
        const text = await ML.ai.script(ML.app.doc);
        ML.showScript(text);
      } catch (e) {
        ML.toast({ msg: '讲稿生成失败：' + (e.message || e) });
      } finally { btn.textContent = label; btn.disabled = false; }
    });

    bindKeys();

    // 默认落在文件库：先让用户看到自己有哪些图，再决定打开哪张。
    // 一进来就甩一张画布，用户不知道自己在哪、也不知道还有别的文档。
    const urlView = new URLSearchParams(location.search).get('view');
    ML.setView(PLACES.concat(DOC_VIEWS).includes(urlView) ? urlView : 'library');
    ML.canvas.resetView();
    ML.panels.refreshSideOutline();
    updateSaveChip();
    updateTitlebar();
    // 默认打开协作面板（与设计稿一致）
    ML.panels.togglePanel(true);

    if (ML.store.degraded) {
      ML.toast({ msg: '存储降级：' + ML.store.degraded, ava: '!', avaColor: '#D8563C' });
    }
    if (ML.store.migrated) {
      ML.toast({ msg: `已从旧版存储迁移 ${ML.store.migrated} 个文档`, ava: 'M', avaColor: '#16806B' });
    }
    ML.bootMs = Math.round(performance.now() - t0);
    ML.refreshAiStatus();
    // 探测服务端是否接了模型 —— 不阻塞启动，探完再刷新状态标识
    ML.ai.engine.probe().then(e => {
      ML.refreshAiStatus();
      ML.toast(e.ready
        ? { msg: '已接入 ' + e.provider + ' ' + e.model + ' · 密钥只在后端', ava: 'AI', avaColor: '#3D4FB8' }
        : { msg: 'AI 未连接：' + (e.lastError || '未知原因'), ava: '!', avaColor: '#D8563C' });
    });
    setTimeout(() => ML.toast({ msg: '欢迎使用 MindLocal — 文档存在这台浏览器里', ava: 'M', avaColor: '#16806B' }), 600);

    window.addEventListener('resize', () => { if (ML.app.view === 'canvas') ML.render(); });
    // 关标签页/刷新前把没落盘的改动同步写掉
    window.addEventListener('beforeunload', () => { if (pendingDoc) { flushSave(); } });
    document.addEventListener('visibilitychange', () => { if (document.hidden && pendingDoc) flushSave(); });
  }

  document.readyState === 'loading' ? document.addEventListener('DOMContentLoaded', boot) : boot();
})();
