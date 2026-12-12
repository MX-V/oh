// match.js — 规则求值：选择器 + 函数 + 正则，URL 模板填充。

const LAZY_ATTRS = ['data-src', 'data-original', 'data-lazy-src', 'data-echo', 'data-url', 'src'];

export function qsa(scope, sel) {
  if (!scope || !sel) return [];
  try { return Array.from(scope.querySelectorAll(sel)); } catch (e) { return []; }
}

export function txt(el) {
  return (el && el.textContent || '').replace(/\s+/g, ' ').trim();
}

export function abs(u, base) {
  if (!u) return '';
  const s = String(u).trim();
  if (/^(data:|javascript:|blob:)/i.test(s)) return '';
  const b = base || (typeof location !== 'undefined' ? location.href : 'http://localhost/');
  try { return new URL(s, b).href; } catch (e) { return s; }
}

export function toRegExp(pattern) {
  const src = String(pattern || '');
  const m = /^\/([\s\S]*)\/([gimsuy]*)$/.exec(src);
  try {
    if (m) return new RegExp(m[1], m[2].replace(/g/g, ''));
    return new RegExp(src);
  } catch (e) { return null; }
}

export function applyRegex(value, pattern, repl) {
  const re = toRegExp(pattern);
  if (!re) return value;
  if (repl === undefined || repl === null || repl === '') {
    const m = String(value).match(re);
    if (!m) return '';
    return m[1] !== undefined ? m[1] : m[0];
  }
  return String(value).replace(re, String(repl));
}

function attrOf(el, param) {
  const keys = String(param || 'href').split(',').map((s) => s.trim()).filter(Boolean);
  for (const k of keys) {
    const v = el.getAttribute(k);
    if (v) return v;
  }
  if (keys.includes('src')) {
    for (const k of LAZY_ATTRS) {
      const v = el.getAttribute(k);
      if (v) return v;
    }
  }
  return '';
}

function valueOf(node, def, isUrl) {
  const fn = (def.fn || def.function || (isUrl ? 'attr' : 'text')).toLowerCase();
  if (fn === 'text') return txt(node);
  if (fn === 'html') return node.innerHTML || '';
  if (fn === 'attr') return attrOf(node, def.param || (isUrl ? 'href' : 'src'));
  if (fn === 'href') return attrOf(node, 'href');
  if (fn === 'src') return attrOf(node, 'src');
  return txt(node);
}

/**
 * 从 scope 里按规则取一个值。
 * def 支持：
 *   字符串          → 当 CSS 选择器，取文本（isUrl 时取 href）
 *   { selector, fn, param, regex, repl, all }
 *   selector: 'this' → 用 scope 本身
 */
export function field(scope, def, ctx = {}, isUrl = false) {
  if (def === undefined || def === null || def === '') return '';
  if (Array.isArray(def)) {
    for (const d of def) {
      const v = field(scope, d, ctx, isUrl);
      if (v) return v;
    }
    return '';
  }
  const d = typeof def === 'string' ? { selector: def, fn: isUrl ? 'attr' : 'text', param: isUrl ? 'href' : '' } : def;
  const sel = d.selector ?? d.sel ?? 'this';
  const nodes = sel === 'this' || sel === '' ? [scope] : qsa(scope, sel);
  const out = [];
  for (const n of nodes) {
    let v = valueOf(n, d, isUrl);
    if (d.regex) v = applyRegex(v, d.regex, d.repl ?? d.replacement);
    if (v) {
      const val = isUrl || d.abs ? abs(v, ctx.pageUrl || '') : v;
      if (d.all) out.push(val);
      else return val;
    }
  }
  if (d.all) return out;
  return '';
}

/** 取所有匹配（用于图片列表） */
export function fieldAll(scope, def, ctx = {}, isUrl = false) {
  return field(scope, { ...(typeof def === 'object' && !Array.isArray(def) ? def : { selector: def }), all: true }, ctx, isUrl) || [];
}

/** URL 模板：{page:1} {page} {id} {q} */
export function fill(tpl, vars = {}) {
  if (!tpl) return '';
  return String(tpl)
    .replace(/\{page:(\d+)\}/g, (_, n) => String(vars.page != null ? vars.page : Number(n)))
    .replace(/\{page\}/g, String(vars.page != null ? vars.page : 1))
    .replace(/\{id\}/g, encodeURIComponent(vars.id != null ? String(vars.id) : ''))
    .replace(/\{q\}/g, encodeURIComponent(vars.q != null ? String(vars.q) : ''))
    .replace(/\{url\}/g, vars.url || '');
}

/** 从链接里抠出数字 ID，抠不到就返回整段路径的 slug */
export function idOf(url) {
  const p = (() => { try { return new URL(url).pathname; } catch (e) { return String(url); } })();
  const m = /\/(\d{2,})(?:[/.?]|$)/.exec(p);
  if (m) return m[1];
  const seg = p.split('/').filter(Boolean).pop() || '';
  return seg.replace(/\.\w+$/, '');
}

/** 判断一段 HTML 是不是空的/骨架 */
export function isEmptyDoc(doc) {
  return !doc || !doc.body || doc.body.children.length === 0;
}

export default { qsa, txt, abs, field, fieldAll, fill, idOf, applyRegex, toRegExp };
