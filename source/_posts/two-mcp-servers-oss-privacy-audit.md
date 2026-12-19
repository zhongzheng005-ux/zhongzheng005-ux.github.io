---
title: "两个自研 MCP 服务器：edge-mcp 与 google-mcp"
date: 2026-12-01 17:20:00
description: "简单介绍两个自研并开源的 MCP 服务器：操作真实 Edge 的 edge-mcp，以及三合一的 google-mcp，附仓库链接。"
tags: ["MCP", "工具链", "AI", "插件"]
categories: ["工具与插件"]
---
两个我每天在用的 MCP 服务器，现在开源了。

**edge-mcp** —— 让模型直接操作你本机的 Edge 浏览器。开标签、点按钮、填表单、读页面、看网络流量、截图、执行 JS，用的是真实鼠标事件和 CDP 命令，登录态和 cookie 都在，登录之后才能看的页面也能直接看。21 个工具，除了 MCP SDK 之外零第三方依赖。

**google-mcp** —— 三合一：Gmail / Drive / Calendar（OAuth2 授权，token 不回传）、GitHub 只读桥接（仓库 / Issue / PR / 提交 / 代码搜索）、以及一套跑在独立端口的浏览器工具，共 55 个工具。发邮件、改日历这类写操作全部走两步确认，先看预览、用户明确同意才执行。

两个仓库都带 `browser_pick`：同时装了 Edge 和 Google 两套浏览器能力时，它弹窗让你选，不替你决定。

都是 MIT，clone 下来 `npm install && npm test` 可以直接跑。

- [edge-mcp](https://github.com/zhongzheng005-ux/edge-mcp)
- [google-mcp](https://github.com/zhongzheng005-ux/google-mcp)


