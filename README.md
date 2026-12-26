> **室内巡线开发版** 请先读 [启动与验收](shell/car/pilot/README.md)。新增 pilot 和 probe 命令，Android 使用 HTTPS 导航台。下文为原版设计与历史记录。

# 巡野 ROVEPLOT · 调研与三端设计方案

> **工作名**（最终命名待定）· 方案版本 v0.1 · 2026-12-25
> 面向 Ubuntu arm64 巡检小车的三端设计包：**车端 AppImage + Android APK + 自托管 Docker 云端**，外加可离线操作的手机/控制台高保真原型与 UI/动效规范。

**先看这里（建议 3 分钟）**

1. [方案导航页](prototype/index.html)：一页看懂设计方向、三端架构、原型与取舍。
2. [手机原型](prototype/mobile/index.html)：现场 / 地图 / 行程 / 设备；试一下选点循迹、避障、接管与急停、三维回放。
3. [控制台原型](prototype/console/index.html)：机队实时监管、三维回放、服务健康。
4. 再按下面的顺序读文档。

> **重要边界**：本包包含设计评审稿与三端**构建链空壳**，但不含生产 AppImage / APK / 云端部署，也没有实车/真机/真实网络测试。空壳产物只由 GitHub Actions 构建，见下一节；它们没有真实控制、地图、账号或云端服务。原型里的点云、视频、遥测、避障与历史轨迹全部是**演示数据**（`prototype/shared/site.js`），不能当作实机能力或安全验证。文中的时延、带宽、容量、成本数字均为设计目标/估算。

## 0. 三端空壳与 GitHub Actions（实现进度）

按“先做出三端空壳并实际产出构建物”的要求，仓库已加入最小实现，所有编译/打包只在 GitHub Actions 运行（本机不构建）：

