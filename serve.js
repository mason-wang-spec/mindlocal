/* MindLocal — 静态服务器 + AI 代理：node serve.js [端口]
 *
 * 整个后端只做三件事：发静态文件、把 /api/ai/chat 转发给 MiniMax、
 * 把 /api/asr/transcribe 的音频段转发给硅基流动 TeleSpeechASR 转写。
 * 存在的唯一理由是 API Key 不能出现在前端 JS 里 —— 密钥留在本进程内存，
 * 从 .env.local 或环境变量读入。这段逻辑很薄，换成任何 serverless
 * （Cloudflare Workers / Vercel Function）都是十几行的事。
 *
 * 默认只监听 127.0.0.1；要对外提供服务设 HOST=0.0.0.0。 */
const http = require('http');
const https = require('https');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const ROOT = __dirname;
const PORT = +(process.argv[2] || process.env.PORT || 5173);
const HOST = process.env.HOST || '127.0.0.1';

// ---- 零依赖 .env.local 读取 ----
function loadEnv(file) {
  try {
    fs.readFileSync(path.join(ROOT, file), 'utf8').split('\n').forEach(line => {
      const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/i);
      if (m && !process.env[m[1]]) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
    });
  } catch (e) { /* 没有就算了 */ }
}
loadEnv('.env.local');
loadEnv('.env');

const AI = {
  key: process.env.MINIMAX_API_KEY || '',
  host: process.env.MINIMAX_HOST || 'api.minimaxi.com', // 国内站；海外站为 api.minimax.io
  model: process.env.MINIMAX_MODEL || 'MiniMax-M3',
};

const ASR = {
  key: process.env.SILICONFLOW_API_KEY || '',
  host: process.env.SILICONFLOW_HOST || 'api.siliconflow.cn',
  model: process.env.SILICONFLOW_ASR_MODEL || 'TeleAI/TeleSpeechASR',
};

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.mind': 'application/json; charset=utf-8',
};

const sendJson = (res, code, obj) => {
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(obj));
};

