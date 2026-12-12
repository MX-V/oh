import { DB } from './db.js';
import { Rules } from './rules.js';

const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => Array.from(el.querySelectorAll(s));

const state = {
  sites: [],
  favs: [],
  progress: [],
  currentSite: null,
  currentPage: 0,
  currentItems: [],
  currentDetail: null, // { site, item, images, video }
  readerIdx: 0,
  readerMode: 'single',
  favMode: false,
  proxy: '',
  searchQuery: ''
};

// ---------- UI helpers ----------
function toast(msg, ms = 2200) {
  const t = $('#toast');
  t.textContent = msg; t.classList.remove('hidden');
  clearTimeout(t._t); t._t = setTimeout(() => t.classList.add('hidden'), ms);
}
function setTitle(s) { $('#title').textContent = s; }
function showView(name) {
  $$('.view').forEach(v => v.classList.remove('active'));
  $('#view-' + name).classList.add('active');
  $('#btn-back').classList.toggle('hidden', name === 'sites' || name === 'favs' || name === 'settings');
  $$('#bottombar button').forEach(b => b.classList.toggle('active', b.dataset.view === name));
}
function modal(title, html, onMount) {
  $('#modal-title').textContent = title;
  $('#modal-body').innerHTML = html;
  $('#modal').classList.remove('hidden');
  if (onMount) onMount($('#modal-body'));
}
function closeModal() { $('#modal').classList.add('hidden'); }
$('#modal-close').onclick = closeModal;
$('#modal').onclick = (e) => { if (e.target === $('#modal')) closeModal(); };

// ---------- 站点列表 ----------
async function renderSites() {
  state.sites = await DB.allSites();
  state.favs = await DB.allFavs();
  const list = $('#site-list');
  list.innerHTML = '';
  const sites = state.favMode ? [] : state.sites;
  $('#sites-empty').classList.toggle('hidden', sites.length > 0);
  for (const s of sites) {
    const card = document.createElement('div');
    card.className = 'site-card';
    const pageCount = (s.rule && s.rule.pages) ? s.rule.pages.length : 0;
    card.innerHTML = `<div class="si">▦</div><div class="info"><div class="nm"></div><div class="meta">${pageCount} 个分区 · ${s.type || 'html'}</div></div><button class="del" title="删除">✕</button>`;
    $('.nm', card).textContent = s.name;
    card.onclick = (e) => { if (e.target.classList.contains('del')) return; openSite(s); };
    $('.del', card).onclick = async (e) => {
      e.stopPropagation();
      if (!confirm('删除站点「' + s.name + '」？')) return;
      await DB.delSite(s.id);
      toast('已删除'); renderSites();
    };
    list.appendChild(card);
  }
  if (state.favMode) renderFavs();
}

async function renderFavs() {
  const list = $('#site-list');
  const favs = state.favs;
  $('#sites-empty').classList.toggle('hidden', favs.length > 0);
  if (!favs.length) { $('#sites-empty p').textContent = '还没有收藏'; }
  else $('#sites-empty p').textContent = '还没有站点';
  for (const f of favs) {
    const card = document.createElement('div');
    card.className = 'item-card';
    card.innerHTML = (f.cover ? `<img src="${esc(f.cover)}" loading="lazy">` : '<div class="noimg">☆</div>') +
      `<div class="it"><div class="t"></div><div class="s">${esc(f.siteName || '')}</div></div><button class="fav">★</button>`;
    $('.t', card).textContent = f.title;
    card.onclick = (e) => { if (e.target.classList.contains('fav')) return; openDetail(f.siteId, f.item, f.pageUrl); };
    $('.fav', card).onclick = async (e) => {
      e.stopPropagation(); await DB.delFav(f.key); toast('已取消收藏'); renderFavs();
    };
    list.appendChild(card);
  }
}

