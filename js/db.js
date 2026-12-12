// IndexedDB 封装：站点规则、收藏、阅读进度、设置
const DB_NAME = 'reader-db';
const DB_VER = 1;
let _db = null;

function open() {
  return new Promise((resolve, reject) => {
    if (_db) return resolve(_db);
    const req = indexedDB.open(DB_NAME, DB_VER);
    req.onupgradeneeded = (e) => {
      const db = e.target.result;
      if (!db.objectStoreNames.contains('sites')) db.createObjectStore('sites', { keyPath: 'id' });
      if (!db.objectStoreNames.contains('favs')) db.createObjectStore('favs', { keyPath: 'key' });
      if (!db.objectStoreNames.contains('progress')) db.createObjectStore('progress', { keyPath: 'key' });
      if (!db.objectStoreNames.contains('settings')) db.createObjectStore('settings', { keyPath: 'key' });
    };
    req.onsuccess = () => { _db = req.result; resolve(_db); };
    req.onerror = () => reject(req.error);
  });
}

function tx(store, mode, fn) {
  return open().then(db => new Promise((resolve, reject) => {
    const t = db.transaction(store, mode);
    const s = t.objectStore(store);
    let result;
    const req = fn(s);
    if (req) req.onsuccess = () => { result = req.result; };
    t.oncomplete = () => resolve(result);
    t.onerror = () => reject(t.error);
  }));
}

const DB = {
  async allSites() { return tx('sites', 'readonly', s => s.getAll()); },
  async getSite(id) { return tx('sites', 'readonly', s => s.get(id)); },
  async putSite(site) { return tx('sites', 'readwrite', s => s.put(site)); },
  async delSite(id) { return tx('sites', 'readwrite', s => s.delete(id)); },

  async allFavs() { return tx('favs', 'readonly', s => s.getAll()); },
  async putFav(fav) { return tx('favs', 'readwrite', s => s.put(fav)); },
  async delFav(key) { return tx('favs', 'readwrite', s => s.delete(key)); },

  async allProgress() { return tx('progress', 'readonly', s => s.getAll()); },
  async putProgress(p) { return tx('progress', 'readwrite', s => s.put(p)); },

  async getSetting(key, def) {
    const r = await tx('settings', 'readonly', s => s.get(key));
    return r ? r.value : def;
  },
  async setSetting(key, value) { return tx('settings', 'readwrite', s => s.put({ key, value })); },

  // 备份：导出全部数据
  async exportAll() {
    const [sites, favs, progress, settings] = await Promise.all([
      this.allSites(), this.allFavs(), this.allProgress(),
      tx('settings', 'readonly', s => s.getAll())
    ]);
    return { app: 'reader-pwa', version: 1, exportedAt: new Date().toISOString(), sites, favs, progress, settings };
  },

  // 恢复：清空后写入
  async importAll(data) {
    if (!data || data.app !== 'reader-pwa') throw new Error('不是有效的备份文件');
    const clear = (store) => tx(store, 'readwrite', s => s.clear());
    await Promise.all(['sites', 'favs', 'progress', 'settings'].map(clear));
    for (const site of (data.sites || [])) await this.putSite(site);
    for (const f of (data.favs || [])) await this.putFav(f);
    for (const p of (data.progress || [])) await this.putProgress(p);
    for (const st of (data.settings || [])) await this.setSetting(st.key, st.value);
  }
};

export { DB };
export default DB;
window.DB = DB;
