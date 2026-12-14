---
title: "nonce 与防重放：时间戳、sign 计算、服务端校验全流程"
date: 2026-12-14 17:05:00
description: "从「非 VIP 只收到 10 秒切片」这个场景出发，把 nonce 一次性随机数、时间戳时间窗、sign 计算、对称与非对称、四流派和服务端完整校验流程一次讲清。"
tags: ["nonce", "防重放", "请求签名"]
categories: ["加密与算法"]
---
## 这篇在解决什么

原始场景：软件请求服务器，服务端判定「你不是 VIP」，于是只返回 10 秒切片。这里其实是两件事：

```
① 服务端怎么认出「这张票是谁发的、没被改、没用过」    ← 防重放
② 认出来之后，给他什么（10 秒还是整片）              ← 数据库里的 is_vip
```

① 做得再完美也影响不了 ②。防重放是身份与完整性问题，不是授权问题。

防重放要同时回答三个问题，对应的就是三层校验：

| 问题 | 层 | 手段 |
|---|---|---|
| 票过期没有 | 时间窗 | timestamp |
| 票真假、改过没有 | 验签 | HMAC / 签名 |
| 票用过没有 | 查重 | nonce + Redis |

## 一、nonce 是什么

nonce = number used once，一次性随机数。它只需要唯一，不需要随机，也不需要服务端参与选数（A 流派下）。

```python
nonce = secrets.token_bytes(16).hex()   # 128 bit，本地生成，零额外 RTT
```

三种本地生成法：

- 随机：`secrets.token_hex(16)`，最常用
- 预取池：启动时取 1000 个，用完再补，适合高 QPS 且要服务端保证唯一
- 计数器：单调递增 + 机器 ID，省存储，但要处理重装清零

客户端随机质量可能很差：`Math.random().toString(36)` 只有约 52 bit，而且种子可预测。移动端要用 SecureRandom / SecRandomCopyBytes / crypto.randomBytes。

### 多长才够：生日悖论

50% 碰撞概率门槛：`n = 1.1774 × 2^(b/2)`

| 位宽 | 50% 碰撞所需次数 |
|---|---|
| 32 bit | 约 7.7 万 |
| 48 bit | 约 1975 万 |
| 64 bit | 约 50 亿 |
| 128 bit | 实际不可能 |

工程上不用 50% 这个数，用 `n = √(2N × P)`：64 bit + P=1e-6 → 约 600 万次才可能撞一次。

真正的约束不是「总次数」，是「同一 TTL 窗口内的编号」：TTL=600s 时，32 bit 只要 129 QPS 就有一半概率撞上。工程建议：128 bit 随机，别算。

## 二、nonce 与时间戳的关系

两者管的是不同的问题，不能互相替代：

| | timestamp | nonce |
|---|---|---|
| 管什么 | 票老不老 | 票用过没有 |
| 粒度 | 粗（秒级） | 精确到每一次 |
| 服务端要看什么 | `abs(now - ts) <= W` | 这个 nonce 出现过没有 |
| 单独用的后果 | 窗口 W 内可重放 | 无限期可重放（不查时间） |

- 只有 timestamp：攻击者抓包后只要在 W 秒内重发，照样通过 → 留下 W 宽的重放窗口。
- 只有 nonce：没有过期概念，抓到的包存到明年照样能重放，而且 Redis 要永久记。

时间窗的作用是给「允许的时钟偏移 + 网络延迟」留余量，是粗粒度过滤器；nonce 在窗口内保证精确一次。所以必须一起用。

硬性约束：`NONCE_TTL ≥ W + 业务耗时`。

典型错配 bug：`TIMESTAMP_TOLERANCE=300` 写在 config/auth.py，`NONCE_TTL=60` 写在 config/redis.py，各自都合理，一组合就留下 240 秒重放窗口 —— 时间窗还在收，nonce 已经忘掉了，这 240 秒内重放不会被查重拦住。反过来 TTL 设得比 W 小，就等于放了一个无记录的窗口。

另：时间窗依赖服务器和客户端时钟同步，靠 NTP；若允许 ±300s，最坏还有 W 的物理延迟，所以 W 不应过大（常见 60~300 秒）。时间窗能拦「过期票」，不能代替 nonce。

## 三、服务端完整校验流程

