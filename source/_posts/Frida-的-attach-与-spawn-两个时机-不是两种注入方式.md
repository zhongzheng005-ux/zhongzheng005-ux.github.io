---
title: "Frida：attach 与 spawn，凭什么能一边读 Java 一边读内存"
date: 2026-12-20 16:24:00
description: "attach 和 spawn 是时机不是注入方式；Frida 三层结构；frida-server 必须 root 因为注入 = ptrace；慧生活脱壳为什么必须 attach；Java.use 与 Memory.readByteArray 共存的物理原因；从进程隔离到 ptrace 注入、frida-agent.so、daemon、内联 hook 与 ArtMethod 入口指针的完整展开；hook 只是 Frida 的一部分；Frida 还能干什么；hook 与其他能力的区别。"
tags: ["Frida", "spawn", "attach", "ptrace", "hook", "注入", "动态插桩", "进程注入", "内存读写", "虚拟地址空间", "逆向工程", "脱壳", "壳", "attachBaseContext", "dexElements", "BaseDexClassLoader", "dex", "smali", "ART", "Dalvik", "JVM", "ArtMethod", "ClassLinker", "JNI", "JNIEnv", "libart", "Java.use", "Java.choose", "so", "ELF", "libc", "gum", "gumjs", "Interceptor", "Stalker", "trampoline", "inline hook", "mprotect", "mmap", "dlopen", "frida-server", "frida-agent", "frida-gadget", "daemon", "QuickJS", "V8", "JS 引擎", "rpc.exports", "root", "Android"]
categories: ["逆向工程"]
---
attach 和 spawn 不是两种注入方式，而是两个进场时机。选错时机，等于在错误的时间点做正确的事 —— 慧生活用 spawn 会拿到 0 个在内存里的 dex。

## 0 先说清楚你卡在哪

四个问题不是四个知识点，是三层认知叠在一起：

| 你以为的 | 实际的 | 后果 |
|---|---|---|
| attach 和 spawn 是「两种注入方式」，随便选 | 是两个时机，选错等于在错误的时间点做正确的事 | 慧生活用 spawn 会拿到 0 个在内存里的 dex |
| frida-server 要 root 是因为「权限大」 | 因为它的活是把代码塞进别人的进程，这在 Linux 内核里只有 ptrace 一条路，普通 App 没有这个权限 | 说不清为什么必须 root，也就说不清为什么非 root 设备搞不了 |
| hook 和 Frida 是两件事 | hook 是动作，Frida 是提供这个动作的平台 | 「我会 hook」和「我会 Frida」在对方听来是一回事 |

## 1 一句话答案表

| 题号 | 一句话答案 |
|---|---|
| Q089 | spawn = 我先进场，你再开跑（启动即暂停在第一行代码之前）；attach = 你先跑，我中途插进去（进程已在运行时接手） |
| Q090 | 慧生活要等壳在 attachBaseContext 里把 9 个 dex 解密完塞进 dexElements 之后再去捡；spawn 时机太早，那会儿 dexElements 只有 base.apk 一个元素 |
| Q091 | 电脑上的 frida → 手机上的 frida-server（root）→ 目标进程内的 JS 引擎。必须 root 是因为注入 = ptrace，普通 App 没这个权限 |
| Q092 | Frida 是平台，hook 是它最常用的一种用法。Frida 还能读内存、调任意方法、替换返回值、主动调用函数 —— 这些都不叫 hook |

## 2 三层结构（先把这个记住，其余都挂在这上面）

```
┌─────────────────────────────────────────────┐
│ ① 你的电脑                                   │
│    frida / frida-tools（Python 包）           │
│    frida-ps / frida -U -f ... 这些命令         │
└──────────────────┬──────────────────────────┘
                   │ USB / TCP
┌──────────────────▼──────────────────────────┐
│ ② 手机上的 frida-server                       │
│    /data/local/tmp/fs16（16.7.19 arm64）      │
│    必须有 root —— 它要去 ptrace 别的进程       │
└──────────────────┬──────────────────────────┘
                   │ ptrace + 注入
┌──────────────────▼──────────────────────────┐
│ ③ 目标 App 进程内的 JS 引擎（frida-agent.so） │
│    跑你写的 JS。它在进程内部，共享地址空间，   │
│    所以既能 Java.use()，又能 Memory.readByteArray() │
└─────────────────────────────────────────────┘
```

