# 02 · Android 遥控端（APK）调研与设计

> 工作名：**巡野 ROVEPLOT** ｜ 版本：v0.2 设计评审稿 ｜ 2026-12-25
> 范围：Android 手机端「巡野遥控」：远程接管/遥控、三维点云地图与选点、循迹与避障展示、三维轨迹回放、设置与安全交互；交付 APK。
> 口径基线：[04 系统架构与契约](04-系统架构与接口契约.md)、[01 车端](01-小车端-AppImage-arm64.md)、[03 云端](03-云端后端-Docker.md)。UI/动效见 [05](05-UIUX与动效规范.md) 与手机原型 `prototype/mobile/index.html`。文中所有性能/延迟为目标或估算，不是真机实测。

---

## 0. 结论摘要

1. **原生 Kotlin + Jetpack Compose 单 app 模块起步**，按 `net / realtime / control / map3d / trips / designsystem` 包边界组织；Hilt、Coroutines/Flow、OkHttp、Protobuf、Room、DataStore。Flutter/RN 在 WebRTC 解码、自定义 OpenGL 与 Android 生命周期/权限上都要额外插件或手写桥接，首版不选。
2. **视频/控制用 LiveKit Android SDK；遥测/点云/轨迹/事件用 OkHttp WebSocket + 二进制协议**。视频是只订阅不发布；控制命令走 WebRTC DataChannel（速度 lossy 20 Hz；`arm/release/estop/mode` reliable）；WSS 负责遥测、实时抽稀点云、轨迹批次、任务/事件、签名租约与续约，消息格式对齐 04/03（Protobuf3 + 分块）。
3. **3D 点云与轨迹用自研 OpenGL ES 3.0 渲染器（GLSurfaceView）**，Compose 负责周围 UI；不在控制页用 WebView，不引入 Unity。选点目标通常是地图地面：相机射线与地面求交比逐点拾取更稳定；点云只做视觉叠加，可达性最终由车端用代价地图校验。目标是在中端机上 10 万点级场景 ≥30 fps；26,690 点的演示场景应能 60 fps 级。
4. **安全交互是 App 的第一功能**：未取得控制租约并 `arm` 时不能发速度；接管用按住确认（原型 0.6 s）；摇杆/点动松手即送零速；切后台/锁屏/来电/断网立即释放租约；任意状态可一键急停（不依赖租约）；软件急停解除需确认 + 车端自检，硬件急停只提示现场复位。**v1 不做后台遥控**，因此不依赖“后台保活”的前台服务。
5. **登录不自研**：Keycloak OIDC Authorization Code + PKCE，系统 Custom Tabs/AppAuth，token 存 Android Keystore 保护的存储；设备绑定用二维码一次性码；网络用 TLS + 平台信任（是否证书固定按企业要求另定），禁止明文。
6. **构建目标**：minSdk 26、target/compileSdk 36（按 2026-12 时点）；arm64-v8a 为主；用 AAB 上架（Play App Signing），直装用签名 APK 并显式更新流程。必须验证 **16 KB page size**（Play 2027-02-01 更新门槛）、Android 17 的本地网络权限（仅未来本地直连需要）、开发者验证/分发政策，以及 LiveKit/WebRTC 原生库兼容性。
7. **交叉约束已对齐**：每会话建房/删房；`ws_ticket` 短时票据；`robot_id/mission_id`；任务需 AUTO 租约 + DataChannel arm；车端 task 状态权威；终态只由车端事件写；遥测/点云在 WSS 单帧 512 KiB 硬上限内，实时点云建议 ≤64 KiB；回放用任务相对时间。

---

## 1. 目标、假设与非目标

**核心场景**：操作员站在车旁或通过 4G/5G 远程查看；车辆执行选点循迹；遇障时 App 能看懂并决定继续/暂停/接管；事后回放三维轨迹。

**首版目标（Must）**

- 登录/绑定机器人；在线状态、链路、电量；显式接管、松手即停、点动/摇杆、速度上限、急停/解除（软件急停）；
- 三维点云地图加载（分块/缓存）、实时点云叠加、3D 浏览、点选航点与撤销、路线预览（车端返回）、滑动确认开始；
- 任务状态与进度、避障事件、重规划后的新旧路径、到达/失败/取消；
- 历史任务列表与三维回放（播放/暂停/拖动/事件）；
- 夜/日主题（地图始终深色）、减少动效、无障碍标签、链路与设备信息。

