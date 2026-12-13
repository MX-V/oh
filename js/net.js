// net.js — 抓取层。代理优先，直连兜底，公共代理最后。纯浏览器的 fetch。

export const UA_IOS = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1';
const UA_DESKTOP = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

const PUBLIC = [
  { name: 'codetabs', build: (u) => 'https://api.codetabs.com/v1/proxy?quest=' + encodeURIComponent(u) },
  { name: 'allorigins', build: (u) => 'https://api.allorigins.win/raw?url=' + encodeURIComponent(u) }
];

/** 判断返回的是不是「盾页 / 错误页」而不是真内容 */
export function challengeOf(text) {
  const h = String(text || '').slice(0, 30000);
  if (!h) return 'empty';
  if (/<title>\s*Just a moment/i.test(h)) return 'cf-challenge';
  if (/challenge-platform|__cf_chl_|cf_chl_opt/i.test(h)) return 'cf-challenge';
  if (/Checking your browser|cf-browser-verification/i.test(h)) return 'cf-challenge';
  if (/Attention Required!?\s*\|\s*Cloudflare/i.test(h)) return 'cf-block';
  if (/<title>\s*(403|404|Access Denied|Forbidden)/i.test(h)) return 'http-error';
  return '';
}

export function challengeText(kind) {
  if (kind === 'cf-challenge') return '被 Cloudflare 人机验证拦住（返回的是验证页）';
  if (kind === 'cf-block') return '被 Cloudflare 拦截（403）';
  if (kind === 'http-error') return '站点返回错误页（403/404）';
  if (kind === 'empty') return '返回空内容';
  return '';
}

function decodeBuffer(buf, contentType) {
  const bytes = new Uint8Array(buf);
  let head = '';
  try { head = new TextDecoder('utf-8').decode(bytes.slice(0, 4096)); } catch (e) { /* ignore */ }
  const m = /charset=["']?([\w-]+)/i.exec(contentType || '') || /<meta[^>]+charset=["']?([\w-]+)/i.exec(head);
  const cs = (m && m[1] || '').toLowerCase();
  if (/gbk|gb2312|gb18030/.test(cs)) { try { return new TextDecoder('gbk').decode(bytes); } catch (e) { /* fall */ } }
  if (/big5/.test(cs)) { try { return new TextDecoder('big5').decode(bytes); } catch (e) { /* fall */ } }
  try { return new TextDecoder('utf-8').decode(bytes); } catch (e) { return new TextDecoder().decode(bytes); }
}

/** 把代理模板 + 附加参数拼成最终 URL */
export function buildProxyUrl(proxy, target, opt = {}) {
  if (!proxy) return '';
  let u = proxy.includes('{url}')
    ? proxy.replace('{url}', encodeURIComponent(target))
    : proxy + (proxy.includes('?') ? '&' : '?') + 'url=' + encodeURIComponent(target);
  const extra = [];
  if (opt.referer) extra.push('referer=' + encodeURIComponent(opt.referer));
  if (opt.cookie) extra.push('cookie=' + encodeURIComponent(opt.cookie));
  if (opt.ua) extra.push('ua=' + encodeURIComponent(opt.ua));
  if (extra.length) u += (u.includes('?') ? '&' : '?') + extra.join('&');
  return u;
}

async function once(url, { timeout, signal }) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), timeout);
  if (signal) signal.addEventListener('abort', () => ctl.abort(), { once: true });
  try {
    const res = await fetch(url, { signal: ctl.signal, credentials: 'omit', redirect: 'follow', mode: 'cors' });
    const buf = await res.arrayBuffer();
    const text = decodeBuffer(buf, res.headers.get('content-type'));
    return { res, text };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * 抓取。
 * @returns {Promise<{text:string, finalUrl:string, via:string, status:number}>}
 */
export async function grab(target, opt = {}) {
  const { proxy = '', referer = '', cookie = '', ua = '', timeout = 20000, signal } = opt;
  const plan = [];
  const p = buildProxyUrl(proxy, target, { referer, cookie, ua });
  if (p) plan.push({ name: '代理', url: p });
  plan.push({ name: '直连', url: target });
  if (!referer) for (const x of PUBLIC) plan.push({ name: x.name, url: x.build(target) });

  const errs = [];
  for (const step of plan) {
    try {
      const { res, text } = await once(step.url, { timeout, signal });
      if (!res.ok) throw new Error('HTTP ' + res.status);
      if (!text || text.length < 20) throw new Error('内容为空');
      const ch = challengeOf(text);
      if (ch) {
        const e = new Error(challengeText(ch));
        e.challenge = ch;
        throw e;
      }
      // 走代理时 res.url 是代理自己的地址，拿它当基准会把相对路径拼到代理域名上，
      // 所以这里返回原始目标地址（代理只转发，不改写页面里的相对路径）。
      const finalUrl = step.name === '代理' ? target : (res.url || target);
      return { text, finalUrl, via: step.name, status: res.status };
    } catch (e) {
      if (e.name === 'AbortError') { errs.push(step.name + ':超时'); continue; }
      errs.push(step.name + ':' + e.message);
    }
  }
  const err = new Error(buildErrorTip(errs, !!proxy));
  err.detail = errs;
  throw err;
}

function buildErrorTip(errs, hasProxy) {
  const joined = errs.join(' / ');
  const blocked = /验证|403|拦截/.test(joined);
  if (blocked) return '抓取失败：' + joined + '。该站有反爬，网页抓不了 → 改用「＋ → API 源」。';
  if (!hasProxy) {
    const onlyLocal = errs.every((s) => s.startsWith('直连') || /codetabs|allorigins/.test(s));
    if (onlyLocal) return '抓取失败：' + joined + '。多半是跨域被拦，请在「设置 → 抓取代理」填一个 Worker 地址。';
  }
  return '抓取失败：' + joined;
}

/** 由代理模板推出 ping 地址：https://x.dev/?url={url} → https://x.dev/?ping=1 */
export function proxyPingUrl(proxy) {
  try {
    const u = new URL(String(proxy).replace('{url}', 'https://example.com/'));
    u.search = '';
    u.searchParams.set('ping', '1');
    return u.href;
  } catch (e) { return ''; }
}

/** 问代理：你是支持 m3u8 重写的新版吗 */
export async function pingProxy(proxy) {
  const pu = proxyPingUrl(proxy);
  if (!pu) return { known: false, hls: false };
  try {
    const res = await fetch(pu, { credentials: 'omit' });
    const j = await res.json();
    if (j && j.ok) return { known: true, hls: !!j.hls, ver: j.ver || 0 };
    return { known: true, hls: false };
  } catch (e) {
    return { known: false, hls: false };
  }
}

/** 探测代理是否可用（设置页用）。采样地址要选「对机房 IP 友好」的，
 *  用视频站会被它的 WAF 拦，测出来是失败，其实代理是好的。 */
export async function testProxy(proxy, sampleUrl) {
  const url = sampleUrl || 'https://www.cloudflare.com/cdn-cgi/trace';
  const t0 = performance.now();
  const r = await grab(url, { proxy, timeout: 12000 });
  const ping = await pingProxy(proxy);
  return { ok: true, via: r.via, ms: Math.round(performance.now() - t0), size: r.text.length, hls: ping.hls, known: ping.known };
}

export default { grab, challengeOf, challengeText, buildProxyUrl, testProxy, pingProxy, proxyPingUrl, UA_IOS, UA_DESKTOP };