为什么 frida-server 必须 root：

1. 在 Linux/Android 上，一个进程要「把自己的代码写进另一个进程并让它执行」，内核只给了一条路 —— ptrace。
2. ptrace 的权限模型是：只能 attach 同类 uid 的进程，或者你有 CAP_SYS_PTRACE。
3. 目标 App 跑在它自己的沙箱 uid 里（慧生活是 com.cloudora.android 对应的 uid），普通 shell attach 不了它。
4. frida-server 以 root 跑在设备上，拿到了 ptrace 权限，所以能 attach 任何 App。
5. 这也是为什么「非 root 设备 + 官方版 Frida」基本走不通：没有一方能拿到 ptrace 权限。

> 顺带一个面试常问的：frida-server 被人检测怎么办 —— 检测点通常有三个：①进程名/端口（fs16 改名、非默认端口 27042）②/proc/self/maps 里有没有 frida 的 so ③线程名（gum-js-loop、gmain、pool-frida）。写反检测也是从这三处下手。

## 3 attach vs spawn

| | spawn | attach |
|---|---|---|
| 一句话 | 我先进场，你再开跑 | 你先跑，我中途插进去 |
| 实际动作 | 启动 App 但暂停在第一行代码之前，等你注入完脚本再放行 | App 已经正常运行，你直接接管 |
| 命令行 | `frida -U -f com.xxx -l a.js`（`-f` = spawn） | `frida -U com.xxx -l a.js`（不给 `-f`，或先 `-U -F`） |
| Python API | `device.spawn([pkg])` → `session = device.attach(pid)` → `device.resume(pid)` | `pid = get_pid(pkg)` → `session = device.attach(pid)` |
| 好处 | 能抓到最早发生的事（Application 构造、attachBaseContext 开头、静态初始化） | 不用抢时序，进程状态稳定，脚本写起来简单 |
| 坏处 | 时序自己负责：太早拿不到还没产生的东西；App 有反调试时 spawn 更容易被 ptrace 检测 | 抓不到 App 启动阶段已经发生过的事 |
| 适用 | 要 hook 静态初始化、要阻止某项检查在最开始就执行 | 要在运行中途观察、要拿「已经算好的结果」 |

最反直觉的一条，也是 Q090 的答案：

> spawn 也能在「之后」拿到东西 —— 但那不叫 spawn 的优势，那叫「spawn 之后又等了一会儿」，等于变成了 attach。

所以判断标准不是「哪个更强」，而是：

- 我要抓的事发生在 App 启动的最早期（早于我注入脚本）→ 必须 spawn。
- 我要抓的事发生在启动之后 / 需要 App 先跑一段才有 → 必须 attach。

## 4 慧生活为什么必须 attach（把两条事实接起来）

事实一：壳在 `MyApplication.attachBaseContext()` 里解密 9 个 dex，然后塞进 `BaseDexClassLoader.pathList.dexElements`。

事实二：在 `attachBaseContext` 执行之前，进程里的 `dexElements` 只有 `base.apk` 里那一个（29 个垃圾类的 stub dex）。

两条接起来：

```
spawn 注入的时刻
  └─ App 还没执行到 attachBaseContext
     └─ 壳还没解密
        └─ dexElements.length == 1（只有 stub）
           └─ 你这时候去 dump，只能 dump 到那 30 个垃圾类  ← 白干
```

```
attach 注入的时刻
  └─ App 已经跑起来（壳解完密了）
     └─ dexElements.length == 11（1 个 stub + 9 个真身 + 1 个待确认）
        └─ 遍历 dexElements，逐个导出 dex 字节  ← 这就是成功的路径
```

实证：`D:\dsh-moved\dsh\analysis-hsh\fr.py` 全文里 `spawn` 出现 0 次，`.attach(` 只出现 1 次：

```python
pid = get_pid()          # adb shell pidof com.cloudora.android
session = dev.attach(pid)  # ← 唯一一次，attach
script = session.create_script(js)
script.load()
# 等 ###DONE### 握手，再 sleep(1.0) 后 detach（防 killed by signal）
```

一句话记：脱壳是「捡壳吐出来的东西」，所以你得等它吐完 —— 这是 attach 的活。

## 5 为什么同一份脚本里既能 `Java.use()` 又能 `Memory.readByteArray()`

这是 Frida 最容易被漏掉的设计点，也是它能脱壳的根本原因。