**非目标（v1）**：iOS/平板专门适配；后台/锁屏继续遥控或直播；多机器人同时操控；Web 遥控；本地直连/蓝牙遥控；语音/对讲/麦克风；自动充电；任意应用内视频剪辑；离线执行任务；自定义地图编辑/建图（地图由车端/管理端产生）；付费/订阅。

**假设**：Android 10+ 设备为主（minSdk 26 兼容但不承诺低端老机体验）；arm64-v8a；云在境内可达、TLS 443；LiveKit 原生库与相机（可选扫码）可用；设备有稳定网络；无 Google 服务的国内设备仅影响登录选择（OIDC 用 Custom Tabs 可工作），FCM 推送为可选。

---

## 2. 技术选型与对比

### 2.1 语言/UI

| 方案 | 优点 | 代价/风险 | 结论 |
|---|---|---|---|
| **Kotlin + Jetpack Compose** | 原生生命周期/权限/Touch；与 GLSurfaceView/相机/LiveKit 结合简单；一套语言；无障碍/测试工具成熟 | 需自己管理 Compose 与 GL 的边界和状态 | **选用** |
| Flutter | UI 快、跨端；可做 iOS 复用 | 视频/3D/后台/权限多用插件；自绘 3D 与 WebRTC 原生接入需平台通道；首版只 Android 的收益有限 | 不选 |
| React Native | 前端团队熟悉 | 视频/3D 原生桥、包体与性能问题；仍要写原生模块 | 不选 |

**不建议控制页用 WebView 承载整个界面**：WebView 会引入二次网络栈/权限/触摸与生命周期差异，无法可靠地做到“退后台立即释放 + 原生生命周期安全”。原型用浏览器只是交付演示；生产用 Compose + 原生 GL。

### 2.2 视频/控制与实时数据

| 方案 | 说明 | 评价 |
|---|---|---|
| **LiveKit Android SDK** | 订阅视频、DataChannel、TURN/ICE、重连；有官方 Android SDK；与自托管 LiveKit 一致 | **选用**；需验证版本/16 KB 对齐；只订阅、不采集麦克风/相机（扫码除外） |
| 自建 WebRTC（libwebrtc） | 控制力强 | 集成/维护成本高，Android 原生编译复杂，不建议首版 |
| WebView + LiveKit JS | 开发快 | 生命周期/后台不可控、调试差，不选 |
| WSS/MQTT 传输视频 | 无拥塞控制、延迟高、不适合 | 不选 |
| **WSS（OkHttp）传输遥测/点云/轨迹/事件/租约** | 与车端/云端同一契约；可缓存、分块、重连；无 LiveKit 包大小限制 | **选用**；单帧 ≤512 KiB，实时点云建议 ≤64 KiB；订阅可丢弃旧帧 |

- 需要同时维持 LiveKit 会话（视频 + 控制 DC）与 WSS（传感/控制面）。读取 04 §3.1：进入机器人会话时 `POST /v1/robots/{id}/session` 获取 `ws_ticket` 与 LiveKit token；房间按会话创建，离开/超时结束会话；token 不持久化。
- 视频/遥测/点云订阅只在“现场/地图”前台可见时保持；回放只走 WSS/REST，不占用视频房间。

### 2.3 三维渲染

| 方案 | 点云能力 | 选点/拾取 | 包体/性能 | 团队成本 | 结论 |
|---|---|---|---|---|---|
| **自研 OpenGL ES 3.0（GLSurfaceView）** | 点精灵/实例化/VBO；LOD/分块/裁剪；轨迹用 ribbon/tube 或屏幕空间条带 | 相机射线与地面求交稳定；必要时 GPU ID 拾取 | 包体最小；性能可控；需写矩阵/着色器/生命周期 | 中（需一位图形经验同学，代码可测） | **选用（首版）** |
| Filament / SceneView（PBR 引擎） | 材质/光影强；点云需自定义材质与缓冲，LOD 自己管 | 需自定义 raycast/GPU pick | 原生库增包体；点云不是其强项 | 中高 | 备选；若未来要高质量网格/机器人模型再评估 |
| Unity/Unreal | 3D 内容强 | 需插件/桥接 | 包体、启动、许可与输入延迟成本高 | 高 | 不选（除非产品要 3D 内容创作） |
| Three.js + WebView | 快速复用原型 | WebGL 拾取/触摸在 WebView 中可控但受 WebView 性能/内存影响 | 包体小但 WebView 性能/调试差；生命周期不可控 | 低 | 原型可用；生产不选 |

