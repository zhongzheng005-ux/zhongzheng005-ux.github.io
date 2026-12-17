---
title: "启动流程与进程模型：init、zygote、ART 与崩溃分级"
date: 2026-12-18 00:50:00
description: "整理手写笔记：init(PID 1) 与 init.rc 七件事、boot/init_boot/vendor_boot 镜像、zygote fork、ART/Dalvik/AOT/JIT、SELinux、App/HAL/内核崩溃分级。"
tags: ["Android", "系统底层", "init", "启动流程", "ART", "AOT", "JIT", "ramdisk", "SELinux", "崩溃分析", "zygote"]
categories: ["系统底层"]
---
## 一、init：第一个用户态进程（PID 1）

| 项 | 值 |
|---|---|
| PID | **1**（内核启动后第一个用户态进程） |
| PPID | 0（父进程是内核） |
| 职责 | 内核把启动完成后唯一交给它的进程，剩下的整个 Android 都由它建立 |

**init 在 ramdisk 里，是 ramdisk 的一部分**：
- 第一次运行的 init 是 ramdisk 里的那个，后面会把它挂载到 `/system/bin/init`。
- 内核启动完 init 后，**不再接管**，后续全由 init 负责。

**init 干的 7 件事**：
1. 挂载分区：`/system`、`/vendor`、`/data`
2. 加载 SELinux 策略
3. 创建 `/dev` 设备节点
4. 解析 `init.rc`（`/system/etc/init/*.rc`）
5. 启动属性服务 / 其它服务（`init.svc.*`）
6. 维护属性系统（`ro.*`、`persist.*`、`sys.*`）
7. **fork 出 zygote**

## 二、boot.img / init_boot.img / vendor_boot.img

| 镜像 | 内容 | 说明 |
|---|---|---|
| `boot.img` | 内核 + ramdisk（GKI 内核） | 启动主镜像 |
| `init_boot.img` | **通用 ramdisk** | Android 13 起，ramdisk 从 boot.img 里拆出来 |
| `vendor_boot.img` | **厂商 ramdisk** | vendor 侧的东西 |
| `Android.bp` / `Android.bp` 构建产物 | `boot.img`、`ramdisk.img` | 编译时的产物名 |

> 记：**boot.img = 内核 + ramdisk**；后来 ramdisk 拆成 `init_boot.img`（通用）+ `vendor_boot.img`（厂商）。

## 三、zygote：所有 Java 进程的祖先

| 项 | 值 |
|---|---|
| PID | 1831（示例） |
| PPID | 1（init） |
| 本质 | 一个已经启动好的 Android 进程，**所有 App 都是通过 fork 它来启动** |
| 装着什么 | ART 虚拟机、boot.art 和 boot.oat、一些 App 私有资源 |
| 产物 | framework.jar 编译成的 boot.art / boot.oat（热点预编译） |

**fork 的含义**（笔记特意强调）：
- fork **不是复制文件**，是复制「父进程的地址空间」。
- 平时**不复制**，写时才复制（copy-on-write）。
- 所以 zygote 被 fork 出来的子进程共享大部分内存页，启动很快。

**SE Linux 限制**：
- App 的进程需要 zygote 的权限才能被创建；
- 普通程序不能挂载（mount）或读某些目录，Android 用 SELinux 把「谁能干什么」写死。

## 四、ART / Dalvik / AOT / JIT

**编译器路径**：AOT（ahead-of-time，提前编译）vs JIT（just-in-time，运行时编译）。

| | Dalvik | ART 刚出（Android 4.4） | ART 混合（Android 7.0+） |
|---|---|---|---|
| 执行方式 | 解释器 + JIT | 解释 + AOT | 解释 + JIT + AOT |
| 特点 | 边解释边编译，运行慢，耗电 | 安装时编译，一次编到磁盘，启动快但占空间 | 热点用 JIT、冷代码用解释 |

**AOT / JIT 对比**：

| | AOT | JIT |
|---|---|---|
| 编译时机 | 安装时 / 启动前 | 运行时 |
| 特点 | 一次编译，启动快、占空间、编译时无法预知运行情况 | 运行中动态优化，编译结果精准，但耗电、编译不充分 |
| 缺点 | 安装慢、占用存储 | 运行时编译有开销 |

> 记忆：**ART 刚出是纯 AOT，Android 7.0 之后回归「解释 + AOT + JIT 混合」**，Google 提供的优化手段越来越聪明。

## 五、崩溃分级：App / HAL / 内核

| 崩溃对象 | 影响范围 | 说明 |
|---|---|---|
| **App 崩溃** | 只影响该进程 | 用户态的进程，内核可以结束它；桌面还在 |
| **HAL 服务崩溃** | 影响依赖它的功能 | HAL 在用户态，内核能结束它，不会拖垮整机 |
| **内核态崩溃（panic）** | **整机黑屏重启** | 内核态一旦坏了，整个系统无法运行 |

**panic**：
- 内核 panic 是内核错误，与调度、内存、中断管理处在同一特权级。
- 一旦出问题，内核自己也无法继续运行，只能重启。
- 内核限制「不能乱来」，跟用户态的 HAL 不同。

## 六、启动链路一条线

```
内核启动
 ↓ 挂载 ramdisk，执行 /init
init（PID 1）：挂载分区 → SELinux → 设备节点 → init.rc → 服务
 ↓ fork
zygote（PID 1831）：ART 虚拟机 + boot.art/boot.oat
 ↓ fork
App 进程（每个 App 一个进程）
```

## 七、关键文件速查

| 路径 | 说明 |
|---|---|
| `/system/bin/init` | init 可执行文件 |
| `/system/etc/init/*.rc`、`/system/etc/init.rc` | init 的配置文件 |
| `boot.art`、`boot.oat` | 预编译的 framework 代码 |
| `/data/misc/...` | 属性与服务运行数据 |

## 小结（背诵用）

- init 是第一个用户态进程（PID 1、PPID 0），ramdisk 里的那个启动，之后系统都由它建立。
- init 七件事：挂分区、SELinux、设备节点、init.rc、服务、属性、fork zygote。
- zygote（PID 1831）是所有 App 的祖先，fork 是复制地址空间（写时复制）。
- boot.img = 内核 + ramdisk；init_boot.img（通用）与 vendor_boot.img（厂商）拆开。
- Dalvik（解释+JIT）→ ART 纯 AOT → Android 7.0+ 混合（解释+JIT+AOT）。
- 崩溃分级：App / HAL 崩只影响自己，内核 panic 会整机黑屏重启。
