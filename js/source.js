// source.js — 源模型的组装与运行时执行（列表 / 详情 / 内容解析）。

import { grab, UA_IOS } from './net.js?v=12';
import { qsa, field, fieldAll, fill, idOf, abs } from './match.js?v=12';
import { parseDoc, sniffList, sniffDetail, sniffContent } from './sniff.js?v=12';

export function getProxy() {
  try { return localStorage.getItem('oh.proxy') || ''; } catch (e) { return ''; }
}
export function setProxy(v) {
  try { localStorage.setItem('oh.proxy', v || ''); } catch (e) { /* ignore */ }
}

function sameHost(a, b) {
  try { return new URL(a).hostname === new URL(b).hostname; } catch (e) { return false; }
}

/** 组装请求参数：Cookie 只发给站点自身域名 */
export function reqOpt(src, url) {
  const h = src.headers || {};
  let referer = h.referer || '';
  if (!referer && src.home && sameHost(src.home, url)) referer = src.home;
  const cookie = src.headers && sameHost(src.home || url, url) ? (h.cookie || '') : '';
  return { proxy: getProxy(), referer, cookie, ua: h.ua || UA_IOS };
}

/**
 * 把几段嗅探结果拼成一个完整源。
 * @param {{listUrl,detailUrl,playUrl, list, detail, content, name, cats}} p
 */
export function compose(p) {
  const l = p.list;
  const src = {
    id: 's_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
    name: p.name || l.name || '未命名站点',
    home: p.listUrl,
    domain: (() => { try { return new URL(p.listUrl).hostname; } catch (e) { return ''; } })(),
    list: l.list,
    cats: p.cats || l.cats || [],
    createdAt: Date.now()
  };
  if (p.detail && p.detail.detail && Object.keys(p.detail.detail).length) src.detail = p.detail.detail;

  const c = p.content || {};
  src.content = { kind: c.kind || 'unknown' };
  if (c.iframeSel) src.content.iframeSel = c.iframeSel;
  if (c.mediaRegex) src.content.mediaRegex = c.mediaRegex;
  if (c.videoSel) src.content.videoSel = c.videoSel;
  if (c.imageSel) src.content.imageSel = c.imageSel;
  if (c.kind === 'iframe') src.content.secondHop = true;
  if (p.playUrl) src.content.playHint = p.playUrl;
  return src;
}

/** 抓列表页并解析成条目；urlTpl 可覆盖（分类页 / 下一页） */
export async function fetchList(src, page = 1, urlTpl = '') {
  const url = fill(urlTpl || src.list.url, { page });
  const r = await grab(url, reqOpt(src, url));
  const doc = parseDoc(r.text);
  const nodes = qsa(doc, src.list.item);
  const items = [];
  for (const nd of nodes) {
    const link = field(nd, src.list.link, { pageUrl: r.finalUrl }, true);
    if (!link) continue;
    const title = field(nd, src.list.title, { pageUrl: r.finalUrl }) || '未命名';
    const cover = field(nd, src.list.cover, { pageUrl: r.finalUrl }, true);
    items.push({ title, cover, url: link, id: idOf(link), sourceId: src.id });
  }
  // 去重
  const seen = new Set();
  const uniq = items.filter((i) => (seen.has(i.url) ? false : (seen.add(i.url), true)));

  let nextUrl = '';
  if (src.list.next) nextUrl = field(doc, src.list.next, { pageUrl: r.finalUrl }, true);

  return { items: uniq, nextUrl, pageUrl: r.finalUrl, raw: r.text };
}

/** 抓详情页，拿章节/剧集 */
export async function fetchDetail(src, item) {
  const r = await grab(item.url, reqOpt(src, item.url));
  const doc = parseDoc(r.text);
  const d = src.detail || {};
  let chapters = [];
  if (d.chapter && d.chapter.item) {
    const nodes = qsa(doc, d.chapter.item);
    chapters = nodes.map((nd, i) => ({
      title: field(nd, d.chapter.title, { pageUrl: r.finalUrl }) || '第 ' + (i + 1) + ' 部分',
      url: field(nd, d.chapter.link, { pageUrl: r.finalUrl }, true),
      index: i
    })).filter((c) => c.url);
  }
  return {
    title: field(doc, d.title, { pageUrl: r.finalUrl }) || item.title,
    intro: field(doc, d.intro, { pageUrl: r.finalUrl }) || '',
    cover: item.cover,
    chapters,
    pageUrl: r.finalUrl
  };
}