```
客户端                                   服务端
  │  生成 ts、nonce                        │
  │  canonical = 拼串(...)                 │
  │  sign = HMAC(secret, canonical) 或     │
  │         签名(私钥, canonical)          │
  │  ──── HTTP/HTTPS 请求 ───────────────> │
  │                                        │ ① 时间窗：|now - ts| <= W ?        失败 400
  │                                        │ ② 验签：按同样规则拼 canonical，
  │                                        │    重算/验算 sign == 收到值 ?        失败 401
  │                                        │ ③ 查重：SET nonce_used:{nonce} 1 NX EX TTL
  │                                        │    返回 ok ?                          失败 409
  │                                        │ ④ 执行业务（查 is_vip 等）             │
  │  <──────── 响应 ────────────────────   │
```

伪代码：

```python
def verify(req):
    # ① 时间窗
    if abs(time.time() - req.ts) > WINDOW:
        return 400, "expired"
    # ② 验签
    canonical = build_canonical(req)
    expected = hmac.new(SECRET, canonical.encode(), hashlib.sha256).hexdigest()
    if not hmac.compare_digest(expected, req.sign):
        return 401, "bad sign"
    # ③ 原子查重
    if not redis.set(f"nonce_used:{req.nonce}", 1, nx=True, ex=NONCE_TTL):
        return 409, "replay"
    # ④ 业务
    return handle(req)
```

### 顺序为什么不能换

唯一理由是便宜到贵：① 一个减法，不碰库；② 一次 HMAC，几十微秒；③ 要写 Redis，最贵。但顺序有安全含义：先查重再验签会被打挂 —— 攻击者不知道 secret，狂发 100 万个假请求、每个带全新随机 nonce，假 nonce 全被合法写进 Redis，内存爆 + 真实用户 nonce 写不进去 → 全站 409。**没通过验签的请求，没资格在 Redis 里留下记录。**

### 原子性两个坑

1. 先查后写不是原子操作：

```python
# ❌ 两步之间有时间窗，并发两个请求都能过
if redis.exists(key):
    return 409
redis.setex(key, 600, 1)

# ✅ 一条命令，原子
if not redis.set(key, 1, nx=True, ex=600):
    return 409
```

`nx=True, ex=600` 就是 `SET key 1 NX EX 600`，Redis 命令单线程执行，天然原子。

2. `SETNX` 和 `EXPIRE` 分成两行：进程崩在中间 → key 永不过期 → nonce 永久被占。这是故障，不是漏洞，但用户会莫名一直 409。

### 标记时机

推荐：验签通过后立刻占位，再执行业务。业务失败宁可让用户换新 nonce 重试。反之「业务成功后才标记」有一个窗口：业务跑 3 秒期间，同一张票能再进来一次。只有当业务本身可安全重试且重试率很高时，才值得用「占位 + 失败回滚」。

### 多节点 / 集群注意

- 查重必须共享存储，不能各节点本地内存。
- Redis 集群下同一 key 落在同槽位，无需特殊 hash tag；但要接受主从异步复制可能丢数据的窗口（主节点写完未同步就宕机）。
- 高可用：主从 / 哨兵 / 集群；对安全性要求极高时，可用数据库唯一索引兜底（`INSERT ... ON CONFLICT DO NOTHING`），但更慢。

## 四、sign 怎么算

sign 把「这次请求的内容 + 时间 + 唯一性」绑在一起，防止篡改和挪用。

canonical 拼串原则：

1. 把所有要保护的字段按固定顺序拼起来：method、path、query（按 key 排序）、body 摘要、timestamp、nonce。
2. 字段之间用分隔符，避免拼接歧义（`a=1,b=2` 和 `a=1b=,2` 不能撞）。
3. 空字段也要占位。
4. 服务端按完全相同规则重算 / 验算。

典型漏字段的后果：

- 漏 path → 登录取 token 的签名挪到转账接口用
- 漏 nonce / ts → 失去唯一性与时效性
- 漏 body → 改金额不失效

两种算法两派通用，只换最后一步：

- 对称 HMAC：服务端用同一 secret 重算
- 非对称签名（Ed25519 / ECDSA P-256）：客户端用私钥签，服务端用登记的公钥验算

## 五、对称 vs 非对称

| | HMAC（对称） | 非对称（Ed25519 / ECDSA P-256） |
|---|---|---|
| 服务端存 | 一把 secret | 每设备一把公钥 |
| 速度 | 快 100~1000 倍 | 慢，但有硬件加速 |
| 长度 | 32 字节 | 64 字节签名 + 32 字节公钥 |
| secret / 私钥泄露 | 全部可伪造 | 只有那一台能伪造 |
| 抗服务端脱库 | 否 | 是 |
| 抗 App 逆向 | 否，能抠出 secret | 抠出来也只有公钥 |
| 抗抵赖 | 否 | 是 |
| 重装 / 换机 | 无感 | 身份锚点丢失 |

