// 第二轮报告：XSS / 删除复活 / 跨文档污染 / 大纲串文档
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
// 全局记录是否有脚本被执行
await ev(`window.__pwned = 0; window.__pwn = () => { window.__pwned++; }; 1`);

console.log('\n[XSS] 导入含注入载荷的 .mind');
const x1 = await ev(`(async () => {
  const evil = {
    name: '<img src=x onerror=window.__pwn()>恶意文档',
    folder: '<svg onload=window.__pwn()>',
    root: { id:'r', text:'<img src=x onerror=window.__pwn()>根',
      children: [{ id:'a', text:'<script>window.__pwn()<\\/script>子', color:'red;background:url(javascript:window.__pwn())' }] },
    notes: [{ id:'n', text:'便签<img src=x onerror=window.__pwn()>', author:'<img src=x onerror=window.__pwn()>',
              attachedTo:'<img src=x onerror=window.__pwn()>', styleIdx:0, x:60, y:60 }],
    comments: [{ id:'c', nodeId:'a', author:'<img src=x onerror=window.__pwn()>', text:'评论<img src=x onerror=window.__pwn()>',
                 time: Date.now(), resolved:false, replies:[{author:'<img src=x onerror=window.__pwn()>', text:'回复'}] }],
    history: [{ time: Date.now(), label:'<img src=x onerror=window.__pwn()>历史', snapshot:null }],
  };
  const doc = ML.sanitizeDoc(evil, '兜底');
  ML.app.docs.push(doc); await ML.store.putDoc(doc);
  ML.openDoc(doc.id); ML.setView('canvas');
  await new Promise(r => setTimeout(r, 800));
  ML.panels.togglePanel(true); ML.panels.switchTab('comment');
  await new Promise(r => setTimeout(r, 500));
  ML.panels.switchTab('note');
  await new Promise(r => setTimeout(r, 500));
  ML.setView('library'); await new Promise(r => setTimeout(r, 500));
  ML.setView('canvas'); await new Promise(r => setTimeout(r, 500));
  return {
    脚本被执行次数: window.__pwned,
    注入元素: [...document.querySelectorAll('*')].filter(e =>
      (e.tagName === 'SCRIPT' && !e.src) ||
      [...e.attributes].some(a => /^on/i.test(a.name) && /__pwn/.test(a.value)) ||
      (e.tagName === 'IMG' && e.getAttribute('src') === 'x')).length,
    仍以文本形式显示: [...document.querySelectorAll('.mm-node span, .cm-who, .sticky-who, .note-card .meta')]
      .filter(e => e.textContent.includes('<img')).length,
    节点文字原样保留为文本: ML.app.doc.root.text,
    颜色被丢弃: ML.app.doc.root.children[0].color === undefined,
    评论保留: ML.app.doc.comments.length,
  };
})()`);
ok('注入载荷未被执行', x1.脚本被执行次数 === 0 && x1.注入元素 === 0, JSON.stringify(x1));

console.log('\n[删除复活] 删除当前文档后切走');
const x2 = await ev(`(async () => {
  const a = ML.createDoc({ rootText:'待删A', name:'待删A' });
  await new Promise(r => setTimeout(r, 400));
  a.root.text = '改一下';
  ML.commit('改A');                       // 起防抖
  await new Promise(r => setTimeout(r, 100));
  await ML.deleteDoc(a.id);               // 删除（内部会切到别的文档）
  await new Promise(r => setTimeout(r, 1600));
  const db = await ML.store.loadDocs();
  return { 内存里还有: ML.app.docs.some(d => d.id === a.id), 数据库里还有: db.some(d => d.id === a.id) };
})()`);
ok('删除后没有从数据库复活', x2.内存里还有 === false && x2.数据库里还有 === false, JSON.stringify(x2));

console.log('\n[听记跨文档] A 的迟到结果不能落到 B');
const x3 = await ev(`(async () => {
  const A = ML.app.docs[0];
  ML.openDoc(A.id); await new Promise(r => setTimeout(r, 300));
  const B = ML.createDoc({ rootText:'B文档', name:'B文档' });
  await new Promise(r => setTimeout(r, 300));
  ML.openDoc(A.id); await new Promise(r => setTimeout(r, 300));
  const bKids0 = B.root.children.length;
  // 模拟慢 liveExtract：发起后立刻切到 B
  const orig = ML.ai.liveExtract;
  ML.ai.liveExtract = () => new Promise(res => setTimeout(() => res([{op:'add', parent:A.root.text, items:['迟到的结果']}]), 800));
  const pr = ML.panels.__maybeExtractNow('这是一段足够长的会议转写内容用来触发抽取');
  await new Promise(r => setTimeout(r, 200));
  ML.openDoc(B.id);
  await pr; await new Promise(r => setTimeout(r, 400));
  ML.ai.liveExtract = orig;
  return { B子节点_前: bKids0, B子节点_后: ML.app.doc.root.children.length, 当前: ML.app.doc.name };
})()`);
ok('A 的听记结果没写进 B', x3.B子节点_前 === x3.B子节点_后, JSON.stringify(x3));

console.log('\n[大纲 AI] 串文档 + aiBusy 泄漏');
const x4 = await ev(`(async () => {
  const A = ML.app.docs[0];
  ML.openDoc(A.id);
  await new Promise(r => setTimeout(r, 300));
  const n = ML.node;
  ML.app.doc.root = n('大纲测试', [n('分支一'), n('分支二')]);   // 自带足够行数
  ML.setView('outline');
  await new Promise(r => setTimeout(r, 600));
  const inp = [...document.querySelectorAll('.ol-row input')][1];
  if (!inp) return { err: '没有大纲行' };
  const orig = ML.ai.suggestChildren;
  // 先测失败路径是否解锁
  ML.ai.suggestChildren = () => Promise.reject(new Error('模拟失败'));
  inp.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',ctrlKey:true,bubbles:true}));
  await new Promise(r => setTimeout(r, 500));
  const unlocked = !inp.dataset.aiBusy;
  ML.ai.suggestChildren = orig;
  return { 失败后已解锁: unlocked };
})()`);
ok('AI 失败后 aiBusy 被清除（还能重试）', x4.失败后已解锁 === true, JSON.stringify(x4));

console.log('\n异常:', logs.length ? logs.join('\n') : '(none)');
process.exit(0);
