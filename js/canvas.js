/* MindLocal — 画布编辑器：渲染、平移缩放、节点编辑、拖拽、AI 续写、评论标记、便签、缩略图 */
(function () {
  'use strict';
  const ML = window.ML;
  const $ = s => document.querySelector(s);

  const cv = (ML.canvas = {});
  let wrap, stage, edgeSvg, nodeLayer, stickyLayer, minimapSvg, nodeFloat;
  let lastLayout = null;
  let editing = null; // 正在编辑的节点 id

  cv.init = function () {
    wrap = $('#canvasWrap'); stage = $('#canvasStage');
    edgeSvg = $('#edgeSvg'); nodeLayer = $('#nodeLayer'); stickyLayer = $('#stickyLayer');
    minimapSvg = $('#minimapSvg'); nodeFloat = $('#nodeFloat');
    bindPanZoom();
    bindFloatBar();
    bindMinimap();
  };

  // ================= 渲染 =================
  let rendering = false;
  let colorMap = new Map();          // 节点 id → 所属一级分支色，每次渲染算一次
  const nodeColor = id => (colorMap.has(id) ? colorMap.get(id) : ML.branchColor(ML.app.doc, id));
  cv.nodeColor = nodeColor;

  cv.render = function () {
    const app = ML.app, doc = app.doc;
    if (!doc) return;
    rendering = true;
    colorMap = ML.branchColorMap(doc);
    const lay = (lastLayout = ML.layout(doc));
    stage.style.width = lay.width + 'px';
    stage.style.height = lay.height + 'px';
    edgeSvg.setAttribute('width', lay.width);
    edgeSvg.setAttribute('height', lay.height);
    applyTransform();

    // ---- 连线 ----
    let paths = '';
    ML.walk(doc.root, (node, depth) => {
      if (node.collapsed) return;
      const p1 = lay.positions.get(node.id);
      for (const c of node.children) {
        const p2 = lay.positions.get(c.id);
        if (!p1 || !p2) continue;
        const color = ML.safeColor(nodeColor(c.id), '#7E4C97');
        const w = depth === 0 ? 2.6 : depth === 1 ? 1.9 : 1.6;
        paths += `<path d="${ML.edgePath(p1, p2, app.settings.linkStyle)}" stroke="${color}" stroke-width="${w}" fill="none" stroke-linecap="round"/>`;
      }
    });
    // AI 建议节点的虚线连线
    if (app.inline && app.inline.shown) {
      const a = inlineAnchor(lay, app.inline.nodeId);
      if (a) {
        const x0 = a.node.x + a.node.w, y0 = a.node.y + a.node.h / 2;
        paths += `<path d="M${x0},${y0} C${x0 + 14},${y0} ${a.x - 14},${a.y} ${a.x},${a.y}" stroke="#16806B" stroke-width="1.7" fill="none" stroke-linecap="round" stroke-dasharray="5 6" opacity=".7" style="animation:ml-dash 1.2s linear infinite"/>`;
      }
    }
    edgeSvg.innerHTML = `<g>${paths}</g>`;

    // ---- 节点 ----
    nodeLayer.innerHTML = '';
    ML.walk(doc.root, (node, depth) => {
      const p = lay.positions.get(node.id);
      if (!p) return;
      const el = document.createElement('div');
      el.className = 'mm-node depth' + Math.min(depth, 2) + (depth === 1 ? ' depth1' : '');
      el.dataset.id = node.id;
      el.style.left = p.x + 'px';
      el.style.top = p.y + 'px';
      el.style.height = p.h + 'px';
      el.style.minWidth = p.w + 'px';

      const color = nodeColor(node.id);
      if (depth === 1 && color) {
        el.style.background = hexA(color, .09);
        el.style.borderColor = hexA(color, .45);
        el.style.color = ML.COLOR_TEXT[color] || color;
      }

      if (node.id === app.sel) el.classList.add('selected');

      if (depth === 0) {
        const branches = node.children.length, total = ML.countNodes(node) - 1;
        el.innerHTML = `<div><div class="mm-title"></div><div class="mm-meta">${branches} 分支 · ${total} 节点</div></div>`;
        el.querySelector('.mm-title').textContent = node.text;
        el.style.height = 'auto'; el.style.minHeight = p.h + 'px';
      } else {
        const span = document.createElement('span');
        span.textContent = node.text;
        span.style.overflow = 'hidden'; span.style.textOverflow = 'ellipsis';
        el.appendChild(span);
        if (node.children.length && (node.collapsed || node.id === app.sel)) {
          const b = document.createElement('span');
          b.className = 'mm-badge';
          b.style.background = color || '#8A857A';
          b.textContent = node.collapsed ? String(countChildrenDeep(node)) : '−';
          b.title = node.collapsed ? '展开' : '折叠';
          b.addEventListener('click', e => { e.stopPropagation(); node.collapsed = !node.collapsed; ML.commit('折叠/展开', { skipHistory: true }); });
          el.appendChild(b);
        }
      }

      // 未解决评论标记
      const cms = doc.comments.filter(c => c.nodeId === node.id && !c.resolved);
      if (cms.length) {
        const badge = document.createElement('span');
        badge.className = 'mm-cbadge';
        badge.innerHTML = '<span class="ring"></span><span class="core"></span>';
        badge.querySelector('.core').textContent = String(cms[0].author || '?').slice(0, 1);
        badge.title = '查看评论';
        badge.addEventListener('click', e => { e.stopPropagation(); ML.panels.openThread(cms[0].id, el); });
        el.appendChild(badge);
      }

      bindNode(el, node, depth);
      nodeLayer.appendChild(el);
    });

    // ---- inline AI 建议 ----
    renderInline(lay);

    // ---- 便签 ----
    renderStickies();

    // ---- 缩略图 ----
    renderMinimap(lay);

    // ---- 悬浮工具条 ----
    positionFloat(lay);

    ML.panels && ML.panels.refreshSideOutline && ML.panels.refreshSideOutline();
    rendering = false;
  };

  function countChildrenDeep(node) { return node.children.length; }

  function hexA(hex, a) {
    const r = parseInt(hex.slice(1, 3), 16), g = parseInt(hex.slice(3, 5), 16), b = parseInt(hex.slice(5, 7), 16);
    return `rgba(${r},${g},${b},${a})`;
  }

  // ================= inline AI 续写 =================
  // 建议不参与树布局，一律走浮层。
  // 试过把它排进「子节点那一列」的空位，但布局是纵向紧排的，
  // 「我的子树下面」恰好是下一个分支的地盘，怎么算都会撞上。
  // 浮层不透明 + 高 z-index，压在谁上面都读得清。
  const CARD_W = 236;

  /** 卡片放在「这个节点整棵可见子树」的右边：
   *  盖住自己的子节点最难受 —— 判断建议好不好，正需要看着已有的子节点。 */
  function inlineAnchor(lay, nodeId) {
    const p = lay.positions.get(nodeId);
    if (!p) return null;
    const f = ML.findNode(ML.app.doc.root, nodeId);
    let right = p.x + p.w;
    if (f) ML.walk(f.node, nd => {
      const q = lay.positions.get(nd.id);
      if (q) right = Math.max(right, q.x + q.w);
    });
    return { x: right + 28, y: p.y + p.h / 2, node: p };
  }

  function renderInline(lay) {
    const app = ML.app;
    if (!app.sel || editing) return;
    const found = ML.findNode(app.doc.root, app.sel);
    if (!found || found.depth === 0) return;
    const a = inlineAnchor(lay, app.sel);
    if (!a) return;

    const showing = app.inline && app.inline.shown && app.inline.nodeId === app.sel;

    if (!showing) {
      const ghost = document.createElement('div');
      ghost.className = 'mm-ghost';
      ghost.style.left = a.x + 'px';
      ghost.style.top = (a.y - 16) + 'px';
      ghost.innerHTML = '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8z"/></svg>AI 续写<span class="kbd mono">Tab</span>';
      ghost.addEventListener('click', e => { e.stopPropagation(); cv.showInline(); });
      nodeLayer.appendChild(ghost);
      return;
    }

    const loading = !!app.inline.loading;
    const card = document.createElement('div');
    card.className = 'mm-sgcard' + (loading ? ' loading' : '');
    card.style.left = a.x + 'px';
    card.style.width = CARD_W + 'px';
    card.addEventListener('mousedown', e => e.stopPropagation());

    const head = document.createElement('div');
    head.className = 'sg-head';
    head.innerHTML = '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8z"/></svg>'
        + '<span class="sg-title"></span><span class="sg-model"></span>';
    head.querySelector('.sg-title').textContent = loading ? '正在生成建议' : 'AI 建议';
    head.querySelector('.sg-model').textContent = ML.ai.engine.label();
    card.appendChild(head);

    const list = document.createElement('div');
    list.className = 'sg-list';
    app.inline.suggestions.forEach((text, i) => {
      const row = document.createElement('div');
      row.className = 'sg-row';
      row.style.animationDelay = (i * 0.05) + 's';
      row.innerHTML = '<span class="sg-text"></span><span class="sg-add">+</span>';
      row.querySelector('.sg-text').textContent = loading ? '' : text;
      if (loading) row.querySelector('.sg-text').classList.add('sg-skel');
      row.title = loading ? '' : '加到「' + found.node.text + '」下';
      if (!loading) row.addEventListener('click', e => { e.stopPropagation(); cv.acceptInline([text]); });
      list.appendChild(row);
    });
    card.appendChild(list);

    if (!loading) {
      const foot = document.createElement('div');
      foot.className = 'sg-foot';
      foot.innerHTML = '<button class="sg-all">全部接受</button>'
        + '<span class="sg-keys"><span class="kbd mono">Tab</span>接受 <span class="kbd mono">Esc</span>忽略</span>';
      foot.querySelector('.sg-all').addEventListener('click', e => { e.stopPropagation(); cv.acceptInline(); });
      card.appendChild(foot);
    }

    nodeLayer.appendChild(card);
    // 垂直居中对齐节点；贴到画布边缘时往回收
    const h = card.offsetHeight || 120;
    let top = a.y - h / 2;
    const stageH = (lastLayout && lastLayout.height) || 0;
    if (stageH) top = Math.max(6, Math.min(top, stageH - h - 6));
    card.style.top = top + 'px';
  }

  cv.showInline = function () {
    const app = ML.app;
    if (!app.sel) return;
    const found = ML.findNode(app.doc.root, app.sel);
    if (!found || found.depth === 0) return;
    if (app.inline && app.inline.loading && app.inline.nodeId === app.sel) return;
    // 真实模型要等 1-2s，先渲染占位气泡，别让画布看起来没反应
    const nodeId = app.sel;
    app.inline = { nodeId, suggestions: ['正在生成建议…', '正在生成建议…'], shown: true, loading: true };
    cv.render();
    ML.ai.suggestChildren(found.node, app.doc).then(sugg => {
      if (!app.inline || app.inline.nodeId !== nodeId) return;   // 用户已经切走了
      app.inline = { nodeId, suggestions: sugg, shown: true };
      cv.render();
    }).catch(err => {
      if (app.inline && app.inline.nodeId === nodeId) { app.inline = null; cv.render(); }
      ML.toast({ msg: 'AI 续写失败：' + (err.message || err) });
    });
  };

  cv.acceptInline = function (only) {
    const app = ML.app;
    if (!app.inline || !app.inline.shown || app.inline.loading) return;
    const found = ML.findNode(app.doc.root, app.inline.nodeId);
    if (found) {
      const texts = only || app.inline.suggestions;
      texts.forEach(t => found.node.children.push(ML.node(t)));
      found.node.collapsed = false;
    }
    app.inline = null;
    ML.commit('AI 续写子节点');
    ML.toast({ msg: 'AI 续写完成 · 已写入 ' + (only ? only.length : 2) + ' 个节点' });
  };

  cv.dismissInline = function () { if (ML.app.inline) { ML.app.inline = null; cv.render(); } };

  // ================= 节点交互 =================
  function bindNode(el, node, depth) {
    // 单击选中
    el.addEventListener('mousedown', e => {
      if (editing) return;
      e.stopPropagation();
      // 不挡默认行为的话，浏览器会把「按住拖」当成拖选文字：
      // 一路拖过去，沿途卡片的文字全被刷成蓝色选区。
      // 放在 editing 判断之后，编辑框里的光标定位不受影响。
      e.preventDefault();
      // 注意：ML.select 会整层重渲染，el 随即失效 —— 拖拽里必须重新取元素
      if (ML.app.sel !== node.id) { ML.select(node.id); }
      startNodeDrag(e, node, depth);
    });
    el.addEventListener('dblclick', e => { e.stopPropagation(); cv.editNode(node.id); });
  }

  const nodeEl = id => nodeLayer.querySelector(`.mm-node[data-id="${id}"]`);

  /** 判断落点意图：挂成子节点 / 插到兄弟前后 / 拖到空白升为顶层分支 */
  function dropTarget(ev, dragId) {
    const pt = clientToStage(ev.clientX, ev.clientY);
    if (!lastLayout) return null;
    const doc = ML.app.doc;
    const self = ML.findNode(doc.root, dragId);
    if (!self) return null;

    // 拖动节点的整棵子树都不能当落点
    const banned = new Set();
    ML.walk(self.node, nd => { banned.add(nd.id); });

    let hit = null, overBanned = false;
    const pad = 6;   // 稍微放宽命中范围，别让用户像穿针
    ML.walk(doc.root, (nd, d, parent) => {
      const p = lastLayout.positions.get(nd.id);
      if (!p) return;
      if (!(pt.x >= p.x - pad && pt.x <= p.x + p.w + pad && pt.y >= p.y - pad && pt.y <= p.y + p.h + pad)) return;
      if (banned.has(nd.id)) { overBanned = true; hit = null; return; }
      hit = { node: nd, parent, depth: d, box: p };
    });

    // 停在自己或自己的后代上 = 非法，明确不给落点，别悄悄变成「升为顶层」
    if (overBanned && !hit) return null;
    if (!hit) return { kind: 'root' };                       // 空白处 → 升为顶层分支
    if (hit.depth === 0) return { kind: 'child', node: hit.node, box: hit.box };
    // 上下边缘 = 兄弟排序，中间 = 挂成子节点
    const edge = Math.min(12, hit.box.h * 0.34);
    if (pt.y < hit.box.y + edge) return { kind: 'before', node: hit.node, parent: hit.parent, box: hit.box };
    if (pt.y > hit.box.y + hit.box.h - edge) return { kind: 'after', node: hit.node, parent: hit.parent, box: hit.box };
    return { kind: 'child', node: hit.node, box: hit.box };
  }

  function clearDropUi() {
    nodeLayer.querySelectorAll('.drop-into').forEach(n => n.classList.remove('drop-into'));
    nodeLayer.querySelectorAll('.drop-line').forEach(n => n.remove());
    wrap.classList.remove('drop-root');
  }

  function paintDropUi(t) {
    clearDropUi();
    if (!t) return;
    if (t.kind === 'root') { wrap.classList.add('drop-root'); return; }
    if (t.kind === 'child') { const el = nodeEl(t.node.id); if (el) el.classList.add('drop-into'); return; }
    const line = document.createElement('div');
    line.className = 'drop-line';
    line.style.left = t.box.x + 'px';
    line.style.width = Math.max(t.box.w, 60) + 'px';
    line.style.top = (t.kind === 'before' ? t.box.y - 3 : t.box.y + t.box.h + 1) + 'px';
    nodeLayer.appendChild(line);
  }

  const dropHint = t => !t ? ''
    : t.kind === 'root' ? '松手：升为顶层分支'
      : t.kind === 'child' ? '松手：挂到「' + t.node.text.slice(0, 10) + '」下'
        : '松手：排到「' + t.node.text.slice(0, 10) + '」' + (t.kind === 'before' ? '前面' : '后面');

  /** 拖拽：挂子节点 / 兄弟重排 / 拖到空白升为顶层 */
  function startNodeDrag(e, node, depth) {
    if (depth === 0) return;                                   // 根节点不参与拖拽
    const startX = e.clientX, startY = e.clientY;
    let dragging = false, ghost = null, hint = null, target = null;

    const move = ev => {
      if (!dragging && Math.hypot(ev.clientX - startX, ev.clientY - startY) > 5) {
        dragging = true;
        const src = nodeEl(node.id);                           // 重渲染之后重新取
        if (!src) { cleanup(); return; }
        ghost = src.cloneNode(true);
        ghost.classList.add('drag');
        ghost.classList.remove('selected');
        ghost.style.pointerEvents = 'none';
        ghost.style.zIndex = 50;
        nodeLayer.appendChild(ghost);
        src.classList.add('dragging');
        hint = document.createElement('div');
        hint.className = 'drop-hint';
        nodeLayer.appendChild(hint);
        wrap.classList.add('dragging-node');
      }
      if (!dragging) return;
      const pt = clientToStage(ev.clientX, ev.clientY);
      ghost.style.left = (pt.x + 10) + 'px';
      ghost.style.top = (pt.y + 10) + 'px';
      target = dropTarget(ev, node.id);
      paintDropUi(target);
      const text = dropHint(target);
      hint.textContent = text;
      hint.classList.toggle('hidden', !text);
      hint.style.left = (pt.x + 10) + 'px';
      hint.style.top = (pt.y - 20) + 'px';
    };

    function cleanup() {
      document.removeEventListener('mousemove', move);
      document.removeEventListener('mouseup', up);
      if (ghost) ghost.remove();
      if (hint) hint.remove();
      clearDropUi();
      wrap.classList.remove('dragging-node');
      const src = nodeEl(node.id);
      if (src) src.classList.remove('dragging');
    }

    const up = ev => {
      const wasDragging = dragging;
      if (wasDragging) target = dropTarget(ev, node.id);
      cleanup();
      if (!wasDragging) return;
      if (applyDrop(node, target)) return;                     // applyDrop 内部会 commit
      cv.render();
    };

    document.addEventListener('mousemove', move);
    document.addEventListener('mouseup', up);
  }

  /** 真正改树；返回 true 表示已提交 */
  function applyDrop(node, t) {
    if (!t) return false;
    const doc = ML.app.doc;
    const from = ML.findNode(doc.root, node.id);
    if (!from || !from.parent) return false;

    let newParent, index = -1, label;
    if (t.kind === 'root') {
      if (from.parent === doc.root) return false;              // 已经是顶层分支，别白提交一次历史
      newParent = doc.root;
      label = '「' + node.text + '」升为顶层分支';
    } else if (t.kind === 'child') {
      if (t.node.id === from.parent.id) return false;          // 拖回原父级 = 没动
      newParent = t.node;
      t.node.collapsed = false;
      label = '移动「' + node.text + '」到「' + t.node.text + '」下';
    } else {
      newParent = t.parent;
      if (!newParent) return false;
      label = '重排「' + node.text + '」';
    }

    // 先摘下来，再算插入位置，避免同父级重排时下标错位
    from.parent.children = from.parent.children.filter(c => c.id !== node.id);
    if (t.kind === 'before' || t.kind === 'after') {
      const at = newParent.children.findIndex(c => c.id === t.node.id);
      index = at < 0 ? newParent.children.length : at + (t.kind === 'after' ? 1 : 0);
    }
    if (index >= 0) newParent.children.splice(index, 0, node);
    else newParent.children.push(node);
    newParent.collapsed = false;

    ML.commit(label);
    ML.toast({ msg: label });
    return true;
  }

  function hitNode(ev, excludeId) {
    const pt = clientToStage(ev.clientX, ev.clientY);
    let hit = null;
    if (!lastLayout) return null;
    ML.walk(ML.app.doc.root, nd => {
      if (nd.id === excludeId) return;
      const p = lastLayout.positions.get(nd.id);
      if (p && pt.x >= p.x && pt.x <= p.x + p.w && pt.y >= p.y && pt.y <= p.y + p.h) hit = nd;
    });
    return hit;
  }

  // 行内编辑
  cv.editNode = function (id) {
    const found = ML.findNode(ML.app.doc.root, id);
    if (!found) return;
    ML.select(id);
    editing = id;
    cv.render();
    const el = nodeLayer.querySelector(`.mm-node[data-id="${id}"]`);
    if (!el) { editing = null; return; }
    const isRoot = found.depth === 0;
    const target = isRoot ? el.querySelector('.mm-title') : el.querySelector('span');
    const input = document.createElement('input');
    input.value = found.node.text;
    input.style.minWidth = '120px';
    target.replaceWith(input);
    input.focus(); input.select();
    let finished = false;
    const done = save => {
      if (finished) return;          // Esc 之后 blur 还会再来一次，别让它把临时文字存进去
      finished = true;
      editing = null;
      if (save && input.value.trim()) found.node.text = input.value.trim();
      ML.commit('编辑节点文本', { skipHistory: !save });
    };
    const onBlur = () => done(true);
    input.addEventListener('blur', onBlur);
    input.addEventListener('keydown', e => {
      e.stopPropagation();
      if (e.key === 'Enter') { e.preventDefault(); input.blur(); }
      if (e.key === 'Escape') {
        e.preventDefault();
        input.removeEventListener('blur', onBlur);
        done(false);                 // 丢弃这次输入，节点文字保持原样
      }
    });
  };

  cv.isEditing = () => !!editing;

  // ================= 结构操作 =================
  cv.addChild = function (id) {
    // 没选中任何节点时挂到根节点上，别让「+」按钮点了没反应
    const found = ML.findNode(ML.app.doc.root, id || ML.app.sel) || { node: ML.app.doc.root };
    if (!found.node) return;
    const nn = ML.node('新节点');
    found.node.collapsed = false;
    found.node.children.push(nn);
    ML.select(nn.id);
    ML.commit('添加子节点');
    cv.editNode(nn.id);
  };
  cv.addSibling = function (id) {
    const found = ML.findNode(ML.app.doc.root, id || ML.app.sel);
    if (!found) { cv.addChild(ML.app.doc.root.id); return; }
    if (!found.parent) { cv.addChild(found.node.id); return; }
    const nn = ML.node('新节点');
    const idx = found.parent.children.indexOf(found.node);
    found.parent.children.splice(idx + 1, 0, nn);
    ML.select(nn.id);
    ML.commit('添加同级节点');
    cv.editNode(nn.id);
  };
  cv.deleteNode = function (id) {
    const app = ML.app;
    const found = ML.findNode(app.doc.root, id || app.sel);
    if (!found || !found.parent) { ML.toast({ msg: '中心主题不能删除' }); return; }
    const gone = new Set();
    ML.walk(found.node, nd => { gone.add(nd.id); });   // 连同后代一起，别留下孤儿评论
    found.parent.children = found.parent.children.filter(c => c.id !== found.node.id);
    app.doc.comments = app.doc.comments.filter(c => !gone.has(c.nodeId));
    ML.select(found.parent.id);
    ML.commit('删除节点「' + found.node.text + '」');
  };
  cv.cycleColor = function (id) {
    const app = ML.app;
    let found = ML.findNode(app.doc.root, id || app.sel);
    if (!found || found.depth === 0) return;
    // 找到所属一级分支
    let branch = found.node;
    if (found.depth > 1) {
      for (const b of app.doc.root.children) {
        let has = false;
        ML.walk(b, nd => { if (nd.id === found.node.id) { has = true; return false; } });
        if (has) { branch = b; break; }
      }
    }
    const cur = branch.color || ML.COLORS[app.doc.root.children.indexOf(branch) % ML.COLORS.length];
    branch.color = ML.COLORS[(ML.COLORS.indexOf(cur) + 1) % ML.COLORS.length];
    ML.commit('更换分支颜色', { skipHistory: true });
  };

  // ================= 便签 =================
  function renderStickies() {
    const doc = ML.app.doc;
    stickyLayer.innerHTML = '';
    doc.notes.forEach((note, i) => {
      const st = ML.NOTE_STYLES[note.styleIdx % ML.NOTE_STYLES.length];
      const el = document.createElement('div');
      el.className = 'sticky';
      el.style.left = note.x + 'px'; el.style.top = note.y + 'px';
      el.style.background = st.bg;
      el.style.transform = `rotate(${(i % 2 ? 1 : -1) * (1 + (i % 3) * 0.5)}deg)`;
      // 便签内容可能来自导入文件，一律 textContent，不拼进 innerHTML
      el.innerHTML = '<div class="sticky-text"></div><div class="sticky-meta">'
        + '<span class="sticky-ava"></span><span class="sticky-who"></span>'
        + '<span class="sticky-del">✕</span></div>';
      const author = String(note.author || '我');
      const txtEl = el.querySelector('.sticky-text');
      txtEl.style.color = st.fg;
      txtEl.textContent = note.text;
      const ava = el.querySelector('.sticky-ava');
      ava.style.background = author === 'Ada' ? '#D8563C' : '#3D4FB8';
      ava.textContent = author.slice(0, 1) || '我';
      const who = el.querySelector('.sticky-who');
      who.style.color = st.fg + '99';
      who.textContent = author + (note.attachedTo ? ' · 挂在 ' + note.attachedTo : ' · 便签');
      el.querySelector('.sticky-del').style.color = st.fg;
      el.querySelector('.sticky-del').addEventListener('mousedown', e => e.stopPropagation());
      el.querySelector('.sticky-del').addEventListener('click', e => {
        e.stopPropagation();
        doc.notes = doc.notes.filter(x => x.id !== note.id);
        ML.commit('删除便签', { skipHistory: true });
      });
      // 双击编辑
      el.addEventListener('dblclick', e => {
        e.stopPropagation();
        const t = el.querySelector('.sticky-text');
        t.contentEditable = 'true'; t.focus();
        const range = document.createRange(); range.selectNodeContents(t);
        const s = getSelection(); s.removeAllRanges(); s.addRange(range);
        const done = () => { t.contentEditable = 'false'; note.text = t.textContent.trim() || note.text; ML.commit('编辑便签', { skipHistory: true }); };
        t.addEventListener('blur', done, { once: true });
        t.addEventListener('keydown', ev => { ev.stopPropagation(); if (ev.key === 'Enter' && !ev.shiftKey) { ev.preventDefault(); t.blur(); } });
      });
      // 拖动
      el.addEventListener('mousedown', e => {
        if (e.target.closest('.sticky-del') || el.querySelector('[contenteditable="true"]')) return;
        e.stopPropagation();
        e.preventDefault();                 // 同上：别让拖便签变成拖选文字
        const start = clientToStage(e.clientX, e.clientY);
        const ox = start.x - note.x, oy = start.y - note.y;
        el.classList.add('drag');
        const move = ev => {
          const pt = clientToStage(ev.clientX, ev.clientY);
          note.x = Math.round(pt.x - ox); note.y = Math.round(pt.y - oy);
          el.style.left = note.x + 'px'; el.style.top = note.y + 'px';
        };
        const up = () => {
          el.classList.remove('drag');
          document.removeEventListener('mousemove', move);
          document.removeEventListener('mouseup', up);
          ML.commit('移动便签', { skipHistory: true, skipRender: true });
        };
        document.addEventListener('mousemove', move);
        document.addEventListener('mouseup', up);
      });
      stickyLayer.appendChild(el);
    });
  }

  cv.addSticky = function (text, attachedTo) {
    const doc = ML.app.doc;
    const r = wrap.getBoundingClientRect();
    const center = clientToStage(r.left + r.width / 2, r.top + r.height / 2);
    doc.notes.push({
      id: ML.uid(), text: text || '新便签：双击编辑',
      styleIdx: doc.notes.length % ML.NOTE_STYLES.length,
      x: Math.round(center.x - 100 + Math.random() * 60), y: Math.round(center.y - 50 + Math.random() * 60),
      author: '我', attachedTo: attachedTo || '',
    });
    ML.commit('新建便签', { skipHistory: true });
  };

  // ================= 平移 / 缩放 =================
  function applyTransform() {
    const app = ML.app;
    stage.style.transform = `translate(${app.pan.x}px,${app.pan.y}px) scale(${app.zoom})`;
    const chip = $('#zoomChip');
    if (chip) chip.textContent = Math.round(app.zoom * 100) + '%';
    if (!rendering && lastLayout) {   // 渲染流程里最后统一画，别在这儿重复一遍
      positionFloat(lastLayout);      // 缩放/平移后悬浮条不能停在旧坐标
      renderMinimap(lastLayout);
    }
  }
  cv.applyTransform = applyTransform;

  function clientToStage(cx, cy) {
    const r = wrap.getBoundingClientRect();
    const app = ML.app;
    return { x: (cx - r.left - app.pan.x) / app.zoom, y: (cy - r.top - app.pan.y) / app.zoom };
  }

  function bindPanZoom() {
    wrap.addEventListener('mousedown', e => {
      if (e.target.closest('.mm-node,.sticky,.live-panel,.minimap,.node-float,.ai-hint,.mm-ghost,.mm-suggest')) return;
      e.preventDefault();                   // 空白处平移画布，同样不该拖出文字选区
      // 按下之前页面上可能已有选区（比如刚双击过标题），拖起来会一路刷蓝，先清掉
      const sel = window.getSelection && window.getSelection();
      if (sel && sel.rangeCount) sel.removeAllRanges();
      ML.select(null);
      cv.dismissInline();
      const app = ML.app;
      const sx = e.clientX - app.pan.x, sy = e.clientY - app.pan.y;
      wrap.classList.add('panning');
      const move = ev => { app.pan.x = ev.clientX - sx; app.pan.y = ev.clientY - sy; applyTransform(); };
      const up = () => { wrap.classList.remove('panning'); document.removeEventListener('mousemove', move); document.removeEventListener('mouseup', up); renderMinimap(lastLayout); };
      document.addEventListener('mousemove', move);
      document.addEventListener('mouseup', up);
    });
    wrap.addEventListener('dblclick', e => {
      if (e.target.closest('.mm-node,.sticky,.live-panel,.minimap,.node-float,.mm-ghost,.mm-suggest')) return;
      // 双击空白：快速添加便签
      const pt = clientToStage(e.clientX, e.clientY);
      ML.app.doc.notes.push({ id: ML.uid(), text: '新便签：双击编辑', styleIdx: ML.app.doc.notes.length % 3, x: Math.round(pt.x), y: Math.round(pt.y), author: '我', attachedTo: '' });
      ML.commit('新建便签', { skipHistory: true });
    });
    wrap.addEventListener('wheel', e => {
      e.preventDefault();
      const app = ML.app;
      if (e.ctrlKey || !e.shiftKey) {
        const r = wrap.getBoundingClientRect();
        const mx = e.clientX - r.left, my = e.clientY - r.top;
        const old = app.zoom;
        const nz = Math.min(2.4, Math.max(.3, old * (e.deltaY > 0 ? .9 : 1.1)));
        app.pan.x = mx - (mx - app.pan.x) * (nz / old);
        app.pan.y = my - (my - app.pan.y) * (nz / old);
        app.zoom = nz;
      } else {
        app.pan.x -= e.deltaY;
      }
      applyTransform();
      renderMinimap(lastLayout);
    }, { passive: false });
  }

  cv.resetView = function () {
    const app = ML.app;
    app.zoom = 1;
    app.pan = { x: 24, y: 24 };
    applyTransform();
    renderMinimap(lastLayout);
  };
  cv.zoomTo = function (z) { ML.app.zoom = z; applyTransform(); renderMinimap(lastLayout); };

  cv.centerNode = function (id) {
    if (!lastLayout) return;
    const p = lastLayout.positions.get(id);
    if (!p) return;
    const app = ML.app;
    app.pan.x = wrap.clientWidth / 2 - (p.x + p.w / 2) * app.zoom;
    app.pan.y = wrap.clientHeight / 2 - (p.y + p.h / 2) * app.zoom;
    applyTransform();
    renderMinimap(lastLayout);
  };

  // ================= 缩略图 =================
  function renderMinimap(lay) {
    if (!lay || !minimapSvg) return;
    const doc = ML.app.doc;
    const W = 178, H = 98;
    const sc = Math.min(W / lay.width, H / lay.height);
    let s = '';
    ML.walk(doc.root, (nd, d) => {
      const p = lay.positions.get(nd.id);
      if (!p) return;
      const color = d === 0 ? '#1C1B18' : (nodeColor(nd.id) || '#8A857A');
      const op = d === 0 ? 1 : .35;
      s += `<rect x="${(p.x * sc).toFixed(1)}" y="${(p.y * sc).toFixed(1)}" width="${Math.max(3, p.w * sc).toFixed(1)}" height="${Math.max(2.5, p.h * sc).toFixed(1)}" rx="2" fill="${color}" opacity="${op}"/>`;
    });
    doc.notes.forEach(nt => {
      s += `<rect x="${(nt.x * sc).toFixed(1)}" y="${(nt.y * sc).toFixed(1)}" width="${(200 * sc).toFixed(1)}" height="${(70 * sc).toFixed(1)}" rx="2" fill="rgba(247,222,139,.9)"/>`;
    });
    // 视口
    const app = ML.app;
    const vx = (-app.pan.x / app.zoom) * sc, vy = (-app.pan.y / app.zoom) * sc;
    const vw = (wrap.clientWidth / app.zoom) * sc, vh = (wrap.clientHeight / app.zoom) * sc;
    s += `<rect x="${vx.toFixed(1)}" y="${vy.toFixed(1)}" width="${vw.toFixed(1)}" height="${vh.toFixed(1)}" rx="4" fill="none" stroke="#1C1B18" stroke-width="1.2" stroke-dasharray="4 4" opacity=".5"/>`;
    minimapSvg.innerHTML = s;
    minimapSvg.dataset.scale = String(sc);
  }

  /** 缩略图导航：点一下把视口中心移过去，按住可以拖着走 */
  function bindMinimap() {
    if (!minimapSvg) return;
    const jump = ev => {
      if (!lastLayout) return;
      const sc = +minimapSvg.dataset.scale || 1;
      const r = minimapSvg.getBoundingClientRect();
      const app = ML.app;
      const sx = (ev.clientX - r.left) / sc;      // 缩略图坐标 → 画布坐标
      const sy = (ev.clientY - r.top) / sc;
      app.pan.x = -(sx * app.zoom) + wrap.clientWidth / 2;
      app.pan.y = -(sy * app.zoom) + wrap.clientHeight / 2;
      applyTransform();
      renderMinimap(lastLayout);
    };
    minimapSvg.style.cursor = 'crosshair';
    minimapSvg.addEventListener('mousedown', e => {
      e.preventDefault(); e.stopPropagation();
      jump(e);
      const move = ev => jump(ev);
      const up = () => { document.removeEventListener('mousemove', move); document.removeEventListener('mouseup', up); };
      document.addEventListener('mousemove', move);
      document.addEventListener('mouseup', up);
    });
  }

  // ================= 悬浮工具条 =================
  function positionFloat(lay) {
    const app = ML.app;
    if (!app.sel || editing) { nodeFloat.classList.add('hidden'); return; }
    // 建议卡片开着的时候工具条只会碍事
    if (app.inline && app.inline.shown && app.inline.nodeId === app.sel) { nodeFloat.classList.add('hidden'); return; }
    const p = lay.positions.get(app.sel);
    if (!p) { nodeFloat.classList.add('hidden'); return; }
    const r = wrap.getBoundingClientRect();
    const x = p.x * app.zoom + app.pan.x;
    const y = p.y * app.zoom + app.pan.y;
    nodeFloat.classList.remove('hidden');
    nodeFloat.style.left = Math.max(8, x) + 'px';
    nodeFloat.style.top = Math.max(8, y - 44) + 'px';
    void r;
  }

  function bindFloatBar() {
    $('#nfAi').addEventListener('click', () => cv.showInline());
    $('#nfComment').addEventListener('click', () => ML.panels.newCommentOnSel());
    $('#nfNote').addEventListener('click', () => {
      const found = ML.app.sel && ML.findNode(ML.app.doc.root, ML.app.sel);
      cv.addSticky('', found ? found.node.text : '');
    });
    $('#nfColor').addEventListener('click', () => cv.cycleColor());
    $('#nfDelete').addEventListener('click', () => cv.deleteNode());
  }
})();
