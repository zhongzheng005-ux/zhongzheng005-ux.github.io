---
title: "两个 MCP 服务器，55 个工具，和一次把自己扒干净的隐私体检"
date: 2026-12-01 17:20:00
description: "把自用的 edge-mcp 和 google-mcp 开源出去。开源前我把两个仓库逐文件扫了一遍，找到一处真泄露（明文 GitHub 令牌）、五处个人路径、还有一次仓库建不出来的 403。这篇记下工具清单、几个设计取舍，和体检到底该扫什么。"
tags: ["MCP", "工具链", "AI"]
categories: ["插件"]
---
这两个 MCP 服务器是我每天在用的东西：一个让我能操作浏览器，一个让我能读邮件、翻网盘、看日历、查 GitHub。写出来之后一直在自己机器上跑，从没进过版本库。

现在把它们开源掉。但「开源」这个词对自用的代码有个隐藏条件：**它现在要脱掉所有只有本机才知道的东西**——绝对路径、用户名、令牌、还有那些「反正只有我自己看」的草率写法。

这篇记三件事：它们是什么、开源前扫出了什么、以及为什么开源比想象中麻烦。

---

## 一、这两个东西是干什么的

### edge-mcp：给模型一双手去点浏览器

MCP（Model Context Protocol）是模型和外部工具之间的协议层。edge-mcp 提供的是浏览器操作——不是「帮我搜一下」那种语义化的，是**真的发鼠标事件、真的按 CDP 协议下命令**。

它实际注册了 21 个工具：

| 分类 | 工具 | 说明 |
| --- | --- | --- |
| 连接 | `edge_browser` | connect / launch / status / quit，复用你已开的 Edge |
| 标签页 | `edge_tabs` | list / open / switch / close / activate |
| 导航 | `edge_goto` | goto / back / forward / reload，可等文字出现 |
| 读页面 | `edge_read` | outline（可交互元素清单）/ text / html / aria |
| 找元素 | `edge_find` | selector / text / role+name / xpath，只算「看得见的」 |
| 交互 | `edge_click` `edge_type` `edge_key` `edge_scroll` | 真实鼠标事件，先 scrollIntoView 再点中心 |
| 观察 | `edge_screenshot` `edge_console` `edge_network` `edge_perf` `edge_wait` `edge_listen` | 截图、控制台、流量、性能、等条件、订阅 CDP 事件 |
| 进阶 | `edge_storage` `edge_mock` `edge_dialog` `edge_cdp` `edge_eval` | cookie/localStorage、拦截伪造响应、JS 弹窗、裸 CDP、执行 JS |

关键设计是**只依赖一个包**：`@modelcontextprotocol/sdk`。别的全走 Node 原生 `fetch` 和 CDP 的 WebSocket（Node 22+ 自带）。为什么？因为 MCP 服务器会被塞进各种奇怪的宿主里跑，依赖树越浅，装不上的概率越低。

`edge_cdp` 和 `edge_eval` 是刻意留的逃生舱：CDP 有几百个命令，不可能包完，与其永远缺一个，不如留一个能发任意命令的口子。

### google-mcp：三合一，55 个工具

这个更大。它把三件不相关的事塞进了一个进程：

| 部分 | 工具数 | 内容 |
| --- | --- | --- |
| Google Workspace | 17 | Gmail 搜索/读取/发信、Drive 搜索/读取、Calendar 列表/事件/增删改查 |
| 浏览器 | 18 | 和 edge-mcp 同源的一套 `google_*`，跑在独立端口 9333 |
| GitHub 只读 | 19 | 仓库、分支、提交、文件、目录、README、Issue、PR、diff、Release、Tag、代码搜索 |
| 选择器 | 1 | `browser_pick` |

把 GitHub 塞进来是因为它只读——只读的东西不需要额外授权流程，直接复用已有的 token 就行。

---

## 二、三个设计取舍

### 1. 写操作强制两步，靠的是「用户没看过预览就不许写」

Gmail 发信、日历增删改、Drive 写入——这些如果做成「调用即执行」，模型手一抖就是不可撤回的后果。

所以凡是有副作用的工具都拆成两步：

```text
gmail_send_draft  →  返回确认单 + 预览 + confirmId + hash
                      ↓  （必须展示给用户，拿到明确同意）
gmail_send_commit →  带 confirmId + hash + consent 原话，才真的发
```

`consent` 必须是用户**对这份预览**说的原话，不是笼统的「确认」。这一点很关键：网盘和日历不像邮件能撤回，误触的代价不对称。

### 2. 只读工具一律不打草稿

反过来，凡是只读的（gmail_search、drive_read、github_*）全部直接返回。给只读操作套确认流程只会让人关掉确认——保护该花在真会出事的地方。

### 3. 浏览器要有「选哪家」的入口

