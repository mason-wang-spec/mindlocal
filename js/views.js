/* MindLocal — 其余视图：大纲、演示、文件库、模板、MCP、同步设置 */
(function () {
  'use strict';
  const ML = window.ML;
  const $ = s => document.querySelector(s);
  const vw = (ML.views = {});

  // ================= 大纲视图 =================
  vw.renderOutline = function () {
    const doc = ML.app.doc;
    const list = $('#outlineList');
    list.innerHTML = '';
    const rows = [];
    ML.walk(doc.root, (node, depth) => {
      rows.push({ node, depth });
    });
    rows.forEach(({ node, depth }, ri) => {
      const row = document.createElement('div');
      row.className = 'ol-row ' + (depth === 0 ? 'ol-d0' : depth === 1 ? 'ol-d1' : 'ol-dn');
      row.style.paddingLeft = (12 + depth * 26) + 'px';
      const color = depth === 0 ? '#1C1B18' : (ML.branchColor(doc, node.id) || '#C6BFB1');
      const sq = document.createElement('span');
      sq.className = 'sq';
      if (depth <= 1) sq.style.background = color;
      row.appendChild(sq);
      const input = document.createElement('input');
      input.value = node.text;
      row.appendChild(input);
      if (depth === 1 && node.collapsed && node.children.length) {
        const hint = document.createElement('span');
        hint.style.cssText = 'font:400 11px/1 var(--sans);color:#8A857A;white-space:nowrap';
        hint.textContent = node.children.length + ' 项已折叠';
        row.appendChild(hint);
      }
      input.addEventListener('focus', () => { row.classList.add('focus'); ML.app.sel = node.id; });
      input.addEventListener('blur', () => {
        row.classList.remove('focus');
        const t = input.value.trim();
        if (t && t !== node.text) { node.text = t; ML.commit('大纲编辑', { skipRender: true }); }
      });
      input.addEventListener('keydown', e => {
        e.stopPropagation();
        // Ctrl/Cmd+Enter 必须先判：否则会被下面的普通 Enter 分支吃掉，
        // 结果只新增一个空条目，AI 补全根本不触发
        if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
          e.preventDefault();
          if (input.dataset.aiBusy) return;
          input.dataset.aiBusy = '1';
          const docId = doc.id;      // 结果回来时必须还是这份文档
          ML.toast({ msg: '正在为「' + node.text + '」补全下一层…', ava: 'AI', avaColor: '#3D4FB8' });
          ML.ai.suggestChildren(node, doc).then(sugg => {
            if (ML.app.doc.id !== docId) {
              // 等待期间用户换了文档：改 A 却对 B commit，会把 B 的历史和保存都带歪
              ML.toast({ msg: '已切换文档，上一份的补全结果已丢弃' });
              return;
            }
            sugg.forEach(t => node.children.push(ML.node(t)));
            node.collapsed = false;
            ML.commit('AI 补全下一层', { skipRender: true });
            vw.renderOutline();
            ML.toast({ msg: 'AI 已为「' + node.text + '」补全 ' + sugg.length + ' 项' });
          }).catch(err => ML.toast({ msg: '补全失败：' + (err.message || err) }))
            .then(() => { delete input.dataset.aiBusy; });   // 失败也要解锁，否则这一行再也点不动
          return;
        }
        if (e.key === 'Enter') {
          e.preventDefault();
          input.blur();
          const f = ML.findNode(doc.root, node.id);
          if (f && f.parent) {
            const nn = ML.node('新条目');
            f.parent.children.splice(f.parent.children.indexOf(node) + 1, 0, nn);
            ML.app.sel = nn.id;
          } else {
            const nn = ML.node('新分支');
            doc.root.children.push(nn);
            ML.app.sel = nn.id;
          }
          ML.commit('大纲新增条目', { skipRender: true });
          vw.renderOutline();
          focusRowById(ML.app.sel);
        } else if (e.key === 'Tab') {
          e.preventDefault();
          input.blur();
          const f = ML.findNode(doc.root, node.id);
          if (!f || !f.parent) return;
          const sibs = f.parent.children;
          const idx = sibs.indexOf(node);
          if (e.shiftKey) {
            // 反缩进：升级为父节点的兄弟
            const gp = ML.findNode(doc.root, f.parent.id);
            if (gp && gp.parent) {
              sibs.splice(idx, 1);
              gp.parent.children.splice(gp.parent.children.indexOf(f.parent) + 1, 0, node);
            }
          } else {
            // 缩进：变成上一个兄弟的子节点
            if (idx > 0) {
              const prev = sibs[idx - 1];
              sibs.splice(idx, 1);
              prev.collapsed = false;
              prev.children.push(node);
            }
          }
          ML.commit('大纲调整层级', { skipRender: true });
          vw.renderOutline();
          focusRowById(node.id);
        } else if (e.key === 'Backspace' && !input.value) {
          e.preventDefault();
          const f = ML.findNode(doc.root, node.id);
          if (f && f.parent && !node.children.length) {
            f.parent.children = f.parent.children.filter(c => c.id !== node.id);
            ML.commit('大纲删除条目', { skipRender: true });
            vw.renderOutline();
          }
        }
      });
      list.appendChild(row);
      row.dataset.id = node.id;
      void ri;
    });
  };
  function focusRowById(id) {
    const row = document.querySelector(`.ol-row[data-id="${id}"] input`);
    if (row) { row.focus(); row.select(); }
  }

  // ================= 演示视图 =================
  let slideIdx = 0;
  vw.renderPresent = function () {
    const doc = ML.app.doc;
    const slides = buildSlides(doc);
    if (slideIdx >= slides.length) slideIdx = 0;
    const s = slides[slideIdx];
    const stage = $('#presentStage');
    stage.innerHTML = `
      <div class="ps-kicker"><span class="ps-tick" style="background:${s.color}"></span><span class="ps-crumb"></span></div>
      <div class="ps-title"></div>
      <div class="ps-items">${s.items.map((it, i) => `
        <div class="ps-item" style="animation-delay:${i * 0.08}s"><span class="ps-idx">${String(i + 1).padStart(2, '0')}</span><div><div class="ps-item-t"></div>${it.sub ? '<div class="ps-item-s"></div>' : ''}</div></div>`).join('')}
      </div>`;
    stage.querySelector('.ps-crumb').textContent = s.crumb;
    stage.querySelector('.ps-title').textContent = s.title;
    const tEls = stage.querySelectorAll('.ps-item-t'), sEls = stage.querySelectorAll('.ps-item-s');
    let si = 0;
    s.items.forEach((it, i) => { tEls[i].textContent = it.title; if (it.sub) { sEls[si++].textContent = it.sub; } });
    $('#pbCount').textContent = (slideIdx + 1) + ' / ' + slides.length;
  };
  function buildSlides(doc) {
    const slides = [{
      color: '#FFFDF8',
      crumb: '概览',
      title: doc.root.text,
      items: doc.root.children.map(b => ({ title: b.text, sub: (ML.countNodes(b) - 1) + ' 个节点' })),
    }];
    doc.root.children.forEach((b, i) => {
      slides.push({
        color: b.color || ML.COLORS[i % ML.COLORS.length],
        crumb: doc.root.text + ' · 分支 ' + (i + 1) + '/' + doc.root.children.length,
        title: b.text,
        items: b.children.length ? b.children.map(c => ({
          title: c.text,
          sub: c.children.length ? c.children.map(x => x.text).join(' · ') : '',
        })) : [{ title: '（此分支暂无内容）', sub: '' }],
      });
    });
    return slides;
  }
  vw.presentNext = function () { slideIdx++; vw.renderPresent(); };
  vw.presentPrev = function () { slideIdx = Math.max(0, slideIdx - 1); vw.renderPresent(); };
  vw.presentReset = function () { slideIdx = 0; };

  // ================= 文件库 =================
  let libFolder = null; // null = 全部；'★' = 收藏
  let libQuery = '';

  const folderOf = d => d.folder || '未分类';
  const nodeCount = d => ML.countNodes(d.root);

  /** 文件夹列表 = 文档里出现过的 + 用户手动建的空文件夹 */
  function allFolders() {
    const set = new Set(ML.app.docs.map(folderOf));
    (ML.app.settings.folders || []).forEach(f => set.add(f));
    return [...set].sort((a, b) => a.localeCompare(b, 'zh'));
  }

  function saveFolders(list) {
    ML.app.settings.folders = list;
    ML.store.saveSettings(ML.app.settings);
  }

  vw.renderLibrary = function () {
    const app = ML.app;

    // ---- 侧栏文件夹树 ----
    const counts = {};
    app.docs.forEach(d => { counts[folderOf(d)] = (counts[folderOf(d)] || 0) + 1; });
    const tree = $('#libTree');
    tree.innerHTML = '';

    const mkItem = (name, cnt, active, opts) => {
      const el = document.createElement('div');
      el.className = 'lib-item' + (active ? ' active' : '');
      if (opts && opts.indent) el.style.paddingLeft = opts.indent + 'px';
      const icon = opts && opts.icon
        ? opts.icon
        : `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="${active ? '#3D4FB8' : '#8A857A'}" stroke-width="1.8" stroke-linecap="round"><path d="M4 7.5A2 2 0 016 5.5h3.6l1.8 2.2H18a2 2 0 012 2v7.3a2 2 0 01-2 2H6a2 2 0 01-2-2z"/></svg>`;
      el.innerHTML = icon + '<span class="f-name"></span>' + (cnt != null ? `<span class="cnt">${cnt}</span>` : '');
      el.querySelector('.f-name').textContent = name;
      return el;
    };

    const all = mkItem('全部文档', app.docs.length, libFolder === null);
    all.addEventListener('click', () => { libFolder = null; vw.renderLibrary(); });
    tree.appendChild(all);

    const starCount = app.docs.filter(d => d.starred).length;
    const star = mkItem('收藏', starCount, libFolder === '★', {
      icon: `<svg width="14" height="14" viewBox="0 0 24 24" fill="${libFolder === '★' ? '#B8801E' : 'none'}" stroke="${libFolder === '★' ? '#B8801E' : '#8A857A'}" stroke-width="1.8" stroke-linejoin="round"><path d="M12 3.6l2.6 5.4 5.9.8-4.3 4.1 1 5.9-5.2-2.8-5.2 2.8 1-5.9L3.5 9.8l5.9-.8z"/></svg>`,
    });
    star.addEventListener('click', () => { libFolder = '★'; vw.renderLibrary(); });
    tree.appendChild(star);

    allFolders().forEach(f => {
      const el = mkItem(f, counts[f] || 0, libFolder === f, { indent: 22 });
      el.addEventListener('click', () => { libFolder = f; vw.renderLibrary(); });
      el.addEventListener('contextmenu', e => { e.preventDefault(); folderMenu(e, f); });
      tree.appendChild(el);
    });

    $('#libDisk').textContent = `${app.docs.length} 个文档 · ${(JSON.stringify(app.docs).length / 1024).toFixed(0)} KB`;
    $('#libPath').textContent = libFolder === '★' ? '收藏' : (libFolder || '全部文档');

    // ---- 筛选 / 搜索 / 排序 ----
    let docs = app.docs.filter(d =>
      libFolder === null ? true : libFolder === '★' ? d.starred : folderOf(d) === libFolder);

    if (libQuery) {
      const q = libQuery.toLowerCase();
      docs = docs.map(d => {
        let hits = 0, first = '';
        if (d.name.toLowerCase().includes(q)) hits++;
        ML.walk(d.root, n => {
          if (n.text.toLowerCase().includes(q)) { hits++; if (!first) first = n.text; }
        });
        return { d, hits, first };
      }).filter(x => x.hits).sort((a, b) => b.hits - a.hits).map(x => Object.assign(x.d, { __hit: x.first }));
    }

    const sort = ML.app.settings.librarySort || 'updated';
    const cmp = {
      updated: (a, b) => b.updated - a.updated,
      created: (a, b) => (b.created || 0) - (a.created || 0),
      name: (a, b) => a.name.localeCompare(b.name, 'zh'),
      size: (a, b) => nodeCount(b) - nodeCount(a),
    }[sort] || ((a, b) => b.updated - a.updated);
    if (!libQuery) docs.sort(cmp);
    $('#libSort').value = sort;
    $('#libCount').textContent = docs.length ? `${docs.length} 个` : '';

    // ---- 卡片 ----
    const grid = $('#libGrid');
    grid.innerHTML = '';
    docs.forEach(d => {
      const card = document.createElement('div');
      card.className = 'lib-card' + (d.id === app.doc.id ? ' current' : '');
      card.innerHTML = `<div class="lib-thumb">${thumbSvg(d)}</div>
        <div class="lib-info"><div class="lib-name"></div>
        <div class="lib-meta"><span class="dot-g2"></span><span class="lib-sub"></span></div></div>
        <button class="lib-card-star${d.starred ? ' on' : ''}" title="收藏"><svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"><path d="M12 3.6l2.6 5.4 5.9.8-4.3 4.1 1 5.9-5.2-2.8-5.2 2.8 1-5.9L3.5 9.8l5.9-.8z"/></svg></button>
        <button class="lib-card-menu" title="更多"><svg width="13" height="13" viewBox="0 0 24 24" fill="currentColor"><circle cx="5" cy="12" r="1.7"/><circle cx="12" cy="12" r="1.7"/><circle cx="19" cy="12" r="1.7"/></svg></button>`;
      card.querySelector('.lib-name').textContent = d.name;
      card.querySelector('.lib-sub').textContent = d.__hit
        ? '命中：' + d.__hit.slice(0, 18)
        : `${ML.fmtAgo(d.updated)} · ${nodeCount(d)} 节点 · ${folderOf(d)}`;
      delete d.__hit;

      card.addEventListener('click', e => {
        if (e.target.closest('.lib-card-menu,.lib-card-star')) return;
        ML.openDoc(d.id);
        ML.setView('canvas');
      });
      card.querySelector('.lib-card-star').addEventListener('click', e => {
        e.stopPropagation();
        d.starred = !d.starred;
        ML.store.putDoc(d);
        vw.renderLibrary();
      });
      card.querySelector('.lib-card-menu').addEventListener('click', e => { e.stopPropagation(); docMenu(e, d); });
      card.addEventListener('contextmenu', e => { e.preventDefault(); docMenu(e, d); });
      grid.appendChild(card);
    });

    if (!docs.length) {
      grid.innerHTML = `<div class="lib-empty">${libQuery ? '没有匹配的文档' : '这里还没有文档'}<br><span>点右上角「新建空白」或「一句话生成」开始</span></div>`;
    }
  };

  // ---- 右键 / 更多菜单 ----
  function openMenu(ev, items) {
    document.querySelectorAll('.ctx-menu').forEach(m => m.remove());
    const m = document.createElement('div');
    m.className = 'ctx-menu';
    items.forEach(it => {
      if (it === '-') { const d = document.createElement('div'); d.className = 'ctx-sep'; m.appendChild(d); return; }
      const el = document.createElement('div');
      el.className = 'ctx-item' + (it.danger ? ' danger' : '');
      el.textContent = it.label;
      el.addEventListener('click', () => { m.remove(); it.run(); });
      m.appendChild(el);
    });
    document.body.appendChild(m);
    const r = m.getBoundingClientRect();
    m.style.left = Math.min(ev.clientX, innerWidth - r.width - 8) + 'px';
    m.style.top = Math.min(ev.clientY, innerHeight - r.height - 8) + 'px';
    const close = e => { if (!m.contains(e.target)) { m.remove(); document.removeEventListener('mousedown', close); } };
    setTimeout(() => document.addEventListener('mousedown', close), 0);
  }

  function docMenu(ev, d) {
    openMenu(ev, [
      { label: '打开', run: () => { ML.openDoc(d.id); ML.setView('canvas'); } },
      { label: '重命名…', run: () => renameDoc(d) },
      { label: d.starred ? '取消收藏' : '收藏', run: () => { d.starred = !d.starred; ML.store.putDoc(d); vw.renderLibrary(); } },
      { label: '创建副本', run: () => duplicateDoc(d) },
      { label: '移动到…', run: () => moveDoc(ev, d) },
      '-',
      { label: '导出 .mind', run: () => exportOne(d) },
      { label: '删除', danger: true, run: () => removeDoc(d) },
    ]);
  }

  function folderMenu(ev, f) {
    openMenu(ev, [
      { label: '重命名文件夹…', run: () => renameFolder(f) },
      { label: '删除文件夹', danger: true, run: () => deleteFolder(f) },
    ]);
  }

  async function renameDoc(d) {
    const name = prompt('重命名文档', d.name);
    if (name == null) return;
    const t = name.trim();
    if (!t || t === d.name) return;
    d.name = t;
    d.updated = Date.now();
    await ML.store.putDoc(d);
    if (ML.app.doc.id === d.id) ML.render();
    vw.renderLibrary();
    ML.toast({ msg: '已重命名为「' + t + '」' });
  }

  async function duplicateDoc(d) {
    const copy = JSON.parse(JSON.stringify(d));
    copy.id = ML.uid();
    copy.name = d.name + ' 副本';
    copy.created = copy.updated = Date.now();
    copy.starred = false;
    // 节点 id 必须重新生成，否则两份文档 id 撞车
    ML.walk(copy.root, n => { n.id = ML.uid(); });
    copy.comments = [];
    copy.history = [];
    ML.app.docs.push(copy);
    await ML.store.putDoc(copy);
    vw.renderLibrary();
    ML.toast({ msg: '已创建副本「' + copy.name + '」' });
  }

  function moveDoc(ev, d) {
    const items = allFolders().filter(f => f !== folderOf(d)).map(f => ({
      label: f,
      run: async () => { d.folder = f; d.updated = Date.now(); await ML.store.putDoc(d); vw.renderLibrary(); ML.toast({ msg: `已移到「${f}」` }); },
    }));
    items.push('-', {
      label: '新建文件夹…',
      run: async () => {
        const f = (prompt('新文件夹名称') || '').trim();
        if (!f) return;
        saveFolders([...new Set([...(ML.app.settings.folders || []), f])]);
        d.folder = f; d.updated = Date.now();
        await ML.store.putDoc(d);
        vw.renderLibrary();
      },
    });
    openMenu(ev, items);
  }

  function exportOne(d) {
    const blob = new Blob([JSON.stringify(d, null, 2)], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = d.name + '.mind';
    a.click();
    URL.revokeObjectURL(a.href);
  }

  async function removeDoc(d) {
    if (!confirm(`删除「${d.name}」？\n它有 ${nodeCount(d)} 个节点，删除后无法恢复。`)) return;
    await ML.deleteDoc(d.id);
    vw.renderLibrary();
  }

  async function renameFolder(f) {
    const name = (prompt('重命名文件夹', f) || '').trim();
    if (!name || name === f) return;
    const moved = ML.app.docs.filter(d => folderOf(d) === f);
    moved.forEach(d => { d.folder = name; });
    await ML.store.putDocs(moved);
    saveFolders(allFolders().map(x => (x === f ? name : x)));
    if (libFolder === f) libFolder = name;
    vw.renderLibrary();
    ML.toast({ msg: `文件夹已改名为「${name}」，${moved.length} 个文档已跟随` });
  }

  async function deleteFolder(f) {
    const inside = ML.app.docs.filter(d => folderOf(d) === f);
    if (inside.length && !confirm(`删除文件夹「${f}」？\n里面 ${inside.length} 个文档会移到「未分类」，不会被删除。`)) return;
    inside.forEach(d => { d.folder = '未分类'; });
    if (inside.length) await ML.store.putDocs(inside);
    saveFolders((ML.app.settings.folders || []).filter(x => x !== f));
    if (libFolder === f) libFolder = null;
    vw.renderLibrary();
  }

  function thumbSvg(doc) {
    // 迷你缩略图：根 + 一级分支
    const branches = doc.root.children.slice(0, 4);
    const cy = 52;
    let s = `<svg width="100%" height="104" viewBox="0 0 220 104" fill="none" stroke-linecap="round">`;
    branches.forEach((b, i) => {
      const n = branches.length;
      const y = cy + (i - (n - 1) / 2) * (n > 3 ? 21 : 26);
      const color = b.color || ML.COLORS[i % ML.COLORS.length];
      s += `<path d="M52,${cy} C70,${cy} 70,${y} 88,${y}" stroke="${color}" stroke-width="2"/>`;
      s += `<rect x="88" y="${y - 7}" width="${40 + (b.text.length % 3) * 10}" height="14" rx="4" fill="${color}40"/>`;
    });
    s += `<rect x="14" y="${cy - 8}" width="38" height="16" rx="5" fill="#1C1B18"/></svg>`;
    return s;
  }

  // 供自动化测试直接驱动（生产路径走右键菜单）
  vw.__renameDoc = renameDoc; vw.__duplicateDoc = duplicateDoc; vw.__removeDoc = removeDoc;

  vw.initLibrary = function () {
    $('#libSearch').addEventListener('input', e => { libQuery = e.target.value.trim(); vw.renderLibrary(); });
    $('#btnLibNew').addEventListener('click', () => ML.gen.open());
    $('#btnLibBlank').addEventListener('click', () => ML.newBlankDoc());
    $('#libSort').addEventListener('change', e => {
      ML.app.settings.librarySort = e.target.value;
      ML.store.saveSettings(ML.app.settings);
      vw.renderLibrary();
    });
    $('#btnNewFolder').addEventListener('click', () => {
      const f = (prompt('新文件夹名称') || '').trim();
      if (!f) return;
      saveFolders([...new Set([...(ML.app.settings.folders || []), f])]);
      libFolder = f;
      vw.renderLibrary();
    });
    $('#btnImport').addEventListener('click', () => $('#fileImport').click());
    $('#fileImport').addEventListener('change', e => {
      const file = e.target.files[0];
      if (!file) return;
      const reader = new FileReader();
      reader.onload = () => {
        try {
          // 文件完全不可信：逐字段重建，别把原始 JSON 直接塞进文库
          const doc = ML.sanitizeDoc(JSON.parse(reader.result), file.name.replace(/\.(mind|json)$/, ''));
          ML.app.docs.push(doc);
          ML.store.putDoc(doc);
          ML.openDoc(doc.id);
          ML.setView('canvas');
          ML.toast({ msg: '已导入「' + doc.name + '」' });
        } catch (err) { alert('导入失败：' + err.message); }
      };
      reader.readAsText(file);
      e.target.value = '';
    });
  };

  // ================= 模板 =================
  vw.renderTemplates = function () {
    const grid = $('#tplGrid');
    grid.innerHTML = '';
    ML.TEMPLATES.forEach(t => {
      const card = document.createElement('div');
      card.className = 'tpl-card';
      card.innerHTML = tplThumb(t) + `<div><div class="tpl-name">${ML.esc(t.name)}</div><div class="tpl-desc">${ML.esc(t.desc)}</div></div>`;
      card.addEventListener('click', () => {
        ML.createDoc({ root: t.make(), folder: '模板', msg: '已从「' + t.name + '」模板创建' });
      });
      grid.appendChild(card);
    });
    const blank = document.createElement('div');
    blank.className = 'tpl-card tpl-blank';
    blank.innerHTML = `<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="#6E6A60" stroke-width="1.8" stroke-linecap="round"><path d="M12 5v14M5 12h14"/></svg><div class="tpl-name">空白画布</div>`;
    blank.addEventListener('click', () => ML.newBlankDoc());
    grid.appendChild(blank);
  };
  function tplThumb(t) {
    const c = t.color;
    return `<svg width="100%" height="96" viewBox="0 0 300 96" fill="none" stroke-linecap="round">
      <path d="M60,48 C90,48 90,20 120,20M60,48 C90,48 90,48 120,48M60,48 C90,48 90,76 120,76" stroke="${c}" stroke-width="2.2"/>
      <rect x="16" y="38" width="44" height="20" rx="6" fill="#1C1B18"/>
      <rect x="120" y="12" width="72" height="16" rx="5" fill="${c}38"/>
      <rect x="120" y="40" width="88" height="16" rx="5" fill="${c}38"/>
      <rect x="120" y="68" width="64" height="16" rx="5" fill="${c}38"/></svg>`;
  }

  // ================= MCP =================
  const MCP_SERVERS = [
    { key: 'filesystem', name: '本地文件 · filesystem', desc: '~/Documents/Mind · 只读', icon: 'fs', color: '#16806B' },
    { key: 'linear', name: 'Linear', desc: 'issue 查询 · 3 个工具', icon: 'L', color: '#3D4FB8' },
    { key: 'notion', name: 'Notion', desc: '会议记录、文档搜索 · 4 个工具', icon: 'N', color: '#1C1B18' },
    { key: 'github', name: 'GitHub', desc: '未授权', icon: 'G', color: '#8A857A' },
  ];
  vw.renderMcp = function () {
    const s = ML.app.settings;
    if (!s.mcp) s.mcp = { filesystem: true, linear: true, notion: true, github: false };
    const list = $('#mcpList');
    list.innerHTML = '';
    MCP_SERVERS.forEach(m => {
      const on = !!s.mcp[m.key];
      const card = document.createElement('div');
      card.className = 'mcp-card' + (on ? '' : ' off');
      const iconHtml = m.icon === 'fs'
        ? `<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="M4 7.5A2 2 0 016 5.5h3.6l1.8 2.2H18a2 2 0 012 2v7.3a2 2 0 01-2 2H6a2 2 0 01-2-2z"/></svg>`
        : m.icon;
      card.innerHTML = `
        <span class="mcp-icon" style="background:${m.color}1A;color:${m.color}">${iconHtml}</span>
        <div class="flex1" style="min-width:0"><div class="mcp-name">${m.name}</div><div class="mcp-desc">${on ? m.desc : '未启用'}</div></div>
        ${on ? '<span class="mcp-status">已连接</span>' : ''}
        <button class="switch switch-s ${on ? 'on' : ''}"><span class="knob"></span></button>`;
      card.querySelector('.switch').addEventListener('click', () => {
        s.mcp[m.key] = !s.mcp[m.key];
        ML.store.saveSettings(s);
        vw.renderMcp();
        ML.toast({ msg: m.name + (s.mcp[m.key] ? ' 已连接' : ' 已断开') });
      });
      list.appendChild(card);
    });
    const principle = document.createElement('div');
    principle.className = 'mcp-principle';
    principle.innerHTML = `<div class="mcp-principle-t">权限原则</div><div class="mcp-principle-d">每次调用都会在画布上留下来源标记；写操作需要单独确认；断网时 MCP 全部降级，导图仍可编辑。</div>`;
    list.appendChild(principle);

    const calls = $('#mcpCallList');
    calls.innerHTML = [
      { t: 'linear.search("同步 卡顿")', m: '12:03 · 12 条 · 210ms', ok: true },
      { t: 'notion.getPage("7/22 周会")', m: '12:03 · 1 页 · 340ms', ok: true },
      { t: 'fs.read("访谈记录/*.md")', m: '12:02 · 3 个文件 · 8ms', ok: true },
      { t: 'github.listPRs — 已拒绝', m: '11:58 · 未授权', ok: false },
    ].map(c => `<div class="mcp-call${c.ok ? '' : ' denied'}"><span class="cdot"></span><div><div class="mcp-call-t">${c.t}</div><div class="mcp-call-m">${c.m}</div></div></div>`).join('');
    $('#btnAddMcp').onclick = () => ML.toast({ msg: '示例版本：MCP 服务器列表为内置演示' });
  };

  // ================= 同步设置 =================
  vw.initSync = function () {
    const s = ML.app.settings;
    $('#btnAiCheck').addEventListener('click', async () => {
      $('#aiStatusDesc').textContent = '正在探测…';
      const e = await ML.ai.engine.probe();
      ML.refreshAiStatus();
      ML.toast({ msg: e.ready ? '已连接 ' + e.provider + ' ' + e.model : 'AI 未连接：' + (e.lastError || '未知原因') });
    });

    $('#btnImportAll').addEventListener('click', () => $('#fileImportAll').click());
    $('#fileImportAll').addEventListener('change', e => {
      const file = e.target.files[0];
      if (!file) return;
      const reader = new FileReader();
      reader.onload = async () => {
        try {
          const list = JSON.parse(reader.result);
          if (!Array.isArray(list)) throw new Error('不是备份文件');
          const add = [];
          for (const raw of list.slice(0, 2000)) {
            try { add.push(ML.sanitizeDoc(raw)); } catch (err2) { /* 跳过坏条目 */ }
          }
          add.forEach(d => ML.app.docs.push(d));
          await ML.store.putDocs(add);
          ML.toast({ msg: `已导入 ${add.length} 个文档`
            + (list.length > add.length ? `（跳过 ${list.length - add.length} 个无法解析的）` : '') });
          vw.renderSync();
        } catch (err) { alert('导入失败：' + err.message); }
      };
      reader.readAsText(file);
      e.target.value = '';
    });
    $('#btnExportAll').addEventListener('click', () => {
      const blob = new Blob([JSON.stringify(ML.app.docs, null, 2)], { type: 'application/json' });
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = 'mindlocal-backup.json';
      a.click();
      URL.revokeObjectURL(a.href);
    });
    $('#btnClearHist').addEventListener('click', () => {
      ML.app.doc.history = [];
      ML.commit('清空版本历史', { skipHistory: true });
      vw.renderSync();
    });
  };
  vw.renderSync = async function () {
    try {
      const u = await ML.store.usage();
      const mb = n => (n / 1048576).toFixed(1) + ' MB';
      const engine = u.engine === 'indexeddb' ? 'IndexedDB' : 'localStorage（容量有限）';
      $('#storageDesc').textContent = (ML.store.degraded ? '⚠ ' + ML.store.degraded + ' · ' : '')
        + `${engine} · ${u.docs} 个文档 · ${(u.bytes / 1024).toFixed(0)} KB`
        + (u.quota && u.quota.total ? ` · 浏览器已用 ${mb(u.quota.used)} / ${mb(u.quota.total)}` : '');
    } catch (e) { $('#storageDesc').textContent = '统计失败：' + (e.message || e); }
    vw.renderSyncRest();
  };
  vw.renderSyncRest = function () {
    if (!ML.app.doc) return;
    $('#histStat').textContent = '保留 20 步 · 当前 ' + ML.app.doc.history.length + ' 条';
    $('#statNodes').textContent = ML.countNodes(ML.app.doc.root);
    if (ML.bootMs) $('#statBoot').textContent = (ML.bootMs / 1000).toFixed(1) + 's';
  };
})();