function readBody(req, limit = 1024 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0; const chunks = [];
    req.on('data', c => {
      size += c.length;
      if (size > limit) { reject(new Error('请求体过大')); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

/** 调用 MiniMax chatcompletion_v2 */
function minimax(payload, timeoutMs = 90000) {
  return new Promise((resolve, reject) => {
    const data = Buffer.from(JSON.stringify(payload), 'utf8');
    const req = https.request({
      host: AI.host, path: '/v1/text/chatcompletion_v2', method: 'POST',
      headers: {
        'Authorization': 'Bearer ' + AI.key,
        'Content-Type': 'application/json',
        'Content-Length': data.length,
      },
    }, r => {
      const out = [];
      r.on('data', c => out.push(c));
      r.on('end', () => {
        try { resolve({ status: r.statusCode, json: JSON.parse(Buffer.concat(out).toString('utf8')) }); }
        catch (e) { reject(new Error('上游返回非 JSON')); }
      });
    });
    req.setTimeout(timeoutMs, () => { req.destroy(new Error('上游超时')); });
    req.on('error', reject);
    req.end(data);
  });
}

async function handleChat(req, res) {
  if (!AI.key) return sendJson(res, 503, { ok: false, error: '未配置 MINIMAX_API_KEY' });
  let body;
  try { body = JSON.parse((await readBody(req)).toString('utf8')); }
  catch (e) { return sendJson(res, 400, { ok: false, error: '请求体不合法' }); }

  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return sendJson(res, 400, { ok: false, error: '请求体必须是一个 JSON 对象' });
  }
  const msgs = Array.isArray(body.messages) ? body.messages : null;
  if (!msgs || !msgs.length) return sendJson(res, 400, { ok: false, error: 'messages 不能为空' });

  const payload = {
    model: AI.model,
    messages: msgs.slice(0, 24).map(m => ({
      role: m.role === 'system' || m.role === 'assistant' ? m.role : 'user',
      content: String(m.content == null ? '' : m.content).slice(0, 20000),
    })),
    max_tokens: Math.min(Math.max(+body.maxTokens || 1600, 64), 8000),
    temperature: Math.min(Math.max(body.temperature == null ? 0.7 : +body.temperature, 0), 2),
  };
  // 结构化任务要 JSON；轻任务关掉思考链，延迟从 ~6s 降到 ~1.5s
  if (body.json) payload.response_format = { type: 'json_object' };
  if (body.think === false) payload.thinking = { type: 'disabled' };

  try {
    const { status, json } = await minimax(payload);
    const br = json && json.base_resp;
    if (br && br.status_code) return sendJson(res, 502, { ok: false, error: `MiniMax ${br.status_code}：${br.status_msg}` });
    const choice = json && json.choices && json.choices[0];
    const content = choice && choice.message && choice.message.content;
    if (status !== 200 || !content) return sendJson(res, 502, { ok: false, error: '上游未返回内容' });
    sendJson(res, 200, {
      ok: true,
      content,
      model: json.model || AI.model,
      usage: json.usage || null,
      truncated: choice.finish_reason === 'length',
    });
  } catch (e) {
    sendJson(res, 502, { ok: false, error: String(e.message || e) });
  }
}

/** POST /api/asr/transcribe：请求体是一段 WAV，包成 multipart 转发给硅基流动，回 { ok, text } */
async function handleTranscribe(req, res) {
  if (!ASR.key) return sendJson(res, 503, { ok: false, error: '未配置 SILICONFLOW_API_KEY' });
  let audio;
  try { audio = await readBody(req, 10 * 1024 * 1024); }
  catch (e) { return sendJson(res, 400, { ok: false, error: String(e.message || e) }); }
  if (audio.length < 100) return sendJson(res, 400, { ok: false, error: '空音频' });

  const boundary = '----mindlocal' + crypto.randomBytes(8).toString('hex');
  const body = Buffer.concat([
    Buffer.from(
      `--${boundary}\r\nContent-Disposition: form-data; name="model"\r\n\r\n${ASR.model}\r\n` +
      `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="seg.wav"\r\nContent-Type: audio/wav\r\n\r\n`, 'utf8'),
    audio,
    Buffer.from(`\r\n--${boundary}--\r\n`, 'utf8'),
  ]);

  try {
    const { status, text } = await new Promise((resolve, reject) => {
      const up = https.request({
        host: ASR.host, path: '/v1/audio/transcriptions', method: 'POST',
        headers: {
          'Authorization': 'Bearer ' + ASR.key,
          'Content-Type': 'multipart/form-data; boundary=' + boundary,
          'Content-Length': body.length,
        },
      }, r => {
        const out = [];
        r.on('data', c => out.push(c));
        r.on('end', () => resolve({ status: r.statusCode, text: Buffer.concat(out).toString('utf8') }));
      });
      up.setTimeout(60000, () => up.destroy(new Error('上游超时')));
      up.on('error', reject);
      up.end(body);
    });
    let j;
    try { j = JSON.parse(text); } catch (e) { j = null; }
    if (status !== 200 || !j || typeof j.text !== 'string') {
      const why = (j && (j.message || (j.error && j.error.message))) || text.slice(0, 200);
      return sendJson(res, 502, { ok: false, error: `ASR ${status}：${why}` });
    }
    sendJson(res, 200, { ok: true, text: j.text });
  } catch (e) {
    sendJson(res, 502, { ok: false, error: String(e.message || e) });
  }
}

/** 解码路径；`/%`、`/%zz` 这类非法转义会让 decodeURIComponent 抛 URIError */
function safePath(raw) {
  const p = String(raw || '/').split('?')[0].split('#')[0];
  let out;
  try { out = decodeURIComponent(p); } catch (e) { return null; }
  if (out.indexOf('\0') >= 0) return null;      // %00 截断，直接拒
  return out;
}

const server = http.createServer((req, res) => {
  handle(req, res).catch(e => {
    console.error('[MindLocal] 请求处理异常：', e && e.message);
    if (!res.headersSent) { res.writeHead(500); res.end('Internal Error'); } else { try { res.end(); } catch (e2) { /* 已断开 */ } }
  });
});

/** Host 白名单：挡 DNS rebinding。
 *  攻击者把自己的域名解析到 127.0.0.1，页面就能以「同源」身份打这个代理。
 *  只认 localhost / 127.0.0.1 / ::1，别的 Host 一律拒。 */
function hostAllowed(req) {
  const h = String(req.headers.host || '').toLowerCase();
  const name = h.startsWith('[') ? h.slice(0, h.indexOf(']') + 1) : h.split(':')[0];
  return name === 'localhost' || name === '127.0.0.1' || name === '[::1]' || name === '::1';
}

/** Origin 白名单：挡 CSRF。
 *  浏览器跨站 POST 一定带 Origin；curl 之类不带，放行。 */
function originAllowed(req) {
  const o = req.headers.origin;
  if (!o) return true;
  try {
    const u = new URL(o);
    return (u.hostname === 'localhost' || u.hostname === '127.0.0.1' || u.hostname === '::1')
      && u.port === String(PORT);
  } catch (e) { return false; }
}

// 粗粒度限流：AI / ASR 都是要花钱的，别让一个跑飞的脚本把额度刷光
const RATE = { windowMs: 60000, max: +(process.env.API_RATE_LIMIT || 60), hits: [] };
function rateOk() {
  const now = Date.now();
  while (RATE.hits.length && now - RATE.hits[0] > RATE.windowMs) RATE.hits.shift();
  if (RATE.hits.length >= RATE.max) return false;
  RATE.hits.push(now);
  return true;
}

async function handle(req, res) {
  const urlPath = safePath(req.url);
  if (urlPath === null) { res.writeHead(400); return res.end('Bad Request'); }

  if (!hostAllowed(req)) { res.writeHead(403); return res.end('Forbidden host'); }

  if (urlPath.startsWith('/api/')) {
    if (!originAllowed(req)) return sendJson(res, 403, { ok: false, error: '跨站请求被拒绝' });
    if (req.method === 'POST') {
      const ct = String(req.headers['content-type'] || '').split(';')[0].trim().toLowerCase();
      const want = urlPath === '/api/asr/transcribe'
        ? ['audio/wav', 'audio/webm', 'audio/mp4', 'application/octet-stream']
        : ['application/json'];
      // 简单请求（text/plain、form-urlencoded、multipart）是 CSRF 的常用载体，一并挡掉
      if (!want.includes(ct)) return sendJson(res, 415, { ok: false, error: '不支持的 Content-Type：' + (ct || '(空)') });
      if (!rateOk()) return sendJson(res, 429, { ok: false, error: '请求过于频繁，请稍后再试' });
    }
  }

  if (urlPath === '/api/ai/status') {
    return sendJson(res, 200, {
      ok: true, enabled: !!AI.key, provider: 'MiniMax', model: AI.model,
      asr: { enabled: !!ASR.key, provider: '硅基流动', model: ASR.model },
    });
  }
  if (urlPath === '/api/ai/chat') {
    if (req.method !== 'POST') { res.writeHead(405); return res.end('Method Not Allowed'); }
    return handleChat(req, res);
  }
  if (urlPath === '/api/asr/transcribe') {
    if (req.method !== 'POST') { res.writeHead(405); return res.end('Method Not Allowed'); }
    return handleTranscribe(req, res);
  }
  if (urlPath.startsWith('/api/')) return sendJson(res, 404, { ok: false, error: '未知接口' });

  // ---- 静态文件 ----
  // 这里刻意用白名单而不是黑名单。之前拦 `.env` / `.git` 的正则是大小写敏感的，
  // 而 macOS / Windows 的文件系统不敏感 —— `/.ENV.LOCAL` 就能绕过 403 把密钥读走。
  // 只放行已知扩展名、且路径里不含以 . 开头的段，比列黑名单可靠得多。
  const file = path.normalize(path.join(ROOT, urlPath === '/' ? 'index.html' : urlPath));
  const rel = path.relative(ROOT, file);
  if (rel.startsWith('..') || path.isAbsolute(rel)) { res.writeHead(403); return res.end('Forbidden'); }

  const segs = rel.split(path.sep);
  if (segs.some(seg => seg.startsWith('.'))) { res.writeHead(403); return res.end('Forbidden'); }

  const ext = path.extname(file).toLowerCase();
  if (!Object.prototype.hasOwnProperty.call(MIME, ext)) { res.writeHead(403); return res.end('Forbidden'); }

  // 只有前端资源该对外发：根目录仅 index.html，其余必须在 js/ 或 css/ 下。
  // 否则 serve.js、package.json 这些服务端文件也会被原样发出去。
  const PUBLIC_DIRS = ['js', 'css', 'assets'];
  const okPath = (segs.length === 1 && rel === 'index.html') || PUBLIC_DIRS.includes(segs[0]);
  if (!okPath) { res.writeHead(403); return res.end('Forbidden'); }

  fs.readFile(file, (err, data) => {
    if (err) { res.writeHead(404); res.end('Not Found'); return; }
    res.writeHead(200, { 'Content-Type': MIME[ext], 'X-Content-Type-Options': 'nosniff' });
    res.end(data);
  });
}

// 单个畸形请求不该把整个进程带走
server.on('clientError', (err, socket) => {
  if (socket.writable) socket.end('HTTP/1.1 400 Bad Request\r\n\r\n');
});

// 启动失败必须以非 0 退出。之前 uncaughtException 把 EADDRINUSE、非法端口
// 这类致命错误也一并吞了，进程静悄悄退成 0，脚本和 supervisor 都以为启动成功。
const FATAL = new Set(['EADDRINUSE', 'EACCES', 'EADDRNOTAVAIL', 'ERR_SOCKET_BAD_PORT']);
function fatal(e) {
  console.error('[MindLocal] 启动失败：' + (e && (e.code || e.message)));
  if (e && e.code === 'EADDRINUSE') console.error(`  端口 ${PORT} 已被占用，换一个：node serve.js 5174`);
  process.exit(1);
}
server.on('error', fatal);
process.on('uncaughtException', e => {
  if (e && FATAL.has(e.code)) return fatal(e);
  console.error('[MindLocal] 未捕获异常：', e && e.message);
});
process.on('unhandledRejection', e => console.error('[MindLocal] 未处理的 Promise 拒绝：', e && (e.message || e)));

server.listen(PORT, HOST, () => {
  console.log(`MindLocal running at http://localhost:${PORT}`);
  console.log(AI.key
    ? `AI：${AI.model} @ ${AI.host}（密钥已加载，仅停留在本进程）`
    : 'AI：未配置 MINIMAX_API_KEY —— 前端会提示 AI 未连接');
  console.log(ASR.key
    ? `ASR：${ASR.model} @ ${ASR.host}（实时听记走 /api/asr/transcribe 转写）`
    : 'ASR：未配置 SILICONFLOW_API_KEY —— 实时听记无法转写');
});
