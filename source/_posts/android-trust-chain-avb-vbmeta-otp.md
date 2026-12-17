---
title: "Android 信任链：从 AVB 两步验证到 OTP 物理熔丝"
date: 2026-12-18 02:40:00
description: "手写笔记整理：Android 信任链——boot/boot.img、vbmeta、AVB 与 dm-verity 对比、AVB 两步验证、boot/init_boot/vendor_boot 分区由来、OTP/eFuse/Boot ROM、boot 为什么是信任链第一环。"
tags: ["加密与算法", "AVB", "vbmeta", "dm-verity", "Android", "bootloader", "eFuse", "OTP", "Boot ROM", "系统底层", "init_boot", "vendor_boot", "SELinux", "GKI", "kernel", "boot.img", "OEM公钥"]
categories: ["加密与算法"]
---
Android 的“信任”不是一次验签就结束的，它是一条从 **SoC 片上信任根** 一路走到 **内核 dm-verity** 的链子。这一篇把链子上的每一环拆开讲：bootloader 验什么、AVB 两步各干什么、vbmeta 里装了什么、boot 为什么被拆成三个分区、OTP 和 eFuse 又是什么。

## 一、先定位：Android 里的 kernel 是什么

- `android.xxx` 这类包是**应用框架层**的类，不是内核。
- Android 内核 = Linux Kernel 的变体，管的是**进程调度、内存管理、文件系统、网络栈、驱动、安全（SELinux）**。
- 内核的产物是 **boot.img**：Kernel（zImage / Image.gz-dtb）、ramdisk、内核模块。

**应用请求怎么走到内核**：

```
App → 应用框架（android.jar / framework.jar，declares 同名类让你编译通过）
     → native（.so）
     → HAL
     → 内核
```

> framework.jar 在你电脑上是个目录，能给你声明，但你不能把它拿来跑。

**bootloader 的工作**：验过 boot 之后，把 kernel + ramdisk 装进内存，然后跳转。

区分两个词：**boot 是分区，boot.img 是镜像**，镜像里装着 kernel、ramdisk、dtb（设备树）。

## 二、vbmeta 分区：信任的汇聚点

**vbmeta 分区**里装的是：boot 的哈希、system 的哈希、以及 system 的 dm-verity 根哈希（32 字节）。

它把 system 的 **dm-verity 根哈希交给内核**，内核运行时每次读块就顺着树验，对不上就返回 **EIO**。

## 三、AVB 和 dm-verity：不是一回事

| | AVB（Android Verified Boot） | dm-verity |
|---|---|---|
| 什么时候跑 | **开机 bootloader 阶段** | **运行时 Linux 内核** 的 device-mapper target |
| 验什么 | vbmeta 的签名 + 各分区的哈希 / 哈希树根 | 每 **4KB** 块验一次 |
| 失败怎么办 | 拒绝启动 / 红橙黄绿警告 | 返回 **EIO**（不是蓝屏） |
| 解锁 bootloader | 可关闭 | 仍可能 enforcing |

**AVB 的两步**：

1. **验 vbmeta 签名**：bootloader 里烧的 OEM 公钥，验 vbmeta.img 的 authentication block（RSA / EC 验签）→ 通过，就相信 auxiliary block（描述表里每个哈希）。
2. **拿清单核对实际分区哈希**：验的是分区自身的内容，不是分区里的签名。
   - 小分区（boot / dtbo / init_boot）：bootloader 亲自读全部，核 SHA-256 hash descriptor。
   - 大分区（system / vendor / product）：只把 hashtree 的 **root hash（32 字节）** 交给内核，运行时验证。

> 所以信任根是 **vbmeta 的签名**，不是每个分区的哈希——bootloader 里烧死的公钥在 fuses / ROM。

## 四、boot 为什么被拆成 boot / init_boot / vendor_boot

| 分区 | 装什么 | 从哪版开始 |
|---|---|---|
| boot | kernel + ramdisk | 一直有 |
| init_boot | 通用 ramdisk（Google GKI 方案拆出） | Android 13+ |
| vendor_boot | vendor ramdisk + vendor dtb | Android 11+ |

## 五、为什么 AVB 首要保护 boot

**boot 是内核**，改了它等于拿到整台设备的信任起点，能做四件事：

1. 关 SELinux（init 里 `setenforce`）；
2. 关 dm-verity；
3. init 阶段注入任意进程；
4. 直接读磁盘里的密钥。

它是信任链的**第一环**，所以必须是整条链上最先被验、也最不该被解锁的一环。

## 六、OTP、eFuse、Boot ROM

- **OTP（One-Time Programmable）**：一次性可编程，是一个**概念**，不是某个器件。
- **eFuse（电子熔丝）**：是 OTP 的一种实现。每个 bit 一根熔丝，写 1 就是烧断，**不可逆、不可回退**。
  - 存 OEM 公钥哈希（AVB 的信任根）、是否已解锁、是否回滚位数。
  - 位于 **SoC 内部**，物理层面改不了。
- **Mask ROM / Boot ROM**：厂家制造时固化进去的代码。
- **SoC（片上系统）**：CPU + GPU + 内存控制器 + ISP + 视频编解码 + I/O 控制器 + 看门狗。

## 小结（背诵用）

- boot 是分区，boot.img 是镜像，内含 kernel、ramdisk、dtb。
- vbmeta 装各分区哈希 + dm-verity 根哈希（32B），是信任汇聚点。
- AVB：bootloader 阶段验；dm-verity：内核运行时每 4KB 验。AVB 失败 → 拒绝启动/警告；dm-verity 失败 → EIO。
- AVB 两步：① 用烧在 bootloader/ROM 的 OEM 公钥验 vbmeta 签名；② 用清单核对分区哈希。信任根是 vbmeta 签名。
- boot / init_boot（13+）/ vendor_boot（11+）。
- boot 是内核，改它可关 SELinux、关 dm-verity、注入进程、读密钥。
- OTP 是概念，eFuse 是它的一种实现（烧断不可逆）；Boot ROM 是出厂固化。

