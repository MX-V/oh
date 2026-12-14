// eso.js — 把 eso / any-reader 规则转换成 oh 的「源」格式。
// 支持三种输入：
//   1. eso://:名称@base64(gzip(JSON))   压缩串
//   2. eso 规则 JSON（含 discoverList / searchList 等字段）
//   3. oh 原生源 JSON（原样返回，方便统一入口）
//
// 设计原则：只做转换，不发请求、不碰 DOM 之外的东西；失败抛清晰错误。

const GZIP_MAGIC = 'H4sI';

/** gzip+base64 解压（浏览器 CompressionStream；老设备降级到 DecompressionStream 不可用则报错） */
async function gunzipB64(b64) {
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  if (typeof DecompressionStream === 'undefined') {
    throw new Error('当前浏览器不支持解压 eso:// 串（需 iOS 16.4+），请改用明文 JSON 导入');
  }
  const ds = new DecompressionStream('gzip');
  const stream = new Blob([bytes]).stream().pipeThrough(ds);
  return await new Response(stream).text();
}

/**
 * 解析 eso 字段表达式字符串 → oh 的字段定义对象。
 * eso 语法： [前缀:]选择器[@属性][##正则##替换]  || 备选1 || 备选2
 *   @css:  / @xpath: / @json: / @js:  前缀
 *   @text / @href / @src / @html / @attr名
 * oh 字段定义： {selector, fn, param, regex, repl, abs, all}
 */
export function fieldExpr(raw, opts = {}) {
  if (raw === undefined || raw === null || raw === '') return '';
  if (Array.isArray(raw)) return raw.map((x) => fieldExpr(x, opts)).filter(Boolean);
  if (typeof raw === 'object') {
    // 已经是 oh 格式或类 eso 对象，尽量归一化
    const d = { ...raw };
    if (d.selector === undefined && d.sel !== undefined) d.selector = d.sel;
    if (d.fn === undefined && d.function !== undefined) d.fn = d.function;
    return d;
  }
  let s = String(raw).trim();

  // @js 整段（含其中的 ||）先摘掉，避免拆出垃圾备选
  // 例：.pic img@src@js:result||'http://fallback' → 取 .pic img@src
  const jsCut = s.indexOf('@js:');
  if (jsCut >= 0) {
    // 前面有 CSS 部分（如 .pic img@src@js:...）就保留前面部分；
    // 整段都是 @js（如 @js:1+1）则返回空，让调用方把该字段当“不支持”
    s = s.slice(0, jsCut).trim();
    opts && opts.warn && opts.warn('eso 的 @js 语法 oh 引擎不支持，已跳过：' + raw.slice(0, 60));
    if (!s) return '';
  }

  // || 备选：oh 的 field() 支持数组 fallback
  if (s.includes('||')) {
    const parts = s.split('||').map((x) => fieldExpr(x.trim(), opts)).filter(Boolean);
    return parts.length === 1 ? parts[0] : parts;
  }

  // ## 正则 / 替换（##match##repl##first）
  let regex = '', repl = '';
  const hash = s.indexOf('##');
  if (hash >= 0) {
    const seg = s.slice(hash + 2).split('##');
    regex = seg[0] || '';
    repl = seg.length > 1 ? seg[1] : '';
    s = s.slice(0, hash).trim();
  }
  // && 级联：取第一段（oh 不支持级联，尽力而为）
  if (s.includes('&&')) s = s.split('&&')[0].trim();

  // @js / @json / @xpath：oh 引擎不支持，跳过并提示（硬凑会解析出错误结果）
  if (s.startsWith('@js:')) {
    opts.warn && opts.warn('eso 的 @js 语法 oh 引擎不支持，已跳过：' + s.slice(0, 60));
    return '';
  }
  if (s.startsWith('@json:') || s.startsWith('@xpath:')) {
    opts.warn && opts.warn('eso 的 ' + s.slice(0, 6) + ' 语法 oh 引擎不支持，已跳过：' + s.slice(0, 60));
    return '';
  }
  if (s.startsWith('@css:')) s = s.slice(5).trim();

  // eso 里裸 text / html / innerText 表示取当前节点文本/HTML（如 chapterName='text'）
  if (/^(text|html|innertext|textcontent)$/i.test(s)) {
    return { selector: 'this', fn: /html/i.test(s) ? 'html' : 'text' };
  }

  // 拆 选择器@属性（用最后一个 @，避免选择器里含 @）
  let selector = s, fn = '', param = '';
  const at = s.lastIndexOf('@');
  if (at > 0) {
    selector = s.slice(0, at).trim();
    const prop = s.slice(at + 1).trim();
    if (/^(text|html|innerhtml|outerhtml|textcontent)$/i.test(prop)) {
      fn = /html/i.test(prop) ? 'html' : 'text';
    } else if (prop) {
      fn = 'attr'; param = prop;
    }
  }
  if (!selector) selector = 'this';

  const d = { selector };
  if (fn) d.fn = fn;
  if (param) d.param = param;
  if (regex) { d.regex = regex; d.repl = repl; }
  // URL 类属性要转绝对地址
  if (/^(href|src|data-src|data-original|data-url|url)$/i.test(param)) d.abs = true;
  return d;
}