非对称的真实代价不是性能：**换绑公钥是最高危操作** —— 谁的账号都能「我换手机了帮我绑新公钥」→ 账号被接管。必须强因子 + 冷却期 + 通知旧设备 + 可撤销。还有：每台设备一把公钥要建表；重装后 alias 相同但密钥不同，服务端身份锚点必须是公钥指纹 `spki_sha256`，不能是 alias、也不能是设备 ID。

两派都挡不住的：公钥注册表被污染 / canonical 拼漏字段 / 业务判据写在服务端。

选型：抗抵赖、支付、DRM → 非对称（私钥进 TEE）；普通 API + 高 QPS → HMAC；迁移 → 双算法并存，服务端按 header 选。

## 六、四流派：nonce 从哪来、存什么

| | A 客户端自选 | B challenge | C 链式 | D URL token |
|---|---|---|---|---|
| nonce 谁生成 | 客户端 | 服务端现给 | 服务端提前给 | 没有 nonce |
| 服务端存什么 | 「出现过」的标记 | 每张未用票据的完整状态 | 当前链位置 | 什么都不存 |
| 额外 RTT | 0 | 1 | 0 | 0 |
| 防离线预计算 | 否 | 是 | 部分 | 否 |
| 绑定上下文 | 否 | 最强 | 部分 | 绑路径 |
| 存储成本 | 最低 | 高（10~100 倍） | 低 | 零 |
| 适用 | 通用 API | 敏感操作 / 支付 | 长连接 | CDN / 媒体 |

**A 客户端自选（90% 场景）**：三个坑 —— 可检测性为零（分不清攻击 / 重试 / bug）、防不了离线预计算、防不了上下文挪用。

**B challenge-response**：客户端 POST /challenge → 服务端存 nonce（带 user / endpoint / exp）→ 客户端算 sign → 服务端查「存在且未用」→ 验签 → 原子标记已用。流行误读：「secret 泄露也收窄攻击面」—— 不成立，攻击者自己调一次 /challenge 就拿到合法 nonce。B 真正的价值：防离线预计算、强制新鲜性、唯一性由服务端保证、可绑定上下文。代价：票据存储贵、/challenge 要限流、客户端被串行化。

**C 链式**：服务端只看序号 n 是否单调推进。最优建链是登录时下发 `chain_seed`，双方算 `nonce_n = HMAC(seed, n)`。四个硬伤：并发、重试（误杀率 1~5%）、乱序、崩溃。TLS 能用是因为单条有序 TCP 流；HTTP 多连接、可乱序、有重试。结论：HTTP 业务接口别用 C，WebSocket / MQTT / 自研 TCP 才成立。

**D URL token**：`?token=HMAC(secret, "/seg11.ts|expires")&expires=...`。token 是明文是刻意的 —— 签名 ≠ 加密。安全靠 HMAC 覆盖路径 + expires、短 TTL、一 token 一文件、可绑 IP / UA。没有 nonce 是无状态设计的必然：CDN 边缘没有业务 DB 访问权。视频分片不能用一次性 token：CDN 缓存失效 + Range / 续传请求会卡死。可重复使用是工程约束，不是疏忽。

## 七、怎么判断你遇到的是哪一种

拿到一个 m3u8，先数行数：

```bash
curl -s "https://HOST/v/abc/index.m3u8" | grep -c '\.ts'
```

| 结果 | 说明 |
|---|---|
| 5 行 | 服务端只下发了 5 段 —— 信息隔离，改客户端没用，只能动服务端 is_vip 判据 |
| 3000 行但只有前 5 行带 token | 地址公开，靠 token 挡 |
| 3000 行全带 token | 纯 D 流派 |

再试关键一步 —— 拿 seg1 的 token 去打 seg11：

```bash
curl -sI "https://HOST/v/abc/<seg1的URL换成seg11>"
```

403 → 文件级签名，做对了；200 → 前缀级签名，真漏洞，全片可下。

## 八、一句话记住

```
① 时间窗管「过期没有」 ② 验签管「真假、改过没有」 ③ nonce 查重管「用过没有」
顺序：便宜 → 贵；没验签的请求没资格在 Redis 留记录
nonce 只需唯一，不需随机；128 bit 随机别算；NONCE_TTL ≥ 时间窗 + 业务耗时
sign 把 method/path/query/body/ts/nonce 绑在一起，漏一个字段就是漏洞
A 自己编你查表 / B 你给我一次一张 / C 给序号链式推进 / D 我签 URL 谁拿能用
四者不是强弱关系，是四个不同战场；D 没有 nonce 是零状态的必然
```