| 能力 | 走哪条路 | 说白了 |
|---|---|---|
| `Java.use('com.x.Y')` | frida-java-bridge 读 libart 的内部结构（类、ArtMethod），调用时经 JNIEnv | 拿类、拿方法、改返回值 —— 你在 Java 语义层操作 |
| `Memory.readByteArray(addr, size)` | 直接读目标进程的虚拟地址空间 | 不管那块内存是什么，按地址读字节 —— 你在内存层操作 |

两者能共存的原因：你的 JS 跑在目标进程内部的一个 JS 引擎里，它和 App 的 Java 代码共享同一个地址空间。所以：Java 层的对象能拿到它的内存地址，内存地址也能被包装回 Java 对象。

慧生活的 dump 脚本就是这两层拼起来用的：

```javascript
Java.perform(function () {
  // ① Java 层：拿到 BaseDexClassLoader 实例
  Java.choose('dalvik.system.BaseDexClassLoader', {
    onMatch: function (inst) {
      // ② Java 层：读它的 pathList → dexElements 数组
      var elements = inst.pathList.value.dexElements.value
      console.log('dexElements.length =', elements.length)   // 慧生活 11，正常 1
      for (var i = 0; i < elements.length; i++) {
        // ③ Java 层：从 DexFile 拿数据指针 + 大小
        var dexFile = elements[i].dexFile.value
        // ④ 内存层：按 (指针, 长度) 直接把字节抠出来
        var bytes = Memory.readByteArray(ptr(dexFile.mCookie.value), dexFile.mFileSize)
        // 写出到文件...
      }
    }
  })
})
```

为什么第 ③④ 步是本次脱壳的技术核心：壳可以把文件头改成假的（`file_size` 改大、`data_off/data_size` 只描述 61,096 B 的 stub），但它不能改自己加载 dex 时用的那两个 qword（数据指针 + 长度）—— 改了它自己也跑不起来。所以「按指针 + 长度取」永远比「按文件顺序扫」可靠。

> 这也是 Q060 那个反问（「为什么假 dex 后面不能放垃圾误导你」）的正面回答：垃圾骗不过按指针取的人，只骗得过按顺序扫的人。

## 5.1 展开：从进程隔离到 ptrace 注入，再到 Java.use 与内存读取

> 这一节是 Notion 里那个折叠块的全部内容。

### 0. 起点：进程之间是隔开的

每个 Android App 跑在自己的进程里：有独立的虚拟地址空间、独立的 uid（如 u0_a231）、自己的堆和代码页。别的进程不能随便读写它。

所以第一个问题不是「有没有 API」，而是：怎么进到那个进程里去？ Android 上能进别人进程的通用入口只有一个：ptrace。

### 1. ptrace：调试器用的就是这扇门

ptrace 是一个系统调用，让 A 进程控制 B 进程：暂停/恢复、读写寄存器和内存、让它执行指定 syscall。它带一条权限规则：tracer 必须和 tracee 同 uid，或者有 CAP_SYS_PTRACE（root）。

App 有自己的沙箱 uid，adb shell（uid 2000）进不去；frida-server 以 root 运行才拿得到这个权限。「frida-server 必须 root」不是 Frida 的选择，是内核的权限模型。

Frida 两种进场方式靠的都是它：

- attach：进程已经在跑 → ptrace 上去 → 暂停 → 注入 → 恢复
- spawn：先把进程启起来并暂停在第一条指令前 → 注入 → resume

device.spawn() 内部就是 spawn(pkg) → attach(pid) → resume(pid)，所以 resume 之后，spawn 得到的 session 和 attach 出来的完全一样。区别只在 resume 之前那段时间。

#### 补：pkg，pid，resume 以及 spawn 跟 spawn(pkg) 等是什么意思

##### 先摆一个完整例子

以慧生活（包名 com.cloudora.android）为例，Python 侧跑一段 spawn：

```python
import frida

dev= frida.get_usb_device()             # 1. 拿到手机侧的设备对象
pid= dev.spawn(["com.cloudora.android"]) # 2. 启动 App，停在第一行代码前，返回进程号
session= dev.attach(pid)                 # 3. 连上这个进程
script= session.create_script(js_code)   # 4. 注入并加载 JS
script.load()
dev.resume(pid)                           # 5. 放行，让 App 继续跑
```

把每一步的名字拆开看。

##### 名词逐个解释