- 渲染场景：点云（静态地图分块 + 实时帧）、计划路线、已走轨迹（按进度分段着色）、航点标记、机器人朝向、障碍/重规划区域、地面网格、指北/比例尺（可用 2D 叠加层）。地图坐标与 04/REP-105 一致（`map` 帧 x/y，Three/Y-up 映射仅在原型展示层使用；生产 GL 直接使用 map 变量，避免混淆）。
- 为什么不用 Filament 做首版：核心画面是点云+线条+标记，不是 PBR 网格；自研更小、更可控，且方便实现“旧路线淡出/新路线绘制”的效果与 2D/俯视切换。若后续需要高保真机器人模型/阴影，可在同一数据层上替换渲染器。

### 2.4 其他库

OkHttp（REST/WSS）、kotlinx.serialization 或 Protobuf（与云端 IDL 对齐）、Room（地图清单/任务/轨迹缓存）、DataStore（主题、单位、偏好）、Hilt（DI）、AppAuth/Custom Tabs（OIDC PKCE）、CameraX + ML Kit Barcode Scanning 或 ZXing（扫码，可选）、WorkManager（地图下载/上传等可延后任务）、AndroidX Security/Keystore（token 加密）。不引入 MQTT broker；按 04 的通道分工执行。日志用可关闭的结构化 logger，禁止记录 token、完整视频/点云或精确位置到第三方分析。

---

## 3. App 架构

```mermaid
flowchart LR
  UI["Compose UI\n现场 / 地图 / 行程 / 设备"] --> VM["ViewModels + UiState"]
  VM --> CTRL["控制编排层\n租约/arm/输入/安全状态机"]
  VM --> MAP["3D 地图与选点\nGL 渲染器 + 相机/拾取"]
  VM --> TRIP["任务/回放\n轨迹与事件"]
  CTRL --> LK["LiveKit SDK\n视频 + DataChannel"]
  CTRL --> WSS["WSS 客户端\n遥测/租约/事件"]
  MAP --> WSS
  TRIP --> REST["REST API\nOIDC token"]
  MAP --> REST
  CTRL --> REST
  REST --> STORE["DataStore / Keystore"]
  MAP --> CACHE["Room + 文件缓存\n地图版本/分块/轨迹"]
  TRIP --> CACHE
```

**包/层边界（单 app 模块起步，稳定后再拆 Gradle 模块）**

- `core/designsystem`：tokens（颜色/字阶/圆角/动效）映射到 Compose；Theme；图标；无障碍组件。
- `core/network`：OkHttp、OIDC token 刷新、REST、WSS 重连、`ws_ticket`、遥测/点云/轨迹解码、去重/顺序。
- `core/realtime`：LiveKit 客户端封装、房间/令牌、视频渲染、DataChannel、连接状态映射。
- `core/control`：控制状态机、输入聚合（摇杆/点动/键盘）、租约/续约/倒计时、arm、零速、急停、释放；纯 Kotlin，可单测。
- `feature/live`：现场页、模拟/真实视频、遥测、接管、摇杆/点动/速度/急停、链路抽屉。
- `feature/map`：GL 渲染器、点云/地图缓存、相机控制、选点校验、路线抽屉、任务控制。
- `feature/trips`：列表、回放、时间轴、事件；`feature/device`：设置、主题、链路说明。
- **状态容器**：ViewModel + `StateFlow<UiState>`；一次性事件用 `Channel`；渲染状态（相机/GL）留在 renderer，不放进 Compose state 高频重排；界面不可见时暂停渲染。
- **线程**：UI 主线程；网络/解码/文件 IO 用协程/OkHttp dispatcher；GL 在专用线程；所有车控输入只在主线程或受控的 single-writer 状态机，禁止多处并发发速度帧。
- **离线缓存**：地图清单/分块按 `map_id+version` 校验（sha256）存 app 私有目录；Room 存任务摘要/轨迹/事件；最近一次地图可离线浏览与回放，但**不能离线控制/执行**；缓存超限 LRU 清理（上限为可配置，目标 ≤2 GB 可调）。

---

## 4. 关键流程与状态机

### 4.1 会话/连接

