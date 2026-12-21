---
title: "Frida：attach 与 spawn，凭什么能一边读 Java 一边读内存"
date: 2026-12-20 16:24:00
description: "attach 和 spawn 是时机不是注入方式；Frida 三层结构；frida-server 必须 root 因为注入 = ptrace；慧生活脱壳为什么必须 attach；Java.use 与 Memory.readByteArray 共存的物理原因；hook 只是 Frida 的一部分；Frida 还能干什么；hook 与其他能力的区别。"
tags: ["Frida", "spawn", "attach", "ptrace", "hook", "逆向工程", "脱壳"]
categories: ["逆向工程"]
---
attach 和 spawn 不是两种注入方式，而是两个进场时机。选错时机，等于在错误的时间点做正确的事 —— 慧生活用 spawn 会拿到 0 个在内存里的 dex。

## 0 先说清楚你卡在哪

四个问题不是四个知识点，是三层认知叠在一起：

| 你以为的 | 实际的 | 后果 |
|---|---|---|
| attach 和 spawn 是「两种注入方式」，随便选 | 是两个时机，选错等于在错误的时间点做正确的事 | 慧生活用 spawn 会拿到 0 个在内存里的 dex |
| frida-server 要 root 是因为「权限大」 | 因为它的活是把代码塞进别人的进程，这在 Linux 内核里只有 ptrace 一条路，普通 App 没有这个权限 | 说不清为什么必须 root，也就说不清为什么非 root 设备搞不了 |
| hook 和 Frida 是两件事 | hook 是动作，Frida 是提供这个动作的平台 | 「我会 hook」和「我会 Frida」在对方听来是一回事 |

## 1 一句话答案表

| 题号 | 一句话答案 |
|---|---|
| Q089 | spawn = 我先进场，你再开跑（启动即暂停在第一行代码之前）；attach = 你先跑，我中途插进去（进程已在运行时接手） |
| Q090 | 慧生活要等壳在 attachBaseContext 里把 9 个 dex 解密完塞进 dexElements 之后再去捡；spawn 时机太早，那会儿 dexElements 只有 base.apk 一个元素 |
| Q091 | 电脑上的 frida → 手机上的 frida-server（root）→ 目标进程内的 JS 引擎。必须 root 是因为注入 = ptrace，普通 App 没这个权限 |
| Q092 | Frida 是平台，hook 是它最常用的一种用法。Frida 还能读内存、调任意方法、替换返回值、主动调用函数 —— 这些都不叫 hook |

## 2 三层结构（先把这个记住，其余都挂在这上面）

```
┌─────────────────────────────────────────────┐
│ ① 你的电脑                                   │
│    frida / frida-tools（Python 包）           │
│    frida-ps / frida -U -f ... 这些命令         │
└──────────────────┬──────────────────────────┘
                   │ USB / TCP
┌──────────────────▼──────────────────────────┐
│ ② 手机上的 frida-server                       │
│    /data/local/tmp/fs16（16.7.19 arm64）      │
│    必须有 root —— 它要去 ptrace 别的进程       │
└──────────────────┬──────────────────────────┘
                   │ ptrace + 注入
┌──────────────────▼──────────────────────────┐
│ ③ 目标 App 进程内的 JS 引擎（frida-agent.so） │
│    跑你写的 JS。它在进程内部，共享地址空间，   │
│    所以既能 Java.use()，又能 Memory.readByteArray() │
└─────────────────────────────────────────────┘
```

为什么 frida-server 必须 root：

1. 在 Linux/Android 上，一个进程要「把自己的代码写进另一个进程并让它执行」，内核只给了一条路 —— ptrace。
2. ptrace 的权限模型是：只能 attach 同类 uid 的进程，或者你有 CAP_SYS_PTRACE。
3. 目标 App 跑在它自己的沙箱 uid 里（慧生活是 com.cloudora.android 对应的 uid），普通 shell attach 不了它。
4. frida-server 以 root 跑在设备上，拿到了 ptrace 权限，所以能 attach 任何 App。
5. 这也是为什么「非 root 设备 + 官方版 Frida」基本走不通：没有一方能拿到 ptrace 权限。

