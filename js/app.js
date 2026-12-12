// app.js — 视图与交互。以「源」为中心：源 → 列表 → 详情 → 内容(视频/图片)

import DB from './db.js';
import { grab, UA_IOS, buildProxyUrl, testProxy } from './net.js';
import { fill, abs } from './match.js';
import {
  compose, fetchList, fetchDetail, resolveContent, previewList,
  getProxy, setProxy, sniffList, sniffDetail, sniffContent
} from './source.js';

/* ---------------- 基础工具 ---------------- */
const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => Array.from(r.querySelectorAll(s));
const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

let toastTimer = null;
function toast(msg, ms = 2200) {
  const t = $('#toast');
  t.textContent = msg;
  t.classList.remove('hidden');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.add('hidden'), ms);
}

function modal(title, html, onMount) {
  $('#mtitle').textContent = title;
  $('#mbody').innerHTML = html;
  $('#modal').classList.remove('hidden');
  if (onMount) onMount($('#mbody'));
}
function closeModal() { $('#modal').classList.add('hidden'); }
$('#mclose').onclick = closeModal;
$('#modal').onclick = (e) => { if (e.target.id === 'modal') closeModal(); };

/* ---------------- 状态 ---------------- */
const S = {
  view: 'home',
  sources: [],
  src: null,          // 当前源
  catIdx: -1,
  page: 1,
  items: [],
  nextUrl: '',
  loading: false,
  item: null,         // 当前条目
  detail: null,       // { title, intro, chapters }
  images: [],
  query: ''
};

const VIEW_TITLE = { home: '合集', browse: '', detail: '', play: '播放', read: '阅读', fav: '收藏', set: '设置' };
const BACK_TO = { browse: 'home', detail: 'browse', play: 'detail', read: 'detail' };

function show(view, title) {
  S.view = view;
  const tt = $('#toast');
  if (tt) { clearTimeout(toastTimer); tt.classList.add('hidden'); }
  $$('.view').forEach((v) => v.classList.toggle('on', v.id === 'v-' + view));
  $('#ttl').textContent = title || VIEW_TITLE[view] || '合集';
  const noBack = ['home', 'browse', 'fav', 'set'].includes(view);
  $('#back').classList.toggle('hidden', noBack);
  $$('#tabs button').forEach((b) => b.classList.toggle('on',
    b.dataset.v === (['fav', 'set'].includes(view) ? view : 'home')));
  if (view !== 'play') {
    const v = $('#vid');
    if (v._hls) { try { v._hls.destroy(); } catch (e) { /* ignore */ } v._hls = null; }
    v.pause(); v.removeAttribute('src'); v.load();
  }
  if (view !== 'browse') { $('#searchbar').classList.add('hidden'); document.body.classList.remove('searching'); }
  window.scrollTo(0, 0);
}

/* ---------------- 首页 ---------------- */
async function renderHome() {
  S.sources = await DB.sources();
  const box = $('#src-list');
  box.innerHTML = '';
  $('#empty').classList.toggle('hidden', S.sources.length > 0);
  for (const s of S.sources) {
    const d = document.createElement('div');
    d.className = 'scard';
    d.innerHTML = `<div class="si">◫</div>
      <div style="flex:1;min-width:0">
        <div class="nm">${esc(s.name)}</div>
        <div class="mt">${esc(s.domain || '')} · ${(s.cats || []).length} 个分类</div>
      </div>
      <button class="more" data-act="cfg">⋯</button>`;
    d.onclick = (e) => {
      if (e.target.dataset.act === 'cfg') { openSourceCfg(s); return; }
      openSource(s);
    };
    box.appendChild(d);
  }
}

/* ---------------- 浏览 ---------------- */
async function openSource(s) {
  S.src = s;
  S.catIdx = -1;
  S.items = [];
  S.page = 1;
  S.nextUrl = '';
  S.query = '';
  renderCats();
  show('browse', s.name);
  await loadPage(1, false);
}

function renderCats() {
  const box = $('#cats');
  const cats = S.src.cats || [];
  if (!cats.length) { box.innerHTML = ''; box.classList.add('hidden'); return; }
  box.classList.remove('hidden');
  box.innerHTML = `<button class="cat ${S.catIdx === -1 ? 'on' : ''}" data-i="-1">全部</button>` +
    cats.map((c, i) => `<button class="cat ${S.catIdx === i ? 'on' : ''}" data-i="${i}">${esc(c.name)}</button>`).join('');
}

