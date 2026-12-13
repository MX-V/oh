// sniff.js — 一个 URL 进来，吐出「列表 / 分类 / 详情 / 内容」四段规则。
// 纯 DOM 启发式，不依赖任何服务端。

import { qsa, txt, abs, field } from './match.js?v=11';

const HASHY = /^[a-f0-9]{8,}$|^(css|sc|jsx|emotion)-|^_[a-z0-9]{6,}$/i;
const SKIP = new Set(['script', 'style', 'svg', 'path', 'noscript', 'br', 'hr', 'head', 'meta', 'link', 'template']);
const JUNK = /^(javascript:|#|mailto:|tel:)/i;
const ICONISH = /logo|icon|avatar|blank|spacer|loading|placeholder|arrow|btn|button/i;
const CAT_BAD = /关于|公告|声明|联系|帮助|登录|注册|搜索|首页|排行|专题|下载|求片|留言|友链|版权|免责|筛选|更多|全部|广告|APP|客户端/i;

export function parseDoc(html) {
  return new DOMParser().parseFromString(String(html || ''), 'text/html');
}

function clsList(el) {
  return (el.getAttribute('class') || '').split(/\s+/)
    .filter((c) => c && c.length <= 28 && !HASHY.test(c) && !/^(active|on|hover|current|selected|open|show|hide|hidden|clearfix)$/i.test(c))
    .slice(0, 2);
}

function sel(el) {
  const id = el.getAttribute('id');
  if (id && id.length <= 40 && !HASHY.test(id) && /^[A-Za-z][\w-]*$/.test(id)) return '#' + id;
  const tag = el.tagName.toLowerCase();
  const cl = clsList(el);
  if (cl.length) return tag + '.' + cl.join('.');
  // 无 class 的 li/div（很常见）→ 向上找带语义 class 的祖先，别退化成裸 tag
  let up = el.parentElement, d = 0;
  while (up && d < 3 && up.tagName !== 'BODY' && up.tagName !== 'HTML') {
    const uid = up.getAttribute('id');
    if (uid && uid.length <= 40 && !HASHY.test(uid) && /^[A-Za-z][\w-]*$/.test(uid)) return `#${uid} ${tag}`;
    const ucl = clsList(up);
    if (ucl.length) return `${up.tagName.toLowerCase()}.${ucl.join('.')} ${tag}`;
    up = up.parentElement; d++;
  }
  return tag;
}

/** 相对于块的短选择器，避免全局 #id 在子树里查不到 */
function relSel(block, el) {
  if (!el) return '';
  if (el === block) return 'this';
  const tag = el.tagName.toLowerCase();
  let node = el;
  while (node && node !== block) {
    const t = node.tagName.toLowerCase();
    if (/^h[1-4]$/.test(t)) return node === el ? t : t + ' ' + tag;
    node = node.parentElement;
  }
  const cl = clsList(el);
  if (cl.length) return tag + '.' + cl.join('.');
  const par = el.parentElement;
  if (par && par !== block) {
    const pcl = clsList(par);
    if (pcl.length) return par.tagName.toLowerCase() + '.' + pcl.join('.') + ' > ' + tag;
  }
  const same = par ? Array.from(par.children).filter((x) => x.tagName === el.tagName) : [el];
  if (same.length === 1) return tag;
  return tag + ':nth-of-type(' + (same.indexOf(el) + 1) + ')';
}

const hrefOf = (a) => a && (a.getAttribute('href') || a.getAttribute('data-href') || '');
const imgOf = (i) => i && (i.getAttribute('data-src') || i.getAttribute('data-original') || i.getAttribute('data-lazy-src') || i.getAttribute('src') || '');

function scoreBlocks(doc) {
  const groups = new Map();
  for (const el of qsa(doc, 'div,li,article,section,tr,figure,a,dl,dd')) {
    if (SKIP.has(el.tagName.toLowerCase())) continue;
    const s = sel(el);
    if (!groups.has(s)) groups.set(s, []);
    groups.get(s).push(el);
  }
  const out = [];
  for (const [s, nodes] of groups) {
    const n = nodes.length;
    if (n < 2 || n > 200) continue;
    let withLink = 0, withImg = 0, lenSum = 0;
    const hrefs = new Set();
    for (const nd of nodes) {
      const a = nd.querySelector('a[href]');
      const img = nd.querySelector('img');
      if (a && !JUNK.test(hrefOf(a))) { withLink++; hrefs.add(hrefOf(a)); }
      if (img) withImg++;
      lenSum += txt(nd).length;
    }
    if (withLink && hrefs.size === 1) continue;         // 全是同一个链接 → 导航
    const avgLen = lenSum / n;
    if (avgLen < 2 || avgLen > 400) continue;
    let score = 0;
    score += Math.min(n, 40) * 1.2;
    score += (withLink / n) * 26;
    score += (withImg / n) * 16;
    if (n >= 5 && n <= 60) score += 8;
    if (s.includes('.')) score += 5;
    if (/nav|menu|header|footer|breadcrumb|pagination|pager|comment|advert|sidebar|share|copyright/i.test(s)) score -= 30;
    if (/comic|book|manga|item|card|list|grid|video|movie|episode|vod|pic/i.test(s)) score += 9;
    out.push({ sel: s, n, score, withLink, withImg, avgLen, nodes });
  }
  out.sort((a, b) => b.score - a.score);
  return out;
}

function pickInside(block) {
  const links = qsa(block, 'a[href]').filter((a) => !JUNK.test(hrefOf(a)));

  // 标题优先级：语义标题标签 > 标题类 class > 不含图片的 a 里文本最长的
  let titleEl = null;
  for (const h of qsa(block, 'h1 a, h2 a, h3 a, h4 a, [class*="title"] a, [class*="name"] a, .dytit a')) {
    const t = txt(h);
    if (t.length >= 2 && t.length < 120) { titleEl = h; break; }
  }
  if (!titleEl) {
    const h = qsa(block, 'h1,h2,h3,h4,[class*="title"],[class*="name"]').find((x) => {
      const t = txt(x);
      return t.length >= 2 && t.length < 120;
    });
    if (h) titleEl = h;
  }
  if (!titleEl) {
    let best = 0;
    for (const a of links) {
      if (a.querySelector('img')) continue;          // 封面链接不当标题
      const t = txt(a);
      if (t.length >= 2 && t.length < 120 && t.length > best) { best = t.length; titleEl = a; }
    }
  }
  if (!titleEl) {
    let best = 0;
    for (const el of qsa(block, 'span,p,div')) {
      const t = txt(el);
      if (t.length >= 2 && t.length < 80 && t.length > best) { best = t.length; titleEl = el; }
    }
  }

  const imgs = qsa(block, 'img');
  const img = imgs.find((i) => !ICONISH.test(imgOf(i) + ' ' + (i.getAttribute('class') || ''))) || imgs[0] || null;
  const linkEl = (titleEl && titleEl.closest('a[href]')) || links[0] || null;
  return { titleEl, img, linkEl };
}

/** 把一个分页链接反推成 {page:1} 模板；不是分页链接就返回空串 */
function pageTemplate(href) {
  const origin = (href.match(/^https?:\/\/[^/]+/) || [''])[0];
  const path = href.slice(origin.length);
  const patterns = [
    { re: /([?&](?:page|p|pg|pn|paged)=)\d+/i, rep: '$1{page:1}' },  // ?page=2
    { re: /(\/page\/)\d+/i, rep: '$1{page:1}' },                    // /page/2
    { re: /(\/)\d+(\/?$)/, rep: '$1{page:1}$2' },                  // /list/2
    { re: /(_)\d+(\.html?)$/i, rep: '$1{page:1}$2' }                // list_2.html
  ];
  for (const it of patterns) {
    if (it.re.test(path)) return origin + path.replace(it.re, it.rep);
  }
  return '';
}

/** 分页：优先反推出 {page:N} 模板，其次退到「下一页」选择器 */
function detectPaging(doc, pageUrl) {
  const anchors = qsa(doc, 'a[href]');

  // A. 最可靠：直接找到 page 型链接，且页码合理
  for (const a of anchors) {
    const h = abs(hrefOf(a), pageUrl);
    const tpl = pageTemplate(h);
    if (!tpl) continue;
    const num = Number((h.replace(/^https?:\/\/[^/]+/, '').match(/(\d+)(?=\D*$)/) || [])[1] || 0);
    if (num >= 1 && num <= 500) return { kind: 'template', template: tpl, sample: h };
  }

  // B. 「下一页」文字链接
  const next = anchors.find((a) => /^(下一页|下页|next|›|»|后页)/i.test(txt(a)));
  if (next) {
    const h = abs(hrefOf(next), pageUrl);
    const tpl2 = pageTemplate(h);
    if (tpl2) return { kind: 'template', template: tpl2, sample: h };
    return { kind: 'next', selector: sel(next), sample: h };
  }
  return { kind: 'none' };
}

/** 分类：从导航条里取 */
function sniffCats(doc, pageUrl) {
  let host = '';
  try { host = new URL(pageUrl).hostname; } catch (e) { /* ignore */ }
  const scopes = ['nav a[href]', 'header a[href]', '.menu-item a[href]', '.nav-item a[href]',
    '#menu a[href]', '#nav a[href]', '.nav a[href]', '.navigation a[href]', '.navi a[href]', '.top-nav a[href]'];
  let anchors = [];
  for (const s of scopes) {
    anchors = qsa(doc, s);
    if (anchors.length >= 3) break;
  }
  if (anchors.length < 3) {
    anchors = qsa(doc, 'a[href]').filter((a) => {
      const t = txt(a);
      return t.length >= 2 && t.length <= 8 && !JUNK.test(hrefOf(a));
    }).slice(0, 40);
  }
  const out = [];
  const seen = new Set();
  for (const a of anchors) {
    const t = txt(a);
    if (!t || t.length > 10) continue;
    const h = abs(hrefOf(a), pageUrl);
    if (!/^https?:/.test(h)) continue;
    let u;
    try { u = new URL(h); } catch (e) { continue; }
    if (u.hostname !== host) continue;
    if (u.pathname === '/' || u.pathname === '') continue;
    if (CAT_BAD.test(t)) continue;
    if (/\/(login|register|search|user|cart|about|contact|dmca|privacy|gonggao|notice)/i.test(u.pathname)) continue;
    if (seen.has(h)) continue;
    seen.add(h);
    out.push({ name: t, url: h });
    if (out.length >= 16) break;
  }
  return out.length >= 2 ? out : [];
}

function cleanName(title, host) {
  let n = String(title || '').split(/[-_|｜–—·:：]+/)[0].replace(/\s+/g, ' ').trim().slice(0, 24);
  if (!n || /^(第\s*\d+\s*页|首页|home|index|loading)/i.test(n)) n = host;
  return n;
}

/**
 * 列表页嗅探
 * @returns {{name, list, cats, preview, candidates, paging, pageTitle}}
 */
export function sniffList(html, pageUrl) {
  const doc = parseDoc(html);
  const blocks = scoreBlocks(doc);
  if (!blocks.length) {
    throw new Error('页面上找不到重复的条目结构，可能是 JS 渲染站或需要登录');
  }
  const top = blocks[0];
  const p = pickInside(top.nodes[0]);

  const list = { item: top.sel };
  if (p.titleEl) list.title = { selector: relSel(top.nodes[0], p.titleEl), fn: 'text' };
  if (p.img) list.cover = { selector: 'img', fn: 'attr', param: 'data-src,data-original,data-lazy-src,src', abs: true };
  if (p.linkEl) list.link = { selector: relSel(top.nodes[0], p.linkEl) || 'a', fn: 'attr', param: 'href', abs: true };

  const paging = detectPaging(doc, pageUrl);
  list.url = (paging.kind === 'template' && paging.template) || pageUrl;
  if (paging.kind === 'next') list.next = { selector: paging.selector, fn: 'attr', param: 'href', abs: true };

  let host = '';
  try { host = new URL(pageUrl).hostname; } catch (e) { /* ignore */ }

  // 预览一律走「最终规则」，看到什么就会生效什么
  const preview = top.nodes.slice(0, 8).map((nd) => ({
    title: field(nd, list.title, { pageUrl }),
    cover: field(nd, list.cover, { pageUrl }, true),
    url: field(nd, list.link, { pageUrl }, true)
  })).filter((x) => x.url || x.title);

  return {
    name: cleanName(doc.title, host),
    pageTitle: (doc.title || '').trim(),
    list,
    cats: sniffCats(doc, pageUrl),
    preview,
    paging,
    stats: { count: top.n, selector: top.sel, score: Math.round(top.score) },
    candidates: blocks.slice(0, 6).map((b) => ({ sel: b.sel, count: b.n, score: Math.round(b.score) }))
  };
}

const CHAP_KEY = /play|paly|episode|chapter|eps|xuanji|选集|剧集|集数|list_btn|playlist/i;

/** 找「剧集/章节」容器：子元素几乎都带链接、文本短、class 语义明确 */
function findChapterBox(doc) {
  let best = null, bestScore = 0;
  for (const b of qsa(doc, 'div,ul,ol,dl,section,table')) {
    const kids = Array.from(b.children);
    if (kids.length < 2) continue;
    const withA = kids.filter((k) => k.matches('a[href]') || k.querySelector('a[href]')).length;
    if (withA / kids.length < 0.9) continue;
    const avgLen = kids.reduce((s, k) => s + txt(k).length, 0) / kids.length;
    if (avgLen > 30) continue;
    const sig = (b.getAttribute('class') || '') + ' ' + (b.getAttribute('id') || '');
    let score = kids.length;
    if (CHAP_KEY.test(sig)) score += 60;
    if (/nav|menu|footer|header|pager|pagination/i.test(sig)) score -= 50;
    if (score > bestScore) { bestScore = score; best = b; }
  }
  return best;
}

/** 详情页嗅探：章节 / 简介 / 是否图集 */
export function sniffDetail(html, pageUrl) {
  const doc = parseDoc(html);
  const detail = {};

  const h1 = doc.querySelector('h1') || doc.querySelector('.title,.book-title,.comic-title,.vod-title');
  if (h1) detail.title = { selector: sel(h1), fn: 'text' };

  // 简介：先找语义容器（排除评论区），找不到退到 meta description
  const BAD = '#comments,.comment,form,.reply,.comment-respond,.comments-area,.commentform';
  const INTRO_SELS = ['.vod_content', '.detail-content', '.movie-intro', '.film-intro', '.movi_intro',
    '.intro', '.desc', '.summary', '.synopsis', '.book-intro', '.detail-desc',
    '[class*="intro"]', '[class*="desc"]', '.content'];
  let introEl = null;
  for (const s2 of INTRO_SELS) {
    for (const el of qsa(doc, s2)) {
      if (el.closest(BAD)) continue;
      const t = txt(el);
      if (t.length < 30 || t.length > 3000) continue;
      if (/发表评论|取消回复|邮箱|网站地址|留言|昵称/.test(t)) continue;
      introEl = el; break;
    }
    if (introEl) break;
  }
  if (introEl) {
    detail.intro = { selector: sel(introEl), fn: 'text' };
  } else {
    const meta = doc.querySelector('meta[name="description"],meta[property="og:description"]');
    const t = (meta && meta.getAttribute('content') || '').trim();
    if (t.length >= 20) detail.intro = { selector: 'meta[name="description"]', fn: 'attr', param: 'content' };
  }

  // 章节块：先找语义容器（class/id 里带 play/episode/chapter/选集…），这比"重复块"准得多
  const box = findChapterBox(doc);
  let chapters = { count: 0, preview: [], selector: '' };
  if (box) {
    const kids = Array.from(box.children).filter((k) => k.matches('a[href]') || k.querySelector('a[href]'));
    const isA = kids[0].tagName.toLowerCase() === 'a';
    const item = sel(box) + ' ' + kids[0].tagName.toLowerCase();
    detail.chapter = {
      item,
      title: { selector: isA ? 'this' : 'a', fn: 'text' },
      link: { selector: isA ? 'this' : 'a', fn: 'attr', param: 'href', abs: true }
    };
    chapters = {
      count: kids.length,
      selector: item,
      preview: kids.slice(0, 8).map((k) => {
        const x = isA ? k : (k.querySelector('a[href]') || k);
        return { title: txt(x), url: abs(hrefOf(x), pageUrl) };
      })
    };
  } else {
    // 退回：重复块启发
    const blocks = scoreBlocks(doc).filter((b) => b.withLink / b.n > 0.6 && b.avgLen < 40);
    const chap = blocks[0];
    if (chap && chap.n >= 2) {
      const first = chap.nodes[0];
      const isA = first.tagName.toLowerCase() === 'a';
      detail.chapter = {
        item: chap.sel,
        title: { selector: isA ? 'this' : 'a', fn: 'text' },
        link: { selector: isA ? 'this' : 'a', fn: 'attr', param: 'href', abs: true }
      };
      chapters = {
        count: chap.n,
        selector: chap.sel,
        preview: chap.nodes.slice(0, 8).map((nd) => {
          const x = nd.querySelector('a[href]') || nd;
          return { title: txt(x) || txt(nd), url: abs(hrefOf(x), pageUrl) };
        })
      };
    }
  }

  const imgs = qsa(doc, 'img').filter((i) => imgOf(i) && !ICONISH.test(imgOf(i) + ' ' + (i.getAttribute('class') || '')));
  const big = imgs.filter((i) => Number(i.getAttribute('width') || 0) >= 200 || Number(i.getAttribute('height') || 0) >= 200);

  return { detail, chapters, isGallery: big.length >= 3, bigCount: big.length, imgCount: imgs.length };
}

const MEDIA_RE = 'https?://[^\\s"\'<>\\\\]+\\.(?:m3u8|mp4)(?:\\?[^\\s"\'<>\\\\]*)?';

function kindOf(u) {
  if (!u) return 'unknown';
  return /\.m3u8(\?|$)/i.test(u) ? 'hls' : /\.mp4(\?|$)/i.test(u) ? 'mp4' : 'media';
}

/** 从图片集合推图集规则（最近公共祖先） */
function imageRule(doc, pageUrl) {
  const imgs = qsa(doc, 'img').filter((i) => {
    const s = imgOf(i);
    return s && !ICONISH.test(s + ' ' + (i.getAttribute('class') || ''));
  });
  if (!imgs.length) return null;
  const base = { selector: 'img', fn: 'attr', param: 'data-src,data-original,data-lazy-src,src', abs: true, all: true };

  let lca = imgs[0];
  while (lca && lca !== doc.documentElement && !imgs.every((i) => lca.contains(i))) lca = lca.parentElement;
  if (lca && lca !== doc.body && lca !== doc.documentElement) {
    const s = sel(lca);
    if (s !== 'div' && s !== 'body') {
      return { selector: s + ' img', ...base };
    }
  }
  if (imgs.length === 1 && imgs[0].parentElement) {
    const ps = sel(imgs[0].parentElement);
    if (ps && ps !== 'div' && ps !== 'body') return { selector: ps + ' img', ...base };
  }
  return base;
}

/** 内容页嗅探：拿到一个播放页/阅读页，判断怎么播 */
export function sniffContent(html, pageUrl) {
  const doc = parseDoc(html);

  const v = doc.querySelector('video');
  if (v) {
    const src = v.getAttribute('src') || (v.querySelector('source') && v.querySelector('source').getAttribute('src'));
    if (src) {
      return { kind: kindOf(src), videoSel: { selector: 'video', fn: 'attr', param: 'src,data-src' }, sample: abs(src, pageUrl), note: '页面里有 <video>' };
    }
  }

  const m = new RegExp(MEDIA_RE, 'i').exec(html);
  if (m) {
    return { kind: kindOf(m[0]), mediaRegex: MEDIA_RE, sample: m[0].replace(/&amp;/g, '&'), note: 'HTML 里直接有媒体地址' };
  }

  const iframe = doc.querySelector('iframe[src]');
  if (iframe) {
    const s = iframe.getAttribute('src');
    return {
      kind: 'iframe',
      iframeSel: { selector: sel(iframe), fn: 'attr', param: 'src', abs: true },
      sample: abs(s, pageUrl),
      note: 'iframe 播放器（需要再抓一跳）'
    };
  }

  const img = imageRule(doc, pageUrl);
  if (img) return { kind: 'image', imageSel: img, sample: '', note: '按图片流处理' };

  return { kind: 'unknown', note: '没找到 video / m3u8 / mp4 / iframe / 有效图片' };
}

export default { sniffList, sniffDetail, sniffContent, parseDoc };