- 启动 → 读 token → 未登录则 OIDC（Custom Tabs + PKCE）→ 机器人列表 → 选择机器人 → `POST /v1/robots/{id}/session` → 得到 LiveKit token、`ws_ticket`、room/session 信息 → 并行建立 LiveKit 与 WSS → UI 显示“在线”仅当**两条链路都就绪且收到车端遥测**（或按明确能力显示部分可用）。
- 连接状态：`CONNECTING / ONLINE / DEGRADED（视频断/WSS 断） / RECONNECTING / OFFLINE`。视频断但 WSS 正常时提示“视频中断，请谨慎操作/已降速建议”；控制相关链路断则释放/禁用控制。重连用指数退避 + 抖动（1s→2s→4s→…上限 15s）；恢复后重新申请租约/arm，不自动续控、不自动恢复任务。
- 生命周期：`onStop`（含来电/切后台/锁屏/多任务）立即：停止发送速度帧 → 尝试发零速/ release → 调用 `DELETE /control-leases/{id}`（尽力而为）→ 关闭视频房间/会话。**不依赖网络成功**：车端租约 1 s + 命令 300 ms 兜底。返回前台显示“控制权已释放，请重新接管”。v1 不用前台服务维持后台遥控或直播；仅使用 `FLAG_KEEP_SCREEN_ON` 让前台操作时不熄屏，并在离开时清除。下载/缓存可用 WorkManager，不与控制混用。

### 4.2 控制状态机

```mermaid
stateDiagram-v2
  [*] --> NO_LEASE
  NO_LEASE --> REQUESTING: 按住“接管控制”
  REQUESTING --> ARMED: 租约 ACK + arm ACK
  REQUESTING --> NO_LEASE: 拒绝/超时/松开
  ARMED --> DRIVING: 摇杆/点动按下
  DRIVING --> ARMED: 松开/零速帧（仍 arm）
  ARMED --> RELEASING: 释放控制/切后台/断链/超时
  DRIVING --> RELEASING: 急停/断链/切后台
  RELEASING --> NO_LEASE: 本地状态清零
  ARMED --> ESTOP: 急停
  DRIVING --> ESTOP: 急停
  NO_LEASE --> ESTOP: 急停（lease_id 可空）
  ESTOP --> NO_LEASE: 软件急停解除确认（需租约/自检）→ 重新接管
  state NO_LEASE {
    [*] --> Idle
  }
```

- 按住接管：600ms 进度（Lucian #003 式），松开取消；仅在“未接管且无运行任务/已暂停”时可用。接管前/后均显示控制租约剩余时间/限速/链路。租约续约由 WSS 每 300ms 发；App 不做本地“自动续命”，续约失败 UI 立即从“已接管”降级并提示。
- 速度帧：20 Hz，最新值；`seq` 单调递增、带 `lease_id`、`vx/wz`；松开立即发零速帧（可发 2 次冗余）；车端再以 300ms 新鲜度兜底。App 不能发超过车端能力的值（UI 限幅 + 车端裁剪）。
- `arm` 是可靠 DataChannel 的一次性动作，带当前会话/lease；arm 失败或连接断开则回到未接管；任何链路恢复都不自动 arm。急停帧不依赖租约，任何状态可发。
- **急停**：按钮常驻现场页（任务中也在顶部状态条可见）；按下立即本地进入 ESTOP UI（不等待回执），同时发 reliable 急停；回执显示“已确认/未确认”。Server/云端安全参与者路径存在，但 App 不假设成功；若当前无媒体会话，App 走 REST 急停请求并提示“未确认，现场物理急停为准”。软件急停解除需取得有效租约、二次确认、车端自检；**HARD_ESTOP 无解除入口**。

### 4.3 地图与选点流程

1. 进入地图：从清单获取当前 `map_id/version`（按车端遥测），下载/校验分块；渲染静态点云与地图标注；订阅实时点云/位姿。
2. 浏览模式：拖动环绕、双指缩放；2D/俯视切换；点云图层可切换（静态/实时/障碍/轨迹）。
3. 选点模式：关闭旋转，提示“点地面添加航点”；点击屏幕 → 相机射线与 `map` z=0 平面求交（若点中有高度，投影至地面并明确说明）；转换到地图坐标；本地只做粗校验（场地边界、与已知静态障碍的间距、与已有航点最小间隔），不伪造“车端可达”。
4. 发起预览：`POST /robots/{id}/missions/preview`，带 `map_id/version` 和全部航点；等待 WSS 结果；展示路线/距离/ETA/不可达点。预览失败：保留航点、标出失败点与原因；用户可撤销/移动。
5. 开始：滑动确认 → 若尚无 AUTO 租约则申请（绑定 mission_id）→ `start` → 收到车端接受后 reliable DC `arm(mode=auto)` → 任务 RUNNING；任何一步被拒/超时回到预览态，显示原因。
6. 任务中：地图显示计划/实际轨迹/障碍/旧路线；抽屉显示进度、下一航点、事件；暂停/取消需确认（取消不等于急停，但应说明车会停在哪里/行为）；接管先请求暂停/取消任务，确认车端零速后释放 AUTO 租约，再申请 teleop 租约并 arm。**AUTO 与手动互斥**。

