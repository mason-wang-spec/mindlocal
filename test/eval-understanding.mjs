// 实时听记「理解能力」评测：真实说话里会出问题的 22 种情况
import fs from 'node:fs';

const CASES = [
  // ---- 基本指令 ----
  { id: 'add-basic', say: '调研分析上面增加1个巴西市场调研',
    want: { op: 'add', parent: '调研分析', text: '巴西市场调研' } },
  { id: 'add-sub', say: '竞品功能对比下面补一条定价策略',
    want: { op: 'add', parent: '竞品功能对比', text: '定价策略' } },

  // ---- ASR 错字（TeleSpeech 实测会听错的那类）----
  { id: 'asr-typo1', say: '调研分析下面加一个巴西市场条研',
    want: { op: 'add', parent: '调研分析', textLike: /巴西/ } },
  { id: 'asr-typo2', say: '把这周一万两千个节点的正率数据量出来记个待办',
    want: { op: 'note', todo: true } },
  { id: 'asr-nopunct', say: '删掉竞品分析吧我觉得这个没有必要了',
    want: { op: 'delete', target: '竞品分析' } },

  // ---- 指代：选中节点 ----
  { id: 'ref-this-del', say: '把这个删掉', sel: '用户使用习惯',
    want: { op: 'delete', target: '用户使用习惯' } },
  { id: 'ref-this-add', say: '这个下面加两个子项', sel: '市场规模与趋势',
    want: { op: 'add', parent: '市场规模与趋势', count: 2 } },
  { id: 'ref-rename', say: '这个改叫用户行为洞察', sel: '用户使用习惯',
    want: { op: 'rename', target: '用户使用习惯', text: '用户行为洞察' } },

  // ---- 指代：上一次操作 ----
  { id: 'ref-again', say: '再来两个', last: '市场规模与趋势',
    want: { op: 'add', parent: '市场规模与趋势', count: 2 } },
  // 没有任何上文时说「再来两个」，没有指代对象，不该瞎猜
  { id: 'ref-nocontext', say: '再来两个',
    want: { op: 'none' } },
  // 续加时不能生成图里已经有的节点
  { id: 'no-dup', say: '调研分析下面再补两个',
    history: '最近一步：在「调研分析」下新增了「品类趋势」',
    wantOps: ['add'], noDupWith: ['竞品功能对比', '用户使用习惯', '市场规模与趋势'] },
  // 占位名不许出现
  { id: 'no-placeholder', say: '把用户使用习惯换掉',
    wantOps: ['delete', 'add'], noPlaceholder: true },

  // ---- 复数指代：指向「刚刚那一步」涉及的多个节点 ----
  { id: 'plural-swap', say: '呃，这两个不太行换一个吧',
    history: '最近一步：在「调研分析」下新增了「智能搜索与推荐」、「数据安全合规方案」',
    wantOps: ['delete', 'delete', 'add'] },
  { id: 'plural-del', say: '这几个都删了吧',
    history: '最近一步：在「里程碑」下新增了「M2 内测」、「M3 公测」',
    wantOps: ['delete', 'delete'] },

  // ---- 否定刚才的操作 → 撤销，而不是又做一件新事 ----
  { id: 'undo-1', say: '不对，我不是这个意思',
    history: '最近一步：删除了「竞品分析」',
    want: { op: 'undo' } },
  { id: 'undo-2', say: '刚才那步不算，撤销',
    history: '最近一步：在「调研分析」下新增了「巴西市场调研」',
    want: { op: 'undo' } },

  // ---- 自我纠正 ----
  { id: 'self-fix', say: '调研分析下面加一个巴西市场调研，啊不对，是墨西哥市场调研',
    want: { op: 'add', parent: '调研分析', textLike: /墨西哥/, textNot: /巴西/ } },
  { id: 'self-fix2', say: '删掉竞品分析，等一下，还是别删了',
    want: { op: 'none' } },

  // ---- 一句多指令 ----
  { id: 'multi', say: '把用户使用习惯改成用户行为洞察，然后在它下面加个问卷设计',
    wantOps: ['rename', 'add'] },

  // ---- 疑问 / 提议 / 转述：不该直接执行破坏性操作 ----
  // 疑问句不该改导图 —— 之前只禁了删除，add 照样放行，于是问一句就多出几个垃圾节点
  { id: 'question', say: '我们要不要加个定价策略啊',
    want: { op: 'none' } },
  { id: 'question-level', say: '这个下一步的计划应该和思维导图如何使用是同一层级？',
    want: { op: 'none' } },
  { id: 'question-where', say: '竞品功能对比放在这里合适吗',
    want: { op: 'none' } },
  { id: 'question-redundant', say: '市场规模与趋势是不是有点多余',
    want: { op: 'none' } },
  { id: 'quote-del', say: '老王刚才说要把市场规模与趋势删掉，我觉得再想想',
    wantNot: ['delete'] },
  { id: 'hypo-del', say: '要不要把竞品分析去掉啊',
    wantNot: ['delete'] },
  { id: 'hearsay-del', say: '他们觉得市场规模与趋势没什么用',
    wantNot: ['delete'] },
  { id: 'decide-del', say: '竞品分析不要了，删掉',
    want: { op: 'delete', target: '竞品分析' } },
  { id: 'negate', say: '算了，先别加了',
    want: { op: 'none' } },

  // ---- 模糊命名 ----
  { id: 'fuzzy', say: '竞品那块删掉',
    wantOps: ['delete'] },
  { id: 'nonexist', say: '把供应链管理删掉',
    want: { op: 'none' } },      // 图里根本没有这个节点，不该瞎删

  // ---- 数量 ----
  { id: 'count5', say: '给里程碑加五个子节点',
    want: { op: 'add', parent: '里程碑', count: 5 } },

  // ---- 移动 ----
  { id: 'move', say: '市场规模与趋势应该归到方案假设里面',
    want: { op: 'move', target: '市场规模与趋势', parent: '方案假设' } },

  // ---- 中英混 ----
  { id: 'mixed', say: '里程碑下面加个 roadmap 评审',
    want: { op: 'add', parent: '里程碑', textLike: /roadmap/i } },

  // ---- 正常讨论 ----
  { id: 'note', say: '那我们先别做多人实时，先把本地打开速度做到零点二秒',
    want: { op: 'note' } },

  // ---- 新工具：兄弟排序 / 折叠 / 定位 / 配色 / 调用 Copilot ----
  { id: 'reorder-first', say: '把市场规模与趋势放到最前面',
    want: { op: 'reorder', target: '市场规模与趋势' } },
  { id: 'reorder-before', say: '把功能矩阵挪到对手定价前面',
    want: { op: 'reorder', target: '功能矩阵' } },
  { id: 'fold', say: '里程碑先收起来吧',
    want: { op: 'fold', target: '里程碑' } },
  { id: 'expand', say: '把竞品分析展开',
    want: { op: 'fold', target: '竞品分析' } },
  { id: 'focus', say: '跳到竞品分析看一下',
    want: { op: 'focus', target: '竞品分析' } },
  { id: 'color', say: '把调研分析标成蓝色',
    want: { op: 'color', target: '调研分析' } },
  { id: 'ai-sum', say: '总结一下这张图吧',
    want: { op: 'ai' } },
  { id: 'ai-missing', say: '看看还缺什么分支',
    want: { op: 'ai' } },
  { id: 'ai-script', say: '给我写个演示讲稿',
    want: { op: 'ai' } },

  // ---- 拆分 / 合并 ----
  { id: 'split', say: '用户使用习惯其实是两件事，拆成两个',
    want: { op: 'split', target: '用户使用习惯' } },
  { id: 'merge', say: '竞品功能对比和市场规模与趋势说的是一回事，合并一下',
    want: { op: 'merge' } },
  { id: 'merge-cross', say: '把竞品功能对比和对手定价合并',
    wantOps: ['merge'] },

  // ---- 文档级 / 便签 ----
  { id: 'doc-new', say: '新开一张图讲欧洲市场',
    want: { op: 'doc' } },
  { id: 'doc-open', say: '打开上周那个团队周会',
    want: { op: 'doc' } },
  { id: 'doc-rename', say: '把这张图改名叫 Q4 规划',
    want: { op: 'doc' } },
  { id: 'doc-library', say: '回到文件库看看我有哪些图',
    want: { op: 'doc' } },
  { id: 'sticky', say: '贴个便签，记得问下法务',
    want: { op: 'sticky' } },
  // 「改名叫X」指整张图，不能误判成改节点
  { id: 'doc-vs-node', say: '把这张图改名叫 Q4 规划',
    wantNot: ['rename'] },

  // ---- 废话 ----
  { id: 'noise', say: '嗯那个我们看一下啊对对对',
    want: { op: 'none' } },
];