| 名词 | 是什么 | 具体例子 |
| --- | --- | --- |
| pkg | package name，Android 应用的包名。手机里 App 的唯一身份证 | com.cloudora.android |
| pid | process ID，进程号。Linux/Android 给每个进程的编号 | 例如 12345 |
| device | Frida 的「设备」对象，指一台手机或本机 | frida.get_usb_device() = USB 连着的那台 |
| session | 你（frida）和目标进程之间的连接会话；一个 session 下可以挂多个 script | dev.attach(pid) 的返回值 |
| script | 被注入进目标进程执行的那段 JS 脚本 | 你的 Java.perform(...) 代码 |

##### spawn 是什么

spawn = 启动一个进程，但把它冻在入口处。

Frida 的 spawn 做两件事：

1. 让系统把 App 进程启起来（进程已经存在、有 pid 了）；
2. 在它执行第一条指令之前暂停（被 ptrace 拦着）。

所以这时 App「在屏幕上还没出现、代码也一行没跑」，你就有时间去注入脚本。等你说「可以跑了」，它才继续。

##### spawn(pkg) 是什么意思

spawn(pkg) 里的 pkg 是占位写法——意思是「给它一个包名」。实际 API 是：

```python
dev.spawn(["com.cloudora.android"])   # 只给包名 → 走默认 launcher 入口
```

它返回 int 型的 pid，比如 12345。拿到 pid 才能 attach(pid)，所以这三步是连着的：

```text
spawn(pkg) → 拿到 pid → attach(pid) → resume(pid)
```

##### attach(pid) 是什么

attach = 连上一个已经在跑的进程。

参数不是包名，是 pid——因为动作发生在「进程」上，pid 才是进程的唯一编号（包名对应的是 App，App 可能同时有多个进程，例如 :remote、推送进程，各有各的 pid）。

```python
pid= dev.attach("com.cloudora.android")  # 按名字让 Frida 帮你找到，等价于先枚举再 attach
# 或者
session= dev.attach(12345)                # 直接给进程号
```

##### resume(pid) 是什么

resume = 放开被暂停的进程，让它继续执行。

这个词只在 spawn 流程里有意义：spawn 把进程冻住了，注入完脚本之后必须明确 dev.resume(pid)，App 才会真正跑起来。

attach 流程不需要 resume——进程本来就没被暂停过。

##### 三类操作的对照

| 操作 | 对象 | 含义 |
| --- | --- | --- |
| spawn(pkg) | 包名 | 启动进程 + 冻在第一条指令前 → 返回 pid |
| attach(pid) | 进程号 | 连上已存在的进程（不管它冻着还是跑着） |
| resume(pid) | 进程号 | 让被 spawn 冻住的进程继续执行 |
| kill(pid) | 进程号 | 杀掉这个进程 |

##### 命令行里的对应

```bash
frida -U -f com.cloudora.android -l a.js
# -U  连 USB 设备
# -f  表示「用 spawn 方式启动」+ 包名    ← 这个 -f 就是 spawn
# -l  加载脚本

frida -U com.cloudora.android -l a.js
# 没有 -f 就是 attach 到已运行的进程
```

##### 一句话记

- pkg = 按「名字」找 App
- pid = 按「编号」找进程
- spawn = 我把它启动起来，先冻着
- resume = 放它走
- attach = 它已经在跑了，我连上去

spawn(pkg) 内部就是「按包名启动 → 拿到 pid → attach(pid) → 你调 resume(pid)」，所以 resume 之后，spawn 得到的 session 和 attach 出来的完全一样。区别只在 resume 之前那段时间。

### 2. 注入：把 frida-agent.so 放进目标进程

ptrace 只能控制进程，还不能跑 JS。下一步是把一个动态库塞进去并让它启动：

1. 暂停目标，备份寄存器
2. 在目标栈或空闲页写一小段引导代码
3. 改寄存器/PC，让目标自己调 mmap + dlopen（Android 上是 android_dlopen_ext）加载 frida-agent.so
4. 恢复寄存器继续跑；agent 的 constructor 在进程里起线程，连回 frida-server

frida-server 是 root 端的 daemon，frida CLI/Python 经 adb 连它，真正干活的是进程内的 agent。

免 root 的另一条路是 frida-gadget：gadget.so 打包进 APK，让 App 自己 System.loadLibrary 加载——不需要 ptrace 别人，因为代码本来就是 App 自己加载的。

