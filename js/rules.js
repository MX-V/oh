// 规则引擎：解析 Yealico 风格站点规则，抓取 HTML/RSS/JSON/XML 并抽取字段
// 规则结构（Yealico 官网示例）：
// { name, pages:[{ name, listUrl, listRule:{ item, title, cover, idCode, ... } }] }

// ---- 抓取层：多代理回退，绕过浏览器 CORS ----
const PROXIES = [
  { name: '直接访问', build: (u) => u },
  { name: 'allorigins', build: (u) => 'https://api.allorigins.win/raw?url=' + encodeURIComponent(u) },
  { name: 'codetabs', build: (u) => 'https://api.codetabs.com/v1/proxy?quest=' + encodeURIComponent(u) },
  { name: 'corsproxy.io', build: (u) => 'https://corsproxy.io/?' + encodeURIComponent(u) }
];

async function fetchText(url, opts = {}) {
  const timeout = opts.timeout || 15000;
  const custom = opts.proxy;
  const list = custom ? [{ name: '自定义', build: u => custom.replace('{url}', encodeURIComponent(u)) }, ...PROXIES] : PROXIES;
  let lastErr;
  for (const p of list) {
    try {
      const ctl = new AbortController();
      const timer = setTimeout(() => ctl.abort(), timeout);
      const res = await fetch(p.build(url), {
        signal: ctl.signal,
        headers: opts.headers || {},
        credentials: 'omit'
      });
      clearTimeout(timer);
      if (!res.ok) throw new Error('HTTP ' + res.status);
      const text = await res.text();
      if (!text || text.length < 10) throw new Error('空响应');
      return { text, via: p.name };
    } catch (e) {
      lastErr = e;
      console.warn('[fetch]', p.name, '失败:', e.message);
    }
  }
  throw lastErr || new Error('所有抓取通道失败');
}

// ---- 字段抽取 ----
// rule 形如 { selector, function:'text'|'attr'|'html', param:'href', regex, replacement }
function parseField(el, rule, baseUrl) {
  if (!rule) return '';
  if (typeof rule === 'string') return rule;

  // 支持 param 里多个候选属性，用逗号分隔
  let node = el;
  if (rule.selector) {
    // 支持 "a@href" 简写
    const m = String(rule.selector).match(/^(.*)@([\w-]+)$/);
    if (m) {
      node = el.querySelector(m[1]);
      rule = { ...rule, selector: m[1], function: 'attr', param: m[2] };
    } else {
      node = el.querySelector(rule.selector);
    }
  }
  if (!node) return '';

  let func = rule.function || 'text';
  let val = '';
  if (func === 'text') val = node.textContent || '';
  else if (func === 'html') val = node.innerHTML || '';
  else if (func === 'attr') {
    const params = String(rule.param || 'href,src').split(',');
    for (const p of params) {
      const a = node.getAttribute(p.trim());
      if (a) { val = a; break; }
    }
  } else val = node.textContent || '';

  val = String(val).trim();

  // 正则：先提取捕获组
  if (rule.regex) {
    try {
      const re = new RegExp(rule.regex);
      const mm = val.match(re);
      if (mm) val = mm[1] !== undefined ? mm[1] : mm[0];
    } catch (e) { console.warn('regex 错误', e); }
  }

  // replacement：$1 回代，{source:} 用 baseUrl 的 origin 补全
  if (rule.replacement) {
    let r = rule.replacement;
    // 支持 "$1/180.jpg|{source:}" —— 竖线后是 source 规则
    const parts = r.split('|');
    r = parts[0];
    const cap = val;
    r = r.replace(/\$(\d+)/g, (_, n) => (new RegExp(rule.regex || '(.*)').exec(cap) || [])[n] || '');
    r = r.replace(/\{source:\}/g, '');
    if (parts[1] && parts[1].startsWith('{source:')) {
      // {source:host} 之类，简化为用 base origin
      try { r = new URL(r, baseUrl).href; } catch (e) {}
    }
    val = r;
  }

  // 相对 URL 补全：仅 attr 取 URL 类属性、且未做 regex/replacement 改写时补全
  // 否则 regex 提取出来的纯 ID（如 onepiece）会被错误补成 https://host/onepiece
  const isUrlAttr = /^(href|src|url|cover|image|link|data-src|original)$/i.test(String(rule.param || ''));
  if (func === 'attr' && isUrlAttr && !rule.regex && !rule.replacement && val) {
    if (val.startsWith('//')) val = 'https:' + val;
    else if (val.startsWith('/') || val.startsWith('./') || val.startsWith('../')) {
      try { val = new URL(val, baseUrl).href; } catch (e) {}
    }
  }

  return val;
}

