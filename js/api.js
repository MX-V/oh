// api.js — 通用 JSON 接口源（kind:'api'）。
// 面向列表/详情数据来自 JSON 接口的站（SPA、前后端分离）。
// 与 cms.js 的区别：cms 只认苹果CMS 的固定协议；这里用「JSON 路径」自由描述字段。
//
// api 配置对象（都存在 src.api 上）：
//   list        列表接口地址模板，支持 {page} {q} {cat}
//   listPath    列表数组在返回 JSON 里的路径（如 data.list）
//   title/cover/sub/id/link   条目字段路径（相对单个条目对象）
//   linkTpl     详情地址模板（如 https://x.com/detail/{id}，不填则 link 需为完整地址）
//   pages       总页数路径（如 data.pages，可选）
//   detail      { url, path, title, cover, intro, chapterPath, chapterTitle, chapterLink }

import { grab, UA_IOS } from './net.js?v=13';
import { abs } from './match.js?v=13';

/** 极简 JSON 路径取值：支持 $.a.b / a.b[0].c */
export function jp(obj, path) {
  if (obj == null || path == null || path === '') return obj;
  let s = String(path).trim().replace(/^\$\.?/, '');
  if (!s) return obj;
  const parts = s.replace(/\[(\d+)\]/g, '.$1').split('.').filter(Boolean);
  let cur = obj;
  for (const p of parts) {
    if (cur == null) return undefined;
    cur = cur[p];
  }
  return cur;
}

/** 模板填充：{page} 原样；{q}/{id}/{value} 做 URL 编码 */
export function tpl(s, vars = {}) {
  return String(s || '')
    .replace(/\{page:(\d+)\}/g, (_, n) => String(vars.page != null ? vars.page : Number(n)))
    .replace(/\{page\}/g, String(vars.page != null ? vars.page : 1))
    .replace(/\{cat\}/g, encodeURIComponent(vars.cat != null ? String(vars.cat) : ''))
    .replace(/\{q\}/g, encodeURIComponent(vars.q != null ? String(vars.q) : ''))
    .replace(/\{id\}/g, encodeURIComponent(vars.id != null ? String(vars.id) : ''))
    .replace(/\{value\}/g, encodeURIComponent(vars.value != null ? String(vars.value) : ''));
}

