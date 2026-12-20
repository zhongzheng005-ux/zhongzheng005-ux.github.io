---
title: "Frida 的 attach 与 spawn：两个时机，不是两种注入方式"
date: 2026-12-20 16:24:00
description: "attach 和 spawn 是时机不是注入方式；frida-server 必须 root 因为注入 = ptrace；Java.use 与 Memory.readByteArray 共存的物理原因；hook 只是 Frida 的一半。以慧生活脱壳为例。"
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
