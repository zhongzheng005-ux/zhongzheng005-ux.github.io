---
title: "怎么判断一个 APK 是不是 uni-app：特征、什么情况下是、什么情况是误会"
date: 2026-12-18 17:45:00
description: "怎么判断一个 APK 是不是 uni-app：认哪些文件、什么情况下是、什么情况下看到 uni 特征其实只是子包或框架运行时。"
tags: ["uni-app"]
categories: ["逆向工程"]
---
## 一句话判据

**看 APK 的 `assets/` 目录里有没有 `__UNI__*.wgt` + `uni-jsframework.js`，有就是 uni-app 壳；再看最外层 `classes.dex` 里有没有 uni 的 Application / Activity 类。**

## 特征（看到任意一条就先怀疑，看到两条基本确认）

| 看到什么 | 在哪 | 说明 |
|---|---|---|
| `assets/__UNI__XXXXXXX.wgt` | 解 APK 后 `assets/` | uni-app 自己的 zip 业务包，里面的 `manifest.json` 有 `"id": "__UNI__XXXXXXX"` 和 `"plus"` 节点 |
| `assets/uni-jsframework.js` / `uni-jsframework-vue3.js` | `assets/` | uni-app 框架运行时（正文是 base64，不是业务代码） |
| `assets/apps/<__UNI__XX>/www/` | `assets/` | 离线打包的另一种形态：app-service.js 直接在 assets 下，不压成 .wgt |
| `classes.dex` 里 `io.dcloud.`、`uni.UNI*`、`com.taobao.weex` 后缀类 | 反编译 DEX | DCloud 的运行时类名 |

## 什么情况下会是 uni-app

- 用 HBuilderX「云打包 / 离线打包」出的 Android 包：`assets/` 里一定带 `__UNI__*.wgt` 或 `app-service.js`。
- 如果只看到 `__UNI__*.wgt` 但**没有** `uni-jsframework*.js` → 是更老的 HBuilder / 离线打包版本。
- 注意区分：`uni-jsframework.js` 只是框架运行时，**业务代码在 .wgt 里的 app-service.js**，别把它当业务。

## 什么情况下「看到 uni 特征」但不算 uni 项目

- **它是别的框架/模块里带的 uni 子包**：本案里有两个 wgt —— `__UNI__AA068AD.wgt`（7.9MB，主业务）和 `__UNI__EBA5DD5.wgt`（779KB，manifest.name=环信，里面 59 处 easemob / 25 处 easemob.com → 只是 IM 聊天模块）。
- **uni-app 做了原生插件**：`assets/` 同时出现 `libs/*.so` 或 `uni-app` 的 aar，但业务仍在 wgt 里；原生插件不能说明它是原生 App。
- **反例（不是 uni）**：只有 `www/` + `cordova.js` 是 Cordova；`libflutter.so` + `assets/flutter_assets` 是 Flutter；`index.android.bundle` 是 React Native。

## 判完下一步

1. 解 `.wgt`（它本身就是标准 ZIP）→ `app-service.js` 是压成一行的 webpack bundle，用 `split` 按行/按接口搜。
2. `manifest.json` 的 `name` / `version` / `appid` 就是 App 名和 uni 版本；`plus` 里能看权限。
3. 接口找法：搜域名关键字（`casUrl` / `messageUrl` / `taskUrl`），再看 `app-service.js` 里该域名第一次被使用的地方。

相关篇：《uni-app 的 .wgt 包：怎么判、怎么排除、里面看什么》（具体解包实操）
