// db.js — IndexedDB 主存储，异常/受限时自动降级到 localStorage。
// 表：sources / favs / history（keyPath=id）、kv（keyPath=k）

const NAME = 'oh-site-db';
const VER = 1;
const STORES = ['sources', 'favs', 'history', 'kv'];
const LS_KEY = 'oh-site-ls';
const OPEN_TIMEOUT = 1800;

let _db = null;
let useLS = false;

/* ---------- localStorage 兜底 ---------- */
const EMPTY = () => ({ sources: [], favs: [], history: [], kv: [] });
function lsRead() {
  try {
    const d = JSON.parse(localStorage.getItem(LS_KEY) || 'null');
    if (!d || typeof d !== 'object') return EMPTY();
    for (const s of STORES) if (!Array.isArray(d[s])) d[s] = [];
    return d;
  } catch (e) { return EMPTY(); }
}
function lsWrite(d) {
  try { localStorage.setItem(LS_KEY, JSON.stringify(d)); } catch (e) { /* 配额满就算了 */ }
}
const keyOf = (name) => (name === 'kv' ? 'k' : 'id');

/* ---------- IndexedDB ---------- */
function open() {
  if (_db) return _db;
  _db = new Promise((resolve, reject) => {
    let done = false;
    const timer = setTimeout(() => {
      if (done) return;
      done = true; useLS = true;
      reject(new Error('IndexedDB 无响应，已切换到本地存储模式'));
    }, OPEN_TIMEOUT);
    let r;
    try { r = indexedDB.open(NAME, VER); }
    catch (e) { done = true; clearTimeout(timer); useLS = true; reject(e); return; }
    r.onupgradeneeded = () => {
      const db = r.result;
      for (const s of STORES) {
        if (!db.objectStoreNames.contains(s)) db.createObjectStore(s, { keyPath: keyOf(s) });
      }
    };
    r.onsuccess = () => {
      if (done) return;
      done = true; clearTimeout(timer); resolve(r.result);
    };
    r.onerror = () => {
      if (done) return;
      done = true; clearTimeout(timer); useLS = true; reject(r.error);
    };
    r.onblocked = () => {
      if (done) return;
      done = true; clearTimeout(timer); useLS = true;
      reject(new Error('数据库被其他标签页占用'));
    };
  }).catch((e) => { _db = null; throw e; });
  return _db;
}

const wrap = (r) => new Promise((res, rej) => {
  r.onsuccess = () => res(r.result);
  r.onerror = () => rej(r.error);
});

async function store(name, mode = 'readonly') {
  const db = await open();
  return db.transaction(name, mode).objectStore(name);
}

/* ---------- 统一入口 ---------- */
export const DB = {
  get mode() { return useLS ? 'localStorage' : 'indexedDB'; },

  async all(name) {
    if (useLS) return lsRead()[name] || [];
    try { return await wrap((await store(name)).getAll()); }
    catch (e) { useLS = true; return lsRead()[name] || []; }
  },

  async get(name, key) {
    if (useLS) return (lsRead()[name] || []).find((x) => x[keyOf(name)] === key) || null;
    try { return await wrap((await store(name)).get(key)); }
    catch (e) { useLS = true; return (lsRead()[name] || []).find((x) => x[keyOf(name)] === key) || null; }
  },

  async put(name, val) {
    if (useLS) {
      const d = lsRead(); const arr = d[name] || [];
      const i = arr.findIndex((x) => x[keyOf(name)] === val[keyOf(name)]);
      if (i >= 0) arr[i] = val; else arr.push(val);
      d[name] = arr; lsWrite(d); return;
    }
    try { return await wrap((await store(name, 'readwrite')).put(val)); }
    catch (e) {
      useLS = true;
      const d = lsRead(); const arr = d[name] || [];
      const i = arr.findIndex((x) => x[keyOf(name)] === val[keyOf(name)]);
      if (i >= 0) arr[i] = val; else arr.push(val);
      d[name] = arr; lsWrite(d);
    }
  },

  async del(name, key) {
    if (useLS) {
      const d = lsRead();
      d[name] = (d[name] || []).filter((x) => x[keyOf(name)] !== key);
      lsWrite(d); return;
    }
    try { return await wrap((await store(name, 'readwrite')).delete(key)); }
    catch (e) {
      useLS = true;
      const d = lsRead();
      d[name] = (d[name] || []).filter((x) => x[keyOf(name)] !== key);
      lsWrite(d);
    }
  },

  async clear(name) {
    if (useLS) { const d = lsRead(); d[name] = []; lsWrite(d); return; }
    try { return await wrap((await store(name, 'readwrite')).clear()); }
    catch (e) { useLS = true; const d = lsRead(); d[name] = []; lsWrite(d); }
  },

  /* ---------- 业务便捷方法 ---------- */
  async setting(k, d = null) {
    const r = await this.get('kv', k);
    return r ? r.v : d;
  },
  async setSetting(k, v) { return this.put('kv', { k, v }); },

  sources() { return this.all('sources'); },
  async saveSource(src) { src.updatedAt = Date.now(); return this.put('sources', src); },

  favs() { return this.all('favs'); },
  async toggleFav(rec) {
    const key = rec.sourceId + '|' + rec.url;
    const has = await this.get('favs', key);
    if (has) { await this.del('favs', key); return false; }
    await this.put('favs', { id: key, ...rec, at: Date.now() });
    return true;
  },
  async isFav(sourceId, url) { return !!(await this.get('favs', sourceId + '|' + url)); },

  history() { return this.all('history'); },
  async touchHistory(rec) {
    const key = rec.sourceId + '|' + rec.url;
    const old = await this.get('history', key);
    await this.put('history', { id: key, ...rec, at: Date.now(), times: (old && old.times || 0) + 1 });
  },

  async dropAll() { for (const s of STORES) await this.clear(s); },

  async export() {
    const out = { app: 'oh-site', version: 1, at: Date.now(), data: {} };
    for (const s of STORES) out.data[s] = await this.all(s);
    return out;
  },
  async import(json) {
    const d = json && json.data;
    if (!d) throw new Error('备份文件格式不对');
    for (const s of STORES) {
      await this.clear(s);
      for (const row of d[s] || []) await this.put(s, row);
    }
  }
};

export default DB;