function xmlToDom(text, type) {
  const parser = new DOMParser();
  if (type === 'html' || !type) return parser.parseFromString(text, 'text/html');
  return parser.parseFromString(text, 'text/xml');
}

// 解析列表页 -> 条目数组
function parseList(text, pageRule, pageUrl, type) {
  const doc = xmlToDom(text, type);
  const lr = pageRule.listRule || pageRule;
  const itemSel = lr.item ? (lr.item.selector || lr.item) : null;
  let nodes = [];
  if (itemSel) {
    nodes = Array.from(doc.querySelectorAll(itemSel));
  } else if (type === 'rss' || type === 'xml') {
    nodes = Array.from(doc.querySelectorAll('item, entry'));
  } else {
    nodes = Array.from(doc.querySelectorAll('a'));
  }
  const fields = ['title', 'cover', 'idCode', 'url', 'link', 'desc', 'category', 'rating', 'name'];
  const items = nodes.map(n => {
    const o = {};
    for (const f of fields) {
      const fr = lr[f];
      if (!fr) continue;
      // RSS/XML 下 field 可能是标签名
      if (typeof fr === 'string' && f !== 'title') {
        const el = n.querySelector(fr);
        o[f] = el ? el.textContent.trim() : '';
      } else {
        o[f] = parseField(n, fr, pageUrl);
      }
    }
    // RSS 默认字段
    if (!o.title) { const t = n.querySelector('title'); if (t) o.title = t.textContent.trim(); }
    if (!o.cover) {
      const im = n.querySelector('enclosure[url], media\\:thumbnail, thumbnail');
      if (im) o.cover = im.getAttribute('url') || im.textContent.trim();
    }
    if (!o.url) {
      const l = n.querySelector('link, guid');
      if (l) o.url = (l.textContent || l.getAttribute('href') || '').trim();
    }
    if (o.idCode && !o.url) o.url = o.idCode;
    return o;
  }).filter(o => o.title || o.name || o.url);
  return items;
}

// 解析详情/章节页 -> 图片或视频链接数组
function parseDetail(text, detailRule, pageUrl, type) {
  const doc = xmlToDom(text, type);
  const dr = detailRule || {};
  const imgSel = dr.image ? (dr.image.selector || dr.image) : (dr.content ? (dr.content.selector || dr.content) : 'img');
  const nodes = Array.from(doc.querySelectorAll(imgSel));
  const out = [];
  for (const n of nodes) {
    let src = '';
    if (typeof dr.image === 'object' && dr.image.function === 'attr') {
      // 节点已由 imgSel 定位，去掉 selector 避免重复向下查找
      const fieldRule = { ...dr.image }; delete fieldRule.selector;
      src = parseField(n, fieldRule, pageUrl);
    } else {
      src = n.getAttribute('data-src') || n.getAttribute('original') || n.getAttribute('src') || '';
    }
    if (src) {
      if (src.startsWith('//')) src = 'https:' + src;
      else if (src.startsWith('/')) { try { src = new URL(src, pageUrl).href; } catch (e) {} }
      out.push(src);
    }
  }
  // 视频直链/m3u8：从正文或规则指定属性里找
  let video = '';
  if (dr.video) {
    const vn = doc.querySelector(dr.video.selector || dr.video);
    if (vn) video = vn.getAttribute('src') || vn.getAttribute('data-src') || vn.textContent.trim();
  }
  if (!video) {
    const m = text.match(/https?:\/\/[^\s"'<>]+\.(m3u8|mp4|webm|mkv)(\?[^\s"'<>]*)?/i);
    if (m) video = m[0];
  }
  return { images: out, video };
}

// 替换 URL 里的 {page:N} 占位符
function fillPage(tpl, page) {
  return String(tpl).replace(/\{page:\d+\}/g, String(page)).replace(/\{page\}/g, String(page));
}

// 判断内容类型
function detectType(rule) {
  const s = JSON.stringify(rule).toLowerCase();
  if (s.includes('rss') || s.includes('<item') || s.includes('<entry')) return 'rss';
  if (s.includes('json')) return 'json';
  return 'html';
}

const Rules = { fetchText, parseList, parseDetail, fillPage, detectType, parseField, PROXIES };
export { Rules, fetchText, parseList, parseDetail, fillPage, detectType, parseField };
export default Rules;
window.Rules = Rules;
