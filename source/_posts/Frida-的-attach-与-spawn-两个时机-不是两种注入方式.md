---
title: "Frida 的 attach 与 spawn：两个时机，不是两种注入方式"
date: 2026-12-20 16:24:00
description: "attach 和 spawn 是时机不是注入方式；frida-server 必须 root 因为注入 = ptrace；Java.use 与 Memory.readByteArray 共存的物理原因；hook 只是 Frida 的一半；为什么不能一律用 spawn、attach 能干的 spawn 能不能干；Frida 除了 hook 还能干什么（简要）；hook 与其他能力的区别（精简）。以慧生活脱壳为例。"
tags: ["Frida", "spawn", "attach", "ptrace", "hook"]
categories: ["逆向工程"]
---
把 attach 和 spawn 当成两种注入方式、随便选一个使用，是最常见的误解。它们的关键区别在于**时机**不同：选错时机，就等于在错误的时间点执行正确的操作，结果仍然失败。

## 一句话区别

- **spawn**：我先进场，你再开跑。启动 App，但让它暂停在第一行代码之前；等你注入完脚本后再放行。
- **attach**：你先跑，我中途插进去。App 已经正常运行，你直接接管它。

## 对照

| | spawn | attach |
|---|---|---|
| 命令行 | `frida -U -f com.xxx -l a.js` | `frida -U com.xxx -l a.js` |
| Python API | `device.spawn([pkg])` → `device.attach(pid)` → `device.resume(pid)` | `device.attach(pid)` |
| 好处 | 能抓到启动最早发生的事：`Application` 构造、`attachBaseContext` 开头、静态初始化 | 不用抢时序，进程状态稳定 |
| 坏处 | 时序需要自己负责；App 有反调试时更容易被 `ptrace` 检测到 | 抓不到启动阶段已经发生过的事 |

最反直觉的一条是：**spawn 之后等一会儿也能拿到后产生的数据，但这不算 spawn 的优势，而叫「spawn 之后又等了一会儿」，等于变成了 attach。**

因此，判断的标准是：

- 要抓的事发生在 App 启动最早期 → 用 spawn。
- 要拿到启动之后才产生的结果 → 用 attach。

## spawn 能全包吗：attach 能干的 spawn 也能干？

先确认对的一半：spawn 内部就是 `spawn(pkg)` → `attach(pid)` → `resume(pid)`，resume 之后拿到的 session 和 attach 出来的完全同构。「spawn 后面会变成 attach」这句话机制上没错。

但「变成 attach」只说 resume 之后。在那之前，两个进程的历史不一样：

- **attach**：进程是用户或系统启动的，你进场时它已经运行了一段时间——有 Intent、有登录态、有已经解密的 dex、有已经跑完的初始化。你是晚到的。
- **spawn**：进程是 Frida 启动的，从第 0 条指令起身上就挂着 ptrace。你到得早，但整个启动过程被改变了。

### 不能一律 spawn 的四个原因

1. **有些目标根本 spawn 不了**
   - 不属于「可启动 App」的进程：`system_server`、zygote、init、native daemon——只能 attach
   - App 的子进程：`:remote`、`:sandbox`、WebView 渲染进程、推送进程。`device.spawn` 只启动主进程；子进程是后来 fork 出来的，要用 `device.enable_spawn_gating()` 等 `spawn-added` 再 attach
   - 已经在运行的进程：spawn 要先结束掉已有实例再冷启动，状态也跟着没了

2. **spawn 替你决定了启动方式**
   spawn 只能走默认 launcher 入口（MAIN/LAUNCHER 的 Intent）。用户从通知点进来、从别的 App deep link 跳进来、带 extras 的 Intent、桌面快捷方式参数——这些路径 spawn 复现不了。目标代码只在某条路径上执行时，spawn 进去等于走错入口。热启动（App 还在后台被系统保留）的状态也拿不到。

3. **你在 t=0 就在场，启动期检查看得见你**
   壳、反调试、反 Frida 的检查如果发生在启动最早期，spawn 进去时 tracer 已经在 `/proc/self/status` 的 `TracerPid` 里、frida 的 so 已经在 maps 里、`gum-js-loop` 线程已经在跑。attach 的做法是「让这些检查跑完再进场」，只跑一次的检查就能绕过去。

4. **时序要自负，状态要重来**
   spawn 后你得在 resume 前把脚本 load 完；脚本慢，启动被拖慢，时间校验会失败。要在「目标对象已经产生」的那一刻动手，得自己轮询或 hook 等：