### 4.4 回放

- 行程列表分页加载；卡片显示标题/日期/距离/用时/避让；点击 → 下载该任务轨迹（分页/范围）与事件 → 使用对应 `map_id+version` 地图（本地缓存或下载）→ 3D 回放。
- 回放使用任务相对时间 `t_rel`；不依赖手机时钟。时间轴可拖动（大触控区 + 无障碍 slider 语义）；播放/暂停/倍速（可选 1×/2×）；事件标记可点击跳转；拖动中显示当前速度/模式/事件。
- 回放 UI 是只读模式：不显示控制/接管/开始按钮（避免误触），只保留返回/重播/时间轴；地图保持可旋转（用户可选择“跟随视角”）。

---

## 5. 安全与 Android 生命周期

| 场景 | 必须行为 | 不能发生 |
|---|---|---|
| 未接管/未 arm | 控件禁用并说明原因；仅看视频/点云/遥测 | 摇杆/点动可操作或发速度帧 |
| 松手/点动抬起 | 立即发零速帧 + UI 回弹归零 | 保持上一速度；等 1s 再停 |
| 切后台/锁屏/来电/分屏失焦/系统手势返回 | onStop/onPause 触发的 release 流程；停止发送；如前台服务（v1 无）也需通知 | 后台继续控制/视频；无提示地断掉后仍显示“已接管” |
| 应用被杀/断网 | 车端命令 300ms/租约 1s 兜底归零；重开 App 后显示未接管 | 假设服务端/车端会“自动继续” |
| 链路降级 | 区分 WSS 断、视频断、DC 断；控制所需链路缺失即禁用控制并释放；显示原因 | 仍显示已接管/可控制 |
| 急停 | 本地立即显示 ESTOP；发可靠 DC；显示已确认/未确认；任务中停止/进入 ESTOP | 等待服务器回执才改变 UI；允许继续控制；远程解除硬件急停 |
| 旋转/字体放大 | 布局不丢主操作；任务/接管不因旋转被重置为可操控；地图重绘 | 旋转导致控制状态丢失却仍显示已接管 |
| 权限被拒 | 扫码不可用时允许手工输入设备码；不因相机拒绝阻塞其余功能 | 请求与功能无关的权限（位置/麦克风/通讯录） |
| Doze/低电量 | 前台操作时正常；不依赖后台服务；可在“省电模式”提示降低点云/视频分辨率 | 靠忽略电池优化维持后台控制 |

- **不使用麦克风/位置/通讯录**；相机仅用于扫码，按需请求。Android 13+ 通知权限可选（仅事件/会话提醒，不影响控制）；通知内容避免敏感信息。
- **不将安全寄托于客户端**：所有“已停止/已接管”最终以车端状态与回执为准；App 在未确认时显示“未确认”，绝不显示“已停”来让操作员放松警惕。

---

## 6. 账号、安全与隐私

- **用户登录**：Keycloak OIDC Authorization Code + PKCE，Custom Tabs + AppAuth；passkey/TOTP 由 IdP 处理；App 不收集密码、不自建账号。Access token 短时、refresh token 轮换；token 以 Android Keystore 保护的加密存储保存，内存中最小化生命周期，不写日志/不进入崩溃上报。登出/换账号清空缓存与控制租约。
- **设备绑定**：扫码一次性码或手工输入设备码；绑定需登录用户操作，调用 `/v1/devices/claim`；不把设备密钥写入 App。
- **TLS**：仅 HTTPS/WSS，`network_security_config` 禁止明文；使用系统信任（Let's Encrypt 根轮换友好）。企业/高安全场景可增加证书固定/自签 CA 配置，但需提供升级与吊销方案，不默认开启叶子证书 pin。视频 WebRTC DTLS-SRTP；不关闭证书校验。
- **会话**：`ws_ticket` 短时、单次、用后即弃；LiveKit token 短 TTL、按会话；不把长期 token 放 URL/日志；会话结束/退出主动关闭；共享/截屏按企业策略（可选 `FLAG_SECURE`，不作为默认以防影响现场协作）。
- **数据最小化**：App 只拉当前机器人/任务所需地图与轨迹；缓存设置上限；退出/换账号可清除本地数据；默认不上传通讯录/位置/设备标识用于分析；崩溃日志需脱敏并给用户关闭选项（如接入）。
- **权限清单（首版）**：`INTERNET`、`ACCESS_NETWORK_STATE`、`CAMERA`（仅扫码，可拒绝）、`POST_NOTIFICATIONS`（可选）、`VIBRATE`。不申请后台位置、麦克风、读写外部存储、安装包权限（直装更新走用户显式下载安装，避免 `REQUEST_INSTALL_PACKAGES` 除非分发方案要求并评估政策）。
- **Android 17 本地网络**：若未来加本地 Wi-Fi 直连，target 17 需 `ACCESS_LOCAL_NETWORK` 运行时权限（属于 NEARBY_DEVICES 组）；v1 纯云中继不需要该权限，不预先申请。