function esc(s) { return String(s || '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); }

// ---------- 导入站点 ----------
function openImport() {
  modal('导入站点规则', `
    <p class="hint">粘贴 Yealico 风格的明文规则 JSON。官网 <b>yealico.app</b> 的站点规则示例可直接复制使用。</p>
    <label>规则 JSON</label>
    <textarea id="rule-input" placeholder='{"name":"站点名","pages":[{"name":"分区","listUrl":"https://...","listRule":{...}}]}'></textarea>
    <div class="row"><button class="btn" id="do-import">导入</button><button class="btn ghost" id="do-file">从文件导入</button></div>
    <input type="file" id="rule-file" accept=".json,application/json" class="hidden">
    <p class="hint" id="import-msg"></p>
  `, (body) => {
    $('#do-import', body).onclick = async () => {
      const txt = $('#rule-input', body).value.trim();
      if (!txt) return toast('先粘贴规则 JSON');
      try { await addRule(JSON.parse(txt)); closeModal(); }
      catch (e) { $('#import-msg', body).textContent = '解析失败：' + e.message; }
    };
    $('#do-file', body).onclick = () => $('#rule-file', body).click();
    $('#rule-file', body).onchange = async (e) => {
      const f = e.target.files[0]; if (!f) return;
      try { await addRule(JSON.parse(await f.text())); closeModal(); }
      catch (err) { $('#import-msg', body).textContent = '文件解析失败：' + err.message; }
    };
  });
}

async function addRule(rule) {
  if (!rule || (!rule.pages && !rule.listUrl)) throw new Error('缺少 pages 或 listUrl 字段');
  const name = rule.name || '未命名站点';
  const id = 's_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6);
  const site = { id, name, rule, type: Rules.detectType(rule), createdAt: Date.now() };
  await DB.putSite(site);
  toast('已导入「' + name + '」');
  state.favMode = false;
  await renderSites();
}

// ---------- 站点内容列表 ----------
async function openSite(site, pageIdx = 0) {
  state.currentSite = site;
  state.currentPage = pageIdx;
  state.searchQuery = '';
  setTitle(site.name);
  showView('list');
  renderTabs();
  await loadList();
}

function renderTabs() {
  const tabs = $('#list-tabs');
  tabs.innerHTML = '';
  const pages = state.currentSite.rule.pages || [state.currentSite.rule];
  pages.forEach((p, i) => {
    const b = document.createElement('button');
    b.className = 'tab' + (i === state.currentPage ? ' active' : '');
    b.textContent = p.name || ('分区 ' + (i + 1));
    b.onclick = async () => { state.currentPage = i; renderTabs(); await loadList(1); };
    tabs.appendChild(b);
  });
}

async function loadList(page = 1) {
  const site = state.currentSite;
  if (!site) return;
  const pages = site.rule.pages || [site.rule];
  const pr = pages[state.currentPage] || pages[0];
  const url = Rules.fillPage(pr.listUrl || pr.url || '', page);
  const status = $('#list-status');
  const list = $('#item-list');
  if (page === 1) list.innerHTML = '<div class="status">加载中…</div>';
  status.textContent = '';
  try {
    const { text, via } = await Rules.fetchText(url, { proxy: state.proxy });
    let items = Rules.parseList(text, pr, url, pr.type || site.type);
    if (state.searchQuery) {
      const q = state.searchQuery.toLowerCase();
      items = items.filter(o => (o.title || '').toLowerCase().includes(q));
    }
    state.currentItems = items;
    state.currentListUrl = url;
    state.currentPageNum = page;
    renderItems(items);
    status.textContent = `第 ${page} 页 · ${items.length} 条 · 通道:${via} · ${url}`;
  } catch (e) {
    list.innerHTML = `<div class="status">加载失败：${esc(e.message)}<br><br>可在设置里更换抓取代理</div>`;
  }
}

function renderItems(items) {
  const list = $('#item-list');
  list.innerHTML = '';
  const favKeys = new Set(state.favs.map(f => f.key));
  for (const item of items) {
    const key = (state.currentSite.id + '|' + (item.url || item.idCode || item.title));
    const card = document.createElement('div');
    card.className = 'item-card';
    card.innerHTML = (item.cover ? `<img src="${esc(item.cover)}" loading="lazy" referrerpolicy="no-referrer">` : '<div class="noimg">▧</div>') +
      `<div class="it"><div class="t"></div><div class="s">${esc((item.desc || item.category || '').slice(0, 60))}</div></div><button class="fav">${favKeys.has(key) ? '★' : '☆'}</button>`;
    $('.t', card).textContent = item.title || item.name || '未命名';
    card.onclick = (e) => { if (e.target.classList.contains('fav')) return; openDetail(state.currentSite.id, item, state.currentListUrl); };
    $('.fav', card).onclick = async (e) => {
      e.stopPropagation();
      if (favKeys.has(key)) { await DB.delFav(key); e.target.textContent = '☆'; toast('已取消收藏'); }
      else {
        await DB.putFav({ key, siteId: state.currentSite.id, siteName: state.currentSite.name, item, cover: item.cover, title: item.title || item.name });
        e.target.textContent = '★'; toast('已收藏');
      }
      state.favs = await DB.allFavs();
    };
    list.appendChild(card);
  }
  if (!items.length) list.innerHTML = '<div class="status">没有内容</div>';
  // 翻页
  const next = document.createElement('button');
  next.className = 'btn ghost'; next.textContent = '下一页';
  next.onclick = () => loadList((state.currentPageNum || 1) + 1);
  list.appendChild(next);
}

// ---------- 详情 / 阅读 ----------
async function openDetail(siteId, item, pageUrl) {
  const site = await DB.getSite(siteId);
  if (!site) return toast('站点不存在');
  setTitle(item.title || item.name || '阅读');
  try {
    let detailUrl = item.url || item.idCode || '';
    // idCode 常是正则提取出的纯 ID（如 onepiece），需按规则模板拼回完整 URL
    if (detailUrl && !/^https?:\/\//i.test(detailUrl)) {
      const pages = site.rule.pages || [site.rule];
      const pr = pages.find(p => p.detailRule) || pages[0];
      const tpl = (pr && (pr.detailUrl || pr.detailUrlTemplate)) || '';
      if (tpl) detailUrl = tpl.replace(/\{id\}/g, detailUrl).replace(/\{idCode\}/g, detailUrl);
      else if (state.currentListUrl) {
        try { detailUrl = new URL(detailUrl, state.currentListUrl).href; } catch (e) {}
      }
    }
    if (!detailUrl) return toast('该条目没有详情链接（规则缺少 url/idCode 字段）');
    const { text, via } = await Rules.fetchText(detailUrl, { proxy: state.proxy });
    const pages = site.rule.pages || [site.rule];
    const pr = pages.find(p => JSON.stringify(p).includes('detailRule')) || pages[state.currentPage] || pages[0];
    const parsed = Rules.parseDetail(text, pr.detailRule, detailUrl, pr.type || site.type);
    state.currentDetail = { site, item, ...parsed, detailUrl };

    const prog = await DB.getSetting('prog_' + siteId + '|' + (item.url || item.title), 0);
    if (parsed.video) { playVideo(parsed.video); return; }
    if (!parsed.images.length) return toast('未解析到图片，规则可能需要调整');
    state.readerIdx = prog || 0;
    showView('reader');
    renderReader();
  } catch (e) {
    toast('加载失败：' + e.message);
  }
}

function renderReader() {
  const c = $('#reader-content');
  const d = state.currentDetail;
  if (!d) return;
  c.className = 'reader-content ' + state.readerMode + (state.readerMode === 'double' && $('#reader-mode').dataset.rtl === '1' ? ' rtl' : '');
  c.innerHTML = '';
  const imgs = state.readerMode === 'continuous' ? d.images : d.images.slice(state.readerIdx, state.readerIdx + (state.readerMode === 'double' ? 2 : 1));
  for (const src of imgs) {
    const img = document.createElement('img');
    img.src = src; img.loading = 'lazy'; img.referrerPolicy = 'no-referrer';
    c.appendChild(img);
  }
  const per = state.readerMode === 'double' ? 2 : 1;
  $('#reader-page').textContent = `${state.readerIdx + 1} / ${d.images.length}`;
  // 保存进度
  const key = 'prog_' + d.site.id + '|' + (d.item.url || d.item.title);
  DB.setSetting(key, state.readerIdx);
}
$('#reader-prev').onclick = () => { state.readerIdx = Math.max(0, state.readerIdx - (state.readerMode === 'double' ? 2 : 1)); renderReader(); };
$('#reader-next').onclick = () => {
  const d = state.currentDetail; if (!d) return;
  const per = state.readerMode === 'double' ? 2 : 1;
  state.readerIdx = Math.min(Math.max(0, d.images.length - 1), state.readerIdx + per);
  renderReader();
};
$('#reader-mode').onchange = (e) => { state.readerMode = e.target.value; state.readerIdx = 0; renderReader(); };
$('#reader-settings').onclick = () => {
  $('#reader-mode').dataset.rtl = $('#reader-mode').dataset.rtl === '1' ? '0' : '1';
  toast($('#reader-mode').dataset.rtl === '1' ? '双页从右到左' : '双页从左到右');
  renderReader();
};

async function playVideo(src) {
  setTitle('视频');
  showView('video');
  const v = $('#video-player');
  v.innerHTML = '';
  // m3u8 需要 hls.js
  if (/\.m3u8(\?|$)/i.test(src) && !v.canPlayType('application/vnd.apple.mpegurl')) {
    await loadHls(() => {
      if (window.Hls && window.Hls.isSupported()) {
        const hls = new window.Hls(); hls.loadSource(src); hls.attachMedia(v);
      } else v.src = src;
    });
  } else {
    v.src = src;
  }
  v.play().catch(() => {});
}
function loadHls(cb) {
  if (window.Hls) return cb();
  const s = document.createElement('script');
  s.src = 'https://cdn.jsdelivr.net/npm/hls.js@1.5.17/dist/hls.min.js';
  s.onload = cb; s.onerror = () => { toast('HLS 库加载失败'); cb(); };
  document.head.appendChild(s);
}

// ---------- 设置 ----------
function openSettings() {
  modal('设置', `
    <div class="setting-item">
      <div class="lbl">抓取代理地址</div>
      <div class="desc">浏览器直连会被跨域拦截，留空则自动依次尝试内置代理。自定义格式：https://your-proxy/?url={url}</div>
      <input id="set-proxy" placeholder="留空 = 自动">
    </div>
    <div class="setting-item">
      <div class="lbl">导出备份</div>
      <div class="desc">规则、收藏、阅读进度打包成 JSON，存到「文件」App，Safari 清数据后可恢复。</div>
      <button class="btn" id="do-export">导出备份</button>
    </div>
    <div class="setting-item">
      <div class="lbl">导入备份</div>
      <button class="btn ghost" id="do-importbak">选择备份文件</button>
      <input type="file" id="bak-file" accept=".json" class="hidden">
    </div>
    <div class="setting-item">
      <div class="lbl">内置示例规则</div>
      <div class="desc">一键加载 Manga Park 示例规则，验证引擎是否工作。</div>
      <button class="btn ghost" id="load-sample">加载示例</button>
    </div>
    <button class="btn danger" id="clear-all">清空所有数据</button>
  `, async (body) => {
    $('#set-proxy', body).value = state.proxy || '';
    $('#set-proxy', body).onchange = async (e) => {
      state.proxy = e.target.value.trim(); await DB.setSetting('proxy', state.proxy); toast('代理已保存');
    };
    $('#do-export', body).onclick = exportBackup;
    $('#do-importbak', body).onclick = () => $('#bak-file', body).click();
    $('#bak-file', body).onchange = async (e) => {
      const f = e.target.files[0]; if (!f) return;
      try { await DB.importAll(JSON.parse(await f.text())); toast('恢复成功'); closeModal(); await init(); }
      catch (err) { toast('恢复失败：' + err.message); }
    };
    $('#load-sample', body).onclick = async () => {
      try {
        const r = await fetch('sample-rule.json').then(r => r.json());
        await addRule(r); closeModal();
      } catch (e) { toast('示例加载失败：' + e.message); }
    };
    $('#clear-all', body).onclick = async () => {
      if (!confirm('确定清空所有站点、收藏和进度？此操作不可恢复！')) return;
      await DB.importAll({ app: 'reader-pwa', version: 1, sites: [], favs: [], progress: [], settings: [] });
      closeModal(); await init(); toast('已清空');
    };
  });
}

function exportBackup() {
  DB.exportAll().then(data => {
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url; a.download = 'reader-backup-' + new Date().toISOString().slice(0, 10) + '.json';
    a.click(); URL.revokeObjectURL(url);
    toast('备份已导出');
  });
}

// ---------- 事件绑定 ----------
$('#btn-back').onclick = async () => {
  if ($('#view-reader').classList.contains('active') || $('#view-video').classList.contains('active')) {
    showView('list'); setTitle(state.currentSite ? state.currentSite.name : '我的站点');
  } else if ($('#view-list').classList.contains('active')) {
    showView('sites'); setTitle('我的站点');
  }
};
$('#btn-add').onclick = openImport;
$('#btn-search').onclick = () => {
  if (!$('#view-list').classList.contains('active')) return toast('先进入一个站点');
  modal('搜索当前站点', `<input id="search-q" placeholder="关键词"><button class="btn" id="do-search">搜索</button>`, (body) => {
    $('#search-q', body).value = state.searchQuery;
    const go = () => { state.searchQuery = $('#search-q', body).value.trim(); closeModal(); loadList(1); };
    $('#do-search', body).onclick = go;
    $('#search-q', body).onkeydown = e => { if (e.key === 'Enter') go(); };
  });
};
$$('#bottombar button').forEach(b => b.onclick = async () => {
  const v = b.dataset.view;
  if (v === 'settings') return openSettings();
  if (v === 'favs') { state.favMode = true; setTitle('收藏'); showView('sites'); await renderSites(); return; }
  state.favMode = false; setTitle('我的站点'); showView('sites'); await renderSites();
});

// ---------- 初始化 ----------
async function init() {
  state.proxy = await DB.getSetting('proxy', '');
  await renderSites();
  showView('sites');
}
init();

// Service Worker
if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('./sw.js').catch(e => console.warn('SW 注册失败', e));
}