```javascript
// spawn + resume 之后：等壳把 dexElements 填满再 dump
function waitDex() {
  Java.perform(function () {
    Java.choose('dalvik.system.BaseDexClassLoader', {
      onMatch: function (inst) {
        var els = inst.pathList.value.dexElements.value;
        if (els.length >= 11) dumpDex(els);   // 壳已经吐完
        else setTimeout(waitDex, 200);
      }
    });
  });
}
```

### 反过来，attach 干不了的（spawn 的独有地盘）

- `Application` 构造、`attachBaseContext` 开头、静态初始化、`ContentProvider.onCreate`（在 Application 之前）——attach 永远看不到，进程已经跑完了
- 阻止只在启动期执行一次的检查

所以两者不是「谁包含谁」，而是两条准入路径：

| 要抓的事 | 用哪个 |
|---|---|
| 启动最早期、第一个静态初始化 | spawn（唯一选择） |
| 进程已经由用户或系统启动，要它现在的状态 | attach |
| 子进程、系统进程 | attach（等它出现后） |
| 只跑一次的启动期检查，想绕过去 | attach（等检查跑完再进） |

### 回到慧生活：必须 attach 的准确含义

前面说「慧生活必须 attach」，说的是那份脚本：attach 进去时壳已经解完密，遍历 `dexElements` 就能 dump，一步到位。

如果强行使用 spawn，原理上可行，但要多做三件事：等壳把 dex 吐完（上面那段轮询，或 hook `attachBaseContext` 返回）、接受一次冷启动把用户状态清零、承担启动期被壳检测的风险。所以准确的说法是「这套流程里 spawn 只会更麻烦」，不是「spawn 原理上做不到」。前面那句「spawn 也能在之后拿到东西，等于变成 attach」本身就是这个意思。

**一句话**：spawn 不是「更早的 attach」——它相当于替你按下启动键。你要的是「用户按了启动键的那个进程」时，spawn 再早也变不出来。

## 慧生活为什么必须 attach

壳会在 `MyApplication.attachBaseContext()` 里解密 9 个 dex，并把它们塞进 `BaseDexClassLoader.pathList.dexElements`。在 `attachBaseContext` 执行之前，`dexElements` 里只有 `base.apk` 那一个 stub dex（只有 30 个垃圾类）。

所以，spawn 注入的时刻，壳还没有解密，dump 到的只有 stub；attach 时壳已经解完密，`dexElements.length == 11`（1 个 stub、9 个真身和 1 个待确认），逐个遍历导出才行。

一句话：脱壳是捡壳吐出来的东西，得等它吐完，这是 attach 的活。

## 为什么 frida-server 必须 root

在 Linux/Android 上，把代码写进别的进程只有 ptrace 一条路；而 ptrace 只能 attach 同类 uid 的进程，或者要求调用方拥有 `CAP_SYS_PTRACE` 权限。目标 App 跑在自己的沙箱 uid 里，普通 shell 无法 attach 它；frida-server 以 root 身份运行，才拿到这个权限。

检测 frida-server 通常看三处：进程名与端口（改名、非默认端口 27042）、`/proc/self/maps` 里有没有 frida 的 so、线程名（`gum-js-loop`、`gmain`、`pool-frida`）。

## 为什么 Java.use 和 Memory.readByteArray 能一起用

JS 跑在目标进程内部的一个 V8 引擎里，和 App 的 Java 代码共享同一个地址空间。

- `Java.use()` 走 ART 暴露给 JNI 的反射接口，在 Java 语义层操作。
- `Memory.readByteArray()` 直接读虚拟地址空间，在内存层操作。

两层之间能互相转换，脱壳就靠这个：从 `dexElements` 找到 `DexFile` 的 `mCookie`（数据指针）和 `mFileSize`，按指针和长度取字节。壳能改文件头的 `file_size` 来造假，却改不了自己加载 dex 时用的那两个 qword（数据指针 + 长度），改了它自己就跑不起来。

## hook 与 Frida 的关系

hook 是动作，Frida 是提供这个动作的平台。hook 的手段有改 smali/字节码、Xposed/LSPosed、Frida Interceptor、inline/PLT hook；Frida 除此之外还能读内存、主动调用方法、枚举类、直接改内存。hook 是 Frida 最出名的一项功能，但不是它的全部。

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