$('#cats').addEventListener('click', (e) => {
  const b = e.target.closest('.cat');
  if (!b) return;
  const i = Number(b.dataset.i);
  if (i === S.catIdx) return;
  S.catIdx = i;
  renderCats();
  loadPage(1, false);
});

function listTpl() {
  if (S.catIdx >= 0 && S.src.cats[S.catIdx]) return S.src.cats[S.catIdx].url;
  return S.src.list.url;
}

function hasNext() {
  return / \{page/.test(' ' + listTpl()) || !!S.nextUrl;
}

async function loadPage(page, append) {
  if (S.loading) return;
  S.loading = true;
  const stat = $('#gstat');
  if (!append) { $('#grid').innerHTML = ''; stat.innerHTML = '<div class="loading"><i class="spin"></i>加载中…</div>'; }
  try {
    const r = await fetchList(S.src, page, listTpl());
    const items = r.items.filter((it) => !S.query || it.title.toLowerCase().includes(S.query.toLowerCase()));
    if (append) S.items = S.items.concat(items); else S.items = items;
    S.page = page;
    S.nextUrl = r.nextUrl || '';
    renderGrid(append ? items : S.items);
    if (!S.items.length) {
      stat.innerHTML = `<div class="stat err">没有解析到条目，可能是规则失效或该分类为空</div>`;
    } else {
      stat.textContent = `已加载 ${S.items.length} 条` + (hasNext() ? ' · 继续下滑' : '');
    }
  } catch (e) {
    stat.innerHTML = `<div class="stat err">${esc(e.message)}<button class="retry" id="gretry">重试</button></div>`;
    const b = $('#gretry');
    if (b) b.onclick = () => loadPage(page, append);
  } finally {
    S.loading = false;
  }
}

async function loadNext() {
  if (!hasNext() || S.loading) return;
  if (S.nextUrl) {
    S.loading = true;
    try {
      const r = await fetchList(S.src, 1, S.nextUrl);
      S.items = S.items.concat(r.items);
      S.nextUrl = r.nextUrl || '';
      renderGrid(r.items, true);
      $('#gstat').textContent = `已加载 ${S.items.length} 条` + (hasNext() ? ' · 继续下滑' : '');
    } catch (e) { toast(e.message); }
    finally { S.loading = false; }
    return;
  }
  await loadPage(S.page + 1, true);
}

function renderGrid(items, append = false) {
  const grid = $('#grid');
  if (!append) grid.innerHTML = '';
  const frag = document.createDocumentFragment();
  for (const it of items) {
    const d = document.createElement('div');
    d.className = 'card';
    d.dataset.url = it.url;
    d.innerHTML = `<div class="thumb">
        ${it.cover ? `<img src="${esc(it.cover)}" loading="lazy" referrerpolicy="no-referrer" alt="">` : '<div class="ph">▢</div>'}
        <button class="star" data-act="fav">☆</button>
      </div>
      <div class="ct">${esc(it.title)}</div>`;
    frag.appendChild(d);
  }
  grid.appendChild(frag);
  paintFavs();
}

async function paintFavs() {
  const favs = await DB.favs();
  const set = new Set(favs.map((f) => f.sourceId + '|' + f.url));
  $$('#grid .card').forEach((card) => {
    if (set.has(S.src.id + '|' + card.dataset.url)) {
      const st = card.querySelector('.star');
      if (st) st.classList.add('on');
    }
  });
}

$('#grid').addEventListener('click', async (e) => {
  const card = e.target.closest('.card');
  if (!card) return;
  const it = S.items.find((x) => x.url === card.dataset.url);
  if (!it) return;
  if (e.target.closest('.star')) {
    const on = await DB.toggleFav({ sourceId: S.src.id, url: it.url, title: it.title, cover: it.cover, sourceName: S.src.name });
    e.target.closest('.star').classList.toggle('on', on);
    toast(on ? '已收藏' : '已取消收藏');
    return;
  }
  openItem(it);
});

// 图片加载失败 → 占位
document.addEventListener('error', (e) => {
  const img = e.target;
  if (img.tagName !== 'IMG') return;
  const box = img.parentElement;
  if (box && !box.querySelector('.ph')) {
    img.remove();
    const ph = document.createElement('div');
    ph.className = 'ph';
    ph.textContent = '▢';
    box.insertBefore(ph, box.firstChild);
  }
}, true);

/* ---------------- 详情 / 内容 ---------------- */
async function openItem(it) {
  S.item = it;
  S.detail = null;
  show('detail', it.title);
  $('#dhead').innerHTML = `<div class="dhead">
      <div class="cov">${it.cover ? `<img src="${esc(it.cover)}" referrerpolicy="no-referrer">` : ''}</div>
      <div class="info"><h2>${esc(it.title)}</h2><div class="intro">正在读取…</div></div>
    </div>`;
  $('#dchap').innerHTML = '<div class="loading"><i class="spin"></i>读取中…</div>';
  $('#dstat').textContent = '';

  const opts = { proxy: getProxy(), ua: (S.src.headers && S.src.headers.ua) || UA_IOS, referer: S.src.home };

  try {
    // 没有章节规则：先抓一次判断这页是详情还是内容
    if (!(S.src.detail && S.src.detail.chapter)) {
      const r = await grab(it.url, opts);
      const d = sniffDetail(r.text, r.finalUrl);
      if (d.chapters.count >= 2) {
        S.src.detail = d.detail;
        await DB.saveSource(S.src);
        const full = await fetchDetail(S.src, it);
        S.detail = full;
        renderDetail(full);
        return;
      }
      const c = sniffContent(r.text, r.finalUrl);
      applyContent(S.src, c);
      await playOrRead(it.url, c, { text: r.text, finalUrl: r.finalUrl });
      return;
    }

    const d = await fetchDetail(S.src, it);
    S.detail = d;
    if (d.chapters.length) {
      renderDetail(d);
    } else {
      await playOrRead(it.url);
    }
  } catch (e) {
    $('#dchap').innerHTML = '';
    $('#dstat').innerHTML = `<div class="stat err">${esc(e.message)}<button class="retry" id="dretry">重试</button></div>`;
    const b = $('#dretry');
    if (b) b.onclick = () => openItem(it);
  }
}

function applyContent(src, c) {
  src.content = { kind: c.kind || 'unknown' };
  if (c.iframeSel) src.content.iframeSel = c.iframeSel;
  if (c.mediaRegex) src.content.mediaRegex = c.mediaRegex;
  if (c.videoSel) src.content.videoSel = c.videoSel;
  if (c.imageSel) src.content.imageSel = c.imageSel;
  if (c.kind === 'iframe') src.content.secondHop = true;
}

function renderDetail(d, partial) {
  const it = S.item;
  $('#dhead').innerHTML = `<div class="dhead">
      <div class="cov">${it.cover ? `<img src="${esc(it.cover)}" referrerpolicy="no-referrer">` : ''}</div>
      <div class="info">
        <h2>${esc(d.title || it.title)}</h2>
        <div class="intro${d.intro ? '' : ' dim'}">${esc(d.intro || ((S.src.domain || '') + (d.chapters?.length ? ' · 共 ' + d.chapters.length + ' 集' : '')))}</div>
        <div class="row" style="margin-top:10px">
          <button class="btn ghost" id="fav-btn">☆ 收藏</button>
        </div>
      </div>
    </div>`;
  DB.isFav(S.src.id, it.url).then((on) => {
    const b = $('#fav-btn');
    if (b) { b.textContent = on ? '★ 已收藏' : '☆ 收藏'; b.onclick = async () => {
      const v = await DB.toggleFav({ sourceId: S.src.id, url: it.url, title: it.title, cover: it.cover, sourceName: S.src.name });
      b.textContent = v ? '★ 已收藏' : '☆ 收藏'; toast(v ? '已收藏' : '已取消');
    }; }
  });

  const chs = d.chapters || [];
  $('#dchap').innerHTML = chs.length
    ? chs.map((c, i) => `<button class="chip" data-i="${i}">${esc(c.title || ('第 ' + (i + 1) + ' 集'))}</button>`).join('')
    : '<div class="stat">没有章节，直接播放</div>';
  $('#dstat').textContent = chs.length ? `${chs.length} 个章节` : '';

  $('#dchap').onclick = (e) => {
    const b = e.target.closest('.chip');
    if (!b) return;
    const idx = Number(b.dataset.i);
    const c = chs[idx];
    $$('#dchap .chip').forEach((x) => x.classList.remove('cur'));
    b.classList.add('cur');
    playOrRead(c.url, null, null, c.title, idx);
  };
}

/* ---------------- 播放 / 阅读 ---------------- */
function hostOf(u) {
  try { return new URL(u).hostname; } catch (e) { return ''; }
}

function proxied(url, ref) {
  const p = getProxy();
  if (!p) return url;
  return buildProxyUrl(p, url, { referer: ref || S.src.home });
}

async function playOrRead(url, preSniff, preFetch, label, idx) {
  const c = preSniff || S.src.content || {};
  try {
    if (!preSniff) {
      show('play', label || S.item?.title || '播放');
      $('#pinfo').innerHTML = '<div class="loading"><i class="spin"></i>解析播放地址…</div>';
    }
    const r = await resolveContent(S.src, url, preFetch);
    if (r.kind === 'image') {
      renderReader(r.images, label);
      return;
    }
    show('play', label || S.item?.title || '播放');
    await playMedia(r.url, r.kind, url);
    const chs = (S.detail && S.detail.chapters) || [];
    const next = (typeof idx === 'number' && idx >= 0) ? chs[idx + 1] : null;
    $('#pinfo').innerHTML = `<h3>${esc(label || S.item?.title || '播放')}</h3>
      <div class="meta">${r.kind === 'hls' ? 'HLS 流' : 'MP4 直链'} · ${esc(hostOf(r.url))}</div>
      <div class="row" style="margin-top:14px">
        ${next ? `<button class="btn" id="next-ep">下一集 · ${esc(next.title || '')}</button>` : ''}
        <button class="btn ghost" id="back-ep">选集</button>
      </div>`;
    if (next) $('#next-ep').onclick = () => playOrRead(next.url, null, null, next.title, idx + 1);
    $('#back-ep').onclick = () => show('detail', S.item?.title || '详情');
    DB.touchHistory({ sourceId: S.src.id, url, title: label || S.item?.title || '', cover: S.item?.cover || '', sourceName: S.src.name });
  } catch (e) {
    show('play', '播放');
    $('#pinfo').innerHTML = `<div class="stat err" style="padding:24px 18px">${esc(e.message)}</div>`;
  }
}

let hlsLoading = null;
/** 先本地（已随包发布，国内不用等 CDN），失败再退回 jsdelivr */
function loadHls() {
  if (window.Hls) return Promise.resolve();
  if (hlsLoading) return hlsLoading;
  const inject = (src) => new Promise((res, rej) => {
    const s = document.createElement('script');
    s.src = src;
    s.onload = () => (window.Hls ? res() : rej(new Error('hls.js 已加载但未注册')));
    s.onerror = () => rej(new Error('load fail: ' + src));
    document.head.appendChild(s);
  });
  hlsLoading = inject('./js/hls.min.js')
    .catch(() => inject('https://cdn.jsdelivr.net/npm/hls.js@1.5.17/dist/hls.min.js'))
    .catch(() => { hlsLoading = null; throw new Error('hls.js 加载失败：检查 js/hls.min.js 是否上传'); });
  return hlsLoading;
}

async function playMedia(url, kind, pageUrl) {
  const v = $('#vid');
  const ref = pageUrl || S.src.home;
  const src = proxied(url, ref);
  const nativeHls = !!v.canPlayType('application/vnd.apple.mpegurl');
  v.removeAttribute('src');
  if (v._hls) { v._hls.destroy(); v._hls = null; }

  // m3u8 里的分片是相对路径，必须由代理重写成绝对地址才能播
  if (kind === 'hls' && getProxy() && !/\.m3u8($|\?)/i.test(src)) {
    toast('提示：HLS 需要新版 Worker（会重写分片地址），请更新 worker.js');
  }

  if (kind === 'hls' && !nativeHls) {
    await loadHls();
    startHls(v, src, false);
  } else {
    v.src = src;
    v.addEventListener('error', () => {
      toast(kind === 'hls'
        ? 'HLS 加载失败：确认 Worker 已更新为支持 m3u8 重写的版本'
        : '视频加载失败：该站可能校验 Referer，请在设置里配好抓取代理');
    }, { once: true });
  }
  v.play().catch(() => { });
}

/** 建 hls.js 实例；工作线程模式失败时自动退回主线程重来一次 */
function startHls(v, src, noWorker) {
  const hls = new window.Hls({ enableWorker: !noWorker, lowLatencyMode: false });
  let retriedLoad = false;
  hls.on(window.Hls.Events.ERROR, (e, d) => {
    if (!d.fatal) return;
    if (d.type === 'networkError' && !retriedLoad) {
      retriedLoad = true;
      toast('分片加载失败，重试一次…');
      hls.startLoad();
      return;
    }
    if (!noWorker) {
      try { hls.destroy(); } catch (err) { /* ignore */ }
      startHls(v, src, true);
      return;
    }
    toast('播放失败：' + (d.details || d.type));
  });
  hls.loadSource(src);
  hls.attachMedia(v);
  v._hls = hls;
}

function renderReader(images, label) {
  S.images = images;
  show('read', label || '阅读');
  $('#rimg').innerHTML = images.map((u, i) =>
    `<img src="${esc(proxied(u))}" loading="${i < 3 ? 'eager' : 'lazy'}" referrerpolicy="no-referrer" alt="">`
  ).join('') || '<div class="st">没有图片</div>';
  if (S.item) DB.touchHistory({ sourceId: S.src.id, url: S.item.url, title: label || S.item.title, cover: S.item.cover, sourceName: S.src.name });
}

/* ---------------- 收藏 ---------------- */
async function renderFav() {
  const favs = (await DB.favs()).sort((a, b) => b.at - a.at);
  const grid = $('#fav-list');
  $('#fav-empty').classList.toggle('hidden', favs.length > 0);
  grid.innerHTML = favs.map((f) => `<div class="card" data-url="${esc(f.url)}" data-sid="${esc(f.sourceId)}" data-cover="${esc(f.cover || '')}">
      <div class="thumb">${f.cover ? `<img src="${esc(f.cover)}" loading="lazy" referrerpolicy="no-referrer">` : '<div class="ph">▢</div>'}</div>
      <div class="ct">${esc(f.title)}</div>
    </div>`).join('');
}

$('#fav-list').addEventListener('click', async (e) => {
  const card = e.target.closest('.card');
  if (!card) return;
  const src = S.sources.find((s) => s.id === card.dataset.sid);
  if (!src) return toast('源已被删除');
  S.src = src;
  S.catIdx = -1;
  openItem({ url: card.dataset.url, title: card.querySelector('.ct').textContent, cover: card.dataset.cover || '', sourceId: src.id });
});

/* ---------------- 搜索 ---------------- */
$('#btn-search').onclick = () => {
  const bar = $('#searchbar');
  const willOpen = bar.classList.contains('hidden');
  bar.classList.toggle('hidden', !willOpen);
  document.body.classList.toggle('searching', willOpen && S.view === 'browse');
  if (willOpen) {
    $('#q').value = S.query;
    setTimeout(() => { try { $('#q').focus(); } catch (e) { /* ignore */ } }, 60);
  }
};
$('#q').addEventListener('input', (e) => {
  S.query = e.target.value.trim();
  if (S.view !== 'browse') return;
  const items = S.query ? S.items.filter((it) => it.title.toLowerCase().includes(S.query.toLowerCase())) : S.items;
  renderGrid(items);
});
$('#q-cancel').onclick = () => {
  S.query = '';
  $('#q').value = '';
  $('#searchbar').classList.add('hidden');
  document.body.classList.remove('searching');
  if (S.view === 'browse') renderGrid(S.items);
};

/* ---------------- 设置 ---------------- */
function renderSet() {
  const proxy = getProxy();
  $('#set').innerHTML = `
    <div class="sitem">
      <div class="lb">抓取代理</div>
      <div class="ds">纯前端页面会被跨域拦截。填一个 Cloudflare Worker 地址（<code>worker/worker.js</code>，免费部署），格式 <code>https://xxx.workers.dev/?url={url}</code>。<br>不填就只能抓允许跨域的站。</div>
      <input id="proxy-input" placeholder="https://xxx.workers.dev/?url={url}" value="${esc(proxy)}">
      <div class="row" style="margin-top:10px">
        <button class="btn" id="proxy-save">保存</button>
        <button class="btn ghost" id="proxy-test">测试</button>
      </div>
      <div class="hint" id="proxy-msg"></div>
    </div>
    <div class="sitem">
      <div class="lb">抓不动的站</div>
      <div class="ds">站点有人机验证、代理也抓不到？装一个<b>抓取书签</b>：Safari 里正常打开页面、过掉验证，点一下书签，整页源码进剪贴板，再回 <code>＋ → 粘贴 HTML</code>。
      <br><a href="./bookmark.html" target="_blank" style="color:var(--acc)">→ 打开安装说明</a></div>
    </div>
    <div class="sitem">
      <div class="lb">站点管理</div>
      <div class="ds">共 ${S.sources.length} 个源。长按/点 ⋯ 可改请求头。</div>
      <button class="btn ghost" id="go-src">回到首页</button>
    </div>
    <div class="sitem">
      <div class="lb">数据</div>
      <div class="ds">源、收藏、历史都只存在本机浏览器里，换设备请手动导出。</div>
      <div class="row">
        <button class="btn ghost" id="exp">导出备份</button>
        <button class="btn ghost" id="imp">导入备份</button>
      </div>
      <input type="file" id="imp-file" accept=".json,application/json" class="hidden">
    </div>
    <div class="sitem">
      <button class="btn danger" id="wipe">清空所有数据</button>
    </div>`;

  $('#proxy-save').onclick = () => {
    setProxy($('#proxy-input').value.trim());
    toast('已保存代理');
  };
  $('#proxy-test').onclick = async () => {
    const msg = $('#proxy-msg');
    msg.textContent = '测试中…';
    const val = $('#proxy-input').value.trim() || proxy;
    try {
      const r = await testProxy(val);
      let tail = '';
      if (r.hls) tail = ' · ✓ 支持 HLS 分片重写';
      else if (r.known) tail = ' · ⚠ 代理是不支持 m3u8 重写的旧版，HLS 播不了，请重新部署 worker.js';
      else if (/workers\.dev|workers\.dev|\/?\?url=/.test(val)) tail = ' · ⚠ 没认出 HLS 能力接口，可能不是本项目 Worker';
      msg.textContent = `✓ ${r.via} 通路正常，${r.ms}ms，收到 ${r.size} 字节${tail}`;
    } catch (e) { msg.textContent = '✗ ' + e.message; }
  };
  $('#go-src').onclick = () => { renderHome(); show('home'); };
  $('#exp').onclick = async () => {
    const data = await DB.export();
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = 'oh-site-backup-' + new Date().toISOString().slice(0, 10) + '.json';
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 3000);
  };
  $('#imp').onclick = () => $('#imp-file').click();
  $('#imp-file').onchange = async (e) => {
    const f = e.target.files[0];
    if (!f) return;
    try { await DB.import(JSON.parse(await f.text())); await init(); toast('已恢复'); }
    catch (err) { toast('恢复失败：' + err.message); }
  };
  $('#wipe').onclick = async () => {
    if (!confirm('清空所有源、收藏、历史？不可恢复')) return;
    await DB.dropAll();
    await init();
    toast('已清空');
  };
}

