---
title: 给 AI 的越权弹窗配一个说人话的翻译官
date: 2026-11-29 20:10:00
description: DSH 的审批弹窗把「你要决定的是一件事」和「证据是一坨 PowerShell」糊在同一张卡片里。我写了个插件，把它拆成三句话加一个折叠区。
---

用 agent 干活，最常卡住人的不是它做错事，是它停下来问你一句——然后甩给你这么一张卡片：

> **等待审批**
> `escalate sandbox to danger-full-access: 写临时脚本到 workspace 外并枚举进程与监听端口。`
> `$code=@' import psutil, os for p in psutil.process_iter(["pid","name","cmdline","create_time"]): ... '@; f='C:\Users\USER\AppData\Local\Temp\.ps.py'; [System.IO.File]::WriteAllText($f,$code,...); & 'D:\Python\python.exe' $f *>&1 | Out-String`
> ［拒绝］［允许一次］

我知道它在说「沙箱不够用了」，但**我真正要判断的是三件事，它一件都没直接回答**：

1. 它到底想要多大的权限？
2. 点了「允许一次」之后，它会拿这个权限去干什么？
3. 最坏能坏到什么程度？

上面那段东西当然包含了这些信息——藏在英文术语、`SEC_E_NO_CREDENTIALS` 式的缩写和一坨管道后面。要读出来，得先会 PowerShell。

这不合理。**决策信息和技术证据不是一回事**，而这张卡片把它们糊在了一起。

