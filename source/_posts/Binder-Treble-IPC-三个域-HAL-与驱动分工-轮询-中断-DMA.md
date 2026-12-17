---
title: "Binder · Treble · IPC：三个域、HAL 与驱动分工、轮询/中断/DMA"
date: 2026-12-18 00:40:00
description: "整理手写笔记：binder 三域、Treble 前后隔离、SELinux、HAL 与驱动分工、轮询/中断/DMA、service manager 与 handle、system_server 线程数。"
tags: ["Android", "系统底层", "Binder", "SELinux", "HAL", "中断", "驱动", "DMA", "Treble"]
categories: ["系统底层"]
---
## 一、Binder：Android 所有跨进程通信的底座

Binder 是内核里的一个驱动，Android 所有跨进程通信（IPC）都靠它搬运。它不控制硬件，也不直接碰硬件，只是「搬数据」。

## 二、三个域：binder / vndbinder / hwbinder

Android 8.0（Treble）之后，Binder 被切成三个逻辑域：

| 域 | 设备节点 | 谁用 | 用途 |
|---|---|---|---|
| binder | `/dev/binder` | App、system_server | 应用与系统框架通信 |
| vndbinder | `/dev/vndbinder` | vendor 进程之间 | vendor 内部通信 |
| hwbinder | `/dev/hwbinder` | system_server ↔ HAL | 系统与 HAL 通信（HIDL 走这里） |

**为什么要分三个域**：Treble 的核心是「system 和 vendor 解耦」。

- **Treble 之前**：全在一个 binder 域里。
  - 厂商代码和系统代码混在同一张服务表里。
  - 厂商任何一个服务出问题，会牵连整个系统（连锁反应）。
  - 没法知道哪个是系统的、哪个是厂商的（没有隔离）。
- **Treble 之后**：三个 binder 域 + 分区隔离（system/vendor）+ 文件层面分开。
  - IPC 层面分开（各走各的节点）。
  - SELinux 策略限制「谁只能连哪个节点」，权限层面做隔离。
  - 厂商代码和系统代码解耦。

## 三、SELinux：不是「有没有权限」，而是「你是谁」

SELinux 是一道「按身份分配权限的锁」：

- 不看你有木有权限，只看你是谁、能干什么。
- 每个进程都有身份标签，系统里**不允许**伪造/篡改标签。
- 所以 A 进程即使想读 B 的数据，没有标签授权也读不到。

## 四、HAL（用户态）vs 驱动（内核态）

| | HAL（用户态） | 驱动（内核态） |
|---|---|---|
| 角色 | **不直接**控制硬件，把硬件能力包装成接口 | 真正操作硬件 |
| 工作 | 硬件的初始化、参数组合、管状态机、决定策略 | 读写寄存器、处理中断、DMA |
| 运行位置 | 用户态进程（如 hal 服务） | 内核态 |
| 崩溃影响 | 只影响该 HAL 服务，系统还能起来 | 可能让整机 panic / 黑屏重启 |

**判断一个内核模块是不是驱动的依据**（笔记记的三条）：
1. 源码放在 `drivers/` 下；
2. 注册了设备节点；
3. 实现了那些「内核 → 硬件」的接口。

**内核 vs 驱动**（笔记的对照）：
- **内核**：提供「操作系统的核心能力」—— 调度、内存、权限、文件系统。
- **驱动**：提供「某类硬件的基本操作」，作为一个模块塞进内核。

## 五、通信方式：轮询、中断、DMA

| 方式 | 机制 | CPU 占用 | 说明 |
|---|---|---|---|
| **轮询（polling）** | CPU 亲自一遍遍查寄存器「好了没？」 | 高（CPU 占用 100%） | 简单但浪费 CPU |
| **中断（interrupt）** | 硬件通知 CPU，CPU 再去处理 | 低 | CPU 不用干等 |
| **DMA** | DMA 控制器自己搬数据，搬完发中断通知 CPU | 极低 | CPU 只下命令 + 等完成通知 |

**DMA 流程**：
```
DMA 命令 → CPU 下命令 → CPU 撤手
→ DMA 控制器自己搬 → 搬完发中断通知 CPU
```
CPU 占用接近 0，速度很快（只下命令 + 收完成通知）。

> 记：轮询是「不断盯着看」，中断是「有事叫我」，DMA 是「我派个帮手搬，搬完喊我」。

## 六、binder 补全：service manager 与 handle

**服务是怎么被找到的**：

```
HAL 服务启动
 ↓ 向 service manager 注册
service manager 给编号（handle）
 ↓
App 要 GPS
 ↓ 拿到 handle
App 拿着 handle 调进程（数据不经过 service manager）
```

要点：
- 服务总数很多，**我自己有 52 个**（跨进程通信的服务）。
- 有**两个**进程管理器：
  - 系统侧：`service_manager`（`/dev/binder`）
  - vendor 侧：`vndservicemanager`（`/dev/vndbinder`）
- service manager **只管登记/发号**，不负责转发数据。

**binder 做的事**：服务登记 → 给 handle → 调用方拿着 handle 直达目标进程。数据不经过 service manager，所以它不会成为瓶颈。

**system_server 的线程数**：
- `system_server` 固定的线程数约 **562**。
- 因为一个 binder 线程同一时刻只能服务一个调用，所以需要线程池。

## 七、相关路径与记录

| 路径 / 节点 | 说明 |
|---|---|
| `/dev/binder` | 应用与 framework |
| `/dev/vndbinder` | vendor 内部 |
| `/dev/hwbinder` | system ↔ HAL |
| `/dev/device-mapper`（dm-verity 用） | 块设备映射 |
| `system_server` | 核心系统服务进程 |

## 小结（背诵用）

- Binder 是内核驱动，所有跨进程通信都走它，它只管搬数据，不碰硬件。
- Treble 后分三个域：binder（App↔system_server）、vndbinder（vendor 内部）、hwbinder（system↔HAL）。
- Treble 前全在一个域、服务混在一张表、没有隔离；Treble 后域 + 分区 + 文件 + SELinux 四层隔离。
- SELinux 按身份授权，不看「有没有权限」而为「你是谁」。
- HAL 在用户态、驱动在内核态；驱动崩溃可能拖垮整机，HAL 崩溃只影响该服务。
- 轮询费 CPU、中断省 CPU、DMA 最省 CPU。
- service manager 只登记发号，数据不经过它，因此不是瓶颈。
