/**
 * Cloudflare Worker —— 抓取 + 媒体代理（支持 m3u8 分片重写）
 *
 * 部署：
 *   1. dash.cloudflare.com → Workers & Pages → Create Worker
 *   2. 粘贴本文件 → Deploy
 *   3. 拿到 https://xxx.workers.dev
 *   4. 应用「设置 → 抓取代理」填：https://xxx.workers.dev/?url={url}
 *
 * 参数：
 *   ?url=<目标地址>  &referer=<来源>  &cookie=<cookie>  &ua=<UA>
 *
 * 三件事：
 *   1. HTML/JSON 原样转发（带 CORS、Range 透传）
 *   2. 遇到 m3u8 → 逐行重写，把相对路径解析成绝对地址再包回本代理
 *      （否则 hls.js 会拿代理域名去拼分片，必然 404）
 *   3. 分片 / 密钥 / 子播放列表同样走本代理，全程带上 Referer
 *
 * 可选环境变量 ALLOW_HOSTS：逗号分隔域名白名单，防止被白嫖。
 */

const CORS = {
  'access-control-allow-origin': '*',
  'access-control-allow-headers': '*',
  'access-control-allow-methods': 'GET,HEAD,OPTIONS',
  'access-control-expose-headers': 'content-length,content-range,accept-ranges',
  'access-control-max-age': '86400'
};

const DEF_UA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1';

const PASS_HEADERS = /^(content-type|content-length|content-range|accept-ranges|etag|last-modified|content-disposition)$/i;

// 只认 mpegurl 家族。octet-stream 绝不能算 —— 很多 mp4 就是它，读成文本会毁掉二进制
const M3U8_CT = /(application\/vnd\.apple\.mpegurl|application\/x-mpegurl|audio\/mpegurl|application\/mpegurl)/i;

/** 带 URI="..." 属性的标签：密钥、初始化段、多音轨、子流 */
const URI_LABELS = /^#EXT-X-(KEY|SESSION-KEY|MAP|MEDIA|I-FRAME-STREAM-INF|PART|PRELOAD-HINT)/i;

export default {
  async fetch(request, env) {
    const u = new URL(request.url);
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS });

    // 能力探测：应用设置页用它判断「这个 Worker 是不是支持 m3u8 分片重写的新版」
    if (u.searchParams.has('ping')) {
      return json({ ok: true, hls: true, range: true, ver: 3 });
    }

    let target = u.searchParams.get('url');
    if (!target) {
      const rest = u.pathname.replace(/^\/+/, '');
      if (/^https?:\/\//i.test(rest)) target = rest + u.search;
    }
    if (!target || !/^https?:\/\//i.test(target)) {
      return json({ ok: false, error: '用法：/?url=https%3A%2F%2Fexample.com%2F' }, 400);
    }

    let t;
    try { t = new URL(target); } catch (e) { return json({ ok: false, error: 'url 不合法' }, 400); }

    const allow = (env && env.ALLOW_HOSTS ? String(env.ALLOW_HOSTS) : '').split(',').map((s) => s.trim()).filter(Boolean);
    if (allow.length && !allow.some((h2) => t.hostname === h2 || t.hostname.endsWith('.' + h2))) {
      return json({ ok: false, error: '域名不在白名单：' + t.hostname }, 403);
    }

    const referer = u.searchParams.get('referer') || '';
    const cookie = u.searchParams.get('cookie') || '';
    const ua = u.searchParams.get('ua') || '';

    const h = new Headers();
    h.set('user-agent', ua || DEF_UA);
    h.set('accept', '*/*');
    h.set('accept-language', 'zh-CN,zh;q=0.9,en;q=0.8');
    if (referer) h.set('referer', referer);
    if (cookie) h.set('cookie', cookie);

    // Range 透传：视频拖动进度条、fMP4 分片都靠它
    const range = request.headers.get('range');
    if (range) h.set('range', range);

    let res;
    try {
      res = await fetch(t.href, {
        method: request.method === 'HEAD' ? 'HEAD' : 'GET',
        headers: h,
        redirect: 'follow'
      });
    } catch (e) {
      return json({ ok: false, error: '上游请求失败：' + e.message }, 502);
    }

    const ct = res.headers.get('content-type') || '';

    // ---- m3u8 重写 ----
    if (request.method !== 'HEAD' && isPlaylist(t.href, ct)) {
      let text = '';
      try { text = await res.text(); } catch (e) { text = ''; }
      if (/^\s*#EXTM3U/.test(text)) {
        const proxyBase = u.origin + u.pathname;
        const body = rewritePlaylist(text, {
          baseUrl: res.url || t.href,
          proxyBase,
          referer,
          cookie,
          ua
        });
        const out = new Headers(CORS);
        out.set('content-type', 'application/vnd.apple.mpegurl; charset=utf-8');
        out.set('cache-control', 'no-store');
        out.set('content-length', String(byteLength(body)));
        return new Response(body, { status: 200, headers: out });
      }
      // 看着像但其实是错误页 —— 原样吐回去，别装作成功
      const out = new Headers(CORS);
      out.set('content-type', ct || 'text/plain; charset=utf-8');
      out.set('cache-control', 'no-store');
      return new Response(text, { status: res.status, headers: out });
    }

    const out = new Headers(CORS);
    for (const [k, v] of res.headers) {
      if (PASS_HEADERS.test(k)) out.set(k, v);
    }
    if (!res.headers.get('content-length')) out.delete('content-length');

    return new Response(res.body, { status: res.status, statusText: res.statusText, headers: out });
  }
};