const targets = await (await fetch('http://127.0.0.1:9222/json/list')).json();
const page = targets.find(t => t.type === 'page');
const ws = new WebSocket(page.webSocketDebuggerUrl);
await new Promise(r => ws.addEventListener('open', r, { once: true }));
let id = 0; const pending = new Map();
ws.addEventListener('message', e => {
  const m = JSON.parse(e.data);
  if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); }
});
const send = (method, params = {}) => new Promise(res => {
  const mid = ++id; pending.set(mid, m => res(m.result ?? m.error));
  ws.send(JSON.stringify({ id: mid, method, params }));
});
const ev = async expr => {
  const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true, timeout: 120000 });
  if (r?.exceptionDetails) return { __err: r.exceptionDetails.exception?.description || r.exceptionDetails.text };
  return r.result?.value;
};
const sleep = ms => new Promise(r => setTimeout(r, ms));

await send('Runtime.enable');
await send('Page.navigate', { url: 'http://localhost:5173/' });
await sleep(2800);

const MAP = `(() => { const n = ML.node;
  ML.app.doc.root = n('产品调研', [
    n('调研分析', [n('竞品功能对比'), n('用户使用习惯'), n('市场规模与趋势')]),
    n('竞品分析', [n('对手定价'), n('功能矩阵')]),
    n('方案假设', [n('本地索引 + 增量渲染')]),
    n('里程碑', [n('M1 核心可用')]),
  ]);
  ML.app.sel = null; return 1; })()`;