/* ---------------- 源的 ⋯ 菜单 ---------------- */
function openSourceCfg(s) {
  modal('站点 · ' + s.name, `
    <label>站点名</label>
    <input id="c-name" value="${esc(s.name)}">
    <label>Cookie（可选，仅发给本站域名）</label>
    <textarea id="c-cookie" placeholder="cf_clearance=...">${esc((s.headers && s.headers.cookie) || '')}</textarea>
    <label>User-Agent（可选）</label>
    <input id="c-ua" value="${esc((s.headers && s.headers.ua) || '')}" placeholder="留空用默认 iPhone UA">
    <div class="row" style="margin-top:14px">
      <button class="btn" id="c-save">保存</button>
      <button class="btn ghost" id="c-json">查看 JSON</button>
      <button class="btn danger" id="c-del">删除源</button>
    </div>`, (body) => {
    $('#c-save', body).onclick = async () => {
      s.name = $('#c-name', body).value.trim() || s.name;
      const cookie = $('#c-cookie', body).value.trim();
      const ua = $('#c-ua', body).value.trim();
      s.headers = s.headers || {};
      if (cookie) s.headers.cookie = cookie; else delete s.headers.cookie;
      if (ua) s.headers.ua = ua; else delete s.headers.ua;
      await DB.saveSource(s);
      closeModal();
      await renderHome();
      toast('已保存');
    };
    $('#c-json', body).onclick = () => {
      modal('源 JSON', `<div class="hint">可复制备份，或改完粘回来导入。</div>
        <textarea id="j-out" style="min-height:300px">${esc(JSON.stringify(s, null, 2))}</textarea>`, (b2) => {
        $('#j-out', b2).select();
      });
    };
    $('#c-del', body).onclick = async () => {
      if (!confirm('删除「' + s.name + '」？')) return;
      await DB.del('sources', s.id);
      closeModal();
      await renderHome();
      toast('已删除');
    };
  });
}

