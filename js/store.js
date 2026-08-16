/* MindLocal — 存储层（IndexedDB）
 *
 * 为什么不用 localStorage：它只有 ~5MB，而每份文档带 20 个完整历史快照，
 * 一个中等大小的导图能占到几百 KB —— 二三十个文档就写不进去了，
 * 而且写满之后 setItem 直接抛异常，用户会莫名其妙丢数据。
 *
 * 结构：
 *   docs 表 —— 一份文档一条记录（含 root / notes / comments / history）
 *   meta 表 —— 设置、当前打开的文档 id
 * 旧的 localStorage 数据会在首次启动时自动搬过来，并保留原件不删。 */
(function () {
  'use strict';
  const ML = (window.ML = window.ML || {});   // store.js 先于 data.js 加载，这里负责建壳

  const DB_NAME = 'mindlocal';
  const DB_VER = 1;
  const S_DOCS = 'docs';
  const S_META = 'meta';

  const LS_DOCS = 'mindlocal.docs';
  const LS_CUR = 'mindlocal.currentDoc';
  const LS_SET = 'mindlocal.settings';

  const DEFAULT_SETTINGS = { linkStyle: '手绘', librarySort: 'updated' };

  let db = null;
  let memFallback = null;      // IndexedDB 不可用时退回内存 + localStorage

  function open() {
    return new Promise((resolve, reject) => {
      if (!window.indexedDB) return reject(new Error('浏览器不支持 IndexedDB'));
      const req = indexedDB.open(DB_NAME, DB_VER);
      req.onupgradeneeded = e => {
        const d = e.target.result;
        if (!d.objectStoreNames.contains(S_DOCS)) {
          const s = d.createObjectStore(S_DOCS, { keyPath: 'id' });
          s.createIndex('updated', 'updated');
          s.createIndex('folder', 'folder');
        }
        if (!d.objectStoreNames.contains(S_META)) d.createObjectStore(S_META);
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error || new Error('打不开数据库'));
      req.onblocked = () => reject(new Error('数据库被其他标签页占用'));
    });
  }

  const tx = (store, mode) => db.transaction(store, mode).objectStore(store);
  const wrap = req => new Promise((res, rej) => { req.onsuccess = () => res(req.result); req.onerror = () => rej(req.error); });

  /** 旧版数据搬家：localStorage → IndexedDB。原件保留，出问题还能找回来。
   *
   *  按 id 逐条比对，而不是「库里有记录就整体跳过」：
   *  之前只要 IndexedDB 里有任意一条（比如上次迁移中途失败、或者新建过一个文档），
   *  剩下的旧文档就永远搬不过来，用户看到的是「我的图不见了」。 */
  async function migrate() {
    let old = [];
    try { old = JSON.parse(localStorage.getItem(LS_DOCS) || '[]'); } catch (e) { old = []; }
    if (!Array.isArray(old) || !old.length) return 0;

    const existing = new Set((await wrap(tx(S_DOCS, 'readonly').getAllKeys())) || []);
    const todo = old.filter(d => d && d.id && !existing.has(d.id));
    if (!todo.length) return 0;

    const t = db.transaction([S_DOCS, S_META], 'readwrite');
    todo.forEach(d => t.objectStore(S_DOCS).put(normalize(d)));
    if (!existing.size) {                       // 首次搬家才带上当时的当前文档与设置
      const cur = localStorage.getItem(LS_CUR);
      if (cur) t.objectStore(S_META).put(cur, 'currentDoc');
      try {
        const set = JSON.parse(localStorage.getItem(LS_SET) || '{}');
        t.objectStore(S_META).put(Object.assign({}, DEFAULT_SETTINGS, set), 'settings');
      } catch (e) { /* 设置丢了无所谓 */ }
    }
    await new Promise((res, rej) => { t.oncomplete = res; t.onerror = () => rej(t.error); });
    localStorage.setItem('mindlocal.migratedAt', String(Date.now()));
    return todo.length;
  }

  /** 补齐新增字段，老文档也能直接用 */
  function normalize(d) {
    d.folder = d.folder || '未分类';
    d.created = d.created || d.updated || Date.now();
    d.updated = d.updated || Date.now();
    d.notes = d.notes || [];
    d.comments = d.comments || [];
    d.history = d.history || [];
    d.starred = !!d.starred;
    return d;
  }

  const store = (ML.store = {
    ready: false,
    engine: '',          // 'indexeddb' | 'localstorage'
    migrated: 0,

    degraded: '',       // 非空表示当前是降级状态，界面要明确告诉用户

    async init() {
      try {
        db = await open();
        store.engine = 'indexeddb';
        try {
          store.migrated = await migrate();
        } catch (e) {
          // 库能开但搬家失败：数据还在 localStorage，别假装没事
          store.degraded = '旧数据迁移失败：' + (e.message || e) + '（原始数据仍在 localStorage，未丢）';
          console.error('[MindLocal] ' + store.degraded);
        }
      } catch (e) {
        // 隐私模式 / 老浏览器：退回 localStorage，功能不变只是容量小
        store.engine = 'localstorage';
        try { memFallback = JSON.parse(localStorage.getItem(LS_DOCS) || '[]'); } catch (e2) { memFallback = []; }
        // 降级最危险的一点：IndexedDB 里可能已经存着文档，这时候用户会以为它们没了。
        store.degraded = 'IndexedDB 不可用（' + (e.message || e) + '），已降级到 localStorage。'
          + '如果之前存过文档，它们暂时看不到 —— 别在这个状态下新建覆盖，先换个浏览器或退出隐私模式。';
        console.error('[MindLocal] ' + store.degraded);
      }
      store.ready = true;
      return store;
    },

    async loadDocs() {
      if (store.engine === 'localstorage') return (memFallback || []).map(normalize);
      const all = await wrap(tx(S_DOCS, 'readonly').getAll());
      return all.map(normalize);
    },

    async putDoc(doc) {
      normalize(doc);
      if (store.engine === 'localstorage') {
        const i = memFallback.findIndex(d => d.id === doc.id);
        if (i >= 0) memFallback[i] = doc; else memFallback.push(doc);
        return persistFallback();
      }
      return wrap(tx(S_DOCS, 'readwrite').put(doc));
    },

    async putDocs(docs) {
      if (store.engine === 'localstorage') {
        docs.forEach(doc => {
          normalize(doc);
          const i = memFallback.findIndex(d => d.id === doc.id);
          if (i >= 0) memFallback[i] = doc; else memFallback.push(doc);
        });
        return persistFallback();
      }
      const t = db.transaction(S_DOCS, 'readwrite');
      docs.forEach(d => t.objectStore(S_DOCS).put(normalize(d)));
      return new Promise((res, rej) => { t.oncomplete = res; t.onerror = () => rej(t.error); });
    },

    async deleteDoc(id) {
      if (store.engine === 'localstorage') {
        memFallback = memFallback.filter(d => d.id !== id);
        return persistFallback();
      }
      return wrap(tx(S_DOCS, 'readwrite').delete(id));
    },

    async getMeta(key, dflt) {
      if (store.engine === 'localstorage') {
        const raw = localStorage.getItem('mindlocal.meta.' + key);
        if (raw == null) return dflt;
        try { return JSON.parse(raw); } catch (e) { return raw; }
      }
      const v = await wrap(tx(S_META, 'readonly').get(key));
      return v === undefined ? dflt : v;
    },

    async setMeta(key, value) {
      if (store.engine === 'localstorage') {
        localStorage.setItem('mindlocal.meta.' + key, JSON.stringify(value));
        return;
      }
      return wrap(tx(S_META, 'readwrite').put(value, key));
    },

    loadSettings() { return store.getMeta('settings', {}).then(s => Object.assign({}, DEFAULT_SETTINGS, s || {})); },
    saveSettings(s) { return store.setMeta('settings', s); },
    getCurrentId() { return store.getMeta('currentDoc', null); },
    setCurrentId(id) { return store.setMeta('currentDoc', id); },

    /** 占用情况，给设置页显示 */
    async usage() {
      const docs = await store.loadDocs();
      const bytes = docs.reduce((n, d) => n + JSON.stringify(d).length, 0);
      let quota = null;
      if (navigator.storage && navigator.storage.estimate) {
        try { const e = await navigator.storage.estimate(); quota = { used: e.usage, total: e.quota }; } catch (e) { /* 拿不到就算了 */ }
      }
      return { docs: docs.length, bytes, quota, engine: store.engine };
    },
  });

  function persistFallback() {
    try { localStorage.setItem(LS_DOCS, JSON.stringify(memFallback)); }
    catch (e) { ML.toast && ML.toast({ msg: '存储已满，请删掉一些文档或导出备份' }); throw e; }
  }
})();
