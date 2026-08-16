// 逐条复现报告里的问题，验证是否已修
const t = (await (await fetch('http://127.0.0.1:9222/json/list')).json()).find(x => x.type === 'page');
const ws = new WebSocket(t.webSocketDebuggerUrl);
await new Promise(r => ws.addEventListener('open', r, { once: true }));
let id = 0; const p = new Map(); const logs = [];
ws.addEventListener('message', e => {
  const m = JSON.parse(e.data);
  if (m.id && p.has(m.id)) { p.get(m.id)(m); p.delete(m.id); }
  if (m.method === 'Runtime.exceptionThrown') logs.push('[ex] ' + (m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text));
});
const send = (m, pr = {}) => new Promise(res => { const i = ++id; p.set(i, x => res(x.result ?? x.error)); ws.send(JSON.stringify({ id: i, method: m, params: pr })); });
const ev = async x => {
  const r = await send('Runtime.evaluate', { expression: x, returnByValue: true, awaitPromise: true, timeout: 60000 });
  return r?.exceptionDetails ? 'JS-ERR ' + (r.exceptionDetails.exception?.description || r.exceptionDetails.text) : r.result?.value;
};
const sleep = ms => new Promise(r => setTimeout(r, ms));
const key = (k, code, vk, mods = 0) => send('Input.dispatchKeyEvent', { type: 'keyDown', key: k, code, windowsVirtualKeyCode: vk, modifiers: mods })
  .then(() => send('Input.dispatchKeyEvent', { type: 'keyUp', key: k, code, windowsVirtualKeyCode: vk, modifiers: mods }));
const ok = (name, pass, extra = '') => console.log(`${pass ? '✓' : '✗'} ${name}${extra ? '  ' + extra : ''}`);

await send('Page.enable'); await send('Runtime.enable');
await send('Page.navigate', { url: 'http://localhost:5173/' }); await sleep(3200);

// ---------- P0-1 跨文档自动保存 ----------
console.log('\n[P0-1] 编辑 A 后 600ms 内切到 B');
const r1 = await ev(`(async () => {
  const A = ML.app.docs[0], B = ML.app.docs[1];
  ML.openDoc(A.id);
  await new Promise(r => setTimeout(r, 300));
  A.root.text = '__A被改过__';
  ML.commit('测试改 A');                 // 起 600ms 防抖
  await new Promise(r => setTimeout(r, 100));
  ML.openDoc(B.id);                      // 100ms 就切走
  await new Promise(r => setTimeout(r, 1500));
  const fromDb = await ML.store.loadDocs();
  const a = fromDb.find(d => d.id === A.id);
  return { 落盘的A根节点: a.root.text, 当前文档: ML.app.doc.name };
})()`);
ok('A 的修改已落盘（不再被 B 顶掉）', r1.落盘的A根节点 === '__A被改过__', JSON.stringify(r1));

// ---------- P0-2 撤销栈跨文档 ----------
console.log('\n[P0-2] 语音在 A 操作后新建 B，再说「撤销」');
const r2 = await ev(`(async () => {
  const A = ML.app.docs[0];
  ML.openDoc(A.id);
  await new Promise(r => setTimeout(r, 200));
  ML.panels.__runTurn([{op:'add', parent: ML.app.doc.root.text, items:['A的新节点']}]);
  const aTree = ML.app.doc.root.children.map(c=>c.text).join(',');
  ML.createDoc({ rootText:'B文档', name:'B文档' });   // 换文档
  await new Promise(r => setTimeout(r, 400));
  const bBefore = ML.app.doc.root.text + ':' + ML.app.doc.root.children.length;
  const applied = ML.panels.__runTurn([{op:'undo'}]);   // 在 B 里撤销
  const bAfter = ML.app.doc.root.text + ':' + ML.app.doc.root.children.length;
  return { A树: aTree, B撤销前: bBefore, B撤销后: bAfter, 撤销被执行: applied };
})()`);
ok('B 里的撤销没有把 A 的 root 盖进来', r2.B撤销前 === r2.B撤销后 && r2.撤销被执行 === 0, JSON.stringify(r2));

