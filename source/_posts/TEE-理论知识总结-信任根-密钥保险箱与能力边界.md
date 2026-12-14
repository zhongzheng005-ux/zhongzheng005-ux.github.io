---
title: "TEE 理论知识总结：信任根、密钥保险箱与能力边界"
date: 2026-12-14 17:10:00
description: "TrustZone / KeyMint / Secure Enclave 是什么，TEE 保证什么、保证不了什么，密钥链怎么从 eFuse 到私钥 blob，AndroidKeyStore 为什么不等于硬件 TEE。"
tags: ["TEE", "TrustZone", "安全", "系统底层", "Android", "工具链"]
categories: ["系统底层"]
---
## 一句话定位

TEE（Trusted Execution Environment，可信执行环境）是**芯片里那一小块**：有独立的 CPU 执行模式、独立内存、独立存储。主系统就算被完全拿下，它也碰不到里面的私钥。

好比手机里还有一台更小、更封闭的电脑。你手机系统的 root 权限，在它眼里只是「外面」。

## 两个平台的名字

| | Android | iOS |
|---|---|---|
| TEE 实现 | TrustZone（ARM） | Secure Enclave（Apple 自研） |
| 提供密钥服务那部分 | KeyMint（旧称 Keymaster） | Secure Enclave 内建 API |
| 应用怎么调 | AndroidKeyStore（软件接口） | SecKeyCreateRandomKey / kSecAttrTokenIDSecureEnclave |
| 能拿到密钥字节吗 | 不能 | 不能 |

## 它是怎么隔离的（理论层）

- 硬件把世界切成 Normal World 和 Secure World，靠 CPU 的特权模式切换 + 内存控制器（如 ARM TrustZone 的 TZASC / TZPC）把 Secure 内存对普通世界不可见。
- 独立启动链：TEE OS 有自己的镜像与签名校验，主系统被篡改影响不到它的启动。
- 独立存储：密钥材料存在受保护的存储区（如 RPMB），带加密与回放保护。
- 安全世界有自己的可信应用（TA），KeyMint 就是预置的一个 TA，负责 key generate / sign / verify / decrypt 等操作。
- 主系统只能通过受限接口请求它做事，永远拿不到材料本身。

## 三把钥匙的链子

```
eFuse 里的根密钥（出厂烧死，改不了）
   ↓ 派生
KEK —— 存在 RPMB（受保护的回放保护存储区）
   ↓ 解密
App 的私钥 —— 加密成 blob 存在 /data 里，只有 TEE 能解
```

意义：私钥文件确实躺在普通文件系统里（可备份、可看到），但它是 blob，离开这块芯片就是一堆随机字节。所以「备份走了也没用」，同时「换手机就真的丢了」。

**重装 App 后 alias 相同，密钥不同**：代码里指定 `alias = "user_signing_key"`，重装后再用同名 alias 生成 —— 是一把全新的密钥。API 层面看不出区别，但出来的公钥完全不同。所以服务端的身份锚点必须是**公钥指纹 `spki_sha256`**，不能是 alias、也不能是设备 ID。

## TEE 保证什么（四条）

```
① 私钥不可导出   只能「用」，不能「读」
② 私钥不可迁移   换设备 / 重装，密钥带不走
③ 密钥与用途强绑定  生成时写死：只能 ECDSA 签名 / 只能 RSA 解密 / 每次必须用户认证
④ 可选：每次使用需用户在场  指纹 / 人脸解锁后才可签
```

第 ③ 条最容易被忽略，但它才是防滥用的关键 —— 一把只能签「金额 ≤ 100 元」的密钥，你就算能调用它也没法拿去签转账。

硬件密钥的四种能力边界：**生成**（芯片内产生，外部从没见过明文）/ **使用**（送进去，算完送出来）/ **销毁**（一次性抹掉）/ **认证**（部分实现能证明「这把密钥确实产生于某型号芯片的 TEE 内」）。四种能力里没有「导出」。这是设计，不是缺陷。

## TEE 保证不了什么（五条）

