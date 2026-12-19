---
title: "文件格式与工具链：ELF、编码、dex/smali、JVM 与 ART"
date: 2026-12-18 01:00:00
description: "整理手写笔记：ELF 魔数与结构、BOM、DER/PEM、CRLF、DEFLATED、JAR/AAR、Java 到 dex/smali 编译链、JVM vs ART、axml 与 resources.arsc、Dalvik 虚拟机与指令集。"
tags: ["Android", "ELF", "DER", "PEM", "JVM", "ART", "编译原理", "smali", "dex", "BOM", "CRLF", "AXML", "d8", "Kotlin", "Dalvik", "AAR", "JAR", "resources.arsc", "DEFLATE"]
categories: ["系统底层"]
---
## 一、ELF：可执行文件的「档案袋」

**判定**：每个可执行文件和 `.so` 都是 ELF 格式，判据是**文件开头的 4 个字节魔数**：

```
7F 45 4C 46
```

| 字节 | 含义 |
|---|---|
| `7F` | DEL（固定） |
| `45` | 'E' |
| `4C` | 'L' |
| `46` | 'F' |

**ELF 里有什么**：可执行文件在磁盘上就是一串字节，ELF 相当于文件头上的「档案袋」，里面记着：

```
代码从字节 X 到 Y
数据从 A 到 B
入口在 Z
符号表、段表、重定位信息
```

把它加载进内存后，CPU 就按「入口在 Z」开始执行。

## 二、BOM：字节顺序标记

- BOM 是放在文件最开头的 3 个字节（UTF-8 下是 `EF BB BF`），告诉程序「这个文件是 UTF-8」。
- 文件开头是 BOM 时，程序按 UTF-8 解析；**不是 BOM 时按魔数/内容判断**，纯文本一般不带 BOM。
- 二进制格式（如 JPEG、PNG、ELF）**没有 BOM**：它们有自己的魔数。

> 记：**文本文件才谈 BOM，二进制文件靠魔数**。

## 三、DER 与 PEM

| | DER | PEM |
|---|---|---|
| 形态 | 二进制 | 文本 |
| 谁读 | 机器读 | 人读 / 文件交换 |
| 用途 | 证书、密钥的网络传输/TLS | 邮件、配置文件（Nginx 证书配置） |
| 编码 | 结构化二进制 | Base64(DER) + 头尾标记 |

**PEM 长这样**：

```
-----BEGIN CERTIFICATE-----
MIIF...Base64 的 DER 数据...
-----END CERTIFICATE-----
```

**为什么 DER 是二进制**：DER 是「标签 + 长度 + 值」的 TLV 编码，机器按预定长度读，天生就是二进制，不适合人眼。

## 四、CRLF：换行符

| 写法 | 平台 |
|---|---|
| `\r\n`（CRLF） | Windows |
| `\n`（LF） | Linux / Android |

- 传输时每一行的结尾多一个 `\r`，解析时要处理。
- 注意别把 CRLF 当成「一行两个换行」——`\r` 是回车，`\n` 是换行。

## 五、DEFLATED：ZIP 的压缩方法

ZIP 容器里每个文件条目的头部有一个字段 `compression method`：

| 值 | 含义 |
|---|---|
| `0` | STORE：不压缩，原样存 |
| `8` | DEFLATED：用 DEFLATE 压缩 |

- 一个 ZIP 里可以**混用**两种：有些文件压缩、有些不压缩。
- 解压时按这个字段选算法。

## 六、JAR 与 AAR：包装层级

```
zip
 └── JAR（Java 归档：装 .class 字节码）
      └── AAR（Android 归档：装 JAR + Manifest + res + R.txt + 混淆规则）
```

| | JAR | AAR |
|---|---|---|
| 给谁用 | JVM / Java 项目 | Gradle / Android 项目 |
| 内容 | 代码 + 清单（META-INF） | `JAR` + `Manifest` + `res` + `R.txt` + `proguard` 规则 |
| 本质 | 就是个 zip | zip 里套 Jar |

