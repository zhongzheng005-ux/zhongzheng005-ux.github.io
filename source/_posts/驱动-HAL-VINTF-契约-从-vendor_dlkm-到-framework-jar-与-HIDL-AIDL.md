---
title: "驱动 · HAL · VINTF 契约：从 /vendor_dlkm 到 framework.jar 与 HIDL/AIDL"
date: 2026-12-18 00:30:00
description: "整理手写笔记：/vendor_dlkm 与驱动模块、.ko 与 vermagic、内核态/用户态、framework 三件套、App 调硬件的完整链路、VINTF 契约、HIDL 与 AIDL。"
tags: ["Android", "系统底层", "驱动", "HAL", "VINTF", "AIDL", "HIDL", "framework", "内核模块", "Binder"]
categories: ["系统底层"]
---
## 一、驱动在哪里：/vendor_dlkm 与 /vendor/lib/modules

- 驱动**真身**在 `/vendor_dlkm/lib/modules/`（Android 12 之后收编 vendor 模块的新分区）。
- `/vendor/lib/modules` 上是**软链接**（symlink），指向上面的真身。
- 不在 `/system/lib/modules`（这是 AOSP 通用模块区，不要混）。
- **这样做的理由**：驱动与 vendor 分区绑定，更新驱动可以走 OTA，厂商不用每次重新编译整个系统。

## 二、.ko、vermagic 与加载进内核

| 项 | 说明 |
|---|---|
| `.ko` | Kernel Object，内核模块文件，一个文件可导出多个模块 |
| 加载方式 | 加载后便常驻内核 |
| **vermagic** | 每个 `.ko` 文件头部都带，写明「我是给哪个内核版本编译的」——版本对不上就不能加载，防止内核模块与内核不匹配 |
| 与 `.so` 的区别 | `.ko` 跑在内核态，`.so` 跑在用户态 |

## 三、内核态 vs 用户态：驱动 vs HAL

| | 内核态（驱动） | 用户态（HAL） |
|---|---|---|
| 权限 | 可以控制硬件和特权指令 | 只能控制自己的内存 |
| 能力 | 读写内存地址、读写寄存器、等中断 | 通过驱动/接口去操作 |
| 角色 | 直接操作硬件的代码 | 把硬件能力包装成软件接口给上层 |

**HAL 存在的理由**：内核里的 panic 不好处理。所以把「怎么用硬件」的复杂逻辑放到用户态做（硬件的初始化、参数组合、管状态机、决定「这次曝光值多少」），最后把「物理操作」交回给驱动，驱动才是真正碰硬件的代码。

> 记：**驱动是内核态**（有特权、能碰寄存器），**HAL 是用户态**（只能通过驱动间接操作）。HAL 层和内核层被有意分开，就是为了避免内核出问题时把整机带崩。

**CPU 只会三件事**：
1. 读写内存地址
2. 读写寄存器
3. 等中断
> DMA 除外（见第 3 篇）。

## 四、framework 的「三件套」

| 文件 | 职责 | 关键点 |
|---|---|---|
| `framework.jar` | 核心框架 API 的实现 | 里面有 `Activity`、`Toast`、`Context` 这些；被加载进每个 App 进程 |
| `services.jar` | 系统服务实现 | 里面有 `AMS`、`WMS`、`PMS`，被加载进 `system_server` 进程 |
| `framework-res.jar` | 系统资源 | 字符串、图标、布局、主题等，Android 自带的资源 |

**framework.jar 的设计约定**：系统服务提供「操作系统级的能力」（调度、内存、权限、文件系统）；`framework.jar` 让 App 用标准 API 调用，App 不用自己实现。

**为什么需要 framework**：Java 代码想操作硬件，必须走系统提供的接口；`framework.jar` 就是这一层「标准接口」。如果没有它，每个 App 都得自己直接操作硬件，相当于要求每个 App 都拿到 root 权限、能监控全局 —— 显然不行。

## 五、一次完整的调用链：App 想要硬件

```
App
 ↓
framework.jar
 ↓
内核的 binder 驱动（/dev/binder）
 ↓
system_server
 ↓
HAL 接口
 ↓
内核 binder 驱动
 ↓
HAL 服务进程
 ↓
驱动 .ko
 ↓
硬件
```

> 链路里两次经过 binder 驱动：`App → system_server`，以及 `system_server → HAL 服务`（走 `/dev/hwbinder`，同一份驱动不同节点）。这条链是第 3 篇的详版。

## 六、VINTF 契约：manifest 与 compatibility_matrix

**VINTF = Vendor Interface**，Android 8.0 引入的「厂商接口」约定。

| 构件 | 归属 | 作用 |
|---|---|---|
| `manifest.xml` | vendor / 设备侧 | 声明「我提供了哪些 HAL 接口、哪个版本」 |
| `compatibility_matrix.xml` | system 侧 | 声明「系统需要 vendor 提供哪些 HAL、哪些版本」 |

**开机时系统会核对**：`system` 需要什么，`vendor` 有什么；对不上，**HAL 就不启动**（或设备起不来）。

- 两者**互相编译，编译时不知道对方的代码**，只在运行时通过接口和契约对接。
- 所以 VINTF **不是库、不是协议、不是框架，只是一次检查**（一次匹配）。
- 目录：`/vendor/etc/vintf/` 下放 manifest，`/system/etc/vintf/` 下放 compatibility_matrix。

## 七、HIDL vs AIDL

| | HIDL | AIDL |
|---|---|---|
| 定位 | 上一代（Android 8.0–11），为 HAL 设计 | 新一代，Android 11 起 HAL 也改用 AIDL |
| 接口标记 | `.hal` 文件 | `.aidl` 文件 |
| 通信 | 用于 hwbinder 通信 | 用于各种 binder 通信 |

**切换原因**（笔记总结的三条）：
1. AIDL 开发早就成熟；
2. HIDL 跟开发脱节；
3. Android 11 起 Google 明确倾向 AIDL for HAL。

> 现在新写 HAL 用 AIDL；老设备仍有 HIDL 残留。

## 八、HAL 相关路径速查

| 路径 | 内容 |
|---|---|
| `/vendor/lib/modules` → `/vendor_dlkm/lib/modules` | 驱动模块 |
| `/vendor/lib64/hw`（或 `lib/hw`） | HAL 实现 `.so` |
| `/etc/vintf/` | 接口 manifest / matrix |
| `/vendor/bin/hw` | HAL 服务可执行文件 |

## 小结（背诵用）

- 驱动真身在 `/vendor_dlkm/lib/modules`，`/vendor/lib/modules` 是软链接；不在 `/system/lib/modules`。
- `.ko` 带 `vermagic`，版本不匹配加载不上；`.ko` 是内核态，`.so` 是用户态。
- 驱动 = 内核态（能碰寄存器）；HAL = 用户态（只调驱动）。
- CPU 只会读内存、读寄存器、等中断；DMA 是例外。
- `framework.jar`（App 用）、`services.jar`（system_server 用）、`framework-res.jar`（系统资源）。
- VINTF 是「一次开机检查」，不是库：manifest 对 compatibility_matrix。
- HIDL（旧）→ AIDL（新），换的原因是 AIDL 成熟、HIDL 脱节、Google 明确倾向 AIDL for HAL。
