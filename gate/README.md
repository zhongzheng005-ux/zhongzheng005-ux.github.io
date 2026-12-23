# blog-gate —— 博客访问门禁

博客改由 Cloudflare Worker 提供：**https://blog-gate.zhongzheng005.workers.dev**
（`https://zhongzheng005-ux.github.io` 不再直接发布），
入口处按模式放行：

| 模式 | 谁能看 |
|---|---|
| `public` | 所有人（和以前一样） |
| `ip` | 只有 `CF-Connecting-IP == allowIp` 的访客；其他人拿到 403「仅站长可访问」 |

## 本机开关

双击 `switch.cmd`（或桌面「博客门禁开关」）：

```
1) 公开：谁都能看
2) 仅我的 IP：只放行我这台电脑当前公网 IP
3) 查看状态
0) 退出
```

`2)` 会向 Worker 问「你看到的我现在这个公网 IP 是多少」，再把它设为唯一放行 IP，所以宽带重拨后
再点一次 `2)` 就行。命令行：`switch.cmd public` / `switch.cmd ip` / `switch.cmd status`。

## 首次初始化 / 换机器

1. 装好 Node 和 `pwsh`（PowerShell 7）
2. 运行 `setup.ps1`：装 wrangler → 浏览器登录 Cloudflare → 建 KV → 部署 → 写 `GATE_TOKEN` → 写 `config.json`
   （若 wrangler 报 `need to register a workers.dev subdomain`，先在 `wrangler deploy` 前注册一次子域名；
   本账号子域名 = `zhongzheng005`，Worker 名 `blog-gate`）
3. `config.json`（已 gitignore）里是本机用的 `workerUrl` 和后台密钥，别发给别人

## 平时更新博客

- 本机：`deploy.ps1`（hexo generate → 同步 `gate/public` → `wrangler deploy`）
- 或 push 后由 GitHub Actions 部署：仓库 Secrets 配 `CLOUDFLARE_API_TOKEN`、`CLOUDFLARE_ACCOUNT_ID`；
  没有配 Auth secrets 时 workflow 会跳过部署并给 warning（不会失败）

## 文件

- `worker.js` —— 门禁逻辑：静态资源放行 / 403 页 / `/__gate/*` 管理接口（需 `X-Gate-Token`）
- `wrangler.toml` —— Worker 配置：assets=`./public`（`run_worker_first`），KV binding `GATE`
- `setup.ps1` / `deploy.ps1` / `switch.ps1` / `switch.cmd` —— 初始化、部署、本机开关
- `switch.ps1` 只负责注入系统代理环境变量并调用 `switch.mjs`（Node fetch，走 OpenSSL；Windows 自带 SChannel 走该代理会握手失败）
- `public/` —— 由 `../public` 同步来的构建产物（gitignore，部署时生成）