#### 补：frida-agent.so 是啥

frida-agent.so 是 Frida 编译出来的一个 Android 动态库（.so）。它被塞进目标 App 的进程里运行，是 Frida 真正干活的那部分：JS 引擎、内存读写、hook 能力都在它里面。

##### 它和其他几个组件的关系

| 组件 | 运行位置 | 角色 |
| --- | --- | --- |
| frida（CLI/Python） | 你的电脑 | 发指令、收结果 |
| frida-server | 手机（root 运行） | 守门员：接受连接，负责把 agent 注入目标进程 |
| frida-agent.so | 目标 App 的进程里 | 真正执行脚本的地方 |
| 你的 JS 脚本 | 被 agent 加载进进程里执行 | 干活的具体指令 |

顺序是：你的电脑 → frida-server → 把 frida-agent.so 注入目标进程 → agent 里跑你的 JS。

##### agent 里面装了什么

```text
frida-agent.so
├── gum          插桩库：Memory 读写、Module 枚举、Interceptor、Stalker
├── gumjs        JS 引擎（QuickJS/V8）+ 绑定层，把 gum 暴露成 JS 对象
└── frida-java-  Java 层桥：读 libart 结构，提供 Java.use / Java.choose
    bridge
```

所以你在 JS 里写的 Memory.readByteArray、Interceptor.attach、Java.use，全是 agent 这个 .so 提供的实现，函数实体就在里面。

agent 启动后，在进程里起一个 JS 运行时（常见发布版 Frida 16 起默认 QuickJS，V8 也有构建；哪个引擎不影响下面的因果），把你的脚本跑起来。

从这一刻起，脚本所在的是和目标 App 同一个进程、同一个地址空间里的一个线程。它不再是外部程序，而是进程的一部分。

##### 它怎么进去的

两个途径：

1. ptrace 注入（frida-server，root）：让进程 dlopen 加载 frida-agent.so。这就是「注入」那个动作。
2. frida-gadget（免 root）：把 gadget 版 .so 打包进 APK，让 App 自己加载它。

##### 它和 frida-server 的区别

- frida-server 是 root 的守护进程，在手机里跑，负责开门、注入。
- frida-agent.so 是每个被调试进程里的一份，注入进去后负责执行。

一个在门外，一个在屋里。

##### 一句话记

frida-server 是帮你进门的，frida-agent.so 是你进门后待在里面干活的。你写的所有脚本，最终都是在 frida-agent.so 里跑的。

#### 补：daemon 是啥

daemon（守护进程）就是在后台持续运行、不依赖任何窗口或终端的进程：开机或启动后就在那里，随时接收请求、处理工作，处理完也不退出。

##### daemon 与其他进程的区别

|  | 普通进程 | daemon |
| --- | --- | --- |
| 所属终端 | 有一个终端（Terminal、cmd、SSH），终端关掉它就退出 | 没有终端，关掉终端它仍然运行 |
| 生命周期 | 跟着你的一次操作运行 | 后台常驻，开机或启动后一直在 |
| 交互 | 直接在终端里用 | 等待通过端口、socket 发来的请求 |
| 典型名字 | python main.py、curl ... | sshd、crond、systemd、frida-server |

##### 用 frida-server 解释

```bash
adb shell su -c ./frida-server &
```

运行起来之后：

- 它是一个常驻后台的进程，不会自己退出。
- 它监听 27042 端口，等待电脑上的 frida CLI 或 Python 连过来。
- 你连上以后，它按请求把 frida-agent.so 注入目标进程，再把结果返回给你。
- 你断开连接后，它继续运行，等待下一次连接。

因为它是 daemon，所以你用完 frida 后，进程不会自动退出；下次连接时它仍在运行。

##### daemon 这个词的由来

起源于 Unix 术语：它们像“小精灵（daemon）”一样在后台默默运行。名字本身没有“恶魔”的含义，这是文化上的误读。

##### 一句话记

daemon = 后台常驻、没有终端、负责等待请求的进程。frida-server 就是手机上的一个 daemon。

### 3. 为什么在里面就能读内存

Memory.readByteArray(addr, len) 在 gum 里就是「按这个指针读 len 个字节」。代码和 App 共享同一个虚拟地址空间，所以这个指针就是 App 的指针：

- 读 dex：Memory.readByteArray(ptr, size)
- 搜特征：Memory.scan
- 列模块：Process.enumerateModules 读 /proc/self/maps

