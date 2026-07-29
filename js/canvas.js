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
  };

  // ================= 渲染 =================
  cv.render = function () {
    const app = ML.app, doc = app.doc;
    if (!doc) return;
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
        const color = ML.branchColor(doc, c.id) || '#7E4C97';
        const w = depth === 0 ? 2.6 : depth === 1 ? 1.9 : 1.6;
        paths += `<path d="${ML.edgePath(p1, p2, app.settings.linkStyle)}" stroke="${color}" stroke-width="${w}" fill="none" stroke-linecap="round"/>`;
      }
    });
    // AI 建议节点的虚线连线
    if (app.inline && app.inline.shown) {
      const p1 = lay.positions.get(app.inline.nodeId);
      if (p1) app.inline.suggestions.forEach((s, i) => {
        const p2 = suggestionPos(p1, i);
        paths += `<path d="${ML.edgePath(p1, p2, '手绘')}" stroke="#16806B" stroke-width="1.7" fill="none" stroke-linecap="round" stroke-dasharray="5 6" opacity=".75" style="animation:ml-dash 1.2s linear infinite"/>`;
      });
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

      const color = ML.branchColor(doc, node.id);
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
        badge.innerHTML = `<span class="ring"></span><span class="core">${cms[0].author[0]}</span>`;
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
  };

  function countChildrenDeep(node) { return node.children.length; }

  function hexA(hex, a) {
    const r = parseInt(hex.slice(1, 3), 16), g = parseInt(hex.slice(3, 5), 16), b = parseInt(hex.slice(5, 7), 16);
    return `rgba(${r},${g},${b},${a})`;
  }

  // ================= inline AI 续写 =================
  function suggestionPos(p1, i) {
    return { x: p1.x + p1.w + 70, y: p1.y + p1.h + 12 + i * 54, w: 220, h: 42 };
  }

  function renderInline(lay) {
    const app = ML.app;
    if (!app.sel || editing) return;
    const found = ML.findNode(app.doc.root, app.sel);
    if (!found || found.depth === 0) return;
    const p = lay.positions.get(app.sel);
    if (!p) return;

    if (app.inline && app.inline.shown && app.inline.nodeId === app.sel) {
      // 展示建议节点
      app.inline.suggestions.forEach((text, i) => {
        const sp = suggestionPos(p, i);
        const el = document.createElement('div');
        el.className = 'mm-suggest';
        el.style.left = sp.x + 'px'; el.style.top = sp.y + 'px';
        el.style.width = sp.w + 'px'; el.style.height = sp.h + 'px';
        el.innerHTML = `<span></span><span class="ret">↵</span>`;
        el.firstChild.textContent = text;
        el.title = '点击接受这一条';
        el.addEventListener('click', e => { e.stopPropagation(); cv.acceptInline([text]); });
        nodeLayer.appendChild(el);
      });
      const tip = document.createElement('div');
      tip.style.cssText = `position:absolute;left:${p.x + p.w + 70}px;top:${p.y + p.h + 12 + app.inline.suggestions.length * 54}px;display:flex;align-items:center;gap:8px;animation:ml-fade .3s ease-out`;
      tip.innerHTML = `<span style="font:400 11px/1 var(--sans);color:#6E6A60">Tab 全部接受 · Esc 忽略</span><span style="font:500 10.5px/1 var(--sans);color:#16806B;background:rgba(22,128,107,.1);padding:4px 7px;border-radius:5px">本地模型 · 0.4s</span>`;
      nodeLayer.appendChild(tip);
    } else {
      // 展示「AI 续写」入口 ghost
      const ghost = document.createElement('div');
      ghost.className = 'mm-ghost';
      ghost.style.left = (p.x + p.w + 70) + 'px';
      ghost.style.top = (p.y + p.h + 12) + 'px';
      ghost.innerHTML = `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8z"/></svg>AI 续写 2 个子节点 <span class="kbd mono">Tab</span>`;
      ghost.addEventListener('click', e => { e.stopPropagation(); cv.showInline(); });
      nodeLayer.appendChild(ghost);
    }
  }

  cv.showInline = function () {
    const app = ML.app;
    if (!app.sel) return;
    const found = ML.findNode(app.doc.root, app.sel);
    if (!found || found.depth === 0) return;
    app.inline = { nodeId: app.sel, suggestions: ML.ai.suggestChildren(found.node), shown: true };
    cv.render();
  };

  cv.acceptInline = function (only) {
    const app = ML.app;
    if (!app.inline || !app.inline.shown) return;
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
      if (ML.app.sel !== node.id) { ML.select(node.id); }
      startNodeDrag(e, el, node, depth);
    });
    el.addEventListener('dblclick', e => { e.stopPropagation(); cv.editNode(node.id); });
  }

  // 拖拽：移到另一个节点上 → 变为其子节点；垂直小幅拖动兄弟间重排
  function startNodeDrag(e, el, node, depth) {
    if (depth === 0) return;
    const startX = e.clientX, startY = e.clientY;
    let dragging = false, ghost = null;
    const move = ev => {
      if (!dragging && Math.hypot(ev.clientX - startX, ev.clientY - startY) > 6) {
        dragging = true;
        ghost = el.cloneNode(true);
        ghost.classList.add('drag');
        ghost.style.pointerEvents = 'none';
        ghost.style.zIndex = 50;
        nodeLayer.appendChild(ghost);
        el.style.opacity = .35;
      }
      if (dragging) {
        const pt = clientToStage(ev.clientX, ev.clientY);
        ghost.style.left = (pt.x + 8) + 'px';
        ghost.style.top = (pt.y + 8) + 'px';
        // 高亮目标
        nodeLayer.querySelectorAll('.mm-node').forEach(nd => nd.style.outline = nd.classList.contains('selected') ? '' : '');
        const target = hitNode(ev, node.id);
        nodeLayer.querySelectorAll('.mm-node').forEach(nd => { if (nd.dataset.id !== node.id) nd.style.boxShadow = ''; });
        if (target) {
          const tEl = nodeLayer.querySelector(`.mm-node[data-id="${target.id}"]`);
          if (tEl) tEl.style.boxShadow = '0 0 0 3px rgba(22,128,107,.35)';
        }
      }
    };
    const up = ev => {
      document.removeEventListener('mousemove', move);
      document.removeEventListener('mouseup', up);
      if (!dragging) return;
      el.style.opacity = '';
      if (ghost) ghost.remove();
      const target = hitNode(ev, node.id);
      if (target) {
        // 不能移动到自己的后代
        let bad = false;
        ML.walk(node, nd => { if (nd.id === target.id) { bad = true; return false; } });
        if (!bad) {
          const from = ML.findNode(ML.app.doc.root, node.id);
          if (from && from.parent) {
            from.parent.children = from.parent.children.filter(c => c.id !== node.id);
            target.collapsed = false;
            target.children.push(node);
            ML.commit('移动节点「' + node.text + '」');
            return;
          }
        }
      }
      cv.render();
    };
    document.addEventListener('mousemove', move);
    document.addEventListener('mouseup', up);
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
    const done = save => {
      editing = null;
      if (save && input.value.trim()) found.node.text = input.value.trim();
      ML.commit('编辑节点文本', { skipHistory: !save });
    };
    input.addEventListener('blur', () => done(true));
    input.addEventListener('keydown', e => {
      e.stopPropagation();
      if (e.key === 'Enter') { e.preventDefault(); input.blur(); }
      if (e.key === 'Escape') { input.removeEventListener('blur', done); done(false); }
    });
  };

  cv.isEditing = () => !!editing;

  // ================= 结构操作 =================
  cv.addChild = function (id) {
    const found = ML.findNode(ML.app.doc.root, id || ML.app.sel);
    if (!found) return;
    const nn = ML.node('新节点');
    found.node.collapsed = false;
    found.node.children.push(nn);
    ML.select(nn.id);
    ML.commit('添加子节点');
    cv.editNode(nn.id);
  };
  cv.addSibling = function (id) {
    const found = ML.findNode(ML.app.doc.root, id || ML.app.sel);
    if (!found) return;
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
    found.parent.children = found.parent.children.filter(c => c.id !== found.node.id);
    app.doc.comments = app.doc.comments.filter(c => c.nodeId !== found.node.id);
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
      el.innerHTML = `
        <div class="sticky-text" style="color:${st.fg}"></div>
        <div class="sticky-meta">
          <span class="sticky-ava" style="background:${note.author === 'Ada' ? '#D8563C' : '#3D4FB8'}">${note.author[0] || '我'}</span>
          <span class="sticky-who" style="color:${st.fg}99">${note.author}${note.attachedTo ? ' · 挂在 ' + note.attachedTo : ' · 便签 · 只在本机'}</span>
          <span class="sticky-del" style="color:${st.fg}">✕</span>
        </div>`;
      el.querySelector('.sticky-text').textContent = note.text;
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
    const center = clientToStage(wrap.clientWidth / 2, wrap.clientHeight / 2);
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
      const color = d === 0 ? '#1C1B18' : (ML.branchColor(doc, nd.id) || '#8A857A');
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
  }

  // ================= 悬浮工具条 =================
  function positionFloat(lay) {
    const app = ML.app;
    if (!app.sel || editing) { nodeFloat.classList.add('hidden'); return; }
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
