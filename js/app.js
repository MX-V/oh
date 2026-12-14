// app.js — 视图与交互。以「源」为中心：源 → 列表 → 详情 → 内容(视频/图片)

import DB from './db.js?v=13';
import { grab, UA_IOS, buildProxyUrl, testProxy } from './net.js?v=13';
import { fill, abs } from './match.js?v=13';
import {
  compose, fetchList, fetchDetail, resolveContent, previewList,
  getProxy, setProxy, sniffList, sniffDetail, sniffContent
} from './source.js?v=13';
import {
  cmsCats, cmsList, cmsDetail, cmsResolve, cmsProbe, newCmsSource, normalizeApi
} from './cms.js?v=13';
import { apiList, apiDetail, apiResolve, tpl as apiTpl } from './api.js?v=13';
import { parseEso } from './eso.js?v=13';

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
  pages: 1,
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
    d.innerHTML = `<div class="si">${s.kind === 'cms' || s.kind === 'api' ? '⌁' : '◫'}</div>
      <div style="flex:1;min-width:0">
        <div class="nm">${esc(s.name)}</div>
        <div class="mt">${s.kind === 'cms' ? 'API 源' : s.kind === 'api' ? 'JSON 源' : esc(s.domain || '')} · ${(s.cats || []).length} 个分类</div>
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
  S.pages = 1;
  S.nextUrl = '';
  S.query = '';
  show('browse', s.name);

  // API 源第一次进来要现拉分类
  if (s.kind === 'cms' && !(s.cats && s.cats.length)) {
    $('#gstat').innerHTML = '<div class="loading"><i class="spin"></i>读取分类…</div>';
    try {
      s.cats = await cmsCats(s, { proxy: getProxy() });
      await DB.saveSource(s);
    } catch (e) { /* 分类拉不到也还能列全部，错误留给列表那步报 */ }
  }
  renderCats();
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
  if (S.src && (S.src.kind === 'cms' || S.src.kind === 'api')) return S.page < (S.pages || 1);
  return / \{page/.test(' ' + listTpl()) || !!S.nextUrl;
}

let pageSeq = 0;
async function loadPage(page, append) {
  // 用序号而不是 loading 标志：搜索/切分类时允许新请求直接取代旧请求，
  // 否则旧请求还没回来，新的就被 if (S.loading) return 吞掉了。
  const my = ++pageSeq;
  S.loading = true;
  const stat = $('#gstat');
  if (!append) { $('#grid').innerHTML = ''; stat.innerHTML = '<div class="loading"><i class="spin"></i>加载中…</div>'; }
  try {
    const isCms = S.src.kind === 'cms';
    const isApi = S.src.kind === 'api';
    const isServer = isCms || isApi;
    const r = isCms
      ? await cmsList(S.src, {
        page,
        typeId: (S.catIdx >= 0 && S.src.cats[S.catIdx]) ? S.src.cats[S.catIdx].id : '',
        wd: S.query
      }, { proxy: getProxy() })
      : isApi
        ? await apiList(S.src, {
          page,
          typeId: (S.catIdx >= 0 && S.src.cats[S.catIdx]) ? (S.src.cats[S.catIdx].id || S.src.cats[S.catIdx].url || '') : '',
          wd: S.query
        }, { proxy: getProxy() })
        : await fetchList(S.src, page, listTpl());
    if (my !== pageSeq) return;

    // API 源的结果由服务端筛过了，别再本地过滤一遍
    const items = isServer ? r.items : r.items.filter((it) => !S.query || it.title.toLowerCase().includes(S.query.toLowerCase()));
    if (append) S.items = S.items.concat(items); else S.items = items;
    S.page = page;
    S.pages = r.pages || 1;
    S.nextUrl = r.nextUrl || '';
    // 注意第二个参数必须一起传：只传 items 会让 renderGrid 以为是要整页重绘，把上一页清掉
    renderGrid(append ? items : S.items, append);

    if (!S.items.length) {
      stat.innerHTML = `<div class="stat err">${isServer && S.query
        ? '没搜到「' + esc(S.query) + '」（这个源的接口可能不支持搜索）'
        : '这个分类下没有内容，换个分类试试'}</div>`;
    } else if (isServer) {
      stat.textContent = `第 ${S.page}/${S.pages} 页 · 已加载 ${S.items.length} 条` + (hasNext() ? ' · 继续下滑' : '');
    } else {
      stat.textContent = `已加载 ${S.items.length} 条` + (hasNext() ? ' · 继续下滑' : '');
    }
  } catch (e) {
    if (my !== pageSeq) return;
    stat.innerHTML = `<div class="stat err">${esc(e.message)}<button class="retry" id="gretry">重试</button></div>`;
    const b = $('#gretry');
    if (b) b.onclick = () => loadPage(page, append);
  } finally {
    if (my === pageSeq) S.loading = false;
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
        ${it.sub ? `<span class="sub">${esc(it.sub)}</span>` : ''}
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
  if (S.src && S.src.kind === 'cms') return openCmsItem(it);
  if (S.src && S.src.kind === 'api' && S.src.api && S.src.api.detail && S.src.api.detail.url) return openApiItem(it);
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

/* ---- API 源（苹果CMS 接口）的详情 ---- */
async function openCmsItem(it) {
  show('detail', it.title);
  $('#dhead').innerHTML = `<div class="dhead">
      <div class="cov">${it.cover ? `<img src="${esc(it.cover)}" referrerpolicy="no-referrer">` : ''}</div>
      <div class="info"><h2>${esc(it.title)}</h2><div class="intro">正在读取…</div></div>
    </div>`;
  $('#dchap').innerHTML = '<div class="loading"><i class="spin"></i>读取中…</div>';
  $('#dstat').textContent = '';

  try {
    const d = await cmsDetail(S.src, it, { proxy: getProxy() });
    S.detail = d;
    if (!d.chapters.length) throw new Error('接口没有给出可播放的集数（可能是空源）');
    renderDetail(d);
  } catch (e) {
    $('#dchap').innerHTML = '';
    $('#dstat').innerHTML = `<div class="stat err">${esc(e.message)}<button class="retry" id="dretry">重试</button></div>`;
    const b = $('#dretry');
    if (b) b.onclick = () => openCmsItem(it);
  }
}

/* ---- JSON 接口源（kind:'api'）的详情 ---- */
async function openApiItem(it) {
  show('detail', it.title);
  $('#dhead').innerHTML = `<div class="dhead">
      <div class="cov">${it.cover ? `<img src="${esc(it.cover)}" referrerpolicy="no-referrer">` : ''}</div>
      <div class="info"><h2>${esc(it.title)}</h2><div class="intro">正在读取…</div></div>
    </div>`;
  $('#dchap').innerHTML = '<div class="loading"><i class="spin"></i>读取中…</div>';
  $('#dstat').textContent = '';

  try {
    const d = await apiDetail(S.src, it, { proxy: getProxy() });
    S.detail = d;
    renderDetail(d);
  } catch (e) {
    $('#dchap').innerHTML = '';
    $('#dstat').innerHTML = `<div class="stat err">${esc(e.message)}<button class="retry" id="dretry">重试</button></div>`;
    const b = $('#dretry');
    if (b) b.onclick = () => openApiItem(it);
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
  if (d.cover) it.cover = d.cover;

  const meta = [d.year, d.area, d.remark].filter(Boolean).join(' · ');
  const fallback = d.chapters?.length ? `共 ${d.chapters.length} 集` : '暂无简介';
  $('#dhead').innerHTML = `<div class="dhead">
      <div class="cov">${it.cover ? `<img src="${esc(it.cover)}" referrerpolicy="no-referrer">` : ''}</div>
      <div class="info">
        <h2>${esc(d.title || it.title)}</h2>
        ${meta ? `<div class="dmeta">${esc(meta)}</div>` : ''}
        <div class="intro${d.intro ? '' : ' dim'}">${esc(d.intro || fallback)}</div>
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

  const routes = (d.routes && d.routes.length > 1) ? d.routes : null;
  if (routes && d._ri == null) d._ri = 0;
  const routeBar = routes
    ? `<div class="routes">${routes.map((r, i) =>
      `<button class="route${i === d._ri ? ' on' : ''}" data-r="${i}">${esc(r.name)}</button>`).join('')}</div>`
    : '';

  const chs = d.chapters || [];
  $('#dchap').innerHTML = routeBar + (chs.length
    ? `<div class="chaps">${chs.map((c, i) => `<button class="chip" data-i="${i}">${esc(c.title || ('第 ' + (i + 1) + ' 集'))}</button>`).join('')}</div>`
    : '<div class="stat">没有章节，直接播放</div>');
  $('#dstat').textContent = chs.length
    ? `${chs.length} 集${routes ? ' · ' + routes.length + ' 条线路' : ''}`
    : '';

  $('#dchap').onclick = (e) => {
    const rb = e.target.closest('.route');
    if (rb) {
      const ri = Number(rb.dataset.r);
      if (ri === d._ri) return;
      d._ri = ri;
      d.chapters = routes[ri].eps;
      renderDetail(d, true);
      return;
    }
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

function buildTries(url, idx) {
  if (S.src.kind !== 'cms' || !S.detail || !Array.isArray(S.detail.routes) || !S.detail.routes.length) {
    return [{ url, name: '默认线路' }];
  }
  const routes = S.detail.routes;
  const cur = routes.findIndex((rt) => (rt.eps || []).some((e) => e.url === url));
  const curTitle = (cur >= 0 && routes[cur].eps[idx]) ? routes[cur].eps[idx].title : '';
  const out = [{ url, name: (cur >= 0 ? routes[cur].name : '当前线路') || '当前线路' }];
  routes.forEach((rt, i) => {
    if (i === cur) return;
    const ep = (typeof idx === 'number' && rt.eps[idx]) ? rt.eps[idx] : rt.eps.find((e) => e.title && e.title === curTitle);
    if (ep && ep.url) out.push({ url: ep.url, name: rt.name || ('线路 ' + (i + 1)) });
  });
  return out;
}

/* 直链能不能被浏览器直接取：先花最多 4 秒探一下 manifest。
   不通不代表一定播不了（可能只是 HEAD/GET 探测被拦），所以调用方仍会保留直连这条。 */
async function corsOk(u) {
  try {
    const ctl = new AbortController();
    const tm = setTimeout(() => ctl.abort(), 4000);
    const r = await fetch(u, { method: 'GET', cache: 'no-store', signal: ctl.signal });
    clearTimeout(tm);
    return !!r.ok;
  } catch (e) { return false; }
}

async function playOrRead(url, preSniff, preFetch, label, idx) {
  const isCms = S.src.kind === 'cms';
  const isApi = S.src.kind === 'api';
  const isDirectKind = isCms || isApi;
  try {
    show('play', label || S.item?.title || '播放');
    $('#pinfo').innerHTML = '<div class="loading"><i class="spin"></i>解析播放地址…</div>';

    const tries = buildTries(url, idx);
    let r = null;
    let ok = false;
    let lastErr = null;
    for (let i = 0; i < tries.length; i++) {
      const t = tries[i];
      if (i > 0) {
        toast('没播起来，换线路：' + t.name);
        $('#pinfo').innerHTML = '<div class="loading"><i class="spin"></i>换线路重试（' + esc(t.name) + '）…</div>';
      }
      try {
        r = isCms
          ? await cmsResolve(t.url, { proxy: getProxy() })
          : isApi
            ? await apiResolve(t.url, { proxy: getProxy() })
            : await resolveContent(S.src, t.url, preFetch);
        if (r.kind === 'image') {
          renderReader(r.images, label);
          return;
        }
        // 直链优先（少一次代理转发），但 CDN 不给跨域许可时浏览器会直接拒；
        // 这时必须退回代理，由 Worker 透传并重写 m3u8 里的分片地址。
        const cands = [];
        if (isDirectKind) {
          const p = getProxy();
          cands.push({ u: r.url, direct: true });
          if (p) {
            cands.push({ u: r.url, direct: false });
            if (!(await corsOk(r.url))) cands.reverse(); // 探测不通就先走代理
          }
        } else {
          cands.push({ u: r.url, direct: false });
        }
        for (const c of cands) {
          ok = await playMedia(c.u, r.kind, t.url, c.direct);
          if (ok) break;
        }
        if (ok) break;
      } catch (e) {
        lastErr = e;
      }
    }
    if (!ok) {
      throw new Error('这个源没播起来' + (lastErr ? '：' + lastErr.message : '（线路都试过了，可能需要登录，或该片已下架）'));
    }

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

async function playMedia(url, kind, pageUrl, direct) {
  const v = $('#vid');
  const ref = pageUrl || S.src.home;
  const src = direct ? url : proxied(url, ref);
  const ua = navigator.userAgent;
  const isIOS = /iPhone|iPad|iPod/i.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  const isSafari = /Safari/i.test(ua) && !/Chrome|Chromium|CriOS|Edg|OPR|Android/i.test(ua);
  // 注意：Chrome 对 canPlayType('application/vnd.apple.mpegurl') 也返回 "maybe"，但其实播不了。
  // 只有 iOS / Safari 才是真原生 HLS，其余一律交给 hls.js。
  const nativeHls = (isIOS || isSafari) && !!v.canPlayType('application/vnd.apple.mpegurl');
  v.removeAttribute('src');
  try { v.load(); } catch (e) { /* ignore */ }
  if (v._hls) { try { v._hls.destroy(); } catch (e) { /* ignore */ } v._hls = null; }

  // m3u8 里的分片是相对路径，必须由代理重写成绝对地址才能播
  if (!direct && kind === 'hls' && getProxy() && !/\.m3u8(\?|#|$)/i.test(url)) {
    toast('提示：HLS 需要新版 Worker（会重写分片地址），请更新 worker.js');
  }

  if (kind === 'hls' && !nativeHls) {
    await loadHls();
    return new Promise((resolve) => startHls(v, src, false, resolve));
  }

  // 原生播放（iOS/Safari）或 mp4：等到 loadedmetadata 才算成功，失败/超时返回 false
  return new Promise((resolve) => {
    let done = false;
    let timer = null;
    function fin(ok) {
      if (done) return;
      done = true;
      v.removeEventListener('loadedmetadata', onOk);
      v.removeEventListener('error', onErr);
      if (timer) clearTimeout(timer);
      resolve(ok);
    }
    const onOk = () => fin(true);
    const onErr = () => fin(false);
    v.addEventListener('loadedmetadata', onOk);
    v.addEventListener('error', onErr);
    timer = setTimeout(() => fin(v.readyState >= 1), 12000);
    v.src = src;
    v.play().catch(() => {});
  });
}

/** 建 hls.js 实例；工作线程模式失败时自动退回主线程重来一次 */
function startHls(v, src, noWorker, onResult) {
  let done = false;
  const fin = (ok) => { if (done) return; done = true; if (onResult) onResult(ok); };
  const hls = new window.Hls({ enableWorker: !noWorker, lowLatencyMode: false });
  let retriedLoad = false;
  hls.on(window.Hls.Events.MANIFEST_PARSED, () => fin(true));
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
      startHls(v, src, true, fin);
      return;
    }
    fin(false);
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
let qTimer = null;
$('#q').addEventListener('input', (e) => {
  S.query = e.target.value.trim();
  if (S.view !== 'browse') return;
  // API 源走服务端搜索（能搜全站，不只当前页）
  const serverSearch = S.src && (S.src.kind === 'cms' || (S.src.kind === 'api' && /\{q\}/.test((S.src.api && S.src.api.list) || '')));
  if (serverSearch) {
    clearTimeout(qTimer);
    qTimer = setTimeout(() => loadPage(1, false), 450);
    return;
  }
  const items = S.query ? S.items.filter((it) => it.title.toLowerCase().includes(S.query.toLowerCase())) : S.items;
  renderGrid(items);
});
$('#q-cancel').onclick = () => {
  S.query = '';
  $('#q').value = '';
  $('#searchbar').classList.add('hidden');
  document.body.classList.remove('searching');
  if (S.view === 'browse') {
    if (S.src && (S.src.kind === 'cms' || (S.src.kind === 'api' && /\{q\}/.test((S.src.api && S.src.api.list) || '')))) loadPage(1, false);
    else renderGrid(S.items);
  }
};

/* ---------------- 设置 ---------------- */
function renderSet() {
  const proxy = getProxy();
  $('#set').innerHTML = `
    <div class="sitem">
      <div class="lb">抓取代理</div>
      <div class="ds">纯前端页面会被跨域拦截。填一个 Cloudflare Worker 地址（<code>worker/worker.js</code>，免费部署），格式 <code>https://xxx.workers.dev/?url={url}</code>。<br>网页源、<b>API 源</b>都靠它转发；不填就只能抓允许跨域的站。</div>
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
    </div>
    <div class="sitem">
      <div class="ds" style="text-align:center;opacity:.55">合集 v13 · 支持网页源 / API 源 / JSON 源 / 粘贴 HTML</div>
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
  if (s.kind === 'cms') return openCmsCfg(s);
  if (s.kind === 'api') return openApiCfg(s);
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

/* ---- API 源的设置 ---- */
function openCmsCfg(s) {
  modal('API 源 · ' + s.name, `
    <label>站点名</label>
    <input id="k-name" value="${esc(s.name)}">
    <label>接口地址</label>
    <input id="k-api" value="${esc(s.api)}" inputmode="url" autocapitalize="off" spellcheck="false">
    <div class="hint">改接口后分类会重新拉取。</div>
    <div class="row" style="margin-top:14px">
      <button class="btn" id="k-save">保存</button>
      <button class="btn ghost" id="k-refresh">刷新分类</button>
      <button class="btn danger" id="k-del">删除源</button>
    </div>
    <div class="hint" id="k-msg"></div>`, (body) => {
    $('#k-save', body).onclick = async () => {
      const api = normalizeApi($('#k-api', body).value);
      if (!api) return toast('接口地址不能为空');
      if (api !== s.api) { s.api = api; s.home = api; s.domain = cmsDomainOf(api); s.cats = []; }
      s.name = $('#k-name', body).value.trim() || s.name;
      await DB.saveSource(s);
      closeModal();
      await renderHome();
      toast('已保存');
    };
    $('#k-refresh', body).onclick = async () => {
      const msg = $('#k-msg', body);
      msg.textContent = '拉取中…';
      try {
        s.cats = await cmsCats(s, { proxy: getProxy() });
        await DB.saveSource(s);
        msg.textContent = `✓ 已更新，共 ${s.cats.length} 个分类`;
      } catch (e) { msg.textContent = '✗ ' + e.message; }
    };
    $('#k-del', body).onclick = async () => {
      if (!confirm('删除「' + s.name + '」？')) return;
      await DB.del('sources', s.id);
      closeModal();
      await renderHome();
      toast('已删除');
    };
  });
}

function cmsDomainOf(api) {
  try { return new URL(api).hostname; } catch (e) { return ''; }
}

/* ---- JSON 接口源（kind:'api'）的设置 ---- */
function openApiCfg(s) {
  const apiJson = JSON.stringify(s.api || {}, null, 2);
  modal('JSON 源 · ' + s.name, `
    <label>站点名</label>
    <input id="q-name" value="${esc(s.name)}">
    <label>接口配置（JSON）</label>
    <textarea id="q-api" style="min-height:220px" spellcheck="false">${esc(apiJson)}</textarea>
    <div class="hint">字段：list 列表接口模板（支持 {page} {q} {cat}）、listPath 列表数组路径、title/cover/link/id/sub 条目字段路径、linkTpl 详情地址模板、detail 详情接口配置。</div>
    <div class="row" style="margin-top:14px">
      <button class="btn" id="q-save">保存</button>
      <button class="btn danger" id="q-del">删除源</button>
    </div>
    <div class="hint" id="q-msg"></div>`, (body) => {
    $('#q-save', body).onclick = async () => {
      let cfg;
      try { cfg = JSON.parse($('#q-api', body).value); } catch (e) { $('#q-msg', body).textContent = '✗ JSON 格式错误：' + e.message; return; }
      if (!cfg || !cfg.list) { $('#q-msg', body).textContent = '✗ 至少要有 list 列表接口地址'; return; }
      s.api = cfg;
      s.name = $('#q-name', body).value.trim() || s.name;
      await DB.saveSource(s);
      closeModal();
      await renderHome();
      toast('已保存');
    };
    $('#q-del', body).onclick = async () => {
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
    <div class="tabs2">
      <button class="btn" id="m-api">API 源</button>
      <button class="btn ghost" id="m-url">网址识别</button>
      <button class="btn ghost" id="m-html">粘贴 HTML</button>
      <button class="btn ghost" id="m-json">JSON</button>
    </div>
    <div id="m-pane"></div>`, (body) => {
    const pane = $('#m-pane', body);
    const renderApi = () => {
      pane.innerHTML = `
        <label>接口地址</label>
        <input id="a-api" placeholder="https://example.com/api.php/provide/vod/" inputmode="url" autocapitalize="off" autocorrect="off" spellcheck="false">
        <div class="hint">苹果CMS V10 采集接口（返回 JSON）。只填域名也行，会自动补 <code>/api.php/provide/vod/</code>。
        <br>这类接口一般不给跨域许可，需先在「设置 → 抓取代理」填 Worker 地址。</div>
        <div class="row" style="margin-top:12px"><button class="btn" id="do-api">测试并添加</button></div>
        <div id="a-out"></div>`;

      $('#do-api', pane).onclick = async () => {
        const out = $('#a-out', pane);
        const raw = $('#a-api', pane).value.trim();
        if (!raw) return toast('先填接口地址');
        const api = normalizeApi(raw);
        out.innerHTML = '<div class="loading"><i class="spin"></i>请求接口…</div>';
        try {
          const p = await cmsProbe(api, { proxy: getProxy() });
          const src = p.src;
          src.cats = p.cats;
          out.innerHTML = `
            <div class="hint" style="margin-top:12px">
              ✓ 接口可用 · 分类 <b>${p.cats.length}</b> 个 ·
              首页 <b>${p.list.items.length}</b> 条 · 共 ${p.list.pages} 页
            </div>
            <label>站点名</label>
            <input id="a-name" value="${esc(src.name)}">
            <div class="pv">${p.list.items.slice(0, 6).map((x) => `
              <div class="p">${x.cover ? `<img src="${esc(x.cover)}" referrerpolicy="no-referrer" loading="lazy">` : ''}
              <span>${esc(x.title)}</span></div>`).join('')}</div>
            <div class="row" style="margin-top:12px"><button class="btn" id="a-save">保存</button></div>`;
          $('#a-save', out).onclick = async () => {
            src.name = $('#a-name', out).value.trim() || src.name;
            await DB.saveSource(src);
            closeModal();
            await renderHome();
            show('home');
            toast('已添加「' + src.name + '」');
          };
        } catch (e) {
          out.innerHTML = `<div class="stat err" style="text-align:left;line-height:1.7">${esc(e.message)}</div>` +
            (e.hint === 'need-proxy'
              ? '<div class="hint">去「设置 → 抓取代理」填 <code>https://你的worker/?url={url}</code>，保存后再回来。</div>'
              : '<div class="hint">确认地址形如 <code>https://站点/api.php/provide/vod/</code>；不是苹果CMS 的站不会有这个接口。</div>');
        }
      };
    };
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
        <label>源 JSON / eso:// 规则 / 明文 eso 规则</label>
        <textarea id="j-in" style="min-height:220px" placeholder='{"name":"...","list":{...}} 或 eso://:名称@H4sI... 或 eso 明文规则 JSON'></textarea>
        <div class="hint" style="margin-top:6px">支持三种：oh 源 JSON、eso 明文规则、<code>eso://</code> 压缩串（eso_source 里的那种）。eso 规则会自动转成 oh 源；转换不了的字段会在顶部提示。</div>
        <div class="row" style="margin-top:12px"><button class="btn" id="do-json">导入</button></div>`;
      $('#do-json', pane).onclick = async () => {
        try {
          const raw = $('#j-in', pane).value.trim();
          if (!raw) return toast('先粘贴规则内容');
          const parsed = await parseEso(raw);
          const src = parsed.src;
          const isJsonSrc = src.kind === 'api' && src.api && src.api.list;
          if (!isJsonSrc && (!src.list || !src.list.item)) throw new Error('转换后仍缺少 list.item，这条规则 oh 引擎用不了');
          src.id = src.id || ('s_' + Date.now().toString(36));
          await DB.saveSource(src);
          closeModal(); await renderHome(); show('home');
          const w = (parsed.warnings || []).length;
          toast('已导入「' + src.name + '」' + (w ? ' · ' + w + ' 项字段不兼容（源 JSON 里可查 _esoRaw）' : ''));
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

    $('#m-api', body).onclick = renderApi;
    $('#m-url', body).onclick = renderUrl;
    $('#m-html', body).onclick = renderHtml;
    $('#m-json', body).onclick = renderJson;
    renderApi();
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