没有额外的权限门槛——进程读自己的内存本来就不要权限。这就是「进程能干的它都能干」的实际意思。

我：frida-agent.so 和目标 App 在同一个进程、共用同一个地址空间，所以它读内存就是进程读自己的内存，本来就不需要额外权限。唯一限制是地址要落在已映射区域；读错了区域会崩，所以 Frida 读之前会先查 Process.enumerateRanges。

### 4. 改执行流：Interceptor 的内联 hook

正常代码页是 r-x（可执行、不可写）。要插一脚，gum 做的是：

1. mprotect 把目标函数所在页改成可写
2. 在函数入口写跳转指令（ARM64 通常 16 字节绝对跳：ldr x16, #8; br x16; <地址>；x86 是 jmp rel32 或 64 位间接跳）
3. 跳到 gum 生成的 trampoline：保存现场 → 调你的 onEnter → 执行被覆盖的原始指令（带 PC 相对引用的重定位）→ 跳回函数体；返回时走 onLeave
4. 恢复页权限，清指令缓存

这就是 inline hook。Stalker.follow 是另外一条路子：不 patch 某个函数，而是把基本块动态重编译插桩，记录执行流。

我：代码页不是绝对不可改写；只是它默认权限为 r-x，gum 要先 mprotect 临时加上写权限，才能写跳转指令，写完再改回 r-x。跳过去的是 gum 生成的 trampoline，流程和你说的“跳到我们代码 → 执行完跳回来”一致。

### 5. Java 层怎么来的：frida-java-bridge

ART 里每个 Java 方法对应一个 ArtMethod 结构，里面有：声明类、访问标记、dex 方法索引、以及入口指针（quick compiled code / interpreter 入口）。每个 Java 对象在堆里也是一块固定布局的内存。

frida-java-bridge 干的事：

1. 从 libart.so 的导出符号拿到 art::Runtime::instance_ 这类全局指针，进而拿到 JavaVM / JNIEnv / ClassLinker
2. 按 Android 版本硬编码的结构偏移，读 ArtMethod、mirror::Class 这些 C++ 对象（ART 各版本布局不同，bridge 里为每个版本维护偏移表）
3. 找类：ClassLinker::FindClass（在 App 的 class loader 里找）
4. Java.use(x).m.foo()：调用方法走 JNIEnv
5. Java.use(x).m.foo.implementation = function(){}：改 ArtMethod 的入口指针，指向 bridge 生成的 trampoline（和 native 的 Interceptor 是两套：一个改 ArtMethod 入口，一个改指令字节）
6. Java.choose('com.x.Y')：遍历 ART 堆找该类的实例

所以准确说法不是「Java.use 走了 JNI 反射」——JNI 没有反射。它是直接读 ART 的内部结构，调用方法时才用 JNIEnv。这也修正了之前「ART 暴露给 JNI 的反射接口」那句简化。

ART 运行时里对应两样东西：

- 一个 mirror::Class 对象：类元数据，类名、父类、字段表、方法表。
- 每个方法一条 ArtMethod 结构体：声明类、访问标记、dex 里的方法索引，以及一个关键字段——入口指针（entry point）。

ArtMethod 可以想成“档案袋”，入口指针写着“执行从哪个地址开始”。调用 foo.bar(1) 时，ART 拿起它对应的 ArtMethod，读入口指针，直接跳过去。它不按名字找。

#### 补：Frida 要做的两件事——先找到 ArtMethod，再改入口指针

##### 第一步：找到 ArtMethod（读 ART 内部）

你给 Frida 的是字符串 "com.x.Y" 和方法名，但 ART 内部是 C++ 结构体。要做转换：

```text
libart.so 的导出符号 art::Runtime::instance_   ← 全局单例指针
        ↓
Runtime → ClassLinker（类加载器，知道所有 Class）
        ↓  ClassLinker::FindClass("com.x.Y", appClassLoader)
mirror::Class 对象
        ↓  它的 methods_ 数组
一堆 ArtMethod（每个方法一个）
        ↓  对 dex_method_index_ / 名字签名
找到你要的那个 bar()
```

这一步不用 JNI。 JNI 只有 FindClass、GetMethodID、CallObjectMethod 这类函数：能“按名字找方法”和“调用方法”，但没有枚举一个类的所有方法，没有修改方法入口，也不是反射。