const GENERIC_MEDIA = /https?:\/\/[^\s"'<>\\]+?\.(?:m3u8|mp4)(?:\?[^\s"'<>\\]*)?/i;

function extractMedia(html, custom) {
  if (custom) {
    try {
      const re = new RegExp(custom, 'i');
      const m = re.exec(html);
      if (m) return (m[1] || m[0]).replace(/&amp;/g, '&');
    } catch (e) { /* 正则写错就退回通用 */ }
  }
  const g = GENERIC_MEDIA.exec(html);
  return g ? g[0].replace(/&amp;/g, '&') : '';
}

function kindOf(u) {
  if (!u) return 'unknown';
  if (/\.m3u8(\?|$)/i.test(u)) return 'hls';
  if (/\.mp4(\?|$)/i.test(u)) return 'mp4';
  return 'media';
}

/**
 * 从播放页/阅读页解析出可播放地址或图片列表。
 * @returns {{kind:'hls'|'mp4'|'image'|'unknown', url?:string, images?:string[], via?:string}}
 */
export async function resolveContent(src, pageUrl, pre) {
  const c = src.content || {};
  let html, base, via = '';
  if (pre && pre.text) {
    html = pre.text; base = pre.finalUrl || pageUrl; via = 'pre';
  } else {
    const r = await grab(pageUrl, { ...reqOpt(src, pageUrl), referer: pageUrl });
    html = r.text; base = r.finalUrl; via = r.via;
  }

  // 第二跳：iframe 播放器
  if (c.iframeSel) {
    const iframeUrl = field(parseDoc(html), c.iframeSel, { pageUrl: base }, true);
    if (!iframeUrl) throw new Error('播放页里找不到播放器 iframe（可能由 JS 注入）');
    const r2 = await grab(iframeUrl, { ...reqOpt(src, iframeUrl), referer: pageUrl });
    html = r2.text;
    base = r2.finalUrl;
    via = r2.via;
  }

  if (c.kind === 'image' || c.imageSel) {
    const doc = parseDoc(html);
    const sel = c.imageSel || { selector: 'img', fn: 'attr', param: 'data-src,data-original,src', abs: true, all: true };
    let imgs = fieldAll(doc, sel, { pageUrl: base }, true);
    imgs = imgs.filter((u) => u && !/logo|icon|avatar|blank|spacer|loading|advert/i.test(u));
    if (!imgs.length) throw new Error('没解析到图片，检查图集选择器');
    return { kind: 'image', images: imgs, via };
  }

  let media = extractMedia(html, c.mediaRegex);
  if (!media) {
    // 规则里没配 iframe，但页面里确实有：自动再跳一层（只跳一次，防循环）
    const ifr = parseDoc(html).querySelector('iframe[src]');
    if (ifr) {
      const iu = abs(ifr.getAttribute('src'), base);
      if (iu) {
        const r3 = await grab(iu, { ...reqOpt(src, iu), referer: pageUrl });
        media = extractMedia(r3.text, c.mediaRegex);
        if (media) return { kind: kindOf(media), url: abs(media, r3.finalUrl), via: r3.via };
      }
    }
  }
  if (!media) throw new Error('播放器里没找到 m3u8/mp4 地址（可能是加密播放器或需要登录）');
  return { kind: kindOf(media), url: abs(media, base), via };
}

/** 预览用：只跑规则，不发请求 */
export function previewList(html, pageUrl, listRule) {
  const doc = parseDoc(html);
  return qsa(doc, listRule.item).slice(0, 12).map((nd) => ({
    title: field(nd, listRule.title, { pageUrl }) || '',
    cover: field(nd, listRule.cover, { pageUrl }, true),
    url: field(nd, listRule.link, { pageUrl }, true)
  })).filter((x) => x.url || x.title);
}

export { sniffList, sniffDetail, sniffContent };
export default {
  compose, fetchList, fetchDetail, resolveContent, previewList,
  getProxy, setProxy, reqOpt, sniffList, sniffDetail, sniffContent
};
