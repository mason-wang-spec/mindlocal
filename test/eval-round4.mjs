// 第四轮报告：线程 XSS / 新建绕过会话 / ASR 丢音 / 假保存 / 迁移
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
const ok = (n, pass, extra = '') => console.log(`${pass ? '✓' : '✗'} ${n}${extra ? '  ' + extra : ''}`);

await send('Page.enable'); await send('Runtime.enable');
await send('Page.navigate', { url: 'http://localhost:5173/' }); await sleep(3200);
await ev(`window.__pwned = 0; window.__pwn = () => { window.__pwned++; }; 1`);

console.log('\n[1] 打开评论线程时的载荷（上一轮漏检的路径）');
const r1 = await ev(`(async () => {
  const evil = {
    name: '线程XSS', root: { id: 'r', text: '根', children: [{ id: 'a', text: '子' }] },
    comments: [{ id: 'c', nodeId: 'a', author: '<svg/onload=window.__pwn()>', text: '正文',
                 time: Date.now(), resolved: false,
                 replies: [{ author: '<img src=x onerror=window.__pwn()>', text: '回复' }] }],
  };
  const doc = ML.sanitizeDoc(evil, 'x');
  ML.app.docs.push(doc); await ML.store.putDoc(doc);
  ML.openDoc(doc.id); ML.setView('canvas');
  await new Promise(r => setTimeout(r, 700));
  ML.panels.openThread(doc.comments[0].id, document.querySelector('.mm-node'));   // 关键：真的打开线程
  await new Promise(r => setTimeout(r, 700));
  const pop = document.querySelector('#threadPop');
  return {
    脚本被执行: window.__pwned,
    线程里的注入元素: pop ? pop.querySelectorAll('svg[onload], img[src="x"], script').length : -1,
    作者以文本显示: pop ? pop.querySelector('.th-who').textContent.slice(0, 22) : '',
  };
})()`);
ok('打开线程不触发载荷', r1.脚本被执行 === 0 && r1.线程里的注入元素 === 0, JSON.stringify(r1));

console.log('\n[2] 新建文档是否真的作废了上一份的会话');
const r2 = await ev(`(async () => {
  const A = ML.app.docs[0];
  ML.openDoc(A.id); await new Promise(r => setTimeout(r, 300));
  ML.panels.__runTurn([{ op: 'add', parent: ML.app.doc.root.text, items: ['A的节点'] }]);
  await new Promise(r => setTimeout(r, 200));
  const B = ML.createDoc({ rootText: 'B新建', name: 'B新建' });   // 走 createDoc，不是 openDoc
  await new Promise(r => setTimeout(r, 500));
  const before = ML.app.doc.root.children.length;
  const applied = ML.panels.__runTurn([{ op: 'undo' }]);          // 在 B 里撤销
  return { B文档: ML.app.doc.name, 撤销被执行: applied,
           B子节点_前: before, B子节点_后: ML.app.doc.root.children.length };
})()`);
ok('createDoc 之后撤销不会污染新文档', r2.撤销被执行 === 0 && r2.B子节点_前 === r2.B子节点_后, JSON.stringify(r2));

console.log('\n[3] ASR 乱序：第 2 段先回，第 1 段不能丢');
const r3 = await ev(`(async () => {
  ML.panels.__resetAsrOrder();
  ML.panels.__landSeg(2, '第二句');      // 后到的先回来
  const mid = ML.panels.__recBuf().slice();
  ML.panels.__landSeg(1, '第一句');      // 迟到的第一句
  const after = ML.panels.__recBuf().slice();
  return { 第2段先回时已落地: mid, 第1段补齐后: after };
})()`);
ok('乱序不丢句，且按原顺序落地',
  r3.第2段先回时已落地.length === 0 && r3.第1段补齐后.join('|') === '第一句|第二句', JSON.stringify(r3));

console.log('\n[4] 保存失败不能报「已保存」');
const r4 = await ev(`(async () => {
  const orig = ML.store.putDoc;
  ML.store.putDoc = () => Promise.reject(new Error('模拟磁盘写满'));
  let msg = '';
  const origToast = ML.toast;
  ML.toast = o => { msg = o.msg; origToast(o); };
  try { await ML.saveAll(); } catch (e) { /* 应该 reject */ }
  await new Promise(r => setTimeout(r, 200));
  const rejected = await ML.saveAll().then(() => false, () => true);
  ML.store.putDoc = orig; ML.toast = origToast;
  return { saveAll会reject: rejected, 提示文案: msg };
})()`);
ok('保存失败会 reject 且提示失败', r4.saveAll会reject === true && /失败/.test(r4.提示文案), JSON.stringify(r4));

console.log('\n[5] 迁移：库里已有记录时仍要搬剩下的');
const r5 = await ev(`(async () => {
  // 直接测 migrate 的语义：造一条 localStorage 旧文档，其 id 不在库里
  const fake = { id: 'legacy-' + Date.now(), name: '旧版文档', folder: '未分类',
                 root: { id: 'lr', text: '旧根', children: [] }, notes: [], comments: [], history: [],
                 created: Date.now(), updated: Date.now() };
  localStorage.setItem('mindlocal.docs', JSON.stringify([fake]));
  // 重新走一遍 init（此时库里已经有很多文档了 —— 正是原来会整体跳过的情形）
  const n = await (async () => {
    const before = (await ML.store.loadDocs()).length;
    ML.store.migrated = 0;
    await ML.store.init();
    const after = await ML.store.loadDocs();
    return { 迁移条数: ML.store.migrated, 旧文档已进库: after.some(d => d.id === fake.id), 总数: after.length, 之前: before };
  })();
  localStorage.removeItem('mindlocal.docs');
  return n;
})()`);
ok('库里已有记录也会继续搬旧数据', r5.旧文档已进库 === true && r5.迁移条数 >= 1, JSON.stringify(r5));

console.log('\n异常:', logs.length ? logs.join('\n') : '(none)');
process.exit(0);