##### 第二步：改入口指针（Java hook）

Java.use(x).bar.implementation = function(){} 做的事：

```text
ArtMethod.bar 的入口指针
   原值：指向编译后的机器码（quick code）或解释器跳板
   新值：指向 frida 生成的 trampoline（一段自己写的代码）
```

调用发生时：

```text
foo.bar(1)
  → ART 读 ArtMethod 的入口指针
  → 跳到 trampoline
  → 进你的 JS 函数
        ├─ 想继续调原方法：this.bar(1)（原地调）
        └─ 想直接换结果：return 42，不调原方法
```

这和 native hook 是两条路：

|  | 改的是什么 | 位置 |
| --- | --- | --- |
| Interceptor 的 native hook | 代码字节（mprotect + 写跳转） | 代码段 |
| Java 方法的 hook | ArtMethod 的入口指针（一个字段） | 堆里的结构体 |

所以 Java hook 不用碰代码页。它只是把结构体里的指针换掉。

ArtMethod 是 Java 方法在 ART 里的结构体，入口指针是里面的“从哪开始执行”。Frida 的 Java 层做两件事：读 ART 结构找到这个结构体，把入口指针换成自己的 trampoline。Java.use 只是这套底层操作在 JS 层的名字；它下面不是 JNI 反射，而是直接读写 ART 的内部结构。

### 6. 一条链串起来

```text
ptrace（root 权限）
  └─ 注入 frida-agent.so 到目标进程
       └─ 进程内起 JS 运行时
            └─ gum：Memory / Module / Interceptor / Stalker …
                 ├─ 内存层：共享地址空间，指针直接读 → Memory.readByteArray
                 ├─ 代码层：mprotect + 改入口指令 + trampoline → Interceptor.attach
                 └─ Java 层：libart 符号 + ArtMethod/Class 结构 → Java.use / Java.choose
```

- 「Java.use 和 Memory.readByteArray 为什么能同框」：整个脚本就是进程内的一个运行时，两条路都只是这个运行时里可调的函数。共享地址空间是前提，API 只是结果。
- 「Java.use 是原理吗」：不是。原理是「注入 + 成为进程的一部分」；Java.use 是这个前提成立之后才有的 API 之一。

Frida 的原理只有一条：用 ptrace 把自己变成目标进程的一部分。变成之后，它读内存、改代码、调 Java，靠的都是进程自己本来就能干的事。

## 6 hook 和 Frida 是什么关系（Q092）

先纠正一个常见说法：「hook 是一种技术，Frida 是 hook 工具」—— 对，但只说了一半，会让人以为 Frida 只会 hook。

```
hook（动作）
  定义：在不改原程序的前提下，让某个函数/方法在调用时先经过你的代码
  手段有很多：
    ├─ 改 smali / 改字节码      （静态，要重打包）
    ├─ Xposed / LSPosed         （改 ART 的方法入口，进程级）
    ├─ Frida Interceptor        （改内存里的函数入口，运行时）
    └─ inline hook / PLT hook   （native 层改指令）

Frida（平台）
  = 注入能力 + JS 运行时 + 一整套 API
    ├─ hook：Interceptor.attach / Java.use(x).m.implementation =
    ├─ 读内存：Memory.readByteArray / Memory.scan
    ├─ 主动调用：Java.perform 里直接 new / 调任意方法
    ├─ 枚举：Java.choose / enumerateLoadedClasses
    └─ 直接改：Memory.patchCode / 写内存
```

一句话：hook 是 Frida 能干的事里最出名的一件，不是它的全部。说「我用 Frida 做过 hook」是准确的；说「Frida 就是用来 hook 的」会低估它，也会让人以为你不会 dump 内存那一半。

## 7 一张图串起这四题

```
我要观察一个 App
  ├─ 什么时候进场？
  │    ├─ 要抓启动最早的事  → spawn（我先进场，你再开跑）
  │    └─ 要拿启动后的结果  → attach（你先跑，我中途插）★慧生活
  ├─ 我怎么进去？
  │    └─ ptrace（所以 frida-server 必须 root）
  ├─ 进去之后我在哪？
  │    └─ 目标进程内的 JS 引擎，和 App 共享地址空间
  └─ 我能干什么？
       ├─ Java 语义层（Java.use / Java.choose）
       └─ 内存层（Memory.*）   ← 两层之间能互相转换，这才是脱壳的根
```