> 顺带一个面试常问的：frida-server 被人检测怎么办 —— 检测点通常有三个：①进程名/端口（fs16 改名、非默认端口 27042）②/proc/self/maps 里有没有 frida 的 so ③线程名（gum-js-loop、gmain、pool-frida）。写反检测也是从这三处下手。

## 3 attach vs spawn

| | spawn | attach |
|---|---|---|
| 一句话 | 我先进场，你再开跑 | 你先跑，我中途插进去 |
| 实际动作 | 启动 App 但暂停在第一行代码之前，等你注入完脚本再放行 | App 已经正常运行，你直接接管 |
| 命令行 | `frida -U -f com.xxx -l a.js`（`-f` = spawn） | `frida -U com.xxx -l a.js`（不给 `-f`，或先 `-U -F`） |
| Python API | `device.spawn([pkg])` → `session = device.attach(pid)` → `device.resume(pid)` | `pid = get_pid(pkg)` → `session = device.attach(pid)` |
| 好处 | 能抓到最早发生的事（Application 构造、attachBaseContext 开头、静态初始化） | 不用抢时序，进程状态稳定，脚本写起来简单 |
| 坏处 | 时序自己负责：太早拿不到还没产生的东西；App 有反调试时 spawn 更容易被 ptrace 检测 | 抓不到 App 启动阶段已经发生过的事 |
| 适用 | 要 hook 静态初始化、要阻止某项检查在最开始就执行 | 要在运行中途观察、要拿「已经算好的结果」 |

最反直觉的一条，也是 Q090 的答案：

> spawn 也能在「之后」拿到东西 —— 但那不叫 spawn 的优势，那叫「spawn 之后又等了一会儿」，等于变成了 attach。

所以判断标准不是「哪个更强」，而是：

- 我要抓的事发生在 App 启动的最早期（早于我注入脚本）→ 必须 spawn。
- 我要抓的事发生在启动之后 / 需要 App 先跑一段才有 → 必须 attach。

## 4 慧生活为什么必须 attach（把两条事实接起来）

事实一：壳在 `MyApplication.attachBaseContext()` 里解密 9 个 dex，然后塞进 `BaseDexClassLoader.pathList.dexElements`。

事实二：在 `attachBaseContext` 执行之前，进程里的 `dexElements` 只有 `base.apk` 里那一个（29 个垃圾类的 stub dex）。

两条接起来：

```
spawn 注入的时刻
  └─ App 还没执行到 attachBaseContext
     └─ 壳还没解密
        └─ dexElements.length == 1（只有 stub）
           └─ 你这时候去 dump，只能 dump 到那 30 个垃圾类  ← 白干
```

```
attach 注入的时刻
  └─ App 已经跑起来（壳解完密了）
     └─ dexElements.length == 11（1 个 stub + 9 个真身 + 1 个待确认）
        └─ 遍历 dexElements，逐个导出 dex 字节  ← 这就是成功的路径
```

实证：`D:\dsh-moved\dsh\analysis-hsh\fr.py` 全文里 `spawn` 出现 0 次，`.attach(` 只出现 1 次：

```python
pid = get_pid()          # adb shell pidof com.cloudora.android
session = dev.attach(pid)  # ← 唯一一次，attach
script = session.create_script(js)
script.load()
# 等 ###DONE### 握手，再 sleep(1.0) 后 detach（防 killed by signal）
```

一句话记：脱壳是「捡壳吐出来的东西」，所以你得等它吐完 —— 这是 attach 的活。

## 5 为什么同一份脚本里既能 `Java.use()` 又能 `Memory.readByteArray()`

这是 Frida 最容易被漏掉的设计点，也是它能脱壳的根本原因。

| 能力 | 走哪条路 | 说白了 |
|---|---|---|
| `Java.use('com.x.Y')` | frida-java-bridge 读 libart 的内部结构（类、ArtMethod），调用时经 JNIEnv | 拿类、拿方法、改返回值 —— 你在 Java 语义层操作 |
| `Memory.readByteArray(addr, size)` | 直接读目标进程的虚拟地址空间 | 不管那块内存是什么，按地址读字节 —— 你在内存层操作 |

