/**
 * blog-gate —— 博客访问门禁 Worker（Cloudflare Workers + Static Assets + KV）。
 *
 * 两种模式（KV 键 `state`）：
 *   public : 所有人可访问（与原来的博客一样）
 *   ip     : 只有 CF-Connecting-IP === allowIp 的访客能看，其他人一律 403
 *
 * 管理接口（必须带 X-Gate-Token，与 Worker secret `GATE_TOKEN` 一致）：
 *   GET  /__gate/status -> { ok, mode, allowIp, updatedAt, now }
 *   POST /__gate/mode   -> { "mode": "public" }
 *                       -> { "mode": "ip", "ip": "1.2.3.4" }
 * 没带对 token 一律 404，不暴露接口存在。
 */

const STATE_KEY = 'state';
const ADMIN_PREFIX = '/__gate/';
const DEFAULT_STATE = { mode: 'public', allowIp: '', updatedAt: 0 };

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    if (url.pathname.startsWith(ADMIN_PREFIX)) {
      return handleAdmin(request, env, url);
    }

    const state = await readState(env);

    if (state.mode === 'ip') {
      const ip = clientIp(request);
      if (!state.allowIp || ip !== state.allowIp) {
        return denyPage(request);
      }
      const res = await env.ASSETS.fetch(request);
      return withGateHeaders(res);
    }

    return env.ASSETS.fetch(request);
  },
};

/* ---------------- state ---------------- */

async function readState(env) {
  if (!env.GATE) return { ...DEFAULT_STATE };
  let raw;
  try {
    raw = await env.GATE.get(STATE_KEY);
  } catch {
    return { ...DEFAULT_STATE };
  }
  if (!raw) return { ...DEFAULT_STATE };
  try {
    const s = JSON.parse(raw);
    return {
      mode: s.mode === 'ip' ? 'ip' : 'public',
      allowIp: typeof s.allowIp === 'string' ? s.allowIp : '',
      updatedAt: Number(s.updatedAt) || 0,
    };
  } catch {
    return { ...DEFAULT_STATE };
  }
}

async function writeState(env, state) {
  await env.GATE.put(STATE_KEY, JSON.stringify(state));
}

/* ---------------- admin ---------------- */

async function handleAdmin(request, env, url) {
  const token = request.headers.get('X-Gate-Token') || '';
  if (!env.GATE_TOKEN || !(await safeEqual(token, env.GATE_TOKEN))) {
    return new Response('Not Found', { status: 404 });
  }

  const action = url.pathname.slice(ADMIN_PREFIX.length);

  if (action === 'status' && request.method === 'GET') {
    const s = await readState(env);
    // yourIp 是 Cloudflare 看到的「调用者公网 IP」，本机开关靠它一键放行自己
    return json({ ok: true, ...s, yourIp: clientIp(request), now: Date.now() });
  }

  if (action === 'mode' && request.method === 'POST') {
    let body;
    try {
      body = await request.json();
    } catch {
      return json({ ok: false, error: 'bad_json' }, 400);
    }

    const mode = body && body.mode;
    if (mode !== 'public' && mode !== 'ip') {
      return json({ ok: false, error: 'bad_mode' }, 400);
    }

    const prev = await readState(env);
    let allowIp = prev.allowIp;

    if (mode === 'ip') {
      const ip = typeof (body && body.ip) === 'string' ? body.ip.trim() : '';
      if (!isIp(ip)) return json({ ok: false, error: 'bad_ip' }, 400);
      allowIp = ip;
    }

    const next = { mode, allowIp, updatedAt: Date.now() };
    await writeState(env, next);
    return json({ ok: true, ...next });
  }

  return new Response('Not Found', { status: 404 });
}

/* ---------------- helpers ---------------- */

function clientIp(request) {
  const h = request.headers.get('CF-Connecting-IP');
  if (h) return h.trim();
  // 只有本地 wrangler dev 会没有这个头；线上由 Cloudflare 强制写入，客户端改不了。
  return '127.0.0.1';
}

async function safeEqual(a, b) {
  const enc = new TextEncoder();
  const ha = new Uint8Array(await crypto.subtle.digest('SHA-256', enc.encode(String(a))));
  const hb = new Uint8Array(await crypto.subtle.digest('SHA-256', enc.encode(String(b))));
  let diff = 0;
  for (let i = 0; i < ha.length; i++) diff |= ha[i] ^ hb[i];
  return diff === 0;
}

function isIp(s) {
  if (typeof s !== 'string' || s.length < 2 || s.length > 45) return false;
  if (!/^[0-9A-Fa-f:.]+$/.test(s)) return false;

  const v4 = /^(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(\.(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)){3}$/;
  if (v4.test(s)) return true;

  if (!s.includes(':')) return false;
  if (s.includes(':::')) return false;
  const colons = (s.match(/:/g) || []).length;
  return colons >= 2 && colons <= 7;
}

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
    },
  });
}

function withGateHeaders(res) {
  const h = new Headers(res.headers);
  h.set('X-Robots-Tag', 'noindex, nofollow');
  h.set('Cache-Control', 'no-store');
  return new Response(res.body, { status: res.status, statusText: res.statusText, headers: h });
}

function denyPage(request) {
  const accept = request.headers.get('Accept') || '';
  if (!accept.includes('text/html')) {
    return new Response('Forbidden\n', {
      status: 403,
      headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' },
    });
  }

  const html = `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex,nofollow">
<title>仅站长可访问</title>
<style>
  html,body{height:100%;margin:0}
  body{display:flex;align-items:center;justify-content:center;background:#0f1115;color:#e6e6e6;
       font:16px/1.7 -apple-system,"Segoe UI","PingFang SC","Microsoft YaHei",sans-serif}
  .box{max-width:420px;padding:32px 36px;border:1px solid #2a2f3a;border-radius:12px;background:#151922;
       text-align:center}
  h1{font-size:20px;margin:0 0 10px}
  p{margin:0;color:#9aa3b2;font-size:14px}
</style>
</head>
<body>
  <div class="box">
    <h1>仅站长可访问</h1>
    <p>本站当前只对站长自己的网络开放。</p>
  </div>
</body>
</html>`;

  return new Response(html, {
    status: 403,
    headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' },
  });
}
