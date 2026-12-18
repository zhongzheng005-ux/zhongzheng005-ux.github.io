---
title: "怎么判断一个 APK 是哪种混合框架：uni / Cordova / RN / Flutter / Weex / 原生对照表"
date: 2026-12-18 17:46:00
description: "一张表判断 APK 用的是 uni / Cordova / React Native / Flutter / Weex 还是原生：看 assets 标志文件、lib 里 .so、dex 包名。"
tags: ["uni-app", "Cordova", "React Native", "Flutter", "Weex"]
categories: ["逆向工程"]
---
## 一句话判据

**不看包名不看图标，只看 `assets/` 里的标志文件和 `lib/` 里的 `.so` 名字；每个框架有 1–2 个「只此一家」的文件。**

## 对照表（一列一列对）

| 框架 | 标志文件 / 目录 | 标志 .so / 类 | 业务代码在哪 |
|---|---|---|---|
| **uni-app**（DCloud） | `assets/__UNI__*.wgt`（或 `assets/apps/<__UNI__>/www/app-service.js`、`uni-jsframework.js`、`uni-jsframework-vue3.js`） | `io.dcloud.*` 类；`libdcloudhelper.so` 等 | `.wgt` 里的 `app-service.js` |
| **Cordova / Capacitor** | `assets/www/` + `cordova.js` + `cordova_plugins.js`；Capacitor 是 `assets/public/` + `capacitor.config.json` | `org.apache.cordova.*` 类 | `www/` 里的 JS |
| **React Native** | `assets/index.android.bundle`（或 `index.android.bundle` 在 assets/） | `libreactnativejni.so`、`libhermes.so`、`libjsc.so`（Hermes 引擎） | `index.android.bundle`（JS bundle） |
| **Flutter** | `assets/flutter_assets/`（里面有 `kernel_blob.bin`、`isolate_snapshot_data`） | `libflutter.so`，以及 AOT 编译后的 `libapp.so` | `libapp.so`（Dart AOT，逆向难） |
| **Weex**（阿里） | `assets/` 下 `.we` / `weex` 相关文件 | `com.taobao.weex.*` 类、`libweexcore.so` | JS（可能打进 dex 或 assets） |
| **小程序容器** | `assets/nebulaPreset/` 等容器包（如 mPaaS） | `com.alibaba.ariver.*` / `com.alipay.mobile.nebula.*` 类 | 容器里的 zip 包 |
| **原生（纯 Java/Kotlin）** | assets 里基本没 JS 业务包 | 没有上面这些框架 .so | DEX 里（可能加壳，见 VMP 篇） |

## 怎么快速判（30 秒三步）

1. `unzip -l app.apk | grep -iE 'wgt|flutter|reactnative|hermes|cordova|index.android.bundle|app-service'` —— 一次看全。
2. 对 `lib/` 看 `.so`：`libflutter.so` → Flutter；`libhermes.so`/`libreactnativejni.so` → RN；`libdcloud*` → uni。
3. 对 `classes.dex` 看包名：`io.dcloud` / `org.apache.cordova` / `com.facebook.react` / `com.taobao.weex`。

## 容易误判的点

- **多个框架共存**：一个 APK 里可以同时有 Flutter 页面 + uni 子包（内嵌 H5/小程序）；先确认业务主页面在哪，再定主框架。
- **`libapp.so` 不是 Flutter 的唯一证据**：Flutter 一定有 `libflutter.so`，单有 `libapp.so` 可能是其他 APP 的库。
- **加固壳盖在哪个框架上**：加固（乐固/易盾/VMP）只改 DEX 和 .so，`assets/` 里的框架特征基本不动 → **加固了也能先判框架**。
- **RN 的 bundle 可能改名**：真正判断要看 `.so` 或 `com.facebook.react` 类。

相关篇：《uni-app 的 .wgt 包：怎么判、怎么排除、里面看什么》《怎么判断一个 APK 是不是 uni-app》