两者能共存的原因：你的 JS 跑在目标进程内部的一个 JS 引擎里，它和 App 的 Java 代码共享同一个地址空间。所以：Java 层的对象能拿到它的内存地址，内存地址也能被包装回 Java 对象。

慧生活的 dump 脚本就是这两层拼起来用的：

```javascript
Java.perform(function () {
  // ① Java 层：拿到 BaseDexClassLoader 实例
  Java.choose('dalvik.system.BaseDexClassLoader', {
    onMatch: function (inst) {
      // ② Java 层：读它的 pathList → dexElements 数组
      var elements = inst.pathList.value.dexElements.value
      console.log('dexElements.length =', elements.length)   // 慧生活 11，正常 1
      for (var i = 0; i < elements.length; i++) {
        // ③ Java 层：从 DexFile 拿数据指针 + 大小
        var dexFile = elements[i].dexFile.value
        // ④ 内存层：按 (指针, 长度) 直接把字节抠出来
        var bytes = Memory.readByteArray(ptr(dexFile.mCookie.value), dexFile.mFileSize)
        // 写出到文件...
      }
    }
  })
})
```

为什么第 ③④ 步是本次脱壳的技术核心：壳可以把文件头改成假的（`file_size` 改大、`data_off/data_size` 只描述 61,096 B 的 stub），但它不能改自己加载 dex 时用的那两个 qword（数据指针 + 长度）—— 改了它自己也跑不起来。所以「按指针 + 长度取」永远比「按文件顺序扫」可靠。

> 这也是 Q060 那个反问（「为什么假 dex 后面不能放垃圾误导你」）的正面回答：垃圾骗不过按指针取的人，只骗得过按顺序扫的人。

## 6 hook 和 Frida 是什么关系（Q092）

先纠正一个常见说法：「hook 是一种技术，Frida 是 hook 工具」—— 对，但只说了一半，会让人以为 Frida 只会 hook。

```
hook（动作）
  定义：在不改原程序的前提下，让某个函数/方法在调用时先经过你的代码
  手段有很多：
    ├─ 改 smali / 改字节码      （静态，要重打包）
    ├─ Xposed / LSPosed         （改 ART 的方法入口，进程级）
    ├─ Frida Interceptor        （改内存里的函数入口，运行时）
    └─ inline hook / PLT hook   （native 层改指令）

Frida（平台）
  = 注入能力 + JS 运行时 + 一整套 API
    ├─ hook：Interceptor.attach / Java.use(x).m.implementation =
    ├─ 读内存：Memory.readByteArray / Memory.scan
    ├─ 主动调用：Java.perform 里直接 new / 调任意方法
    ├─ 枚举：Java.choose / enumerateLoadedClasses
    └─ 直接改：Memory.patchCode / 写内存
```

一句话：hook 是 Frida 能干的事里最出名的一件，不是它的全部。说「我用 Frida 做过 hook」是准确的；说「Frida 就是用来 hook 的」会低估它，也会让人以为你不会 dump 内存那一半。

## 7 一张图串起这四题

```
我要观察一个 App
  ├─ 什么时候进场？
  │    ├─ 要抓启动最早的事  → spawn（我先进场，你再开跑）
  │    └─ 要拿启动后的结果  → attach（你先跑，我中途插）★慧生活
  ├─ 我怎么进去？
  │    └─ ptrace（所以 frida-server 必须 root）
  ├─ 进去之后我在哪？
  │    └─ 目标进程内的 JS 引擎，和 App 共享地址空间
  └─ 我能干什么？
       ├─ Java 语义层（Java.use / Java.choose）
       └─ 内存层（Memory.*）   ← 两层之间能互相转换，这才是脱壳的根
```

## 8 记忆锚点

- spawn = pre-emptive（我先占位）；attach = mid-flight（中途登机）
- 慧生活 = attach，因为「脱壳是捡壳吐出来的东西，得等它吐完」
- 必须 root，因为注入 = ptrace
- hook 只是 Frida 的一半，另一半是读内存 —— 而脱壳用的是另一半