- 仓库：[jaycabin/roveplot](https://github.com/jaycabin/roveplot)（公开；2026-12-25 经确认公开以使用公共仓库的免费 Actions 额度）
- 工作流：[build-shells.yml](.github/workflows/build-shells.yml) → [Actions](https://github.com/jaycabin/roveplot/actions/workflows/build-shells.yml) · [![Build shells](https://github.com/jaycabin/roveplot/actions/workflows/build-shells.yml/badge.svg)](https://github.com/jaycabin/roveplot/actions/workflows/build-shells.yml)
- 源码与边界：[shell/README.md](shell/README.md) · 构建记录：[docs/07-三端空壳与Actions构建记录.md](docs/07-三端空壳与Actions构建记录.md)
- 产物（已发布在 [Release v0.1.0-shell](https://github.com/jaycabin/roveplot/releases/tag/v0.1.0-shell)）：`roveplot-car_0.1.0-shell_arm64.AppImage`、`roveplot-pilot_0.1.0-shell_debug.apk`、`roveplot-cloud_0.1.0-shell_docker.tar.gz`，含 `SHA256SUMS.txt`；本地下载副本在 `dist-shells/`（不进 Git）。
- 首次构建经过与验收边界：[docs/07](docs/07-三端空壳与Actions构建记录.md)；Actions 运行：[51793058209](https://github.com/jaycabin/roveplot/actions/runs/51793058209)（tag），[51792755164](https://github.com/jaycabin/roveplot/actions/runs/51792755164)（main）。

空壳范围：车端只读状态 API（没有真实控制/安全）、Android 单屏 Compose 占位（无网络/无危险权限）、云端状态容器（501 业务面；无 LiveKit/数据库/身份）。首次 Android 空壳用 compileSdk/targetSdk 35 打通链路，与 docs/02 的 target 36 仍有差距，详见 shell README。**这些产物不是 docs/01–04 的生产实现，不能用于实车或对外发布。**

---

## 1. 你的需求，和这份方案怎么回应

原始诉求包括：Ubuntu arm64 车端（AppImage）；Android 遥控端（APK）；云端远程控制；前进后退；手机看激光雷达三维模型；App 选点循迹；循迹中遇障自动规划绕开；手机看三维轨迹；UI 使用相关技能并带动效。我们把它们落成下面这张对照表：

| 你的要求 | 方案回应 | 设计证据/位置 |
|---|---|---|
| Ubuntu arm64 程序，AppImage | 车端 headless AppImage：自带 ROS 2 运行时；安装时解包 + A/B 符号链接 + systemd；签名/健康检查/回滚；内核/udev/BSP 明确列为外部前置 | [01 车端](docs/01-小车端-AppImage-arm64.md) |
| Android 手机遥控，APK | 原生 Kotlin + Jetpack Compose；LiveKit 做视频与控制命令；WSS 做遥测/点云/轨迹；显式接管 + 租约 + 松手即停 + 急停；APK 分发/签名/权限/后台策略 | [02 Android](docs/02-Android-APK.md) |
| 云端远程控制 / Docker | 自托管 Docker Compose：LiveKit OSS SFU、Go API/实时网关/worker、PostgreSQL + TimescaleDB、Valkey、SeaweedFS、Keycloak OIDC、step-ca、Caddy；控制租约与安全失效矩阵 | [03 云端](docs/03-云端后端-Docker.md)、[04 契约](docs/04-系统架构与接口契约.md) |
| 前进后退等遥控 | 手机摇杆 + 前进/后退点动 + 速度上限；设备端控制租约（TTL 1 s、300 ms 续约）、命令 300 ms 新鲜度、MCU 心跳 200 ms；松手/退后台/断链即停；任务中接管先暂停 | 手机原型“现场”、01 §5、04 §4.3–4.4 |
| 手机看 LiDAR 三维模型 | 真 3D LiDAR 时：静态 3D 点云地图（分块下载）+ 实时抽稀点云（1–2 Hz）；2D LiDAR 只能给 2.5D 地图，UI 必须如实标注。落地节奏按 01：先做 2D/2.5D 安全闭环，3D 建图以 PoC 门禁接入 | 01 §2/§4、手机“地图”、05 |
| App 选模型点循迹 | 地图“选点”模式点地面加航点 → 车端校验（地图版本/定位/可通行/可达）→ 返回预览 → 确认（滑动）→ AUTO 租约 + arm → 执行。**“循迹”解释为航点路线跟随，不是光学循线** | 手机原型“地图”、04 §3.4、05 §5.3 |
| 循迹中遇障自动重规划绕开 | 车端 Nav2（Smac 2D + MPPI + Collision Monitor + 受限恢复）+ 自研安全监督；App/控制台只展示“发现—重规划—绕行”事件与新旧路径；无可行路径即停车等待，不硬闯 | 01 §4/§5、04 §3.4、两端原型 |
| 手机看三维空间轨迹 | 实时轨迹增长 + 历史任务 3D 回放（播放/暂停/拖动/事件；任务相对时间）；地面机器人用 map 帧 SE(2)+高度，不伪造 6DoF/“飞行轨迹” | 手机“行程”、控制台“回放”、04 §3.5 |
| UI 用相关 skills、带动效 | “夜间测绘仪 / Surveyor”方向；Taste Skill 2.6 + Lucian UX/UI Prompt 1.2 + 普通语言文案；本地字体/令牌；动效围绕点云显现、路线绘制、避障重规划、接管/急停与回放；两主题、可访问性、`prefers-reduced-motion` | [05 UI/UX 规范](docs/05-UIUX与动效规范.md)、两套原型、`prototype/index.html` |

**两个必须澄清的平台事实**

1. **AppImage 只用于 Ubuntu arm64 车端**；Android 端交付 APK（AppImage 是 Linux 可执行封装，不能在 Android 上安装）；云端交付 Docker Compose 镜像栈。三者是不同生态产物。
2. **“三维模型”不是无条件的**：真 3D 点云需要 3D LiDAR 或等效深度传感器；2D 360° LiDAR + 里程计/IMU 能建 2D/2.5D 地图，导航可用，但不能凭空产出真 3D 点云。本方案不把 2.5D 冒充 3D；是否需要首版即真 3D 属于 P0 决策（见 §5）。原型里的点云可能看起来像“扫描出来的”，但它是代码生成的演示场地。

---

## 2. 方案一览

### 车端 · 巡野车端（Ubuntu arm64 AppImage）

- **主基线**：Ubuntu 24.04 + JetPack 7.x + ROS 2 Jazzy（arm64 Tier 1 至 2029-05）；22.04 + Humble 仅兼容构建（`Twist`/`TwistStamped` 等差异需适配与单独验收，v1 只承诺 24.04）。
- **导航永远 2D/2.5D**：Nav2 + Smac 2D + MPPI；AMCL 负责导航态定位（`map→odom`），轮速+IMU EKF 负责 `odom→base_link`；3D 点云地图由 RTAB-Map 在建图模式产出，只用于展示/审计，**不直接喂 v1 避障**；导航用高度带投影出的 2.5D 栅格。2D→3D 升级不改导航栈，但 2D LiDAR 产不出真 3D 地图。
- **安全**：硬件急停 → 独立 MCU（200 ms 心跳/限速/急停锁存）→ `safety_supervisor`（租约、模式、命令新鲜度、最终门控）→ Collision Monitor/速度平滑 → Nav2。安全关键全在车端；云端/手机只发请求。租约 TTL 1 s、云每 300 ms 续约；命令 300 ms 新鲜度；**断链默认 HOLD、不自动续跑**，恢复需新租约+重新 arm。
- **AppImage**：单文件分发；安装时解包 + A/B 符号链接 + systemd 运行，生产不依赖 FUSE（保留 extract-and-run 兜底）；不能打包内核/udev/JetPack BSP/NVIDIA 插件，需安装脚本与外部前置；升级签名、健康检查、回滚。
- 详见 [01 车端方案](docs/01-小车端-AppImage-arm64.md)。

### 手机端 · 巡野遥控（Android APK）

- **原生 Kotlin + Jetpack Compose**；LiveKit Android SDK 订视频/发控制命令；WSS 收遥测、实时点云、轨迹与事件；3D 地图用 **Compose 外壳 + 自研 OpenGL ES 3.0（GLSurfaceView）** 实时渲染；登录用 Keycloak OIDC + PKCE；v1 不做后台遥控/直播。
- **四个页签**：现场 / 地图 / 行程 / 设备；可按住接管、摇杆+前进/后退点动、速度上限、松手即停、一键急停；地图选点→预览→滑动确认→任务；避障事件与新旧路径；历史三维回放；主题/链路/速度/避障策略设置。
- **安全交互**：未接管不可控；按租约续约状态与失效释放（生产为 TTL 1 s / 300 ms 续约，UI 显示“续约正常/失效”，不做逐秒倒计时）；切后台/锁屏/断网立即释放并归零；急停任何状态可达、与租约解耦；硬件急停只提示现场复位、App 不提供远程解除。
- **分发**：2026-08-31 起 Google Play 新应用/更新需面向 Android 16（API 36）或更高；APK 直装/企业 MDM/商店分发、签名、16 KB page size、Android 17 本地网络权限与开发者验证等影响见 02。
- 详见 [02 Android 方案](docs/02-Android-APK.md)。

### 云端 · 巡野云端（Docker）

- **参考栈**：LiveKit OSS SFU（视频 + 控制 DataChannel）、Go `api`/`realtime-gateway`/`worker`、PostgreSQL 16 + TimescaleDB、Valkey、SeaweedFS（S3 API）、Keycloak OIDC（passkey/TOTP）、step-ca 设备 mTLS、Caddy；Docker Compose 单机起步；LiveKit 用 host 网络。
- **通道分工**：REST=控制面 JSON；WSS 二进制=遥测/实时点云/轨迹/任务与避障事件/签名租约；LiveKit=视频+控制命令（速度 lossy 20 Hz、`arm/release/estop/mode` reliable）；点云不塞可靠数据包，DDS 不出车。
- **控制权**：REST 申请/释放，WSS 下发签名租约并每 300 ms 续约（TTL 1000 ms）；显式 arm；单控制者；任务需 AUTO 租约；云端/控制台急停由“安全参与者”经可靠 DC 下发，无媒体会话时只记录请求。
- **每会话建房/删房**（自托管 LiveKit 无令牌撤销）；Keycloak OIDC 不自研登录；SeaweedFS 替代已归档的 MinIO CE，Valkey 替代多许可的 Redis 8（均需回归测试）；许可证/供应链注意事项见 03。
- **容量**：1 车试点 4 vCPU/8 GB；约 100 台注册车、20 路并发视频的参考规模为 8 vCPU/16 GB/500 GB（估算，需压测）；TURN 的 443-only 网络是最大验收风险。
- 详见 [03 云端方案](docs/03-云端后端-Docker.md) 与 [04 跨端契约](docs/04-系统架构与接口契约.md)。

### UI/UX 与原型

- 方向：**夜间测绘仪 / Surveyor**——地图是主角，地图与列表/事件联动；深色矿质底、暖骨白点云、测绘橙、图纸蓝；1px 细线、克制圆角。
- 动效：点云显现、路线绘制、避障重规划（发现→旧线淡出→新线绘制→绕行→轨迹增长）、接管按住填充、松手回弹、回放播放头。急停无延迟、无装饰。全部遵循 `prefers-reduced-motion`。
- 两套可操作原型都标注“原型 · 模拟数据”，并在手机/控制台各自 `NOTES.md` 中列出实际采用的 Lucian 元素、状态与已知限制。完整规范见 [05 UI/UX 与动效规范](docs/05-UIUX与动效规范.md)。

![手机原型：地图页，三维点云、航点与避让](shots/hub/phone-map.png)
![控制台原型：回放模式，三维轨迹与任务事件](shots/hub/console-replay.png)

*以上为原型截图（模拟数据）。更多截图见 `shots/`；建议直接打开 [手机原型](prototype/mobile/index.html) 与 [控制台原型](prototype/console/index.html) 操作。*

---

## 3. 跨端关键约定（评审时只记这 7 条）

1. **安全在车端**：物理急停 > 车端安全监督/MCU > 任务/手动 > 云端编排 > App；云端/手机不能旁路安全。
2. **两条实时通道**：LiveKit 只做视频 + 控制命令（速度 lossy、安全命令 reliable）；WSS 二进制做遥测/点云/轨迹/事件/租约。
3. **控制租约**：TTL 1000 ms、WSS 每 300 ms 续约、车端单调时钟判定；`arm` 后才能运动；松手/退后台/断链即归零；模式互斥，任务接管先暂停。
4. **任务由车端规划/执行**：App 发送航点意图（带地图版本与约束），车端校验并预览；执行中避障完全本地决策；无可行路径即 `HOLDING` 停车等待，不硬闯。
5. **车端 task 状态为权威**：`QUEUED/RUNNING/HOLD/PAUSED/ARRIVED/ABORTED/CANCELLED/ERROR/ESTOP`；云端/API 同时保留交互用 workflow 状态，终态只由车端事件写，不凭超时推进。
6. **每会话建房、删房**：自托管 LiveKit 不依赖 token 撤销；短 TTL token + 删房 + 对账。
7. **`mission_id`/`robot_id` 是对外统一字段**；地图/轨迹必须带 `map_id + map_version`；时间用“车端单调时钟做安全过期 + 任务相对时间做回放”。

完整字段、时序、错误码与失效表见 [04](docs/04-系统架构与接口契约.md)。

---

## 4. 调研与验证状态（诚实版）

**已完成**

- 一手资料调研：LiveKit（自托管/端口/数据包/遥测/机器人）、AppImage（FUSE/回退）、ROS 2/Nav2、Android 平台要求、Unitree/Foxglove/Viam 参考系统等；各端 `research/*/notes.md` 记录来源与访问日期（2026-12-25）。
- 三端方案、跨端契约、UI/UX 规范、安全/验收/路线图、可操作高保真原型、截图与自检记录。

**没有完成 / 不能宣称**

- 没有实车、没有真实 LiDAR 建图、没有真机 Android 安装运行、没有真实公网 LiveKit/TURN；空壳的 AppImage/APK/Docker 只在 GitHub Actions 上构建并做了文件级/容器烟雾验收，不是生产构建，也未在目标设备/系统实际安装运行。
- 没有实机延迟、带宽、制动距离、避障成功率、SOAK/稳定性或安全认证测试；文中数字均为设计目标或估算。
- 2D/3D SLAM 质量、AppImage 内 ROS 2 重定位、24.04 JetPack 7 可用性、Humble 兼容、Android 厂商后台限制、TURN 在 443-only 网络的表现等均需 PoC/样机验证。
- 竞品只做了官方公开资料级扫描，没有逐屏拆解其最新版 App 或取得内部数据。

**原型自检摘要（2026-12-25，headless Chromium + WebGL2；详细记录见各原型 NOTES）**

- 手机端：选点追加/撤销→滑轨确认→避障（发现/重规划/绕行/避让）→到达（16.1 m / 28.1 s，避让 1 次，+1.4 m）跑通；另测新增 5 号点后的 18.1 m 任务；接管按住 0.6 s、摇杆/点动松开归零、急停收回控制、解除不自动继续；行程回放与时间轴拖动；地图→现场→地图切换复测通过；console/page errors = 0。
- 控制台：实时/回放切换、机队切换、章节与时间轴拖动（约 19.6 s 暂停）、通知、服务健康、主题切换均跑通；1440×900 与 1100×800 无横向溢出；errors = 0。
- 方案导航页：1440 / 1100 / 390 宽无横向溢出；滚动显现 23/23 触发；全部本地图片可加载；errors = 0。
- 已知缺口：手机端“停车等待”策略、reduced-motion 全路径、隐藏/失焦自动释放等尚未逐一 e2e；本机低内存 headless 下曾在“地图→现场→地图”重建 WebGL 时出现不稳定（lead 复测通过，真机/普通桌面仍需复验）；没有 DPR=2 截图；控制台未做完整读屏审计。原型只验证交互/信息架构，不等同于 Android/真机验证。

**建议的下一步**：先开评审会确认 §5 的 P0；随后按 [06 路线图](docs/06-安全-验收-路线图.md) 的 M1（台架安全/AppImage）→ M2（本地导航）→ M3（云端）→ M4（Android）→ M5（3D 门禁）推进。M1/M2 的急停/watchdog 与本地安全停是上电闭环的前置门禁。

---

## 5. P0 待确认（决定后续架构/预算）

1. **3D 感知硬件**：是否接受首版配真 3D LiDAR？还是先按 2D/2.5D 安全闭环交付、3D 用门禁方式后接？型号/接口/预算/安装方式影响标定、算力、工期与所有“真 3D”宣传。
2. **“循迹”的定义**：确认是航点路线跟随；若指光学循线/轨迹复现，需要另立需求与算法。
3. **底盘与安全硬件**：车型、轮距/重量、底盘协议、最大速度、制动距离、是否已有独立 MCU/急停回路、急停复位规则。
4. **视频是否首版必须**：相机型号与编码能力；没有视频时可先上点云+遥测低带宽模式，但远程操控强烈建议有视频。
5. **云端归属与部署**：自用/对外、部署地域、是否接受 Keycloak/step-ca 等自托管组件、带宽预算与运维负责人。
6. **App 分发**：Google Play / 国内商店 / 企业 MDM / 直装 APK；影响签名、升级与合规路径。
7. **断链策略与软件急停解除**：是否接受 v1 默认 HOLD、不自动续跑；谁有权远程解除软件急停（硬件急停只能现场复位）。
8. **数据与隐私**：地图/点云/轨迹/录制保留期、是否需要视频录制、跨境/合规要求。

详细讨论见 [00 §6](docs/00-调研摘要与跨端取舍.md) 与 [04 §10](docs/04-系统架构与接口契约.md)。

---

## 6. 交付物与索引

| 路径 | 内容 |
|---|---|
| [prototype/index.html](prototype/index.html) | 方案导航页（设计方向、三端、原型入口、设计系统、决策与下一步） |
| [prototype/mobile/index.html](prototype/mobile/index.html) | Android 手机高保真交互原型（现场/地图/行程/设备） |
| [prototype/console/index.html](prototype/console/index.html) | Web 控制台高保真交互原型（实时/回放/服务健康） |
| [prototype/shared/](prototype/shared/) | 设计令牌、本地字体、Three.js、演示场地数据与模拟器 |
| [prototype/DESIGN_BRIEF.md](prototype/DESIGN_BRIEF.md) | 给原型制作者的设计简报（含验收底线） |
| [docs/00-调研摘要与跨端取舍.md](docs/00-调研摘要与跨端取舍.md) | 需求拆解、参考系统、跨端矩阵、关键取舍、P0 |
| [docs/01-小车端-AppImage-arm64.md](docs/01-小车端-AppImage-arm64.md) | 车端调研与设计（ROS 2/Nav2/安全/AppImage） |
| [docs/02-Android-APK.md](docs/02-Android-APK.md) | Android 端调研与设计（架构/3D/安全/APK） |
| [docs/03-云端后端-Docker.md](docs/03-云端后端-Docker.md) | 云端调研与设计（通道/租约/存储/Compose/安全/成本） |
| [docs/04-系统架构与接口契约.md](docs/04-系统架构与接口契约.md) | 三端契约、时序、API/字段、失效表、延迟/带宽预算 |
| [docs/05-UIUX与动效规范.md](docs/05-UIUX与动效规范.md) | 设计系统、组件、文案、动效、可访问性、验收清单 |
| [docs/06-安全-验收-路线图.md](docs/06-安全-验收-路线图.md) | 安全原则/FMEA、验证矩阵、里程碑、风险与成本口径 |
| [research/](research/) | 车端/Android/云端调研笔记与来源 |
| [shots/](shots/) | 原型截图与自检产物 |
| [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) | 字体/Three.js/Lucian 等许可说明 |

**原型自检**（如本机缺少 Chrome/WebGL，请用支持 WebGL2 的桌面 Chrome/Edge 打开）：

```sh
# 截图 + console/page error 检查（脚本会报告错误并以非零退出码失败）
CHROME_PATH=/data/dsh/home/.local/bin/taste-chrome node roveplot/tools/shot.cjs \
  --url roveplot/prototype/mobile/index.html --out roveplot/shots/check-mobile.png \
  --w 412 --h 915 --mobile --wait 2500

CHROME_PATH=/data/dsh/home/.local/bin/taste-chrome node roveplot/tools/shot.cjs \
  --url roveplot/prototype/console/index.html --out roveplot/shots/check-console.png \
  --w 1440 --h 900 --wait 2500
```

> 原型内的 3D 地图、演示场地与模拟器说明见 [prototype/shared/SITE_CONTRACT.md](prototype/shared/SITE_CONTRACT.md)。不要修改 `shared/`；用 `prototype/index.html` 的链接打开各原型即可。

---

## 7. 许可与声明

- 字体（Noto Sans SC、Instrument Sans、IBM Plex Mono）为 SIL OFL 1.1；Three.js 为 MIT；Lucian 元素为 MIT 且保留原始版权注释；详见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。
- 本方案中的外部事实引用均给出来源链接；设计与原型为原创（除明确移植的 Lucian 元素外），演示数据由 `prototype/shared/site.js` 生成。
- 安全关键系统需在真实硬件、真实场地由具备资质的人员完成风险评估与验证；本设计包不能替代实车安全评审、法律/合规意见或供应商报价。