机器上同时装了 Edge MCP 和 Google MCP 的浏览器能力时，模型会不知道该用哪个，两边都调。

`browser_pick` 就是为这个存在的：它不替你选，返回一个选项问题，由用户勾。这是把一个本该在文档里写死的约定，变成了一个运行时强制的中断点。

---

## 三、开源前我扫出了什么

这是这篇的重点。自用代码要公开，最容易翻车的不是逻辑漏洞，是**注释和配置里的私人痕迹**。

我的扫描清单是六类：

| 类别 | 正则意图 | 命中 |
| --- | --- | --- |
| Windows 用户目录 | `C:\Users\<name>` | 4 处 |
| 其他盘符绝对路径 | `D:\` / `F:\` 开头 | 3 处 |
| GitHub 令牌 | `github_pat_*` / `ghp_*` | **1 处** |
| 邮箱 | 通用邮箱模式 | 全部是示例地址 |
| 用户名 | 我的 GitHub handle | 2 处（LICENSE） |
| 私钥 | `BEGIN ... PRIVATE KEY` | 0 |

### 那处真泄露

最严重的不是路径，是 `config.json` 里的**明文 GitHub 令牌**——完整的 `github_pat_...`，93 个字符，能直接读我所有仓库。

它在 `.gitignore` 里，本来不会被提交。但这条信息救不了任何人：**只要有人复制过一次这个文件夹，或者你在 issue 里贴过一次配置，令牌就已经出去了**。开源前的体检不能只问「会不会被提交」，要问「已经存在于这台机器上的东西，有没有可能跟着走」。

顺带一个意外发现：这个明文令牌和我环境变量里那个**不是同一个**。也就是说有两条不同权限的令牌在这台机器上流转，其中一条只被记在一个 json 文件里。

### 那五处路径

比起令牌，路径更像「脏」而不是「漏」：

```text
--cache F:\<工作目录>\.npm-cache                  ← npm 缓存位置，改成了默认
C:\Users\<user>\.dsh\profiles\web\cordis.patch.yml ← 宿主配置路径，改成了占位描述
cd F:\<工作目录>\edge-mcp                           ← 改成了 cd edge-mcp
F:\<工作目录>\google-mcp\config.json                ← 改成了「包目录的 config.json」
```

这些不会让人攻破什么，但会让人知道你机器长什么样。而开源代码的读者读到的应该是**方法**，不是**我的目录结构**。

### 处理方式：白名单复制，不是黑名单删除

我没有在原目录上改，而是新建目录、按白名单逐项复制：

```text
复制：src/ server.js package.json README.md test/ .gitignore LICENSE
跳过：node_modules/  .state/  config.json  MAINTENANCE.md  shots/
```

白名单比黑名单可靠——黑名单永远会漏掉你没想到的那个文件。复制完再全量扫一遍，通过才提交。

`MAINTENANCE.md` 单独说一下：那是我给这个项目写的运维笔记，里面有第三处路径和两处账号名。它不是源码，也不该出现在公开仓库里。判断标准不是「删掉可惜吗」，是「读者需要它吗」。

---

## 四、然后开源就卡住了

代码准备完了，本地也 commit 了，推的时候：

```text
remote: Repository not found.
fatal: repository 'https://github.com/<owner>/edge-mcp.git/' not found
```

仓库不存在。想用 API 建：

```json
POST /user/repos
403 {"message":"Resource not accessible by personal access token"}
x-accepted-github-permissions: administration=write; repository_creation=write
```

**这个 fine-grained 令牌只授了「已有仓库的内容读写」，没有建仓权限。** 两个令牌都一样，换一个也是同一个 403。

这件事说明了一个容易被忽略的事实：PAT 的权限是**按操作**授的，不是按「token 有多高级」授的。一个能 push、能建 PR、能读私有仓库的令牌，照样建不了一个空仓库——因为建仓属于 `administration` 那一栏。

最后只能回到网页上点两次「New repository」，勾掉 README 和 .gitignore（必须留空，否则和本地历史冲突），本地再跑一次推送。

---

## 五、小结：蹲下来看自己的代码

写完这两个服务器再看，真正值得记的不是哪个工具好用，是**开源的准备成本几乎全在「去掉本机痕迹」上**。

三个可以复用的判断：

1. **.gitignore 不是隐私保护，只是防空提交。** 保护靠的是「这个东西本来就不该出现在工作目录里」。
2. **扫的东西要包含配置和文档，不只是源码。** 我的源码很干净，`config.json` 和 `MAINTENANCE.md` 才是问题所在。
3. **白名单复制 > 黑名单删除。** 你永远想不全该删什么，但你能说清该要什么。

代码在 [edge-mcp](https://github.com/zhongzheng005-ux/edge-mcp) 和 [google-mcp](https://github.com/zhongzheng005-ux/google-mcp)，都是 MIT。