console.log('\n[P0-2b] 便签 / 文档改名这类非 root 操作能不能撤');
const r3 = await ev(`(async () => {
  ML.openDoc(ML.app.docs[0].id);
  await new Promise(r => setTimeout(r, 200));
  const n0 = ML.app.doc.notes.length, name0 = ML.app.doc.name;
  ML.panels.__runTurn([{op:'sticky', text:'一张测试便签'}]);
  const n1 = ML.app.doc.notes.length;
  ML.panels.__runTurn([{op:'undo'}]);
  return { 便签_前: n0, 便签_加后: n1, 便签_撤销后: ML.app.doc.notes.length, 文档名不变: ML.app.doc.name === name0 };
})()`);
ok('便签能被撤销', r3.便签_加后 === r3.便签_前 + 1 && r3.便签_撤销后 === r3.便签_前, JSON.stringify(r3));

// ---------- P1 AI 结果绑定文档 ----------
console.log('\n[P1] AI 结果不串文档（用假 fn 模拟慢响应）');
const r4 = await ev(`(async () => {
  const A = ML.app.docs[0], B = ML.app.docs[1];
  ML.openDoc(A.id); await new Promise(r=>setTimeout(r,200));
  ML.app.chat = [];
  const pr = ML.panels.runAi('慢查询', () => new Promise(res => setTimeout(() => res({lead:'属于A的结果',items:[],apply:null}), 900)));
  await new Promise(r=>setTimeout(r,150));
  ML.openDoc(B.id);                       // 结果还没回来就切走
  await pr; await new Promise(r=>setTimeout(r,200));
  return { B的聊天条数: ML.app.chat.filter(m=>m.role==='ai').length, 当前: ML.app.doc.name };
})()`);
ok('A 的 AI 结果没有进 B 的聊天', r4.B的聊天条数 === 0, JSON.stringify(r4));

// ---------- Esc 取消编辑 ----------
console.log('\n[其他] Esc 取消节点编辑');
const r5 = await ev(`(async () => {
  ML.openDoc(ML.app.docs[0].id); ML.setView('canvas');
  await new Promise(r=>setTimeout(r,400));
  const nd = ML.app.doc.root.children[0];
  const before = nd.text;
  ML.canvas.editNode(nd.id);
  await new Promise(r=>setTimeout(r,200));
  const input = document.querySelector('.mm-node input');
  if (!input) return {err:'没进入编辑'};
  input.value = '临时乱输的文字';
  input.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}));
  await new Promise(r=>setTimeout(r,300));
  return { 原文: before, 现在: ML.findNode(ML.app.doc.root, nd.id).node.text };
})()`);
ok('Esc 后节点文字保持原样', r5.原文 === r5.现在, JSON.stringify(r5));

// ---------- 大纲 Ctrl+Enter ----------
console.log('\n[其他] 大纲 Ctrl+Enter 不再被普通 Enter 截获');
const r6 = await ev(`(async () => {
  ML.setView('outline'); await new Promise(r=>setTimeout(r,500));
  const rows = [...document.querySelectorAll('.ol-row input')];
  const inp = rows[1];
  inp.focus();
  const before = ML.countNodes(ML.app.doc.root);
  inp.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',ctrlKey:true,bubbles:true}));
  await new Promise(r=>setTimeout(r,300));
  return { 触发了AI: !!inp.dataset.aiBusy, 未新增空条目: ML.countNodes(ML.app.doc.root) === before };
})()`);
ok('Ctrl+Enter 走 AI 分支而不是新增空条目', r6.触发了AI === true && r6.未新增空条目, JSON.stringify(r6));

// ---------- 删父节点 → 后代评论 ----------
console.log('\n[其他] 删父节点后后代评论不留孤儿');
const r7 = await ev(`(async () => {
  ML.setView('canvas'); await new Promise(r=>setTimeout(r,300));
  const doc = ML.app.doc;
  const n = ML.node;
  doc.root = n('评论测试', [n('分支A', [n('子A1', [n('孙A1')])]), n('分支B')]);   // 自带数据，不看前面用例
  doc.comments = [];                       // 旧评论指向已换掉的 root，先清干净
  ML.render();
  const branch = doc.root.children[0];
  const child = branch.children[0];
  doc.comments.push({id:ML.uid(), nodeId: child.id, author:'我', text:'挂在孙节点上的评论', time:Date.now(), resolved:false, replies:[]});
  const before = doc.comments.length;
  ML.canvas.deleteNode(branch.id);
  await new Promise(r=>setTimeout(r,300));
  const orphan = doc.comments.filter(c => !ML.findNode(doc.root, c.nodeId)).length;
  return { 评论_删前: before, 评论_删后: doc.comments.length, 孤儿数: orphan };
})()`);
ok('后代评论被一并清理', r7.孤儿数 === 0, JSON.stringify(r7));