/**
 * oh 的 list.item / detail.chapter.item 必须是【选择器字符串】——
 * source.js 里直接 qsa(doc, src.list.item)，传对象会被当成 "[object Object]" 匹配不到。
 */
function itemSelector(expr) {
  const d = fieldExpr(expr);
  if (typeof d === 'string') return d;
  if (Array.isArray(d)) return itemSelector(d[0]);
  return d && d.selector ? d.selector : '';
}

/** discoverUrl / searchUrl 的 URL 模板：eso 用 $keyword / searchPage / {{$.id}} → oh 用 {q} / {page} */
function urlTpl(s) {
  if (!s) return '';
  return String(s)
    .replace(/\$keyword/gi, '{q}')
    .replace(/searchPage/gi, '{page}')
    .replace(/\{\{\$\.id\}\}/g, '{id}')
    .replace(/\{\{\$\.host\}\}/g, '');
}

/** 发现页分类串："分类名::url" 多行 → oh 的 cats 数组 */
function parseCats(raw, fallbackUrl) {
  const cats = [];
  String(raw || '').split('\n').forEach((line) => {
    const t = line.trim();
    if (!t) return;
    const parts = t.split('::');
    if (parts.length >= 2) {
      const name = parts[parts.length - 2].trim();
      const url = urlTpl(parts[parts.length - 1].trim());
      if (url) cats.push({ name, url });
    } else if (/^https?:\/\//i.test(t)) {
      cats.push({ name: '全部', url: urlTpl(t) });
    }
  });
  if (!cats.length && fallbackUrl) cats.push({ name: '全部', url: urlTpl(fallbackUrl) });
  return cats;
}

