---
title: "AAB 与 APK：切包、签名、Play Integrity 与 GMS"
date: 2026-12-18 02:50:00
description: "手写笔记整理：AAB 与 APK 的区别、apksigner/bundletool 分工、国内为何用不了 AAB、Play App Signing 两把钥匙、Play Integrity、split/universal 两种模式、ABI 与 API、GMS 三大核心包。"
tags: ["Android", "AAB", "APK", "Play App Signing", "Play Integrity", "split", "universal", "bundletool", "apksigner", "系统底层", "resources.arsc", "resources.pb", "GMS", "protobuf", "Google", "防改包"]
categories: ["加密与算法"]
---
国内做安卓的人大多绕开了 AAB（Android App Bundle）。这一篇把 AAB 和 APK 的差别、`apksigner` / `bundletool` 的分工、Play App Signing 的两把钥匙、Play Integrity、split 与 universal 两种模式，以及 ABI / API / GMS 这几个绕不开的名词讲清楚。

## 一、AAB 到底是什么

- **AAB**（Android App Bundle）是**上传格式，不是安装格式**。
- 传统 APK：把**所有可能的资源**（所有屏幕密度、所有语言、所有 CPU 架构）都塞进去，手机下载下来一大半用不到。
- AAB：把**所有可能**都上传，商店在**下载前**挑出这台设备真正用得上的那部分来切。

| | AAB | APK |
|---|---|---|
| 给谁 | 商店服务器 | 手机 |
| 谁切包 | 商店服务器 | 手机安装器自己挑 |
| 资源表 | `resources.pb`（protobuf） | `resources.arsc` |
| 谁用资源表 | 商店服务器打包时用 | 手机安装器用 |
| 4K 对齐 | 不需要 | 需要（mmap） |
| 工具 | 只有 bundletool 能看 | aapt2 能看 |
| 签名 | AAB 没有 META-INF 签名；切出来的 APK 才有 | APK 自带签名 |

> AAB 本身**不增加任何保护**，不加密、不混淆。所谓“间接防护”只是“拿到的是 split 包、改多了会掉线”。

## 二、AAB 不是安全的直接论据

“改成 AAB 就安全了”是错的。AAB 不加密、不混淆，你也还是能解出资源表——只是资源表从 `arsc` 变成了 `pb`（protobuf），`arsc` 那套工具不管用了。

## 三、两个工具：apksigner vs bundletool

| | apksigner | bundletool |
|---|---|---|
| 来自 | Google build-tools 自带 | Google 单独开源的库 |
| 干什么 | **只认 APK**：签名 + 验签 | **AAB ↔ APK 之间所有搬运**，认 AAB 和 .apks |
| 依赖 | build-tools | gradle 插件也要依赖它 |

## 四、为什么国内用不了 AAB

1. **分发渠道**：浏览器下载、微信 / QQ 直传、网盘分享——AAB 到手机**装不了**（连签名都没有）。
2. **渠道包**：国内按渠道各出一个 APK（应用宝版 / 华为版 / 小米版），按渠道统计、结算。AAB 一份包发所有渠道，把体系摧毁。
3. **分发端不在开发者手里**：国内商店（华为 / 小米 / OPPO）各搞一套，没有共同标准；Google 有 Play 商店 + Play 客户端统一。
4. **审核要完整包**：国内商店审核要拿到最终用户装的那个包来跑 / 扫；AAB 是原料不是成品。
5. **没有 GMS**：没有 Play 切包客户端来执行那套协议。
6. **没强制力**：Google 从 2021 年起要求新应用必须 AAB，国内没有这个强制。

## 五、签名：APK 时代 vs AAB 时代

### APK 时代

```
生成 keystore → 用它签 APK → 上传 → 商店原样保存
```
你的 keystore 就是最终签名密钥，**丢了 App 就废了**。

### AAB 时代：两把钥匙

```
生成上传密钥 → 签 AAB → 上传
→ Google 用 App signing key 重新签每一个切出来的 APK
```

文读：
- **上传密钥**：你的。证明 AAB 是你传的，丢了可以申请重置。
- **App signing key**：Google 手里的。签最终下发的 APK，**丢了 App 报废**，你也拿不到它的私钥。

手机上装到的那个 APK，签名是 **Google 的**，不是你的。

## 六、Play Integrity：为什么改包在 Google 那边无解

```
AAB → Google 重签 → Google 服务器有官方签名记录
App 调 Play Integrity API（走 GMS）
  → GMS 收集：包名 / 包签名 / 安装来源 / 设备指纹
  → Google 比对
  → 签名不匹配 → PLAY_RECOGNIZED = false
```

判定依据在 **Google 服务器**上，本机改不了。这是 AAB 时代唯一“实打实”的防改包能力。

**从手机 pull 出来的多个 APK 是 split 包**，`manifest` 里 `required splitTypes` 顺着能把它们凑齐。

## 七、split 与 universal 两种模式

| | split（默认） | universal |
|---|---|---|
| 产物 | N 个 APK + `toc.pb` | 1 个 `universal.apk` |
| 能不能单独装 | 每个是标准 APK 但**残缺**，要 `install-multiple` | 双击 / `adb install` 能装 |
| 资源表 | 已按档切 | `resources.arsc` 已合 |
| 装哪几个 | 设备描述（4 字段）由商店决定 | 不切，全给 |
| 签名 | 每个 split 各签一份（各 4096B，各自填充） | 只签一份（4096B） |

## 八、ABI vs API

| | API | ABI |
|---|---|---|
| 管哪一层 | **源码层**（提供什么名、几个参数） | **二进制层**（机器码怎么编码、寄存器怎么用） |
| 是什么 | 编程接口 | Application Binary Interface |

ABI 规定：**指令集、数据宽度、调用约定、系统调用号**。

一个 `.so` 只在一个 ABI 上跑：

| ABI | 架构 |
|---|---|
| `arm64-v8a` | ARM64（现代手机主流） |
| `armeabi-v7a` | ARM32 |
| `x86` / `x86_64` | Intel / AMD（模拟器） |
| `mips` | 已淘汰 |

## 九、GMS 是什么

**GMS（Google Mobile Services）**= 谷歌移动服务，不是“一个程序”，是**一整套应用 + 后台服务 + API 的集合**。三大核心包：

| 包名 | 是什么 |
|---|---|
| `com.google.android.gms` | Google Play Services，**大脑**，各种 API |
| `com.google.android.gsf` | Google Services Framework，最底层的框架 |
| `com.android.vending` | Google Play Store，商店本体 |

提供：Google 账号登录、地图、推送（FCM）、应用内购、Play Integrity、定位。

**API 不在 AOSP 里**：AOSP 是开源那一部分，GMS 是 Google 闭源加的一层。

## 小结（背诵用）

- AAB 是上传格式、不是安装格式；商店在下载前切；APK 是最终用户装的那个。
- AAB 不加密不混淆，不增加保护；“改 AAB 就安全”是错的。
- `apksigner` 只认 APK；`bundletool` 管 AAB ↔ APK 的全部搬运。
- 国内用不了 AAB：渠道包、审核要完整包、没有 GMS / Play 客户端、没有强制力。
- AAB 时代两把钥匙：上传密钥（你的）+ App signing key（Google 的）。
- Play Integrity：判定在 Google 服务器，改包无解。
- split 模式 N 个残缺 APK 要 `install-multiple`；universal 模式 1 个完整 APK。
- ABI 管二进制层，API 管源码层；`arm64-v8a` 是主流。
- GMS = gms + gsf + vending 三大包 + 一整套闭源服务。