---

## 7. 构建、分发、升级与合规

### 7.1 构建配置（建议）

- `minSdk 26`（Android 8.0）、`targetSdk 36`、`compileSdk 36`（2026-12 时点）；Kotlin、AGP 采用当时稳定版并固定版本；Gradle 版本目录统一。LiveKit 当前 Android SDK 2.32.x 系列（含 data channel；具体版本在建项时锁定并复核 release notes）。原生 ABI 首版 `arm64-v8a`；若需兼容 32 位旧机再评估 `armeabi-v7a`；不要无谓打包 x86。
- **16 KB page size**：Play 要求目标 API 35+ 的应用在 64 位设备支持 16 KB 内存页；自 2027-02-01 起不符合的更新无法发布（官方页）。LiveKit/WebRTC、原生库、JNI 与 APK/AAB 对齐均需验证；用支持 16 KB 的模拟器/真机、`zipalign -c -P 16 -v 4`、Play Console 预检；必要时升级 NDK/AGP/原生库。原型是浏览器页面，与 APK 16 KB 无关。
- **依赖/构建可复现**：锁定版本、版本目录、依赖校验与 SBOM；`assembleRelease` 开启 R8/资源收缩（保留序列化/LiveKit 反射所需规则）；Baseline Profile 可选优化启动/滚动。
- **签名**：Play App Signing 或企业签名；上传密钥与发布密钥分离、不入库；CI secret 管理；`apksigner verify --print-certs` 记录证书指纹；直装 APK 与商店包使用同一 applicationId/签名 lineage（如可行），避免无法升级覆盖。

### 7.2 分发与更新

| 渠道 | 优点 | 约束 |
|---|---|---|
| Google Play（AAB） | 自动更新、签名管理、分发可信 | 需 Play 账号/政策；目标 API/16 KB/数据安全表；Android Developer Verification 对参与商店/地区的影响需核实（官方：2026-09-30 起部分参与商店/地区开始保护，2027 继续全球推广） |
| 国内应用商店 | 覆盖国内设备 | 各商店审核/签名/权限与隐私政策差异；需逐家上架 |
| 企业 MDM/内部分发 | 可控设备、可强制版本 | 需 MDM/EMM；企业证书/策略 |
| 官网直装 APK | 最快试点 | 用户需允许安装未知来源（或企业 MDM）；不能静默更新；自行实现签名校验 + 下载 + 系统安装器；存在开发者验证/商店政策与信任风险 |

- **v1 建议**：试点用企业 MDM 或受控下载页发 APK（清晰 SHA-256、版本说明、隐私政策）；正式对外优先 Google Play/国内商店；直装更新做“检查更新 → 展示版本/哈希 → 用户确认下载 → 系统安装器”，不尝试绕过系统安装确认。
- **版本兼容**：App 在 `/session`/Hello 中报 `app_version`、协议版本、能力；服务端按兼容窗口拒绝/降级；不强制所有用户同时升级；安全相关强更必须说明原因与截止日。崩溃/ANR 监控（如 Firebase Crashlytics 或自建）需合规与脱敏。

### 7.3 政策/权限与验证清单

- Play Data Safety/隐私政策：说明收集账号标识、设备标识（如用于推送）、崩溃日志；不声明“不收集”若实际收集；视频/点云默认不录制。
- 目标 API 36（自 2026-08-31 起新应用/更新要求，官方页）；通知、相机、本地网络（若加）、前台服务（若未来加）都需要运行时权限/声明；若用前台服务，必须选对类型并满足前置条件（`connectedDevice` 等），v1 不支持后台控制。
- Android Developer Verification：官方规定 2026-09-30 起在部分地区/参与商店开始生效、2027 继续推广；分发方案须在发布前复核是否影响直装/商店/企业分发，必要时提前完成开发者验证。
- 16 KB/ABI/模拟器/真实设备测试记录；API 级别与权限变更回归；隐私政策与许可（OFL 字体）随包。

