import fs from 'node:fs';
const OUT=process.argv[2];
const t=(await (await fetch('http://127.0.0.1:9222/json/list')).json()).find(x=>x.type==='page');
const ws=new WebSocket(t.webSocketDebuggerUrl); await new Promise(r=>ws.addEventListener('open',r,{once:true}));
let id=0;const p=new Map();const logs=[];
ws.addEventListener('message',e=>{const m=JSON.parse(e.data);if(m.id&&p.has(m.id)){p.get(m.id)(m);p.delete(m.id);}
 if(m.method==='Runtime.exceptionThrown')logs.push('[ex] '+(m.params.exceptionDetails.exception?.description||m.params.exceptionDetails.text));});
const send=(m,pr={})=>new Promise(res=>{const i=++id;p.set(i,x=>res(x.result??x.error));ws.send(JSON.stringify({id:i,method:m,params:pr}))});
const ev=async x=>{const r=await send('Runtime.evaluate',{expression:x,returnByValue:true,awaitPromise:true,timeout:60000});
  return r?.exceptionDetails?'JS-ERR '+(r.exceptionDetails.exception?.description||r.exceptionDetails.text):r.result?.value;};
const shot=async n=>{const r=await send('Page.captureScreenshot',{format:'png'});fs.writeFileSync(`${OUT}/${n}.png`,Buffer.from(r.data,'base64'));};
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
await send('Page.enable');await send('Runtime.enable');
await send('Page.navigate',{url:'http://localhost:5173/'});await sleep(3200);

console.log('=== 启动落在哪 ===');
console.log('当前视图:', await ev(`ML.app.view`));
console.log('侧栏项:', await ev(`[...document.querySelectorAll('.rail-btn')].map(b=>b.dataset.view+'('+b.querySelector('.rail-label').textContent+')').join(' ')`));
console.log('文档视图切换器可见:', await ev(`!document.querySelector('#tbDocViews').classList.contains('hidden')`), '（文件库里应为 false）');
console.log('返回按钮可见:', await ev(`!document.querySelector('#tbBack').classList.contains('hidden')`));
await shot('nav-library');

console.log('\n=== 打开一张图 ===');
await ev(`(()=>{document.querySelector('.lib-card').click(); return 1})()`); await sleep(900);
console.log('当前视图:', await ev(`ML.app.view`));
console.log('切换器可见:', await ev(`!document.querySelector('#tbDocViews').classList.contains('hidden')`));
console.log('返回按钮可见:', await ev(`!document.querySelector('#tbBack').classList.contains('hidden')`));
console.log('侧栏无高亮（thumb 透明）:', await ev(`document.querySelector('#railThumb').style.opacity`));
await shot('nav-canvas');

console.log('\n=== 三个视图切换 ===');
for (const v of ['outline','present','canvas']) {
  await ev(`(()=>{document.querySelector('.dv-btn[data-docview="${v}"]').click(); return 1})()`); await sleep(600);
  console.log(' ', v, '->', await ev(`ML.app.view`), '| 面板可见:', await ev(`!document.querySelector('[data-view-panel="${v}"]').classList.contains('hidden')`));
}
await shot('nav-outline');

console.log('\n=== 返回文件库 ===');
await ev(`document.querySelector('#tbBack').click(); 1`); await sleep(700);
console.log('视图:', await ev(`ML.app.view`), '| 切换器隐藏:', await ev(`document.querySelector('#tbDocViews').classList.contains('hidden')`));

console.log('\n=== 拆分 / 合并真的改树了吗 ===');
await ev(`(()=>{const n=ML.node;
  ML.app.doc.root=n('产品调研',[n('调研分析',[n('用户使用习惯',[n('问卷'),n('访谈')]),n('竞品功能对比'),n('对手定价')])]);
  ML.setView('canvas'); ML.render(); return 1})()`); await sleep(500);
const tree=()=>ev(`(function f(n){return n.text+(n.children.length?'['+n.children.map(f).join(',')+']':'')})(ML.app.doc.root)`);
console.log('起始:', await tree());
console.log('split ->', await ev(`ML.panels.__runTurn([{op:'split',target:'用户使用习惯',items:['使用频次与场景','操作路径偏好']}])`));
console.log('结果:', await tree(), '（原子节点应跟着第一个走）');
console.log('merge ->', await ev(`ML.panels.__runTurn([{op:'merge',targets:['竞品功能对比','对手定价'],text:'竞品功能与定价'}])`));
console.log('结果:', await tree());
console.log('撤销 ->', await ev(`ML.panels.__runTurn([{op:'undo'}])`));
console.log('结果:', await tree());
console.log('跨父级合并应被拒:', await ev(`ML.panels.__runTurn([{op:'merge',targets:['问卷','竞品功能与定价'],text:'X'}])`));

console.log('\n异常:', logs.length?logs.join('\n'):'(none)');
process.exit(0);