// ---------- 便签坐标 ----------
console.log('\n[其他] 新便签落在可视区中央');
const r8 = await ev(`(async () => {
  const doc = ML.app.doc;
  ML.canvas.resetView();
  await new Promise(r=>setTimeout(r,300));
  ML.canvas.addSticky('坐标测试');
  await new Promise(r=>setTimeout(r,300));
  const nt = doc.notes[doc.notes.length-1];
  const el = [...document.querySelectorAll('.sticky')].pop();
  const r = el.getBoundingClientRect();
  const wr = document.querySelector('#canvasWrap').getBoundingClientRect();
  const inView = r.left >= wr.left - 40 && r.right <= wr.right + 40 && r.top >= wr.top - 40 && r.bottom <= wr.bottom + 40;
  return { 便签在可视区内: inView, 便签中心x: Math.round(r.left+r.width/2), 画布中心x: Math.round(wr.left+wr.width/2) };
})()`);
ok('便签出现在可视区内', r8.便签在可视区内 === true, JSON.stringify(r8));

// ---------- 缩略图导航 ----------
console.log('\n[其他] 缩略图可点击导航');
const r9 = await ev(`(async () => {
  ML.canvas.resetView(); await new Promise(r=>setTimeout(r,300));
  const before = {x: ML.app.pan.x, y: ML.app.pan.y};
  const mm = document.querySelector('#minimapSvg');
  const r = mm.getBoundingClientRect();
  mm.dispatchEvent(new MouseEvent('mousedown',{clientX:r.left+r.width*0.8, clientY:r.top+r.height*0.8, bubbles:true}));
  document.dispatchEvent(new MouseEvent('mouseup',{bubbles:true}));
  await new Promise(r=>setTimeout(r,300));
  return { 平移前: before, 平移后: {x:Math.round(ML.app.pan.x), y:Math.round(ML.app.pan.y)} };
})()`);
ok('点缩略图会移动视口', r9.平移前.x !== r9.平移后.x || r9.平移前.y !== r9.平移后.y, JSON.stringify(r9));

// ---------- 悬浮条随缩放 ----------
console.log('\n[其他] 缩放后悬浮工具条跟着走');
const r10 = await ev(`(async () => {
  ML.canvas.resetView(); await new Promise(r=>setTimeout(r,250));
  ML.select(ML.app.doc.root.children[0].id);
  await new Promise(r=>setTimeout(r,300));
  const f = document.querySelector('#nodeFloat');
  const a = f.style.left;
  ML.app.zoom = 1.6; ML.canvas.applyTransform();
  await new Promise(r=>setTimeout(r,250));
  const b = f.style.left;
  ML.app.zoom = 1; ML.canvas.applyTransform();
  return { 缩放前: a, 缩放后: b };
})()`);
ok('悬浮条位置随缩放更新', r10.缩放前 !== r10.缩放后, JSON.stringify(r10));

// ---------- 同名节点歧义 ----------
console.log('\n[其他] 同名节点 + 幽灵 parent');
const r11 = await ev(`(async () => {
  const n = ML.node;
  ML.app.doc.root = n('测试', [n('重复名'), n('重复名'), n('唯一分支')]);
  ML.render();
  const delDup = ML.panels.__runTurn([{op:'delete', target:'重复名'}]);
  const after = ML.app.doc.root.children.map(c=>c.text).join(',');
  const addGhost = ML.panels.__runTurn([{op:'add', parent:'压根不存在的分支', items:['孤儿节点']}]);
  const rootKids = ML.app.doc.root.children.map(c=>c.text).join(',');
  const hangsOnRoot = ML.app.doc.root.children.some(c=>c.text==='孤儿节点');
  const createdGhost = ML.app.doc.root.children.some(c=>c.text==='压根不存在的分支');
  return { 同名删除被拒: delDup===0, 删除后: after, 幽灵parent未被创建: !createdGhost, 挂到了根下: hangsOnRoot, 现在: rootKids };
})()`);
ok('同名节点的删除被拒绝', r11.同名删除被拒 === true, JSON.stringify({同名删除被拒:r11.同名删除被拒, 删除后:r11.删除后}));
ok('幽灵 parent 不被凭空创建，挂到根下', r11.幽灵parent未被创建 && r11.挂到了根下, JSON.stringify({幽灵parent未被创建:r11.幽灵parent未被创建, 挂到了根下:r11.挂到了根下}));

console.log('\n异常:', logs.length ? logs.join('\n') : '(none)');
process.exit(0);
