---
title: "抓包与 Certificate Pinning：四种实现与定位方法"
date: 2026-12-18 03:00:00
description: "手写笔记整理：.so 与 ELF 的关系、抓包三件套（mitmdump/mitmweb/mitmproxy）、Certificate Pinning 的四种实现方式，以及每种在 APK 里的定位方法。"
tags: ["抓包", "Certificate Pinning", "mitmproxy", "ELF", "so", "系统底层", "mitmdump", "mitmweb", "pin-set", "android"]
categories: ["加密与算法"]
---
抓包抓不到 HTTPS 流量，最常见的理由不是网络、也不是代理，而是 **Certificate Pinning**。这一篇讲三件事：`.so` 和 ELF 到底是什么关系、抓包工具了三件套、Pinning 的四种实现方式以及怎么在 APK 里定位它。

## 一、`.so` 与 ELF：不是一回事

- `.so` 必须在 **Linux 系内核**上才能用。
- **ELF** 的前四字节是 `7F 45 4C 46`。
- 格式标准就像一个**盒子**，Linux 系都用这个盒子——它**不是特定指向** Android。
- Android 直接用 Linux 那套，不一样的是**里面装的机器码**和**依赖的库**。
- 内核只按 ELF 头把程序装进内存，**不决定格式**。

**共享库**的意义：别的程序可以反复借用它的代码，**不是每个程序各存一份**。APK 里的 `.so` 也是共享库，只是“共享范围”变小了。

## 二、抓包三件套

| 工具 | 界面 | 什么时候用 |
|---|---|---|
| **mitmdump** | 纯终端逐行滚动 | 只想确认“有没有抓到 / 链路通不通” |
| **mitmweb** | 自动开浏览器 `127.0.0.1:8081` | 有完整列表，能点开看请求头 / 响应体 / 参数，能搜索过滤；要一条条判断是埋点还是业务时用 |
| **mitmproxy** | 终端交互式 TUI，键盘上下翻 | 没有图形界面时用 |

抓包时的过滤框填 `api.iqiyi.com` 这类域名，把无关流量筛掉。

## 三、Pinning 的四种实现方式

| # | 谁在验 | 标志物 | 代码在哪 |
|---|---|---|---|
| ① | **操作系统**（Android NSC 解析器） | `<pin-set>` | `res/xml/*.xml` |
| ② | **App 的 Java（OkHttp）** | `CertificatePinner` + `sha256/` | dex |
| ③ | **App 的 Java 自己写** | `TrustManager.checkServerTrusted` 里比证书 | dex |
| ④ | **native 层** | OpenSSL 回调之类 | `.so`（不一定） |

### ① 系统网络安全配置（NSC）

判断流程：在 App 的 **native 代码（C/C++）里搜 `networkSecurityConfig`**，拿到后面的值 → 去 `res/xml` 里找那个值对应的文件 → 看里面有没有 `<pin-set>`。没有 → ① 不存在。

`<pin-set>` 的 XML 形式：

```xml
<network-security-config>
  <domain-config>
    <domain>api.example.com</domain>
    <pin-set>
      <pin digest="SHA-256">...</pin>
    </pin-set>
  </domain-config>
</network-security-config>
```

注意：这个 XML 还限定了“用谁”（一个 NSC 文件就是一份名册）。前提是 system / user 两边只找到一个 `networkSecurityConfig`，不然每个都得看。

### ② OkHttp 的 CertificatePinner

代码在 **dex** 里，pin 值不一定在 dex 里。

**定位流程**：

1. 用 **Dex++** 打开所有 dex。
2. 搜字符串 **`CertificatePinner`**。
3. 逐个进去搜 **`sha256/`** 或 `sha1/`，以及 **`CertificatePinner$Builder;->add(`**：
   - 只有 `sha256/` → 有人在算或存 pin 值；
   - 只有 `Builder;->add` → 有人在加 pin；
   - 两者都有 → **确定配了 pin**；
   - 两者都没 → 没有 ②。
4. 缺了（比如只搜到一半）就再搜 `CertificatePinner$Builder` 上一层保险。

也可能搜不到 `sha256/` / `sha1/`：pin 值存在内存、被加密、或者值在 `.so` 里。

### ③ 自己写 TrustManager

③ 实现靠 App 代码，具体写法多样，**自带 CA 库也是它的一种**；严格来说 ③ 不属于 Pinning（Pinning 的前提是系统另有 CA 还在）。搜：`KeyStore.getInstance`、`TrustManagerFactory.init`、`.bks`。

### ④ native 层

不一定在 `.so`；`.so` 也不一定有 ④，可能只是网络库、没校验逻辑。dex 里也能写代码做比对，那功能上相当于 ③ 但属 Java 层。

**assets 的位置**：位于 `res` 和 `dex` 的空白区域——Java 用 `AssetManager` 读（算 ②③），native 用（算 ④）。

### 一个小结：找 Pinning 的顺序

1. 先看 NSC（搜 `networkSecurityConfig` → `res/xml` → `<pin-set>`）。
2. 再搜 dex 的 `CertificatePinner` + `sha256/` + `Builder;->add`。
3. 再搜 `TrustManager` / `KeyStore` / `.bks`。
4. 最后翻 `.so` 找 native 校验。

## 小结（背诵用）

- `.so` 是角色，ELF 是格式；Android 用的是 Linux 那套，机器码和依赖库另算。
- 抓包：mitmdump 快速确认链路、mitmweb 图形看列表、mitmproxy 终端 TUI。
- Pinning 四种：① 系统 NSC（`res/xml` 里 `<pin-set>`）；② OkHttp（`CertificatePinner` + `sha256/`）；③ 自写 TrustManager；④ native / OpenSSL。
- 找 ② 的口诀：搜 `CertificatePinner` → 看 `sha256/` 和 `CertificatePinner$Builder;->add` 两样有没有。
- pin 值不一定在 dex 里：可能加密、在内存、或在 `.so`。

