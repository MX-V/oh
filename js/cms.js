// cms.js — 苹果CMS V10 Provide 接口适配（纯 JSON，不解析 HTML）
//
// 接口（公开的采集协议，不是这个项目的私有格式）：
//   分类  {api}?ac=list
//   列表  {api}?ac=detail&pg=1&t=<分类id>
//   搜索  {api}?ac=detail&wd=<关键词>&pg=1
//   详情  {api}?ac=detail&ids=<vod_id>
//
// 返回的 vod_play_url 形如：
//   第01集$https://x/1.m3u8#第02集$https://x/2.m3u8$$$线路B$https://y/1.m3u8
//   "#" 分集，"$$$" 分线路，与 vod_play_from 一一对应。

import { grab, UA_IOS } from './net.js?v=10';

const EP_SEP = '#';
const GROUP_SEP = '$$$';

/** 把用户输入的域名/半截地址补成标准接口地址 */
export function normalizeApi(raw) {
  let s = String(raw || '').trim().replace(/\s+/g, '');
  if (!s) return '';
  if (!/^https?:\/\//i.test(s)) s = 'https://' + s;
  s = s.replace(/[?#].*$/, '').replace(/\/+$/, '');
  if (/\/api\.php\/provide\/vod$/i.test(s)) return s + '/';
  if (/\/api\.php\/provide\/vod\/at\/json$/i.test(s)) return s + '/';
  if (/\/api\.php\/provide\/vod\//i.test(s)) return s;
  return s + '/api.php/provide/vod/';
}

export function cmsDomain(src) {
  try { return new URL(src.api || '').hostname; } catch (e) { return ''; }
}

export function newCmsSource(api, name) {
  const a = normalizeApi(api);
  return {
    id: 'c_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
    kind: 'cms',
    api: a,
    name: name || cmsDomain({ api: a }) || 'API 源',
    home: a,
    domain: cmsDomain({ api: a }),
    cats: [],
    createdAt: Date.now()
  };
}

function parseJson(text) {
  const t = String(text || '').replace(/^\uFEFF/, '').trim();
  if (!t) throw new Error('接口返回空内容');
  if (t.charAt(0) === '{') return JSON.parse(t);
  if (t.charAt(0) === '<') throw new Error('这个地址返回的是网页，不是接口（确认填的是 /api.php/provide/vod/）');
  const i = t.indexOf('{');
  const j = t.lastIndexOf('}');
  if (i >= 0 && j > i) return JSON.parse(t.slice(i, j + 1));
  throw new Error('接口返回的不是 JSON');
}

async function call(src, params, opt = {}) {
  const api = src.api;
  const qs = new URLSearchParams(params).toString();
  const url = api + (api.indexOf('?') >= 0 ? '&' : '?') + qs;

  let text;
  if (!opt.proxy) {
    // 没配代理：只直连试一次就下结论。公共代理对这个场景没用，别让用户干等 30 秒
    let res = null;
    try {
      res = await fetch(url, { credentials: 'omit', mode: 'cors' });
    } catch (e) { res = null; }
    if (!res || !res.ok) {
      const err = new Error('接口不允许跨域，先去「设置 → 抓取代理」填 Worker 地址');
      err.hint = 'need-proxy';
      throw err;
    }
    text = await res.text();
  } else {
    try {
      const r = await grab(url, {
        proxy: opt.proxy,
        ua: opt.ua || UA_IOS,
        referer: opt.referer || '',
        timeout: opt.timeout || 20000
      });
      text = r.text;
    } catch (e) {
      throw new Error(e.message.replace(/^抓取失败：/, '接口请求失败：'));
    }
  }

  const j = parseJson(text);
  if (j.code != null && Number(j.code) !== 1) throw new Error(j.msg || ('接口返回 code=' + j.code));
  return j;
}

/** 分类。父分类（type_pid=0 且下面有子级）通常是空壳，只保留叶子节点 */
export async function cmsCats(src, opt = {}) {
  const d = await call(src, { ac: 'list' }, opt);
  const raw = Array.isArray(d.class) ? d.class : [];
  const all = raw.map((c) => ({
    id: String(c.type_id),
    pid: String(c.type_pid == null ? 0 : c.type_pid),
    name: String(c.type_name || '').trim()
  })).filter((c) => c.id && c.id !== 'undefined' && c.name);

  const parents = new Set(all.filter((c) => c.pid !== '0').map((c) => c.pid));
  const leaf = all.filter((c) => !parents.has(c.id));
  return (leaf.length >= 3 ? leaf : all);
}

/** 列表 / 搜索。优先 ac=detail（带封面），失败退回 ac=videolist */
export async function cmsList(src, { page = 1, typeId = '', wd = '' } = {}, opt = {}) {
  const p = { ac: 'detail', pg: String(page) };
  if (typeId) p.t = String(typeId);
  if (wd) p.wd = String(wd);

  let d;
  try {
    d = await call(src, p, opt);
  } catch (e) {
    if (wd) throw e;                       // 搜索没有别的模式可退
    d = await call(src, { ...p, ac: 'videolist' }, opt);
  }

  const items = (Array.isArray(d.list) ? d.list : []).map((v) => ({
    id: String(v.vod_id),
    url: 'cms://' + v.vod_id,
    title: String(v.vod_name || '').trim() || '未命名',
    cover: String(v.vod_pic || '').trim(),
    sub: String(v.vod_remarks || v.vod_note || '').trim(),
    sourceId: src.id
  })).filter((x) => x.id && x.id !== 'undefined');

  return {
    items,
    page: Number(d.page) || page,
    pages: Math.max(1, Number(d.pagecount) || 1),
    total: Number(d.total) || 0
  };
}

function cleanText(s) {
  return String(s || '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function parseRoutes(from, urls) {
  const names = String(from || '').split(GROUP_SEP);
  const groups = String(urls || '').split(GROUP_SEP);
  const out = [];
  groups.forEach((g, i) => {
    const parts = String(g).split(EP_SEP).map((x) => x.trim()).filter(Boolean);
    const eps = [];
    parts.forEach((seg, idx) => {
      const k = seg.lastIndexOf('$');
      const title = k > 0 ? seg.slice(0, k).trim() : '';
      const url = (k > 0 ? seg.slice(k + 1) : seg).trim();
      if (!/^https?:\/\//i.test(url) && url.charAt(0) !== '/') return;
      eps.push({ title: title || ('第 ' + (idx + 1) + ' 集'), url });
    });
    if (eps.length) out.push({ name: (names[i] || '').trim() || ('线路 ' + (i + 1)), eps });
  });
  return out;
}

/** 详情：返回多条线路，每条线路一组集数 */
export async function cmsDetail(src, item, opt = {}) {
  const id = item.id || String(item.url || '').replace(/^cms:\/\//, '');
  const d = await call(src, { ac: 'detail', ids: id }, opt);
  const v = (Array.isArray(d.list) ? d.list : [])[0];
  if (!v) throw new Error('接口没有返回这部片子的信息（可能已下架）');

  const routes = parseRoutes(v.vod_play_from, v.vod_play_url);
  // 直链（.m3u8/.mp4）优先：少一次抓页，且移动端原生播放器成功率更高
  const isDirect = (rt) => {
    const u = (rt.eps[0] && rt.eps[0].url) || '';
    return /\.(m3u8|mp4)(\?|#|$)/i.test(u) ? 0 : 1;
  };
  routes.sort((a, b) => isDirect(a) - isDirect(b));
  return {
    title: String(v.vod_name || item.title || '').trim(),
    intro: cleanText(v.vod_content || v.vod_blurb || v.vod_des || ''),
    cover: String(v.vod_pic || item.cover || '').trim(),
    remark: String(v.vod_remarks || '').trim(),
    year: String(v.vod_year || '').trim(),
    area: String(v.vod_area || '').trim(),
    routes,
    chapters: routes[0] ? routes[0].eps : []
  };
}

export function guessKind(u) {
  if (!u) return 'unknown';
  if (/\.m3u8(\?|#|$)/i.test(u)) return 'hls';
  if (/\.mp4(\?|#|$)/i.test(u)) return 'mp4';
  return 'unknown';
}

function absUrl(u, base) {
  try { return new URL(u, base).href; } catch (e) { return ''; }
}

/**
 * 播放地址解析。接口给的通常是直链，但也有站给「分享页」，里面才藏 m3u8。
 * 直链直接返回，页面才多抓一次。
 */
export async function cmsResolve(url, opt = {}) {
  const k = guessKind(url);
  if (k !== 'unknown') return { url, kind: k, via: 'direct' };

  const r = await grab(url, {
    proxy: opt.proxy,
    ua: opt.ua || UA_IOS,
    referer: opt.referer || '',
    timeout: 20000
  });
  const base = r.finalUrl || url;
  const pats = [
    /\burl\s*[:=]\s*["']([^"']+?\.m3u8[^"']*)["']/i,
    /["']([^"']+?\.m3u8[^"']*)["']/i,
    /https?:\/\/[^\s"'<>\\]+?\.mp4(?:\?[^\s"'<>\\]*)?/i
  ];
  for (const re of pats) {
    const m = re.exec(r.text);
    if (m) {
      const raw = (m[1] || m[0]).replace(/&amp;/g, '&');
      const full = absUrl(raw, base);
      if (full) return { url: full, kind: guessKind(full) || 'hls', via: 'page' };
    }
  }
  throw new Error('这个播放页里没找到 m3u8/mp4（可能需要登录，或该线路已失效）');
}

/** 试一下这个接口能不能用：返回站点信息，失败抛错 */
export async function cmsProbe(api, opt = {}) {
  const src = newCmsSource(api);
  const cats = await cmsCats(src, opt);
  // 用「全站最新」验证有没有数据：某些站的顶级分类是空壳，拿第一个分类试会误判成空源
  const list = await cmsList(src, { page: 1 }, opt);
  return { src, cats, list };
}

export default { normalizeApi, newCmsSource, cmsCats, cmsList, cmsDetail, cmsResolve, cmsProbe, guessKind, cmsDomain };