function parseJson(text) {
  let t = String(text || '').replace(/^\uFEFF/, '').trim();
  if (!t) throw new Error('接口返回空内容');
  try { return JSON.parse(t); } catch (e) { /* 再试剥离 JSONP/杂质 */ }
  if (t.indexOf('<') === 0) throw new Error('这个地址返回的是网页，不是 JSON 接口');
  const i = t.search(/[\[{]/);
  const j = Math.max(t.lastIndexOf('}'), t.lastIndexOf(']'));
  if (i >= 0 && j > i) {
    try { return JSON.parse(t.slice(i, j + 1)); } catch (e) { /* fall */ }
  }
  throw new Error('接口返回的不是合法 JSON');
}

async function callJson(url, opt = {}) {
  let r;
  try {
    r = await grab(url, {
      proxy: opt.proxy || '',
      ua: opt.ua || UA_IOS,
      referer: opt.referer || '',
      timeout: opt.timeout || 20000
    });
  } catch (e) {
    throw new Error(e.message.replace(/^抓取失败：/, '接口请求失败：'));
  }
  return parseJson(r.text);
}

function str(v) {
  if (v == null) return '';
  if (typeof v === 'object') return '';
  return String(v).trim();
}

function pick(v, path, fallbackKeys) {
  if (path) {
    const x = jp(v, path);
    if (x !== undefined && x !== null && x !== '') return x;
  }
  if (fallbackKeys && v && typeof v === 'object') {
    for (const k of fallbackKeys) {
      if (v[k] !== undefined && v[k] !== null && v[k] !== '') return v[k];
    }
  }
  return '';
}

function mapItem(v, a, src) {
  const id = str(a.id ? jp(v, a.id) : pick(v, '', ['id', 'vod_id', 'aid']));
  let linkRaw = str(pick(v, a.link, ['url', 'link', 'href', 'detailUrl', 'detail_url']));
  let url = '';
  if (linkRaw && /^https?:\/\//i.test(linkRaw)) url = linkRaw;
  else if (a.linkTpl) url = tpl(a.linkTpl, { id: id || linkRaw, value: linkRaw || id });
  else if (linkRaw) url = abs(linkRaw, src.home || '');
  else if (id) url = 'api://' + id;
  const title = str(pick(v, a.title, ['title', 'name', 'vod_name', 'book_name'])) || '未命名';
  const cover = str(pick(v, a.cover, ['cover', 'pic', 'img', 'image', 'thumb', 'vod_pic']));
  const sub = str(a.sub ? jp(v, a.sub) : pick(v, '', ['remark', 'note', 'desc', 'year', 'score']));
  return {
    title,
    cover: cover ? abs(cover, src.home || '') : '',
    url,
    id: id || String(url || '').replace(/^api:\/\//, ''),
    sub,
    sourceId: src.id
  };
}

/** 列表 / 搜索 */
export async function apiList(src, { page = 1, typeId = '', wd = '' } = {}, opt = {}) {
  const a = src.api || {};
  if (!a.list) throw new Error('JSON 源缺少列表接口地址（api.list）');
  const url = tpl(a.list, { page, cat: typeId, q: wd });
  const j = await callJson(url, opt);
  let arr = a.listPath ? jp(j, a.listPath) : j;
  if (!Array.isArray(arr)) {
    if (Array.isArray(j)) arr = j;
    else throw new Error('接口返回里没找到列表数组（listPath=' + (a.listPath || '根') + '）');
  }
  const items = arr.map((v) => mapItem(v, a, src)).filter((x) => x.url || x.title);
  let pages = 0;
  if (a.pages) pages = Number(jp(j, a.pages)) || 0;
  else if (/\{page\}/.test(a.list)) pages = page + (items.length ? 1 : 0);
  else pages = 1;
  return { items, page, pages };
}

/** 详情 / 章节（可选；未配置 api.detail 时调用方走通用网页流程） */
export async function apiDetail(src, item, opt = {}) {
  const a = src.api || {};
  const d = a.detail || {};
  if (!d.url) throw new Error('这个 JSON 源没配详情接口（api.detail.url）');
  const id = item.id || String(item.url || '').replace(/^api:\/\//, '');
  const url = tpl(d.url, { id, value: id });
  const j = await callJson(url, opt);
  const root = d.path ? jp(j, d.path) : j;
  const o = root && typeof root === 'object' ? root : {};

  const chapters = [];
  if (d.chapterPath) {
    let arr = jp(o, d.chapterPath);
    if (!Array.isArray(arr)) arr = [];
    arr.forEach((c, i) => {
      let ct = '', cu = '';
      if (typeof c === 'string') {
        cu = c;
      } else if (c && typeof c === 'object') {
        ct = str(d.chapterTitle ? jp(c, d.chapterTitle) : pick(c, '', ['title', 'name']));
        cu = str(d.chapterLink ? jp(c, d.chapterLink) : pick(c, '', ['url', 'link', 'href']));
      }
      if (!cu) return;
      chapters.push({
        title: ct || ('第 ' + (i + 1) + ' 集'),
        url: /^https?:\/\//i.test(cu) ? cu : abs(cu, src.home || ''),
        index: i
      });
    });
  }

  const title = str(d.title ? jp(o, d.title) : pick(o, '', ['title', 'name'])) || item.title;
  const intro = str(d.intro ? jp(o, d.intro) : pick(o, '', ['intro', 'description', 'desc', 'content']));
  const coverRaw = str(d.cover ? jp(o, d.cover) : pick(o, '', ['cover', 'pic', 'img', 'image']));
  return {
    title: title || item.title,
    intro,
    cover: coverRaw ? abs(coverRaw, src.home || '') : item.cover,
    chapters
  };
}

/** 章节链接解析：直链直接用，网页则抓一次找 m3u8/mp4 */
export async function apiResolve(url, opt = {}) {
  if (/\.m3u8(\?|#|$)/i.test(url)) return { url, kind: 'hls', via: 'direct' };
  if (/\.mp4(\?|#|$)/i.test(url)) return { url, kind: 'mp4', via: 'direct' };
  const r = await grab(url, { proxy: opt.proxy || '', ua: opt.ua || UA_IOS, referer: opt.referer || '', timeout: 20000 });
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
      const full = abs(raw, base);
      if (full) return { url: full, kind: /\.mp4/i.test(full) ? 'mp4' : 'hls', via: 'page' };
    }
  }
  throw new Error('这个播放页里没找到 m3u8/mp4（可能需要登录，或该线路已失效）');
}

export default { jp, tpl, apiList, apiDetail, apiResolve };