## 七、从源码到运行：Java/Kotlin 编译链路

```
Java / Kotlin 源码
 ↓ javac / kotlinc
Java 字节码（JVM 指令集）
 ↓ d8
 dex 文件（Dalvik 字节码，Android 用）
 ↓ bak smali（反汇编）
 smali 文本（人能读的 Dalvik 指令）
```

- **JVM 字节码** 是给 JVM 用的；**Dalvik 字节码** 是给 Android 用的。
- `d8` 负责把 Java 字节码转成 dex；`bak smali` 把 dex 反汇编成 smali 文本，便于逆向阅读。

## 八、JVM vs ART

| | JVM | ART |
|---|---|---|
| 装什么 | `.class`（Java 字节码） | `.dex`（Dalvik 字节码） |
| 魔数开头 | `CA FE BA BE` | 看 dex 头部魔数（`dex\n`） |
| 跑在哪 | PC / 服务器 | Android |
| 内存模型 | 栈式 | 寄存器式 |
| 使用者 | 开发者、PC | 手机 |

## 九、axml vs xml：资源编译

- 明文的 `.xml`（如 `AndroidManifest.xml`）在 APK 里被编译成 **AXML**（二进制 XML）。
- 编译时按资源类型分配 **资源 ID**；引用类的资源（如 `@string/xxx`、`@drawable/xxx`）在编译期解析成 ID。
- **常量/内联的**（直接写在代码里的）会被直接内联；**引用类型的**（跨文件引用）会先编译成 ID，在运行时再去 `resources.arsc` 里查。
- `resources.arsc` 里存的就是「资源 ID → 实际值」的映射表。

## 十、Dalvik 虚拟机 vs Dalvik 指令集

| | Dalvik 虚拟机 | Dalvik 指令集 |
|---|---|---|
| 状态 | **已停用**（Android 5.0 起被 ART 取代） | 仍在用（dex 里的字节码就是它） |
| 是什么 | 真正执行 dex 字节码的那套「运行时」 | 一套「指令怎么编码」的规范 |
| 关系 | 虚拟机是「执行者」 | 指令集是「语言规范」 |

> 重要：**换了虚拟机（Dalvik → ART），指令集没换**，`.dex` 里装的仍是 Dalvik 指令集。所以 ART 依然能直接加载老 `.dex`。

## 十一、总结速查表

| 对象 | 判据 / 要点 |
|---|---|
| ELF | 开头魔数 `7F 45 4C 46` |
| BOM | 文本文件开头的 `EF BB BF`（UTF-8） |
| DER / PEM | 二进制 / 文本（Base64 包一层） |
| CRLF | Windows 换行 `\r\n` |
| deflate | ZIP 压缩方法字段 8=DEFLATED, 0=STORE |
| JAR / AAR | JAR 是 zip；AAR 是 zip 里再套 JAR |
| JVM / ART | `.class` / `.dex`；栈式 / 寄存器式 |
| 编译链 | 源码 → javac/kotlinc → Java 字节码 → d8 → dex → smali |
| 资源 | 明文 xml → 二进制 AXML；`resources.arsc` 查 ID |

## 小结（背诵用）

- ELF 靠 `7F 45 4C 46` 魔数识别；BOM 只属于文本文件。
- DER 是二进制 TLV，PEM 是它的 Base64 文本外衣。
- CRLF 是 Windows 换行，Linux/Android 用 LF。
- ZIP 的 compression method：0=STORE 不压，8=DEFLATED 压缩。
- JAR（Java 用）→ AAR（Android 用，包着 JAR + res + Manifest + 规则）。
- Java/Kotlin → javac/kotlinc → Java 字节码 → d8 → dex → smali。
- Dalvik 虚拟机已停用，但 Dalvik 指令集还在用；ART 是执行 dex 的新运行时，寄存器式。
- xml 编译成 AXML，资源 ID 进 resources.arsc。
