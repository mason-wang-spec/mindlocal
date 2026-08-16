// 多轮对话：模拟你截图里那段真实交互，验证撤销栈与复数指代在连续操作下是否正确
const t=(await (await fetch('http://127.0.0.1:9222/json/list')).json()).find(x=>x.type==='page');
const ws=new WebSocket(t.webSocketDebuggerUrl); await new Promise(r=>ws.addEventListener('open',r,{once:true}));
let id=0;const p=new Map();
ws.addEventListener('message',e=>{const m=JSON.parse(e.data);if(m.id&&p.has(m.id)){p.get(m.id)(m);p.delete(m.id);}});
const send=(m,pr={})=>new Promise(res=>{const i=++id;p.set(i,x=>res(x.result??x.error));ws.send(JSON.stringify({id:i,method:m,params:pr}))});
const ev=async x=>{const r=await send('Runtime.evaluate',{expression:x,returnByValue:true,awaitPromise:true,timeout:120000});
  return r?.exceptionDetails?'JS-ERR '+(r.exceptionDetails.exception?.description||r.exceptionDetails.text):r.result?.value;};
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
await send('Runtime.enable'); await send('Page.navigate',{url:'http://localhost:5173/'}); await sleep(2800);
await ev(`(()=>{const n=ML.node;
  ML.app.doc.root=n('产品规划',[n('产品功能',[n('导图编辑')]),n('里程碑',[n('M1')])]);
  ML.app.sel=null; ML.render(); return 1})()`);
// 走真实生产入口：ML.panels.__say 模拟一轮听记（liveExtract + applyLiveAction + 日志/撤销栈）
await ev(`window.__turn = async (say) => {
  const acts = await ML.ai.liveExtract(say, ML.app.doc, ML.panels.__liveCtx());
  const n = ML.panels.__runTurn(acts);
  return JSON.stringify({acts, applied:n});
}; 1`);
const tree=()=>ev(`ML.app.doc.root.children.map(c=>c.text+'['+c.children.map(x=>x.text).join(',')+']').join(' / ')`);
const turns=[
  '产品功能下面加两个：智能搜索与推荐、数据安全合规方案',
  '呃，这两个不太行换一个吧',
  '不对，我不是这个意思，撤销',
];
console.log('起始:', await tree());
for(const s of turns){
  const out=await ev(`window.__turn(${JSON.stringify(s)})`);
  console.log(`\n「${s}」\n  → ${out}`);
  console.log('  导图:', await tree());
  console.log('  操作日志:', await ev(`ML.panels.__liveCtx().history`));
}
process.exit(0);