## 9 自测三问

1. 慧生活如果硬用 spawn，会发生什么？为什么？（答：dump 到的只有 stub dex，因为 `attachBaseContext` 还没跑）
2. 你的脚本里 `Java.use` 和 `Memory.readByteArray` 能同时用，物理原因是什么？（答：JS 跑在目标进程内部，与 App 共享地址空间）
3. 说「Frida 是 hook 工具」错在哪？（答：漏了内存读写/主动调用/枚举，而脱壳恰好靠这些）

## 附：本项目实证文件

| 文件 | 说明 |
|---|---|
| `D:\dsh-moved\dsh\analysis-hsh\fr.py` | Frida 调度器：`get_pid()` 走 `adb shell pidof`，最多 5 次重试，`dev.attach(pid)`，`###DONE###` 握手，`sleep(1.0)` 后 detach 防 `killed by signal` |
| `...\js\00_ping.js` | 连通性自检 |
| `...\js\01_enum_classes.js` | 枚举已加载类 |
| `...\js\04_scan_dex_mem.js` / `05_discover_dex.js` | 在内存里找 dex 魔数 |
| `...\js\06_dump_dex.js` / `11_dump_real_dex.js` | 按 dexElements 导出真身 |
| `...\js\07_probe_dexfile.js` | 探 `DexFile` 结构（mCookie / mFileSize） |

## 除了 hook，Frida 还能干什么（简要）

| 能力 | 走哪条 | 用途 |
|---|---|---|
| 读内存、搜特征 | `Memory.readByteArray` / `Memory.scan` | dump dex、找密钥、查 `/proc/self/maps` |
| 写内存、改指令 | `Memory.writeU8` / `Memory.patchCode` | 改判断、改 `strcmp` 返回值，不落盘 |
| 主动调用 | `Java.use` / `Java.choose` / `NativeFunction` | 直接调签名、解密函数拿真返回值，不等 App 触发 |
| 枚举 | `Java.enumerateLoadedClasses` / `Process.enumerateRanges` | 不知道类名、so、内存段时先拉清单 |
| 调 native / libc | `NativeFunction` | 在进程内当 C 用：写文件、调 syscall |
| 进程控制 | `device.spawn` / `attach` / `resume` | 自己写调度器 |
| 暴露给 Python | `rpc.exports` | JS 管内、Python 管流程，脱壳脚本的标准形态 |
| 追踪执行流 | `Stalker.follow` | 看分支走向、覆盖率、找加密入口 |

一句话：**hook 只是 Frida 的一个功能，「读、写、调、枚举、追踪」才是它能脱壳、能调签名函数、能写调度器的原因。**

## hook 与其他能力的区别

一句话：hook 是「函数被调用的那一刻插一脚」，表里其他能力大多「不用等调用，你随时能用」。

| 类别 | 例子 | 等目标调用 | 改行为 |
|---|---|---|---|
| **hook** | `Interceptor.attach`、`Java.use(x).m.implementation =` | 要 | 改执行流 |
| 观察 | `Memory.readByteArray` / `Memory.scan`、`enumerateLoadedClasses`、`Stalker.follow` | 不用 | 只读，不改 |
| 直接操作 | `Memory.writeU8`、`Memory.patchCode`、主动调用 `Java.use(x).foo()` | 不用，你发起 | 改数据/内存 |
| 基础设施 | `device.spawn/attach/resume`、`rpc.exports` | — | 给你自己用 |

- **触发者不同**：hook 是「函数调你」（App 调 `foo`，你的代码被唤起）；主动调用是「你调函数」；读内存、枚举是你随时主动去查。
- **改不改执行流**：hook 让函数调用先跳进你的代码；读内存/枚举不碰执行流；`Stalker.follow` 只记录不修改，不算 hook。
- **`Memory.patchCode` 不算 hook**：它是「改指令」这个动作，hook 是「改指令并接管执行」的目的。
- 一句话记：**hook = 被动、时刻、改执行；其他大多是主动、随时、读或写。**
