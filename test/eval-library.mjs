const t=(await (await fetch('http://127.0.0.1:9222/json/list')).json()).find(x=>x.type==='page');
const ws=new WebSocket(t.webSocketDebuggerUrl); await new Promise(r=>ws.addEventListener('open',r,{once:true}));
let id=0;const p=new Map();const logs=[];
ws.addEventListener('message',e=>{const m=JSON.parse(e.data);if(m.id&&p.has(m.id)){p.get(m.id)(m);p.delete(m.id);}
 if(m.method==='Runtime.exceptionThrown')logs.push('[ex] '+(m.params.exceptionDetails.exception?.description||m.params.exceptionDetails.text));});
const send=(m,pr={})=>new Promise(res=>{const i=++id;p.set(i,x=>res(x.result??x.error));ws.send(JSON.stringify({id:i,method:m,params:pr}))});
const ev=async x=>{const r=await send('Runtime.evaluate',{expression:x,returnByValue:true,awaitPromise:true,timeout:60000});
  return r?.exceptionDetails?'JS-ERR '+(r.exceptionDetails.exception?.description||r.exceptionDetails.text):r.result?.value;};
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
await send('Page.enable');await send('Runtime.enable');
await send('Page.navigate',{url:'http://localhost:5173/'});await sleep(3000);
// prompt/confirm 在 headless 会阻塞，桩成可控返回
await ev(`window.prompt=(m,d)=>window.__prompt; window.confirm=()=>true; 1`);
const docs=()=>ev(`ML.app.docs.map(d=>d.name+'@'+d.folder+(d.starred?'★':'')).join(' | ')`);
await ev(`ML.setView('library')`); await sleep(500);
console.log('初始:', await docs());

console.log('\n--- 新建文件夹 ---');
await ev(`window.__prompt='海外市场'; document.querySelector('#btnNewFolder').click(); 1`); await sleep(400);
console.log('文件夹:', await ev(`[...document.querySelectorAll('#libTree .f-name')].map(x=>x.textContent).join(' | ')`));

console.log('\n--- 重命名文档 ---');
await ev(`window.__prompt='Q3 需求（改名后）';
  const d=ML.app.docs[0]; ML.views.__renameDoc ? ML.views.__renameDoc(d) : 0; 1`);
await sleep(600);
console.log('结果:', await docs());

const resetFilter = () => ev(`(()=>{[...document.querySelectorAll('#libTree .lib-item')][0].click(); return 1})()`);
console.log('\n--- 收藏 ---');
await resetFilter(); await sleep(400);
await ev(`(()=>{const b=document.querySelector('.lib-card-star'); b.click(); return 1})()`); await sleep(500);
console.log('结果:', await docs());
await ev(`ML.setView('library')`); await sleep(400);
console.log('收藏夹计数:', await ev(`[...document.querySelectorAll('#libTree .lib-item')][1].textContent`));

console.log('\n--- 创建副本 ---');
await ev(`ML.views.__duplicateDoc(ML.app.docs[0]); 1`); await sleep(800);
console.log('文档数:', await ev(`ML.app.docs.length`), '|', await docs());
console.log('副本节点 id 与原件不重复:', await ev(`(()=>{
  const a=ML.app.docs[0], b=ML.app.docs.find(x=>x.name.includes('副本'));
  if(!b) return 'NO-COPY';
  const ida=new Set(); ML.walk(a.root,n=>ida.add(n.id));
  let dup=0; ML.walk(b.root,n=>{if(ida.has(n.id))dup++});
  return dup===0;})()`));

console.log('\n--- 移动到文件夹 ---');
await ev(`(async()=>{const d=ML.app.docs.find(x=>x.name.includes('副本')); d.folder='海外市场'; await ML.store.putDoc(d); ML.views.renderLibrary(); return 1})()`); await sleep(500);
console.log('结果:', await docs());

console.log('\n--- 排序 ---');
await resetFilter(); await sleep(400);
for (const s of ['name','size','created']) {
  await ev(`(()=>{const el=document.querySelector('#libSort'); el.value='${s}'; el.dispatchEvent(new Event('change')); return 1})()`);
  await sleep(400);
  console.log(' ', s, '->', await ev(`[...document.querySelectorAll('.lib-name')].map(x=>x.textContent).join(' , ')`));
}

console.log('\n--- 搜索（标题 + 节点内容）---');
await resetFilter(); await sleep(400);
await ev(`(()=>{const el=document.querySelector('#libSearch'); el.value='里程碑'; el.dispatchEvent(new Event('input')); return 1})()`); await sleep(500);
console.log('命中:', await ev(`[...document.querySelectorAll('.lib-card')].map(c=>c.querySelector('.lib-name').textContent+' ('+c.querySelector('.lib-sub').textContent+')').join(' | ')`));
await ev(`(()=>{const el=document.querySelector('#libSearch'); el.value=''; el.dispatchEvent(new Event('input')); return 1})()`); await sleep(300);

console.log('\n--- 删除 ---');
const before=await ev(`ML.app.docs.length`);
await ev(`ML.views.__removeDoc(ML.app.docs.find(x=>x.name.includes('副本'))); 1`); await sleep(900);
console.log(`文档数 ${before} -> ${await ev(`ML.app.docs.length`)}`);

console.log('\n--- 刷新后是否持久 ---');
const snap=await docs();
await send('Page.navigate',{url:'http://localhost:5173/'}); await sleep(3000);
console.log('刷新前:', snap);
console.log('刷新后:', await docs());
console.log('\n异常:', logs.length?logs.join('\n'):'(none)');
process.exit(0);