1. **不保证使用者是账号主人** —— 手机被解锁、App 被注入，攻击者拿着你的 App 照样能调你的私钥签名。TEE 挡的是「复制走」，不是「冒用」。
2. **不保证签的内容业务上合理** —— 它只保证「这段字节是这把私钥签的」。签 1 万还是签 1 块，TEE 不管 —— 除非生成密钥时就把用途限死。
3. **不保证服务端那张公钥表没被换** —— 私钥再安全，服务端把登记的公钥换成攻击者的，前面全白做。
4. **不保证 App 没被重打包** —— TEE 只跟「调用它的进程」打交道，不管这个进程是不是原版。
5. **不抗物理侧信道**（功耗 / 电磁 / 故障注入）—— 有真实攻击案例，只是成本高。它的对手是「拿着设备的人」，不是「远程攻击者」。

一句话：**TEE 把「密钥泄露」压到接近零，但对「冒用、业务逻辑、服务端信任」三类风险几乎没帮助。**

## AndroidKeyStore ≠ TEE

`AndroidKeyStore` 只是一个门面（Java / Kotlin 接口）。它背后的 `KeyMint` 实现可以放在 TEE 里，也可以放在软件里（`sw` 后端，比如模拟器、部分 ROM 的降级路径）。

**`AndroidKeyStore` 是接口名，TEE 是硬件能力。名字对得上，不等于私钥真在芯片里。**

怎么确认真进了 TEE：用 `KeyInfo` 看 security level —— `TrustedEnvironment`（TEE）或 `StrongBox`（独立安全芯片），而不是 `Software`。

三个层级：

| 层级 | 含义 |
|---|---|
| TrustedEnvironment | TEE，芯片内的安全世界 |
| StrongBox | 独立安全芯片（SE），比 TEE 隔离更彻底 |
| Software | 纯软件实现，只是接口可用，没有硬件保护 |

## 密钥授权：生成时写死约束

- `purposes`：`KeyProperties.PURPOSE_SIGN` 等，决定这把 key 能干什么，不能跨用途。
- 用户认证：`setUserAuthenticationRequired(true)` + `setUserAuthenticationValidityDurationSeconds`，解锁后可用的时间窗。
- 生物识别变化：`setInvalidatedByBiometricEnrollment(true)`，新录指纹后旧 key 失效。
- 不能导出：KeyStore 不提供私钥字节，只能返回 `Signature` / `Cipher` 对象供运算。

## 远程认证（attestation）

部分芯片能返回一份密钥证书链（attestation certificate chain），由厂商根证书签发，证书扩展里带设备安全等级、verified boot 状态、密钥属性等。服务端验到厂商根，才能证明「这把公钥确实出生在某型号芯片的 TEE 里，属性是这些」。

但注意：它证明的是「密钥的来源与属性」，不是「用的人是谁」。

## TEE 在 nonce 三层里的位置

回顾《nonce 与防重放》的三层：① 时间窗纯算术、② 验签用服务端重算或公钥验算、③ 查重写 Redis —— **都不需要 TEE**。TEE 在「生成 sign」那一步：它是签名这个动作的执行者，不是校验的一环。

换成非对称后：

```
客户端：canonical 拼好 → 送进 TEE → TEE 用私钥签 → 返回 signature（私钥从未离开芯片）
服务端：用事先登记的公钥验 signature
```

**TEE 与 nonce 正交**：nonce 管「这张票新不新鲜」，TEE 管「这张票是谁签的、私钥有没有泄出去」。两者可各自独立地加，不冲突。

## 什么时候值得上 TEE

| 场景 | 值得吗 | 理由 |
|---|---|---|
| 抗抵赖 | 是 | 只有它能让「私钥只存在于芯片」成为可陈述的事实 |
| 支付 / DRM / 硬件绑定授权 | 是 | 需要密钥不可复制 |
| 普通业务 API 防篡改 | 否，过度设计 | HMAC + HTTPS 已够，别为它牺牲兼容性 |
| 只想防逆向抠 secret | 否，上错了 | 该做的是别把 secret 放进客户端 |

成本：

- 老设备 / 部分 ROM 可能没有可用 TEE 后端 → 要能优雅降级
- 换机、重装、刷机都会丢密钥 → 必须有可靠换绑流程
- 换绑本身是最高危操作 → 强因子 + 冷却期 + 通知旧设备

## 一句话总结

```
TEE  = 芯片里的保险箱，保证私钥「拿不走、搬不走、只能按用途用」
TEE ≠ 身份认证     它不知道用钥匙的是不是你
TEE ≠ 业务正确性   它不知道你签的那笔单子该不该签
TEE ≠ 服务端可信   它管不了对面那张公钥表有没有被换
```

它把一件事做到接近极限：**私钥不泄露**。剩下四件事得靠别的机制。