/* ================= m3u8 重写 ================= */

function isPlaylistUrl(href) {
  try {
    return /\.m3u8$/i.test(new URL(href).pathname);
  } catch (e) { return false; }
}

/** 只有「路径像 m3u8」或「类型明确是 mpegurl」才按文本处理 */
function isPlaylist(href, contentType) {
  return isPlaylistUrl(href) || M3U8_CT.test(contentType || '');
}

function absUrl(raw, base) {
  try { return new URL(raw, base).href; } catch (e) { return ''; }
}

/**
 * 把 m3u8 里所有 URI 换成「经本代理的绝对地址」。
 * 关键点：手写拼 URL，不用 URLSearchParams 之外的东西 —— Worker 与 Node 行为一致，方便本地测。
 */
export function rewritePlaylist(text, opt) {
  const baseUrl = opt.baseUrl;
  const proxyBase = opt.proxyBase;
  const referer = opt.referer || '';
  const cookie = opt.cookie || '';
  const ua = opt.ua || '';

  let pageHost = '';
  try { pageHost = new URL(baseUrl).hostname; } catch (e) { /* ignore */ }

  // 已经是本代理的地址就别再包一层，否则嵌套重写会把 URL 越滚越长
  let selfOrigin = '';
  let selfPath = '';
  try { const pb = new URL(proxyBase); selfOrigin = pb.origin; selfPath = pb.pathname; } catch (e) { /* ignore */ }

  const wrap = (raw) => {
    const v = String(raw || '').trim();
    if (!v) return raw;
    const abs = absUrl(v, baseUrl);
    if (!abs) return raw;
    if (selfOrigin) {
      try {
        const x = new URL(abs);
        if (x.origin === selfOrigin && x.pathname === selfPath) return abs;
      } catch (e) { /* ignore */ }
    }
    const q = ['url=' + encodeURIComponent(abs)];
    if (referer) q.push('referer=' + encodeURIComponent(referer));
    if (ua) q.push('ua=' + encodeURIComponent(ua));
    // Cookie 只回传给同站，避免泄露给第三方 CDN
    if (cookie) {
      try {
        if (new URL(abs).hostname === pageHost) q.push('cookie=' + encodeURIComponent(cookie));
      } catch (e) { /* ignore */ }
    }
    return proxyBase + '?' + q.join('&');
  };

  return String(text).split(/\r?\n/).map((line) => {
    const t = line.trim();
    if (!t) return line;
    if (t.charAt(0) === '#') {
      if (!URI_LABELS.test(t) || t.indexOf('URI="') < 0) return line;
      return line.replace(/URI="([^"]*)"/g, (m, v) => 'URI="' + wrap(v) + '"');
    }
    return wrap(t);
  }).join('\n');
}

function byteLength(s) {
  try { return new TextEncoder().encode(s).length; } catch (e) { return s.length; }
}

function json(obj, status) {
  return new Response(JSON.stringify(obj), {
    status: status || 200,
    headers: { ...CORS, 'content-type': 'application/json; charset=utf-8' }
  });
}