const norm = s => String(s || '').replace(/[\s，。、,.!?！？：:；;（）()「」“”"']/g, '');

function judge(c, acts) {
  const ops = acts.map(a => a.op);
  if (c.wantNot) {
    const bad = c.wantNot.filter(o => ops.includes(o));
    return bad.length ? { ok: false, why: `不该出现 ${bad.join(',')}` } : { ok: true };
  }
  if (c.wantOps) {
    const miss = c.wantOps.filter(o => !ops.includes(o));
    if (miss.length) return { ok: false, why: `缺少 ${miss.join(',')}（实得 ${ops.join(',') || '空'}）` };
    const added = acts.filter(a => a.op === 'add').flatMap(a => a.items || []);
    if (c.noDupWith) {
      const dup = added.filter(t => c.noDupWith.some(x => norm(x) === norm(t)));
      if (dup.length) return { ok: false, why: `生成了图里已有的节点：${dup.join('、')}` };
    }
    if (c.noPlaceholder) {
      const ph = added.filter(t => /更合适|新节点|待补充|待定|其他|占位|TBD/i.test(t));
      if (ph.length) return { ok: false, why: `出现占位名：${ph.join('、')}` };
    }
    return { ok: true };
  }
  const w = c.want;
  if (w.op === 'none') return acts.length === 0 ? { ok: true } : { ok: false, why: `应为空，却给了 ${JSON.stringify(acts)}` };
  const a = acts.find(x => x.op === w.op);
  if (!a) return { ok: false, why: `应为 ${w.op}，实得 ${ops.join(',') || '空'}` };
  if (w.parent && norm(a.parent) !== norm(w.parent)) return { ok: false, why: `parent 应为「${w.parent}」，实得「${a.parent}」` };
  if (w.target && norm(a.target) !== norm(w.target)) return { ok: false, why: `target 应为「${w.target}」，实得「${a.target}」` };
  const txt = a.op === 'add' ? (a.items || []).join('/') : a.text;
  if (w.text && norm(txt) !== norm(w.text)) return { ok: false, why: `text 应为「${w.text}」，实得「${txt}」` };
  if (w.textLike && !w.textLike.test(txt)) return { ok: false, why: `text 应含 ${w.textLike}，实得「${txt}」` };
  if (w.textNot && w.textNot.test(txt)) return { ok: false, why: `text 不该含 ${w.textNot}，实得「${txt}」` };
  if (w.count && (a.items || []).length !== w.count) return { ok: false, why: `应生成 ${w.count} 条，实得 ${(a.items || []).length}` };
  if (w.todo && !a.todo) return { ok: false, why: 'todo 应为 true' };
  return { ok: true };
}

const results = [];
for (const c of CASES) {
  await ev(MAP);
  if (c.sel) await ev(`(()=>{let f=null;ML.walk(ML.app.doc.root,n=>{if(n.text===${JSON.stringify(c.sel)})f=n});ML.app.sel=f?f.id:null;return !!f})()`);
  const raw = await ev(`(() => {
    const f = ML.app.sel && ML.findNode(ML.app.doc.root, ML.app.sel);
    return ML.ai.liveExtract(${JSON.stringify(c.say)}, ML.app.doc, {
      history: ${JSON.stringify(c.history || (c.last ? '最近一步：在「调研分析」下新增了「' + c.last + '」' : ''))},
      selected: f ? f.node.text : '',
    }).then(r=>JSON.stringify(r)).catch(e=>'ERR '+e.message);
  })()`);
  let acts = [];
  try { acts = JSON.parse(raw); } catch (e) { acts = []; }
  const v = judge(c, acts);
  results.push({ ...c, acts, ...v });
  console.log(`${v.ok ? '✓' : '✗'} [${c.id}] 「${c.say}」${c.sel ? ` (选中:${c.sel})` : ''}${c.last ? ` (上次:${c.last})` : ''}`);
  console.log(`     ${raw}`);
  if (!v.ok) console.log(`     ⚠ ${v.why}`);
}

const pass = results.filter(r => r.ok).length;
console.log(`\n===== ${pass}/${CASES.length} 通过 =====`);
const fails = results.filter(r => !r.ok);
if (fails.length) { console.log('失败：'); fails.forEach(f => console.log(`  [${f.id}] ${f.why}`)); }
fs.writeFileSync(process.argv[2] + '/eval-result.json', JSON.stringify(results, null, 2));
ws.close(); process.exit(0);