/* ---------------- 导入（自动嗅探） ---------------- */

/** 从页面里找基准地址：canonical / og:url 兜底 */
function urlFromHtml(html) {
  const m = String(html).match(/<link[^>]+rel=["']canonical["'][^>]*href=["']([^"']+)/i)
    || String(html).match(/<meta[^>]+property=["']og:url["'][^>]*content=["']([^"']+)/i)
    || String(html).match(/<base[^>]+href=["']([^"']+)/i);
  return m ? m[1] : '';
}

/** 识别结果面板（网址识别 / 粘贴 HTML 共用） */
function showSniffResult(out, p) {
  const { ls, ds, cs } = p;
  const src = p.src;
  out.innerHTML = `
    <label>站点名</label>
    <input id="s-name" value="${esc(src.name)}">
    <div class="hint">
      列表命中 <b>${ls.stats.count}</b> 条（<code>${esc(ls.stats.selector)}</code>）·
      分类 ${ls.cats.length} 个 ·
      章节 ${ds ? ds.chapters.count : '未识别'} ·
      内容 ${cs ? cs.kind : '未识别'}
    </div>
    <div class="pv">${ls.preview.slice(0, 8).map((x) => `
      <div class="p">${x.cover ? `<img src="${esc(x.cover)}" referrerpolicy="no-referrer" loading="lazy">` : ''}
      <span>${esc(x.title)}</span></div>`).join('')}</div>
    <div class="row" style="margin-top:14px">
      <button class="btn" id="s-save">保存站点</button>
      ${p.retry ? '<button class="btn ghost" id="s-retry">重新识别</button>' : ''}
    </div>`;

  $('#s-save', out).onclick = async () => {
    src.name = $('#s-name', out).value.trim() || src.name;
    await DB.saveSource(src);
    closeModal();
    await renderHome();
    show('home');
    toast('已添加「' + src.name + '」');
  };
  if (p.retry) $('#s-retry', out).onclick = p.retry;
}

function openImport() {
  modal('添加站点', `
    <div class="row" style="margin-bottom:6px">
      <button class="btn" id="m-url">网址识别</button>
      <button class="btn ghost" id="m-html">粘贴 HTML</button>
      <button class="btn ghost" id="m-json">JSON</button>
    </div>
    <div id="m-pane"></div>`, (body) => {
    const pane = $('#m-pane', body);
    const renderUrl = () => {
      pane.innerHTML = `
        <label>列表页（必填）</label>
        <input id="u-list" placeholder="https://example.com/list" inputmode="url" autocapitalize="off">
        <label>详情页（可选，填了能自动学章节）</label>
        <input id="u-detail" placeholder="https://example.com/book/123" inputmode="url" autocapitalize="off">
        <label>播放页（可选，填了能自动学视频地址）</label>
        <input id="u-play" placeholder="https://example.com/play/123" inputmode="url" autocapitalize="off">
        <div class="row" style="margin-top:14px"><button class="btn" id="do-sniff">开始识别</button></div>
        <div id="sniff-out"></div>`;
      $('#do-sniff', pane).onclick = doSniff;
    };
    const renderJson = () => {
      pane.innerHTML = `
        <label>源 JSON</label>
        <textarea id="j-in" style="min-height:220px" placeholder='{"name":"...","list":{...}}'></textarea>
        <div class="row" style="margin-top:12px"><button class="btn" id="do-json">导入</button></div>`;
      $('#do-json', pane).onclick = async () => {
        try {
          const src = JSON.parse($('#j-in', pane).value);
          if (!src.list || !src.list.item) throw new Error('缺少 list.item');
          src.id = src.id || ('s_' + Date.now().toString(36));
          await DB.saveSource(src);
          closeModal(); await renderHome(); show('home'); toast('已导入');
        } catch (e) { toast('导入失败：' + e.message); }
      };
    };
    const renderHtml = () => {
      pane.innerHTML = `
        <label>粘贴整页 HTML</label>
        <textarea id="h-in" style="min-height:160px" placeholder="在 Safari 里点一下书签，它会自动复制；回到这里长按粘贴，粘完自动识别"></textarea>
        <div class="hint">书签复制的内容第一行是页面地址（<code>OHURL:</code>），后面是整页源码。适用于有人机验证、抓取被拦的站。</div>
        <div class="row" style="margin-top:12px"><button class="btn" id="do-html">识别</button></div>
        <div id="sniff-out"></div>`;
      const ta = $('#h-in', pane);
      const run = () => {
        let raw = ta.value.trim();
        if (!raw) return toast('还没粘东西');
        let url = '';
        const m = raw.match(/^OHURL:(\S+)[ \t]*\r?\n/);
        if (m) { url = m[1]; raw = raw.slice(m[0].length); }
        if (raw.charAt(0) === '{') {
          try { const o = JSON.parse(raw); if (o && o.html) { raw = o.html; url = url || o.url || ''; } } catch (e) { /* 当 HTML 处理 */ }
        }
        if (raw.indexOf('<') < 0) return toast('这不像网页源码');
        url = url || urlFromHtml(raw) || 'https://local.invalid/';
        try {
          const ls = sniffList(raw, url);
          if (!ls.stats || !ls.stats.count) throw new Error('没找到条目：确认粘的是列表页，不是单集页');
          const src = compose({ listUrl: url, list: ls, name: ls.name, cats: ls.cats });
          showSniffResult($('#sniff-out', pane), { src, ls });
        } catch (e) { toast(e.message); }
      };
      ta.onpaste = () => setTimeout(run, 120);
      $('#do-html', pane).onclick = run;
    };

    $('#m-url', body).onclick = renderUrl;
    $('#m-html', body).onclick = renderHtml;
    $('#m-json', body).onclick = renderJson;
    renderUrl();
  });
}

async function doSniff() {
  const listUrl = $('#u-list').value.trim();
  const detailUrl = $('#u-detail').value.trim();
  const playUrl = $('#u-play').value.trim();
  const out = $('#sniff-out');
  if (!/^https?:\/\//i.test(listUrl)) return toast('列表页要填完整网址（含 https://）');

  out.innerHTML = '<div class="loading"><i class="spin"></i>抓取并识别中…</div>';
  const proxy = getProxy();
  try {
    const lr = await grab(listUrl, { proxy, ua: UA_IOS });
    const ls = sniffList(lr.text, lr.finalUrl);

    let ds = null, cs = null;
    if (detailUrl) {
      const dr = await grab(detailUrl, { proxy, ua: UA_IOS, referer: lr.finalUrl });
      ds = sniffDetail(dr.text, dr.finalUrl);
      if (playUrl) {
        const pr = await grab(playUrl, { proxy, ua: UA_IOS, referer: dr.finalUrl });
        cs = sniffContent(pr.text, pr.finalUrl);
      }
    }

    const src = compose({ listUrl: lr.finalUrl, list: ls, detail: ds, content: cs, name: ls.name, cats: ls.cats });

    showSniffResult(out, { src, ls, ds, cs, retry: doSniff });
  } catch (e) {
    out.innerHTML = `<div class="stat err" style="text-align:left;line-height:1.7">${esc(e.message)}</div>
      <div class="hint">常见原因：<br>
      1. 没配抓取代理 → 设置里填 Worker 地址<br>
      2. 站点用 Cloudflare 人机验证 → 纯前端过不去<br>
      3. 列表由 JS 渲染 → 换个站</div>`;
  }
}

/* ---------------- 启动 ---------------- */
$('#back').onclick = () => {
  const t = BACK_TO[S.view] || 'home';
  if (t === 'home') { renderHome(); show('home'); }
  else if (t === 'browse') { show('browse', S.src?.name || ''); }
  else if (t === 'detail') {
    if (S.detail && S.detail.chapters?.length) { show('detail', S.detail.title || S.item?.title); renderDetail(S.detail); }
    else { show('browse', S.src?.name || ''); }
  }
};

$$('#tabs button').forEach((b) => {
  b.onclick = () => {
    const v = b.dataset.v;
    if (v === 'home') { renderHome(); show('home'); }
    else if (v === 'fav') { S.sources = S.sources.length ? S.sources : []; renderFav(); show('fav'); refreshSourceCache().then(renderFav); }
    else if (v === 'set') { S.sources = S.sources || []; renderSet(); show('set'); }
  };
});

async function refreshSourceCache() {
  S.sources = await DB.sources();
}

$('#btn-add').onclick = openImport;

window.addEventListener('scroll', () => {
  if (S.view !== 'browse' || S.loading || !hasNext()) return;
  const near = window.innerHeight + window.scrollY > document.documentElement.scrollHeight - 700;
  if (near) loadNext();
});

/** 深链：#set / #fav 可直接打开对应页（也方便调试） */
function applyHash() {
  const h = location.hash.replace(/^#/, '');
  if (h === 'set') { renderSet(); show('set'); return true; }
  if (h === 'fav') { renderFav(); show('fav'); return true; }
  return false;
}
window.addEventListener('hashchange', applyHash);

async function init() {
  S.sources = await DB.sources();
  await renderHome();
  show('home');
  applyHash();
  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('./sw.js').catch(() => { });
  }
}

init();
