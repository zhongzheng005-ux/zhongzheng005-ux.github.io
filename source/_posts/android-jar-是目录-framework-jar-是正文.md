---
title: "android.jar 是目录，framework.jar 是正文"
date: 2026-12-01 13:45:00
description: "电脑上编译 APK 用的 android.jar，手机上的 framework.jar，类名一模一样但一个是空壳桩、一个是真实现。这篇讲清桩的证据、为什么电脑上必须是桩，以及 NoSuchMethodError 为什么是版本不匹配而不是引错包。"
categories:
  - 逆向工程
  - 系统底层
tags: ["Android", "逆向工程", "排障实录"]
---
同一个类名，在电脑上和手机上，是两个性质完全不同的东西。我把这件事搞错了两轮，直到拿文件大小去算了一次账。

## 一、我原来的误会

我一直以为：电脑上编译用 `android.jar`，手机上跑的是 `framework.jar`，"这两个其实是一个东西吧"？

不是。它们是**同一套 API 的两个版本**，但内容性质完全不同。

|  | android.jar（电脑上） | framework.jar（设备上） |
|---|---|---|
| 类名、方法名、参数 | 完全一样 | 完全一样 |
| 方法体 | **空的**（`throw new RuntimeException("Stub!")`） | **真的实现** |
| 能跑吗 | 跑不了 | 能跑 |
| 类比 | **同一本书的目录** | **同一本书的正文** |

目录和正文不是"同一个东西"——它们描述同一本书，但一个能读、一个不能读。

## 二、桩（stub）的证据：41 KB 装不下一个 Activity

实测 `android.jar`：

```
文件大小        26,361,808 B   （约 25 MB）
条目总数        13,968
  res\           7,941        ← 系统资源
  android\       4,416        ← 框架类
  java\          1,231        ← java.* 的桩
  javax\           220
  org\             112
  dalvik\           21
```

再看单个类：

```
android/app/Activity.class
  文件大小      41,103 B
  文件头        ca fe ba be 00 00 00 34
                └─ 魔数 ──┘  └ major 52 ┘ = Java 8 字节码
  常量池        只有 689 项
```

一个真正的 `Activity` 有几万行代码、几百个方法。**41 KB 装不下。**

所以方法体必然是：

```java
throw new RuntimeException("Stub!");
```

**判据**：文件小到不合常理 + 常量池项数远小于方法数 ⇒ 必然是桩。

## 三、为什么电脑上必须是桩

两个原因，任意一个都足以决定：

1. **跑不了**：`Activity` 依赖 ART 运行时、Zygote、Binder 驱动、WindowManager。电脑上这四样一个都没有。给你真实现，你也跑不起来。
2. **会被打进 dex**：真实现如果放在 `-classpath` 上，`d8` 分不清"这是平台类还是我要打包的类"，会把整份框架代码打一次包进 APK ⇒ 安装报冲突，或者运行时 `NoSuchMethodError`。

**平台提供的类必须留在平台上。** 这是 Android 的硬规矩——`-classpath` 只是"查阅"，`--lib` 才是"别打包"。

## 四、不是一对一：三种对应关系

`android.jar` 里不只有 `android.*`，所以严格说是三对三：

| 电脑上的桩 | 设备上的真身 |
|---|---|
| `android.jar` 的 `android.*` | `framework.jar` |
| `android.jar` 的 `java.*` | libcore 的 `core-oj.jar` + `core-libart.jar` |
| `android.jar` 的 `res\` | `framework-res.apk` |

而且真正跑的还不是 `framework.jar` 这个 jar，而是 `/system/framework/oat/<arch>/*.odex`（预编译机器码）——那才解释了"为什么开源出来的源码不是设备上跑的那份"。

## 五、报错映射：NoSuchMethodError 是版本不匹配

记这一条就够了：

> **`NoSuchMethodError`（针对系统方法）= 你编译用的桩比设备上的实现新。**

不是"引错 jar"，不是"少了个依赖"。你编译时 `android.jar` 是 `android-34`，设备是 Android 12（API 31），你用了 API 34 才有的方法 ⇒ 编译通过、运行找不到。

**所以编译能过 ≠ 能跑**，这两件事验证的是两套东西。

## 六、它在哪一层

```
App（我写的代码）
  ↓
应用框架层（Java）      ← android.jar / framework.jar 在这里
  ↓
native（C/C++ 库）
  ↓
HAL
  ↓
内核
```

**它是应用框架层，不是内核。** 这个区分很重要：它解释了"为什么一个 Java 层的 jar 能管 WindowManager、电话、传感器"——因为框架层本身就要跨界调 native 和内核。

## 七、一句话

**编译看签名，运行看实现。** 说"两个 jar 是一个东西"，会害你在排 `NoSuchMethodError` 时找错方向。