于是我写了个插件，叫 [dsh-approval-human](https://github.com/zhongzheng005-ux/dsh-approval-human)。它把同一条审批渲染成：

![人话审批面板（收起态）](/img/approval-human-demo.png)

展开之后才看到原始提示和完整命令：

![人话审批面板（展开态）](/img/approval-human-demo-expanded.png)

---

## 怎么做到的

### 一、先把「说人话」做成可判定的，而不是让模型现场发挥

最容易想到的做法是接一个 LLM 去翻译 reason。我没这么做，因为**审批弹窗是安全边界，它不能编**。模型看走眼一次，代价是用户授权了一个自己以为是别的意思的操作。

所以插件用的是确定性字典：reason 的格式是固定的

```text
escalate sandbox to <mode>: <justification>
```

用一条正则拆出 `mode` 和 `justification`，`mode` 去查表：

| mode | 人话标题 | 风险描述（摘） |
| --- | --- | --- |
| `danger-full-access` | 它要「完全访问这台电脑」的权限 | 命令不再被限制在项目文件夹里，能碰 D 盘、系统盘、桌面和你其他的项目 |
| `workspace-write` | 它要「往项目里写文件」的权限 | 只能改动当前项目文件夹，改动会被 Git 记录，能 diff 回来 |
| `read-only` | 它要「看一眼项目外的东西」的权限 | 只读不写，但被读的内容会进入对话上下文 |

**未知 mode 不猜。** 落进兜底分支，标题变成「<工具名> 需要你确认一下」，正文照实说「这个工具想在项目目录之外执行一次操作」，风险那一行留空。宁可少说，不能瞎说——这是这个插件唯一的设计红线。

### 二、原始提示折叠，但一条信息都不丢

用户的诉求很具体：「将原生的提示放在最后面并折叠起来那样既有专业的也能轻松理解」。

所以折叠区里放了四样东西：**原生英文提示、工具名、审批编号、完整命令原文**。

最后一项最麻烦。`reason` 里只有一句「写临时脚本到 workspace 外」，命令本身在聊天记录的 tool-call 里。DSH 的 slot 会给 session 作用域组件注入 `useChat`，那就按 `callId` 回查：

```js
function readCommand(snapshot, callId) {
  for (const node of snapshot.nodes.values()) {
    if (node.kind !== "tool-call") continue;
    const root = node.data.root;
    if (root.callId !== callId) continue;
    if ("kind" in root) continue; // 子节点，跳过
    const args = JSON.parse(root.argsRaw);
    return args.command ?? args.script ?? args.code ?? args.file_path ?? ...;
  }
  return null;
}
```

拿不到就降级——只显示 reason，不留半截空壳。命令超长（1800 字符）就截断并注明「后面还有 N 个字符没显示」，因为**这条命令是要被审查的，不能让你以为看完了**。

### 三、不动 node_modules，用槽优先级接管

这部分是 DSH 的槽机制给的空间。

原生审批面板注册在 `conversation.composer` 这个 **chain 槽**上，`priority: 1`，`select` 判断 `pendingInteraction instanceof PendingApproval`。选举规则是：所有条目按 priority 升序，**第一个 select 返回非 null 的被选中**，选中者拿到 `{...ownerProps, matched}`。

所以我只要注册一个 `priority: -1` 的条目，返回同一个对象就行：

```js
ctx.slots.inject("conversation.composer", () =>
  ctx.slots.register({
    name: "conversation.composer",
    priority: -1,
    select: (ownerProps) => {
      const candidate = ownerProps?.pendingInteraction;
      // 鸭子类型，不依赖 instanceof：那是原生包的私有类
      return candidate && candidate.kind === "approval" &&
             typeof candidate.answer === "function" ? candidate : null;
    },
  }, HumanApprovalPanel),
);
```

两个坑记一下：

- **判据是 `matched !== null`，不是「真值」**。select 里返回 `undefined` 也会被选为当选者，然后渲染出一个空白面板。不匹配必须 `return null`。
- **不要声明 `children`**。原生面板声明了子槽 `conversation.approval.detail`，你跟着声明会撞成 `slot "..." is already declared`，整个插件加载失败。而我们根本不需要它——`useChat` 来自 session 绑定的标准 kit，不依赖 `renderSlot`。

至于 `require`：DSH 的 client 插件有一套 platform seed 词表，`react`、`react/jsx-runtime`、`react-dom/client`、`@deepseek-ai/dsh-client-ui-primitives` 都在里面，**不需要在 `dsh.client.external` 里声明**。声明了反而会报「a row must not declare its own package in dsh.client.external」。

### 四、安装完不用重启

DSH 有个 `dsh-client-hmr`：每 500ms 轮询各插件 bundle 的 `mtime`，变了就经 SSE `/plugins/events` 推 `{type:"rebuilt", id, rev}`，浏览器自动 reload 那个模块。

所以开发体验是这样的：改 `lib/client.js` → 存盘 → 半秒后页面上的面板已经变了。**不用刷新，不用重启服务**。

这是我在做这个插件时最舒服的一点，也是我敢直接改 `package.json` 试装的原因——装错了删掉就行，代价只有半秒。

---

## 踩坑清单

写下来，省下一个人的时间：

1. **`select` 返回 `undefined` 等于当选**。必须显式 `return null`。
2. **别声明 `children`**，会撞原生子槽。
3. **`Remove-Item` 删不掉 junction**，会抛 `Object reference not set to an instance of an object`。用 `cmd /c rmdir`。
4. **PowerShell 脚本存成 UTF-8 无 BOM，中文注释会按 GBK 解析**，报 `Missing closing '}' in statement block`。加 BOM。
5. **`--dsw-specific-input-major`、`--dsh-composer-side-clearance` 这类 token 在插件里取不到**——它们由 composer 组件在运行时用 inline style 注入，不在静态 CSS 里。老老实实写 padding。
6. **`--dsw-alias-shadow-lv2` 不存在**，正确写法是 `--dsw-shadow-lv2`。写错了整条声明静默失效。
7. **真实审批是毫秒级消失的**（点「允许一次」就没了），你抓不到 DOM。要验证渲染，用插件自带的演示模式。
8. **改 `node_modules` 里的包会在下次 `npm i` 后蒸发的**。用 profile 的 `package.json` 挂本地依赖，别手改包。

---

## 安装

插件在 [github.com/zhongzheng005-ux/dsh-approval-human](https://github.com/zhongzheng005-ux/dsh-approval-human)，MIT。

```powershell
git clone https://github.com/zhongzheng005-ux/dsh-approval-human.git "$env:USERPROFILE\.dsh\plugins\dsh-approval-human"
cd "$env:USERPROFILE\.dsh\plugins\dsh-approval-human"
powershell -NoProfile -ExecutionPolicy Bypass -File .\install.ps1
```

`install.ps1` 干的事：备份 profile 的 `package.json` → 在 `dependencies` 里插一行 `file:` 本地依赖 → 在 `dsh.profile.bundles` 末尾追加插件名 → 建 junction → 校验 JSON 合法性，任何一步失败自动回滚。

卸载：

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\install.ps1 -Uninstall
# 或者 uninstall.ps1
```

改回来是**逐行编辑**，不是重写整个 JSON，所以你原有的格式、缩进、注释位置都不会被动。我在临时 profile 上跑过往返：装完再卸，`Compare-Object` 结果与原文件完全一致。

想先看效果再装？装完在控制台敲：

```js
__aphDemo("danger-full-access")   // 或者 "workspace-write" / "read-only"
```

会浮出一个不连接任何真实审批的面板，点按钮什么都不发生——纯预览。

---

## 一点想法

做这个东西总共花的时间，大概三分之一在写面板，三分之一在读 DSH 的槽和插件加载机制，三分之一在确认「我有没有理解错」。最后那部分最值钱。

因为这类工具的核心矛盾不在实现：**AI 提出请求 → 用户判断 → 授权**。这个循环里，用户判断的质量决定一切。如果界面的表达方式让判断退化成「看着挺专业，点吧」，那再严格的沙箱也白搭——人已经成了形式上的守门员。

把技术证据留在折叠区里，不是要藏它，是让它在该被读的时候被读到。先给结论，再给依据。这不是简化，是排序。
