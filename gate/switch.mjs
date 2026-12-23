// blog-gate 本机开关核心（Node 24 fetch，走系统代理时由 switch.ps1 注入 HTTPS_PROXY）
// 用法: node switch.mjs public|ip|status|menu（默认 menu）
import { readFileSync } from 'node:fs';
import path from 'node:path';
import readline from 'node:readline/promises';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const cfgPath = path.join(here, 'config.json');
const C = { g: '\x1b[32m', y: '\x1b[33m', r: '\x1b[31m', d: '\x1b[2m', x: '\x1b[0m' };

function readConfig() {
  let raw;
  try { raw = readFileSync(cfgPath, 'utf8'); } catch {
    throw new Error(`找不到 config.json —— 先运行同目录的 setup.ps1 完成初始化（或把 config.json 放回 ${here}）。`);
  }
  const c = JSON.parse(raw);
  if (!c.workerUrl || !c.token) throw new Error('config.json 缺 workerUrl 或 token。');
  return c;
}

async function invokeGate(method, p, body) {
  const cfg = readConfig();
  const url = cfg.workerUrl.replace(/\/+$/, '') + p;
  const init = { method, headers: { 'X-Gate-Token': cfg.token }, signal: AbortSignal.timeout(20000) };
  if (body !== undefined) {
    init.body = JSON.stringify(body);
    init.headers['Content-Type'] = 'application/json; charset=utf-8';
  }
  let res;
  try {
    res = await fetch(url, init);
  } catch (e) {
    throw new Error(`连不上门禁：${e.cause?.code || e.message}。检查网络/代理，或 config.json 里的 workerUrl。`);
  }
  const text = await res.text();
  let data = null;
  try { data = JSON.parse(text); } catch {}
  if (!res.ok || !data || data.ok === false) {
    throw new Error(`门禁返回 ${res.status}: ${(text || '').slice(0, 200)}`);
  }
  return data;
}

function formatState(st) {
  return st.mode === 'ip' ? `仅我的 IP（只放行 ${st.allowIp}）` : '公开（谁都能看）';
}

async function doPublic() {
  await invokeGate('POST', '/__gate/mode', { mode: 'public' });
  console.log(`\n${C.g}已切到【公开】：现在谁都能看博客。${C.x}`);
}

async function doIp() {
  const st = await invokeGate('GET', '/__gate/status');
  if (!st.yourIp) throw new Error('Worker 没返回 yourIp（请重新运行 setup.ps1 部署最新 worker.js）。');
  const r = await invokeGate('POST', '/__gate/mode', { mode: 'ip', ip: st.yourIp });
  console.log(`\n${C.g}已切到【仅我的 IP】：只放行 ${r.allowIp}，其他人看到 403 门禁页。${C.x}`);
}

async function showStatus() {
  const st = await invokeGate('GET', '/__gate/status');
  console.log(`\n当前模式：${formatState(st)}${C.d}（你的公网 IP ${st.yourIp}）${C.x}`);
  if (st.mode === 'ip') {
    if (st.yourIp === st.allowIp) console.log(`你这台电脑现在能看（${st.yourIp}）。`);
    else console.log(`${C.y}你现在的公网 IP 是 ${st.yourIp}，和放行的 ${st.allowIp} 不同 —— 可能宽带重拨了，选 2 重新放行自己。${C.x}`);
  }
}

const action = (process.argv[2] || 'menu').toLowerCase();
try {
  if (action === 'public') { await doPublic(); process.exit(0); }
  if (action === 'ip') { await doIp(); process.exit(0); }
  if (action === 'status') { await showStatus(); process.exit(0); }

  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  for (;;) {
    console.log('');
    try {
      const st = await invokeGate('GET', '/__gate/status');
      console.log(`博客门禁 · 当前：${formatState(st)}`);
    } catch (e) {
      console.log(`${C.r}${e.message}${C.x}`);
      console.log('检查网络，或 config.json 里的 workerUrl。');
      await rl.question('按回车退出');
      rl.close();
      process.exit(1);
    }
    console.log(' 1) 公开：谁都能看');
    console.log(' 2) 仅我的 IP：只放行我这台电脑当前公网 IP');
    console.log(' 3) 查看状态');
    console.log(' 0) 退出');
    const c = (await rl.question('选择')).trim();
    try {
      if (c === '1') await doPublic();
      else if (c === '2') await doIp();
      else if (c === '3') await showStatus();
      else if (c === '0') { rl.close(); process.exit(0); }
      else console.log('没这个选项。');
    } catch (e) {
      console.log(`${C.r}失败：${e.message}${C.x}`);
    }
    if (c === '1' || c === '2' || c === '3') await rl.question('按回车继续');
  }
} catch (e) {
  console.error(`${C.r}${e.message}${C.x}`);
  process.exit(1);
}
