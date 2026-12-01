---
title: "AVB 不是\"验一次签\"：两个动作、四种颜色、一个 EIO"
date: 2026-12-01 13:55:00
description: "AVB 到底是\"验什么\"、\"验不过会怎样\"、\"解 BL 锁到底改了什么\"——三个问题连起来才知道系统分区为什么只能读。这篇把 AVB 拆成两个动作、四种颜色和 veritymode 的真实语义。"
tags: ["Android", "系统底层"]
categories: ["系统底层"]
---
我一直把 AVB 当成一件事："开机验个签"。实际上它是**两个动作**，而且第二个动作里还分两条完全不同的路径。这一篇补三个问题：AVB 到底验什么、验不过会怎样、解 BL 锁改的是什么。

## 一、AVB 是两个动作，不是一个

| # | 动作 | 碰什么 | 谁做 |
|---|---|---|---|
| ① | **验 vbmeta 的签名** | **只碰 vbmeta 一个分区** | bootloader |
| ② | **按清单核内容** | 各个分区（boot / system / vendor…） | bootloader + 内核 |

**①验签**：vbmeta 里有 header + 签名值。bootloader 拿"烧在 eFuse / OTP 里的 OEM 公钥哈希"去核对签名用的私钥是不是 OEM 的。

> 反过来说：**信任根不可改，可改的是"验签这段代码"和"被验的内容"。**

**②核内容**：vbmeta 里是一张清单（描述符数组），逐个分区说明"它应该长什么样"。清单**不存分区内容**，只存指纹。分两种：

| 描述符类型 | 用在哪些分区 | bootloader 做什么 |
|---|---|---|
| **hash descriptor** | `boot` / `dtbo` / `init_boot` | **把整个分区全读一遍、全算 SHA-256**，和清单里的值比 |
| **hashtree descriptor** | `system` / `vendor` / `product` | **什么都不算**，只把清单里的 `root_digest`（32 字节）**交给内核** |

**为什么分两种**：`boot` 只有几十 MB，全读全算几百毫秒，能接受；`system` 有几个 GB，开机全读一遍用户要等半分钟。所以大分区改用"边用边验"。

## 二、哈希树：一层压 128 倍

`system` 用树，不是"整块算一个哈希"：

```
数据块 4 KB 一块
  ↓ 每块算 SHA-256（32 字节）
32 B × 128 = 4096 B  → 拼成一块，再算 SHA-256
  ↓ 再拼再算 …
  ↓ 直到只剩一个 32 字节 = root_digest
```

`4096 ÷ 32 = 128`——**一层压缩 128 倍**。1 GB 的分区，4 层就到根。

> **不是"一个哈希再算一个哈希"**（那样退化成一条直线，等于没压缩），而是**把 128 个哈希拼成一块再算**。

读某一块时：内核读它 → 算哈希 → 和上一层里对应的那 32 字节比 → 不对就报错。改一个字节，整条路径上的哈希全变，但**没被读到的其他块不受影响**——这就是"边用边验"。

## 三、四色：分界线是"能不能证明被改过"

`getprop ro.boot.verifiedbootstate`：

| 值 | 状态 | 含义 |
|---|---|---|
| `green` | 上锁，全对 | 官方系统 |
| `yellow` | 上锁，但用户自签密钥 | 自己签的，系统认 |
| `orange` | **已解锁** | 显示警告后照常启动 |
| `red` | **验不过** | **默认拒绝启动** |

**分界线不是"有没有被改过"，是"能不能证明被改过"。** 解锁后验签结果被忽略，所以是 orange 而不是 red。

## 四、veritymode=enforcing 的真实语义

很多人以为 `veritymode=enforcing` 是"检查一下，有问题记日志"。**不是。**

验不过时：

```
读 /system/xxx  →  dm-verity 发现哈希不对
                →  返回 EIO（errno 5）
                →  进程看到的是"这个文件读不出来"
```

**是"这块读不出来"，不是"无事发生"。** 只记日志的是另一个值 `logging`。

这也解释了为什么 `/system` 写不进时挂载直接失败：dm 设备本身是只读的，`mount -o rw,remount /` 会报

```
'/dev/block/dm-2' is read-only
```

## 五、解 BL 锁 = 改标志位，不是改 BL 代码

这点最容易搞反。

- **BL 代码**：写死在引导分区
- **信任根**（eFuse / OTP 里的 OEM 公钥哈希）：写死在芯片里，一次性
- **锁状态**：存在**可写分区**里（通常在 `devinfo`）

`fastboot flashing unlock` 做的事是：把 `locked` 从 `1` 写成 `0`，把 `verifiedbootstate` 变成 `orange`，并**强制清空 `/data`**（防数据被带走）。

## 六、解锁 ≠ 关 verity（这是我的一个坑）

我以为解了锁就"想刷什么刷什么"。**不是。** 解锁只是让 bootloader 不再拒绝启动，`dm-verity` 依然在验。要真正改系统分区，还得：

```
fastboot --disable-verity --disable-verification flash vbmeta vbmeta.img
```

这一步改的是 vbmeta header 里的 `flags`（`HASHTREE_DISABLED` / `VERIFICATION_DISABLED` 两个位）。

## 七、为什么这套知识值得知道（但不必深挖）

我一开始想顺着把启动链每个字节都啃一遍，后来判断：**对抓包和判层，90% 用不上。** 只需要能回答三个问题：

1. **为什么 `/system` 写不进** → dm-verity 在 enforcing，返回 EIO
2. **为什么解锁后不是全绿** → 解锁只是改标志位，verity 照样在验
3. **为什么有些 App 拒服务** → 它们读 `verifiedbootstate` / `veritymode` 做环境判定

知道这三条就够用了。再往下的矿（PBL、SBL、TEE、每级用什么算法）属于另一个方向，不在抓包主线里。