## 8 记忆锚点

- spawn = pre-emptive（我先占位）；attach = mid-flight（中途登机）
- 慧生活 = attach，因为「脱壳是捡壳吐出来的东西，得等它吐完」
- 必须 root，因为注入 = ptrace
- hook 只是 Frida 的一半，另一半是读内存 —— 而脱壳用的是另一半

## 9 自测三问

1. 慧生活如果硬用 spawn，会发生什么？为什么？（答：dump 到的只有 stub dex，因为 `attachBaseContext` 还没跑）
2. 你的脚本里 `Java.use` 和 `Memory.readByteArray` 能同时用，物理原因是什么？（答：JS 跑在目标进程内部，与 App 共享地址空间）
3. 说「Frida 是 hook 工具」错在哪？（答：漏了内存读写/主动调用/枚举，而脱壳恰好靠这些）

## 附：本项目实证文件

| 文件 | 说明 |
|---|---|
| `D:\dsh-moved\dsh\analysis-hsh\fr.py` | Frida 调度器：`get_pid()` 走 `adb shell pidof`，最多 5 次重试，`dev.attach(pid)`，`###DONE###` 握手，`sleep(1.0)` 后 detach 防 `killed by signal` |
| `...\js\00_ping.js` | 连通性自检 |
| `...\js\01_enum_classes.js` | 枚举已加载类 |
| `...\js\04_scan_dex_mem.js` / `05_discover_dex.js` | 在内存里找 dex 魔数 |
| `...\js\06_dump_dex.js` / `11_dump_real_dex.js` | 按 dexElements 导出真身 |
| `...\js\07_probe_dexfile.js` | 探 `DexFile` 结构（mCookie / mFileSize） |

## 除了 hook，Frida 还能干什么（简要）

| 能力 | 走哪条 | 用途 |
|---|---|---|
| 读内存、搜特征 | `Memory.readByteArray` / `Memory.scan` | dump dex、找密钥、查 `/proc/self/maps` |
| 写内存、改指令 | `Memory.writeU8` / `Memory.patchCode` | 改判断、改 `strcmp` 返回值，不落盘 |
| 主动调用 | `Java.use` / `Java.choose` / `NativeFunction` | 直接调签名、解密函数拿真返回值，不等 App 触发 |
| 枚举 | `Java.enumerateLoadedClasses` / `Process.enumerateRanges` | 不知道类名、so、内存段时先拉清单 |
| 调 native / libc | `NativeFunction` | 在进程内当 C 用：写文件、调 syscall |
| 进程控制 | `device.spawn` / `attach` / `resume` | 自己写调度器 |
| 暴露给 Python | `rpc.exports` | JS 管内、Python 管流程，脱壳脚本的标准形态 |
| 追踪执行流 | `Stalker.follow` | 看分支走向、覆盖率、找加密入口 |

一句话：**hook 只是 Frida 的一个功能，「读、写、调、枚举、追踪」才是它能脱壳、能调签名函数、能写调度器的原因。**

## hook 与其他能力的区别

一句话：hook 是「函数被调用的那一刻插一脚」，表里其他能力大多「不用等调用，你随时能用」。

| 类别 | 例子 | 等目标调用 | 改行为 |
|---|---|---|---|
| **hook** | `Interceptor.attach`、`Java.use(x).m.implementation =` | 要 | 改执行流 |
| 观察 | `Memory.readByteArray` / `Memory.scan`、`enumerateLoadedClasses`、`Stalker.follow` | 不用 | 只读，不改 |
| 直接操作 | `Memory.writeU8`、`Memory.patchCode`、主动调用 `Java.use(x).foo()` | 不用，你发起 | 改数据/内存 |
| 基础设施 | `device.spawn/attach/resume`、`rpc.exports` | — | 给你自己用 |

- **触发者不同**：hook 是「函数调你」（App 调 `foo`，你的代码被唤起）；主动调用是「你调函数」；读内存、枚举是你随时主动去查。
- **改不改执行流**：hook 让函数调用先跳进你的代码；读内存/枚举不碰执行流；`Stalker.follow` 只记录不修改，不算 hook。
- **`Memory.patchCode` 不算 hook**：它是「改指令」这个动作，hook 是「改指令并接管执行」的目的。
- 一句话记：**hook = 被动、时刻、改执行；其他大多是主动、随时、读或写。**