---

## 8. 性能、带宽与设备目标（设计目标，非实测）

| 项目 | 目标 | 说明 |
|---|---|---|
| 冷启动到机器人列表 | ≤2.0 s（中端机，热缓存可更快） | 网络/鉴权另计；首屏不做重初始化 3D |
| 首帧视频（会话建立后） | ≤1.5 s（良好网络） | 受 LiveKit/网络/解码影响；用硬件解码 |
| 视频 | 720p/15–25 fps，0.8–2.0 Mbps 自适应；弱网降 360p/≤0.6 Mbps | 不采集音频；H.264 优先；与 03/01 一致 |
| 控制输入到发送 | ≤30 ms（UI/状态机） | 不含网络；20 Hz 发送；松手立即零速 |
| 遥测/事件显示 | WSS 到端 p95 ≤300 ms + UI ≤200 ms | 10 Hz 遥测；事件不可丢 |
| 点云渲染 | 中端机 26k 点 60 fps 目标；10 万点/30 fps 目标；DPR 上限 2，低端自动降采样 | 静态分块 + VBO；实时帧复用；不可见时暂停；避免每帧重建 buffer |
| 地图加载 | 首屏所需分块 ≤2 s（已缓存）；10 MB @20 Mbps ≤10 s | 分块/离线缓存/预签名下载 |
| 回放拖动 | 拖动响应 ≤100 ms（本地缓存）；事件/轨迹与机器人同步 | 时间轴 > 10 Hz 更新不卡 UI；不要每帧重绘全部点位 |
| 包体 | ≤60 MB（估算；LiveKit 原生库占大头） | 字体/图标/图片本地化与裁剪；AAB 按 ABI 拆分 |
| 电量/发热 | 连续 30 分钟观看+地图，机身不因过热导致强制降频至不可用；目标耗电可接受（需真机量） | 后台停止视频/渲染；可见时降低帧率模式可选 |
| 设备基线 | 3 台不同厂商 Android 10/13/15+ 真机，含一台中端/低端 | 具体型号立项时冻结；arm64-only |

---

## 9. 测试与验收

- **单元/状态机**：控制状态机（未接管/接管/释放/急停/断链/后台/旋转）、租约倒计时与续约、限幅、输入聚合、解码器边界、waypoint 校验、时间换算。用 fake clock 测试 300 ms/1 s 时间窗。
- **Compose UI/无障碍**：四页签、地图选点/撤销、滑动确认、按住接管、主题、TalkBack、大字体、键盘/外接、减少动效；用截图回归（本机浏览器原型不能代替 Android 验证）。
- **集成/真机**：Keycloak OIDC PKCE、LiveKit 加入/订阅/重连、WSS ticket/订阅/重连、TURN 场景、弱网/切网、锁屏/来电/分屏/杀进程、权限拒绝、16 KB 模拟器/真机、低端机性能。使用测试环境 mock 车端；验收测“真实车端”另列。
- **安全**：静态扫描（依赖漏洞、硬编码密钥）、网络配置/明文检查、token 存储检查、日志脱敏、越权/重放、深处后台行为、SSL 校验；禁止发布 debug 构建。
- **验收出口**：核心安全场景 100% 通过（控制无后台运行、无链路失管、急停任何状态可用、无未确认状态被显示为已停）；关键流程在真机矩阵走通；性能/包体达到目标或记录偏差与接受人；隐私政策/数据安全表/许可就绪。

---

## 10. 交叉调研：车端/云端约束如何反推 App