/** 把 eso 规则对象转换成 oh 源对象 */
export function esoToSrc(eso, warnings = []) {
  const host = eso.host || '';
  let home = '';
  try { home = new URL(host).origin; } catch (e) { /* host 可能缺省 */ }

  // URL 入口：优先 discoverUrl（发现页），其次 searchUrl
  let listUrl = '';
  const catsRaw = eso.discoverUrl || '';
  if (catsRaw) {
    const firstLine = String(catsRaw).split('\n').find((l) => l.trim()) || '';
    const parts = firstLine.split('::');
    listUrl = urlTpl(parts[parts.length - 1].trim());
  }
  if (!listUrl && eso.searchUrl) {
    const su = typeof eso.searchUrl === 'string' ? eso.searchUrl : (eso.searchUrl.url || '');
    listUrl = urlTpl(su).replace(/\{q\}/g, '');
  }
  if (!listUrl) listUrl = home;

  const listItem = itemSelector(eso.discoverList || eso.searchList || eso.chapterList);
  const linkRaw = eso.discoverResult || eso.searchResult || eso.chapterResult;
  const src = {
    id: 's_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
    name: eso.name || 'eso 规则',
    home: home || listUrl,
    domain: (() => { try { return new URL(home || listUrl).hostname; } catch (e) { return ''; } })(),
    kind: 'web',
    list: {
      url: listUrl,
      item: listItem,
      title: fieldExpr(eso.discoverName || eso.searchName || eso.chapterName, { warn: (m) => warnings.push(m) }),
      cover: fieldExpr(eso.discoverCover || eso.searchCover, { warn: (m) => warnings.push(m) }),
      link: fieldExpr(linkRaw, { warn: (m) => warnings.push(m) }),
    },
    cats: parseCats(catsRaw, listUrl),
    createdAt: Date.now(),
    _fromEso: true,
  };
  if (!src.list.item) warnings.push('没识别出列表选择器（discoverList/searchList），导入后需在源 JSON 里手动补 list.item');

  // eso contentType: 0=图 1=文 2=视频 3=音频
  const ct = Number(eso.contentType);
  if (ct === 0) src.content = { kind: 'image' };
  else if (ct === 2 || ct === 3) src.content = { kind: 'media' };

  // 章节规则：eso chapter* → oh detail.chapter（item 必须是选择器字符串）
  const chapterItem = itemSelector(eso.chapterList);
  if (chapterItem) {
    src.detail = {
      chapter: {
        item: chapterItem,
        title: fieldExpr(eso.chapterName, { warn: (m) => warnings.push(m) }) || { selector: 'a', fn: 'text' },
        link: fieldExpr(eso.chapterResult, { warn: (m) => warnings.push(m) }) || { selector: 'a', fn: 'attr', param: 'href', abs: true },
      },
    };
  }

  // 正文/媒体：eso contentItems → oh content
  if (eso.contentItems) {
    const ci = fieldExpr(eso.contentItems, { warn: (m) => warnings.push(m) });
    if (ct === 0) src.content = { kind: 'image', imageSel: { selector: 'img', fn: 'attr', param: 'data-src,data-original,src', abs: true, all: true } };
    else if (ci) src.content = { kind: 'text', htmlSel: ci };
  }
  if (eso.userAgent) src.headers = { ...(src.headers || {}), ua: eso.userAgent };
  if (eso.cookies) src.headers = { ...(src.headers || {}), cookie: eso.cookies };

  // 保留原始规则，便于回看/调试
  src._esoRaw = { name: eso.name, host: eso.host, contentType: eso.contentType };
  return src;
}

/** 主入口：识别输入类型 → oh 源对象 */
export async function parseEso(input) {
  let text = String(input || '').trim();
  if (!text) throw new Error('内容为空');

  // eso:// 压缩串
  if (text.startsWith('eso://')) {
    const at = text.indexOf('@');
    if (at < 0) throw new Error('eso:// 串格式不对，缺少 @');
    const name = text.slice(6, at).replace(/^:/, '');
    const b64 = text.slice(at + 1).trim();
    if (!b64.startsWith(GZIP_MAGIC)) throw new Error('eso:// 串的压缩数据不是 gzip（魔数应为 H4sI）');
    const json = await gunzipB64(b64);
    const eso = JSON.parse(json);
    if (name && !eso.name) eso.name = name;
    const warnings = [];
    return { src: esoToSrc(eso, warnings), warnings, original: eso };
  }

  // JSON（eso 明文 / oh 原生）
  let obj;
  try { obj = JSON.parse(text); } catch (e) { throw new Error('不是合法 JSON，也不是 eso:// 串'); }
  if (!obj || typeof obj !== 'object') throw new Error('规则内容不是对象');

  // oh 原生源：有 list.item（网页源）或 kind:'api'（JSON 接口源）就原样返回
  if (obj.list && obj.list.item) return { src: obj, warnings: [], original: obj, native: true };
  if (obj.kind === 'api' && obj.api && obj.api.list) return { src: obj, warnings: [], original: obj, native: true };

  // eso 明文规则：有 discover* / search* / chapterList 等特征字段
  if (obj.discoverList || obj.searchList || obj.chapterList || obj.discoverUrl || obj.searchUrl) {
    const warnings = [];
    return { src: esoToSrc(obj, warnings), warnings, original: obj };
  }

  throw new Error('不认识的规则格式：既不是 oh 源（缺 list.item），也不像 eso 规则（缺 discoverList/searchList）');
}

export default { parseEso, fieldExpr, esoToSrc, urlTpl, parseCats };