| 约束来源 | App 设计后果 |
|---|---|
| 车端 task 状态权威（01） | UI 同时显示 workflow 与 robot_task_state；终态只在收到车端事件后显示；断链时显示“状态未知”，不本地推断“应该到了” |
| 租约 TTL 1s/续约 300ms、命令 300ms（01/03） | 租约/续约走 WSS，App 显示倒计时与续约失败降级；不做“本地自动续命”；控制链路上任何缺失都会快速停止 |
| AUTO 任务需租约 + arm（01/03） | 任务开始流程增加 AUTO 租约与 arm；接管必须先停任务；客户端不能绕过 |
| 每会话建房/删房、自托管无 token 撤销（03） | 进入实时会话才建房；离开/超时删房/离开；不缓存房间/令牌跨会话复用；重连重新加入新会话 |
| 点云/遥测走 WSS 二进制（03/04） | App 实时链路需 WSS + LiveKit 双栈；单帧 ≤512 KiB、点云建议 ≤64 KiB；丢旧不堆积；地图静态走 HTTPS 分块 |
| 3D 仅用于建图/展示，导航是 2D/2.5D（01） | App 明确 2.5D/3D 标注；选点最终由车端 2D 代价地图校验；不基于点云表面做“可通行”承诺 |
| 地图版本/外参版本（04） | 选点/回放绑定 `map_id+version`；过期/更换时禁用开始并提示；缓存按版本隔离 |
| 时间与回放（04） | 过期用服务端/车端时钟；回放用任务相对时间；App 时钟不参与安全判断 |
| Android 平台（16 KB/权限/后台/验证） | 构建/权限/更新策略按 §7；v1 不做后台控制；16 KB 与原生库尽早验证 |
| 用户/设备认证（03） | Keycloak OIDC + PKCE，不自研登录；设备扫码绑定一次性码；WS 用 ticket 而非长期 token |

---

## 11. 风险与未决

1. **LiveKit Android SDK/WebRTC 与 16 KB page size/arm64/低端机的兼容性与性能**未实测；需升级/验证或替换视频模块。
2. **公网弱网下 WSS 续约与 1s 租约的假过期率**未知；可能频繁停控。需与车端/云端联调，在 800–2000 ms 范围评估安全下限与体验折中；任何调整必须安全评审。
3. **自研 GL 渲染器的工作量与验证**：点云/轨迹/拾取/DPR/兼容 GPU 需专门测试；若团队缺少图形经验，务实备选是 Filament/SceneView（需重新评估点云能力与包体）或先做 2D 俯视 + 简化 3D。
4. **4G/5G 下视频稳定性与 TURN 成本**：企业网/运营商 NAT/只允许 443 TCP 的场景可能无法建立媒体或产生高额中继；App 需清楚说明“视频不可用但数据/控制仍可能可用”与降级路径。
5. **App 分发政策**：Google Play/国内商店/直装/MDM 的签名、上架、开发者验证、本地网络权限、16 KB 与隐私申报要求需在立项时核实并冻结；本方案不构成法律意见。
6. **登录体验**：Custom Tabs/Keycloak 在国内部分设备/网络可能体验不一；需要真实设备验证，并支持产品化的错误提示/重试；不自研登录的前提下无法完全消除。
7. **OTA 与版本漂移**：车端/云端/App 三方版本兼容矩阵需要联调验证；强制升级策略要提前定义。
8. 需要用户确认的 P0（3D LiDAR、视频是否首版必须、云端归属、分发渠道、断链策略、远程急停解除）见 [00 §6](00-调研摘要与跨端取舍.md)。

---

## 12. 主要来源（访问 2026-12-25）

- Android Developers — Target API level requirements（2026-08-31 起新应用/更新需 API 36）: <https://developer.android.com/google/play/requirements/target-sdk>
- Android Developers — Support 16 KB page sizes（Play 2027-02-01 更新门槛）: <https://developer.android.com/guide/practices/page-sizes>
- Android Developers — Android 17 behavior changes: local network permission: <https://developer.android.com/about/versions/17/behavior-changes-17>
- Android Developers — Foreground service types: <https://developer.android.com/develop/background-work/services/fgs/service-types>
- Android Developers — Developer verification（2026-09-30 起部分地区/参与商店；2027 推广）: <https://developer.android.com/developer-verification>
- Android Developers — Android Keystore / network security config: <https://developer.android.com/privacy-and-security/keystore> · <https://developer.android.com/privacy-and-security/security-config>
- OpenID Foundation — AppAuth for Android（OIDC PKCE/Custom Tabs）: <https://github.com/openid/AppAuth-Android>
- LiveKit — Android SDK: <https://github.com/livekit/client-sdk-android> · LiveKit Docs: <https://docs.livekit.io/>
- LiveKit Docs — Data packets（15 KiB reliable / ≤1300 B lossy 建议；本项目控制只走小包）: <https://docs.livekit.io/transport/data/packets/>
- Jetpack Compose / AndroidX: <https://developer.android.com/develop/ui/compose>
- 车端/云端详细来源见 `research/car/notes.md`、`research/backend/notes.md` 与 [01](01-小车端-AppImage-arm64.md)、[03](03-云端后端-Docker.md)。

> 本文件由 lead 基于 Android 调研资料与最终跨端口径整合定稿；实现前需按当时稳定版 Android/LiveKit/Play 政策复核版本与要求。
