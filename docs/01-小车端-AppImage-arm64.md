# 01 · 小车端（Ubuntu arm64 AppImage）调研与设计

> 巡野 ROVEPLOT ｜ 车端平台 ｜ v0.1.1 设计稿（跨端对齐） ｜ 2026-12-25 ｜ car-platform
> 范围：Ubuntu 22.04/24.04 arm64、ROS 2、Nav2、SLAM、安全闭环、AppImage 交付、车-云-端接口。
> 读法：**数字除注明外均为设计目标或工作假设，不是实测**；接口按 lead 最终裁决 + 第二轮跨端对齐（D4–D6/D8）：**REST=JSON（含租约申请/释放、mission 创建/取消）；LiveKit 只承载视频 + 控制命令——速度帧走 lossy（约 20 Hz、带 `seq`/`lease_id`），`arm/release/急停/mode` 走可靠 DataChannel；签名租约及其续约/撤销与状态、遥测、实时抽稀点云、轨迹批次、mission/避障事件走 WSS 二进制（Protobuf3，点云分块可 LZ4）；对外标识统一 `robot_id`/`mission_id`（车端内部 `task_id` 1:1 映射）；车端只出站、不开放入站端口；时基为 NTP/PTP UTC + 单调时钟，命令以车端接收时间失效**。此前“WSS 承载租约/传感面 + DataChannel 只发控制”与“data track 承载遥测/点云”的草案均已被本版取代。
>
> **变更说明（v0.1.1，2026-12-25，第二轮对齐）**：① LiveKit 改为**按会话建房/结束删房**（自托管无 token 撤销，删房=令牌失效），车端每会话入房，不再常驻“一车一 room”；② 对外标识统一 `robot_id`/`mission_id`，内部 `task_id` 仅作车端内部键并 1:1 映射；③ WSS 单帧硬上限 **512 KiB**，实时点云建议 **≤64 KiB/帧**，静态地图走 **HTTPS 分块**；④ mission start 必须 **AUTO 租约（`scope=auto` 绑定 `mission_id`）+ reliable DataChannel `arm`**；⑤ 云端/控制台急停允许“**云端安全参与者**”（已认证、具 e-stop 权限）经可靠 DC 下发，`lease_id` 可为空；**无媒体会话时只能记录请求**；⑥ 确认急停例外与云审计（见 §5.2/§6.2）。其余安全结论不变。

## 0. 结论摘要与关键取舍

### 0.1 结论

1. **基线 24.04 + JetPack 7.x + ROS 2 Jazzy**：Jazzy 在 Ubuntu Noble arm64 为 Tier 1，支持到 2029-05；JetPack 7 基于 Ubuntu 24.04 且官方支持 Orin。22.04 + Humble 仅作兼容构建（Humble 到 2027-05）：Humble 的 Nav2 控制器发 `Twist`，Jazzy 发 `TwistStamped`，需适配且单独验收，不进 v1 主发布。
2. **导航固定 2D/2.5D；3D 只做建图与展示**：Nav2 用 Smac 2D + MPPI + AMCL；轮速+IMU 的 EKF 唯一发布 `odom→base_link`，AMCL 唯一发布导航态 `map→odom`。3D 点云地图由 RTAB-Map 在建图模式产出，供手机/审计，不直接喂 costmap、不参与 v1 避障；导航仍用高度带投影出的 2.5D 栅格。**2D→3D 升级不改导航栈；但 2D LiDAR 产不出“三维点云地图”。**
3. **安全关键全在车端**：硬件急停链 → 独立 MCU → 安全监管进程 → Collision Monitor/速度平滑 → Nav2；云/手机只发请求。租约由云端签名、**TTL 1.0 s、车端单调时钟计时、云每 300 ms 续约**；物理急停、心跳丢失 200 ms、命令超时 300 ms 均导向停车，安全链失效不自动恢复。
4. **失联语义**：遥控链路断、租约过期或 WSS 失联→租约无法续→立即零速；AUTO 进入 **HOLD（原因 `LINK_LOST`/`CLOUD_LOST`），不自动续跑**，重连后须新租约+显式 arm/恢复。v1 不提供“断网继续跑”；视频断而控制/租约在时不强制停车，但提示降级并限速 0.3 m/s。
5. **通信分工（lead 统一口径 + 第二轮对齐）**：LiveKit 只承载**视频 + 控制命令**——速度帧走 lossy（约 20 Hz、带 `seq`/`lease_id`），`arm/release/急停/mode` 走可靠 DataChannel；**LiveKit 按会话建房、结束删房**（自托管无 token 撤销，删房=令牌失效），车端每会话入房、不常驻一车一 room。**租约申请/释放由 REST 发起**；签名租约（`scope=auto` 绑定 `mission_id`）、续约、撤销与状态经 WSS。遥测、实时抽稀点云（建议 ≤64 KiB/帧）、轨迹批次、mission/避障事件走 **WSS 二进制**（Protobuf3，单帧硬上限 512 KiB，点云分块可 LZ4；静态地图走 HTTPS 分块）。对外标识统一 `robot_id`/`mission_id`（内部 `task_id` 1:1 映射）；**点云不塞可靠数据包，DDS 不出车**。LiveKit Robotics 的“身份校验、租约、失联停车、本地限幅”可采纳，但其 data track/RPC 与 Portal for ROS **不作默认数据面、不进安全闭环**（data track 仅列为未来弱网优化评估）。
6. **AppImage 交付**：单文件分发 + `install.sh` 解包到 `/opt/roveplot/releases/<ver>` + 原子符号链接 + A/B 回滚 + systemd 运行；**生产不依赖 FUSE**，`AppRun` 只设环境与入口。udev 规则、systemd unit、组权限、内核/驱动/JetPack、NVIDIA 多媒体插件**不能**打进 AppImage，由安装脚本与刷机负责。
7. **速度包线**（与原型一致，待确认）：自动巡航 0.6 m/s、遥控上限 0.5 m/s、本地硬限 0.8 m/s、角速度 ≤1.2 rad/s；倒车自动 ≤0.2、遥控 ≤0.3 m/s；加/减速度 ≤0.8/1.2 m/s²。低速、可停、不高速避障。
8. **主风险**：3D 建图在长走廊/低特征/振动下漂移与栅格质量；Orin 上 Smac+MPPI+3D 建图的 CPU/时延；AppImage 内 ROS 2 重定位与体积；MCU 协议/安全责任未定；弱网后台。**先交付 2D + AppImage + 安全闭环，3D 建图过 PoC 门禁再进。**

### 0.1.1 关键取舍

| 决策点 | 选定 | 备选与代价 |
|---|---|---|
| OS/ROS | 24.04 + Jazzy（主），22.04 + Humble（兼容） | 26.04 + 新 LTS：JetPack 未对齐；只做 22.04：BSP 过时。代价是双构建 |
| 交付 | AppImage + 安装脚本 + systemd | 直接 FUSE 运行：依赖内核/FUSE；`.deb`：系统集成好但需 apt 仓库与双发行版；Docker：设备/GPU 重、资源大。 |
| 定位 | 导航态 AMCL；建图态 slam_toolbox 或 RTAB-Map | 3D SLAM 直接定位：耦合安全、算力高、无收益；slam_toolbox localization：重定位弱；放弃：无重定位。 |
| 建图 | 2D slam_toolbox；3D RTAB-Map | FAST-LIO2 前端：无回环；LIO-SAM：原版 ROS 1、回环慢；Cartographer：ROS 2 维护/调参成本。 |
| 导航插件 | Smac 2D + MPPI；RPP 备用 | NavFn：默认但贴角；Smac Hybrid-A*：非圆/倒车才值；DWB：旧默认、调参多。 |
| 控制链 | 安全监管内单权威 mux + 最终门控 | twist_mux：不感知模式/租约；各源直连 MCU：多入口不可审计。 |
| 通道 | LiveKit 按会话建房/删房，只走视频+控制；租约+传感面走 WSS 二进制；标识 robot_id/mission_id | WebRTC data track 传遥测/点云：低时延但三端未对齐、缓存/回放/背压弱，仅未来优化评估；全 WSS 控速：队头阻塞、时延不达标。 |
| 恢复 | 自研受限 BT：清栅格→等待→后向 ≤0.25 m（后向安全） | Nav2 默认：旋转 1.57 rad、后向 0.30 m、重试 6 次，窄道/盲区危险。 |

## 1. 需求、假设与非目标

- **功能**：F1 手机遥控前进/后退/转向（按住生效、松开即停）；F2 手机看 3D 点云（地图+按需实时）；F3 选点成航点、车端校验后执行；F4 循迹遇障自动减速/停车、重规划绕行并继续；F5 手机看 3D 轨迹/回放；F6 地图、轨迹、事件云留存。
- **安全**：S1 云/App/网络全失效时本地急停仍能停车；S2 链路、传感、定位、执行任一异常导向安全停车；S3 单点软件故障不产生非预期运动，默认停、不自动恢复；S4 超速、倾覆、碰撞、堵转独立保护；S5 安全不依赖 Android/云/Wi‑Fi。
- **运维**：O1 自启到待命但不自动使能；O2 事故可回放；O3 升级可回滚、升级/回滚期禁动；O4 无 GUI 可运行。
- **假设**：两轮差速+万向轮，30–60 kg，轮距≈0.45 m、轮径≈0.15–0.20 m、编码器 ≥1024 CPR；轮速闭环在 MCU，标定参数写配置。场地室内/场院、平坦或 ≤8° 缓坡、无台阶，单场地 ≤200 m×200 m。Jetson Orin Nano Super 8 GB（6 核 A78AE、67 TOPS 稀疏）、SSD ≥128 GB、无 GUI。2D/3D LiDAR（3D 16–32 线、10 Hz）、IMU ≥100 Hz、摄像头可选；3D 建图需 LiDAR–IMU 硬件同步。独立 MCU、独立供电、常闭物理急停直接断使能/刹车；MCU 固件独立签名升级。云自托管 Docker；车端只出站；4G/5G/Wi‑Fi；云 RTT 20–60 ms；chrony 对 UTC，安全计时只用单调时钟；无 GNSS。
- **非目标**：高速/载人/开放道路/涉水/越野极限；全自主脱离监管；多车协同；iOS/桌面；取消 MCU 的纯软件安全；SIL/PL/ISO 13849 认证；3D 点云直接做碰撞判定；AppImage 内分发内核/驱动/CUDA/多媒体插件；自动充电对接。

## 2. 硬件/OS 抽象、传感器与执行器

### 2.1 分层

| 层 | 组件 | 对上层 | 车端职责 |
|---|---|---|---|
| 计算 | Orin Nano + Ubuntu + ROS 2 | 进程/ROS 图 | 调度、日志、看门狗、AppImage 运行时 |
| 感知 | 2D/3D LiDAR、IMU、编码器、摄像头、急停/保险杠 | `/scan_nav`、`/points`、`/imu/data`、`/wheel/odom`、视频、MCU 状态 | 统一 REP‑105、SI 单位、时间戳、失效检测 |
| 执行 | MCU、电机驱动、刹车、急停回路 | 目标 `v/ω`+心跳；编码器/故障 | 速度门控、看门狗、模式仲裁、记录 |
| 定位 | EKF、AMCL/建图 SLAM | TF、位姿/协方差 | 唯一 TF 权威、模式切换、健康评估 |
| 通信 | bridge、视频编码 | 控制/遥测/点云/事件 | 只传输与校验来源，不做安全决策 |

安全与导航只依赖归一化接口，不依赖 LiDAR 型号；驱动层吸收厂商差异、时间戳与外参。

### 2.2 2D LiDAR 升级 3D 的兼容边界

| 项 | 2D 配置 | 3D 配置 | 边界 |
|---|---|---|---|
| 数据 | `LaserScan` 单平面 | `PointCloud2` 多线带高度 | 归一化为 `/scan_nav`（导航/AMCL/安全）+ `/points`（建图/展示） |
| 建图 | slam_toolbox | RTAB-Map | 换建图后端；导航栈不变 |
| 3D 点云地图 | **无** | 有 | 产品要 3D 点云就必须 3D LiDAR 或另加深度相机（非本方案） |
| 导航 | 2D costmap+AMCL | 高度带投影 2.5D 栅格+AMCL | Nav2/AMCL 接口不变 |
| 障碍高度 | 单平面 | 高度带过滤，覆盖低矮/悬空 | 高度带错→漏检/误检；与 MCU 无关 |
| 近场盲区 | LiDAR 盲区 | 3D 近场盲区更明显 | 由保险杠/超声/安全触边覆盖（待确认） |
| 算力 | 低 | 建图模式显著更高 | 建图与自动导航互斥 |

### 2.3 “三维点云地图”与“2.5D 占用栅格”不是一回事

| 维度 | 三维点云地图 | 2.5D 占用栅格 |
|---|---|---|
| 内容 | `(x,y,z,intensity)` 点/体素 | 2D 网格；每格为高度带内占据/空闲/未知；Nav2 voxel layer 内部 3D 列后压扁为 2D |
| 用途 | 手机 3D 看、审计、后续 3D 定位/语义 | 规划、控制、代价膨胀、AMCL |
| 生产/消费 | RTAB-Map（或 FAST-LIO 前端）→ Android/云回放 | 3D 点云按高度带投影（或 slam_toolbox 直接产出）→ Nav2/AMCL/Collision Monitor |
| 规模（假设） | 20 万–100 万点，压缩后 2–15 MB | 200 m 见方 @0.05 m≈1600 万格，原始 16–64 MB |
| 不能做 | 不能直接当 costmap：无膨胀/自由空间语义，噪声与悬空物未处理 | 不是真 3D：无悬空物/坑沟推理，坡度易误判；高度带错即漏检 |

**规则**：同一 `map_id` 的 2D 栅格必须由同一次 3D 建图会话的同一份点云投影生成（同源、同原点、同会话），与 3D 点云一起打包；禁止 2D/3D 来自两次独立建图。`voxel_layer` 的 `z_voxels` 上限 16，`publish_voxel_map` 调试开销大；高度带初始 `[0.10, 1.20] m`（按车体/货架标定）。近场盲区由保险杠/超声补盲。

### 2.4 OS 与运行时

Ubuntu 24.04（标准支持到 2029-05；22.04 到 2027-05）+ JetPack 7.x（Linux 6.8，支持 Orin）。Jetson 需刷 JetPack，AppImage 不替代 BSP。ROS 2 Jazzy；RMW 默认 Fast DDS，3D 点云链路设 `FASTDDS_BUILTIN_TRANSPORTS=LARGE_DATA`（RTAB-Map README 建议）；仅 2D 可评估 Cyclone DDS；同域必须同一 RMW。实时性：安全进程可用 `SCHED_FIFO`（需 rtprio/CAP_SYS_NICE），Nav2 的 `use_realtime_priority` 默认关，实测后再开；**不是硬实时系统，硬实时保护在 MCU/硬件**。chrony 对时；3D 建图需 LiDAR–IMU 硬件同步（FAST-LIO 明确“必须同步”）。

### 2.5 执行器与 MCU 边界

- 主机→MCU：50 Hz 目标 `(v,ω)` + 20 Hz 心跳 + 序号 + 模式 + CRC；MCU 只执行新鲜且校验通过的帧。
- MCU→主机：编码器速度/里程、电流、故障位、急停状态、倾角（若 MCU 侧有 IMU）、电池摘要，50–100 Hz。
- MCU 职责：轮速闭环、电流/加速度限幅、心跳超时 200 ms→零速/刹车、过流/堵转、倾角、急停锁存、上电自检、故障记录。**MCU 固件不走 AppImage 升级**；ROS 2/Wi‑Fi/云不得参与停车最终执行。

## 3. 软件架构

### 3.1 架构图

```mermaid
flowchart TB
  subgraph CAR["车端（Jetson Orin Nano / Ubuntu arm64）"]
    subgraph SENS["传感与执行"]
      L2["2D LiDAR"]; L3["3D LiDAR"]; IMU["IMU"]; ENC["轮编码器"]; CAM["摄像头"]; ESTOP["物理急停回路"]
    end
    subgraph EST["定位与地图（模式互斥）"]
      EKF["EKF 轮速+IMU<br/>odom→base_link"]
      MAP["建图模式<br/>slam_toolbox(2D)/RTAB-Map(3D)<br/>map→odom"]
      AMCL["导航模式 AMCL<br/>map→odom"]
      PROJ["高度带投影<br/>3D→/scan_nav+2.5D 栅格"]
      BUNDLE["地图包：2D 栅格+3D 点云"]
    end
    subgraph NAV["Nav2（仅导航模式）"]
      BT["bt_navigator+自定义 BT"]; PL["planner_server<br/>Smac 2D"]; CT["controller_server<br/>MPPI 20Hz"]; BH["behavior_server<br/>受限恢复"]; VS["velocity_smoother"]; CM["collision_monitor"]
    end
    subgraph SAFE["安全域（独立 systemd 单元）"]
      SUP["safety_supervisor<br/>模式仲裁·租约·看门狗<br/>command mux+最终门控"]; MCU["安全 MCU<br/>电机/刹车/急停锁存"]
    end
    subgraph COMM["通信域（非安全关键）"]
      BR["bridge：WebRTC 控制 + WSS 二进制"]; VID["GStreamer+H.264 硬编"]
    end
  end
  CLOUD["云端 Docker：LiveKit SFU（按会话建房/删房）+ WSS 后端 + REST + 存储"]
  APP["Android App"]
  L2 -->|"/scan_nav"| AMCL
  L2 -->|"/scan_nav"| CM
  L3 -->|"/points"| PROJ
  L3 -->|"/points"| MAP
  L3 -->|"/points"| CM
  PROJ -->|"/scan_nav+2.5D 栅格"| AMCL
  PROJ -->|"2.5D 栅格"| BUNDLE
  MAP -->|"3D 点云+2D 栅格"| BUNDLE
  MAP -.->|"建图模式 map→odom"| BT
  AMCL -->|"导航模式 map→odom"| BT
  BUNDLE -->|"栅格/点云"| AMCL
  IMU --> EKF
  ENC --> EKF
  EKF -->|"odom→base_link"| BT
  BT --> PL
  PL -->|"/plan"| CT
  CT -->|"/cmd_vel_nav"| SUP
  BT --> BH
  BH -->|"/cmd_vel_nav"| SUP
  BR -->|"/cmd_vel_teleop"| SUP
  BR -.->|"/roveplot/lease + 控制命令/急停"| SUP
  SUP -->|"/cmd_vel_muxed"| VS
  VS -->|"/cmd_vel_smoothed"| CM
  CM -->|"/cmd_vel_safe"| SUP
  SUP -->|"v,ω+心跳+模式"| MCU
  ESTOP -.->|"常闭回路断使能/刹车"| MCU
  CAM --> VID
  VID <-->|"WebRTC 视频轨"| CLOUD
  BR <-->|"WebRTC 控制命令（按会话入房）+ WSS 二进制（租约/遥测/点云/轨迹/mission）"| CLOUD
  CLOUD <-->|"REST + WebRTC + WSS"| APP
```

### 3.2 进程/线程模型

| systemd 单元 | 内容 | 频率（目标） | 故障与恢复 |
|---|---|---|---|
| `roveplot-safety` | 安全监管 + 命令 mux + 租约/急停验签 + MCU 链路；**唯一**向 MCU 发速度的进程 | 门控 50 Hz；检查 10 Hz；MCU 读 50–100 Hz；`SCHED_FIFO` 可选 | 崩溃→MCU 200 ms 心跳超时刹车；拉起后 IDLE；`OOMScoreAdjust=-900` |
| `roveplot-nav` | 驱动、EKF、地图包、AMCL 或建图 SLAM、Nav2 全部节点 | 控制 20 Hz；costmap 5–10 Hz；建图 10 Hz；EKF 50 Hz | 崩溃→无指令→门控零速；重启不续跑；建图/导航互斥 |
| `roveplot-comm` | bridge（WSS 二进制：租约/遥测/点云/轨迹/mission 事件；DataChannel：速度帧、arm/release/急停/mode；按会话入 LiveKit room，无会话不入房）、GStreamer 编码 | 遥测 10 Hz；控制接收 20 Hz；视频 15–30 fps | 崩溃→租约/控制断→停车；重启后重新租约/arm；会话结束删房后令牌失效 |
| MCU 固件 | 轮速闭环、限幅、看门狗、急停锁存 | 100–200 Hz；心跳监测 20 Hz | 主机丢失 200 ms→刹车；硬件急停最高 |
| 维护 | `roveplotctl mapping on` 停 nav 后以建图 launch 启动；仅本地触发 | 遥控 ≤0.3 m/s | 建图完落盘地图包，回导航态 |

安全进程固定一核（如 core 5），comm 用 core 4–5，nav 用 0–4（先测量再绑）。内存上限：safety 1 GB、nav 4 GB、comm 2 GB；整机常驻 ≤6.5 GB。`map→odom` 任何时刻只有一个发布者。

### 3.3 ROS 2 图与 QoS

节点：`lidar_driver`、`imu_driver`、`ekf_local`、`lidar_projection`（3D）、`slam_toolbox`/`rtabmap`（仅建图）、`map_server`、`amcl`、`planner_server`、`controller_server`、`bt_navigator`、`behavior_server`、`velocity_smoother`、`collision_monitor`、`safety_supervisor`、`roveplot_bridge`、`video_encoder`。同机、同一 `ROS_DOMAIN_ID`（Linux 取 0–101 之一，全车队唯一）；DDS 仅限本机/车内网络，防火墙阻断外部，**不跨 WAN**。

| Topic | 类型 | 发布→订阅 | 频率（目标） | QoS |
|---|---|---|---|---|
| `/scan_nav` | LaserScan | 驱动/投影→AMCL、CM、costmap | 10–20 Hz | SensorDataQoS：BestEffort/Volatile/KeepLast(5) |
| `/points` | PointCloud2 | 3D 驱动→建图/投影/CM | 10 Hz | Reliable/Volatile/KeepLast(2)+`LARGE_DATA`；RTAB-Map 需 `qos:=1` |
| `/imu/data` | Imu | 驱动→EKF | 100–200 Hz | SensorDataQoS KeepLast(10) |
| `/wheel/odom`、`/odom` | Odometry | MCU 桥→EKF→Nav2 | 50–100/50 Hz | Reliable/Volatile/KeepLast(5) |
| `/tf`、`/tf_static` | TFMessage | 全节点 | 50–100 Hz/静态 | `/tf` Reliable；`/tf_static` TransientLocal/Reliable |
| `/map`、costmap | OccupancyGrid | map_server/costmap→Nav2 | 1 Hz/按需 | Reliable/TransientLocal/KeepLast(1) |
| `/cmd_vel_nav`、`/cmd_vel_teleop`、`/cmd_vel_muxed`、`/cmd_vel_smoothed`、`/cmd_vel_safe` | TwistStamped | controller/behavior/bridge→safety→smoother→CM→safety | 20–50 Hz | Reliable/Volatile/KeepLast(1)，带 header.stamp |
| `/roveplot/lease` | 自定义 MotionLease | bridge→safety | 3 Hz | Reliable/Volatile/KeepLast(1) |
| `/safety/state` | 自定义 SafetyState | safety→bridge/记录 | 10–20 Hz | Reliable/Volatile/KeepLast(10) |
| Actions | nav2_msgs/action | bridge→bt_navigator | 事件 | Reliable；目标带内部 `task_id`（由 `mission_id` 1:1 映射） |

Jazzy 的 `controller_server` 发 `TwistStamped`，`velocity_smoother`/`collision_monitor` 的 `enable_stamped_cmd_vel` 默认 true；全链路统一 `TwistStamped`。Humble 需在 bridge/mux 做 `Twist`↔`TwistStamped` 适配。Jazzy 默认 launch 把 controller/behavior 的 `cmd_vel` 重映射为 `cmd_vel_nav`、smoother 输入也映射到 `cmd_vel_nav`；我们的 mux 在其之前，须显式覆盖 remap，不能直接套默认链。

### 3.4 启动与自检

systemd 先起 `roveplot-safety`（MCU 握手、急停/倾角/故障读取、`READY=1`、心跳），电机仍未使能；再起 `roveplot-comm`（保持 WSS 设备在线、版本上报；收到会话令牌后才入 LiveKit room，无会话不入房）与 `roveplot-nav`（lifecycle 激活、LiDAR/IMU/编码器帧率、TF、地图包、AMCL、Nav2 active 自检）。全绿进 **IDLE**，不自动使能；操作员申请租约并显式 arm 才动。断电/崩溃/升级重启后一律 IDLE，旧 mission 标 `INTERRUPTED`。建图模式仅本地维护触发。

## 4. SLAM、定位与导航

### 4.1 选型

| 方案 | 角色 | 理由/备选 | 结论 |
|---|---|---|---|
| AMCL + map_server | 导航态定位 | 成熟、低 CPU、失效可解释；备选 slam_toolbox localization（重定位弱）；3D SLAM 直接定位（安全耦合/算力高） | **导航态唯一选择** |
| slam_toolbox | 2D 建图 | 2D 位姿图、可序列化、lifelong/localization；Jazzy 有包 | **2D 建图首选** |
| RTAB-Map | 3D 建图 | 3D 点云地图+回环+可导栅格；Jazzy 有 apt 包；备选 FAST-LIO2（无回环、ROS 2 端口自维护）、LIO-SAM（原版 ROS 1、回环慢）、Cartographer（维护/调参） | **3D 建图首选，PoC 门禁** |
| FAST-LIO2 | 3D LIO 前端 | 直接点云配准、ARM 可用、依赖 LiDAR-IMU 同步；无回环 | 备选；不作唯一建图 |
| LIO-SAM | 3D SLAM | 因子图+回环+GPS；ROS 2 分支待验；9 轴 IMU/机械 LiDAR；回环 ICP 慢 | v1 不入 |

**结论**：导航态始终 2D（AMCL），3D 地图是给人与审计的资产，不进控制闭环；v1 无 3D 重定位（代价：地图变化需重定位/重图）。TF 唯一：`odom→base_link`=EKF；`map→odom` 导航态=AMCL、建图态=slam_toolbox/rtabmap；`base_link→laser/imu/camera`=静态 TF。`map` 为局部 ENU（x 东、y 北、z 上）；原点取充电位/基准点并写入地图包；跨 `map_id` 不复用轨迹。建图 SLAM 不改 `odom→base_link`。

### 4.2 地图包

`map_id` 不可变：`map_meta.json`（frame、原点、0.05 m 分辨率、bbox、高度带、版本、协议）、2D 栅格、3D 点云（体素 0.05–0.10 m、压缩）、构建元数据与校验和。车端只加载一个 active 地图；切换只在 IDLE/无任务时；新任务绑定新 `map_id`，旧轨迹仍可回放。

### 4.3 选点→路径→控制→绕行

1. **选点**：App 在 3D 地图取地面/点云得 `(x,y,yaw?)`；云/App 只做轻量校验与预览，**未下发**。
2. **mission**：App 经 REST 创建 mission（`mission_id`、waypoints、`map_id`、options、幂等键）；云经 WSS 二进制下发 `MissionCommand` 到车。车端权威校验：地图匹配、≤30 点、间距 ≥0.3 m、总长 ≤300 m、在 free space 且离障 ≥0.4 m、可达（干跑 `compute_path_through_poses`）；逐点返回接受/拒绝与原因，任一失败整单拒绝；车辆非 IDLE 或地图不符时拒绝。车端内部以 `task_id` 作为 Nav2/日志键，与 `mission_id` 1:1 映射；**协议字段只用 `mission_id`**。
3. **启动与执行**：mission 开始前必须满足：**AUTO 租约（`scope=auto` 且绑定该 `mission_id`）+ 当前会话内 reliable DataChannel `arm`**；仅有 REST 创建或 WSS 下发不会启动。safety 校验租约/`mission_id`/arm/模式/MCU 使能后，bridge 用 `NavigateThroughPoses`（内部 `task_id`）交给 `bt_navigator`；自定义 BT 推进；航点容差 0.25 m、终点 0.15 m+0.30 rad；每航点上报 `MissionEvent`。
4. **全局路径**：`SmacPlanner2D`（官方定位：圆形/全向差速；备选 NavFn 快但贴角、Smac Hybrid-A* 用于非圆/倒车、Lattice 用于任意形状）。`allow_unknown:false`（未知即不可通行，要求先建图/现场遥操作）、tolerance 0.1–0.2 m、planning_time 1.0 s。
5. **局部控制**：MPPI 20 Hz（差速模型）；在局部 costmap 内让行动态障碍，不做盲目绕行；备选 RPP（省算力、动态避障弱）；DWB 不选。
6. **共享安全链**：`/cmd_vel_nav` 与 `/cmd_vel_teleop` → safety mux → `velocity_smoother` → `collision_monitor` → safety 最终门控 → MCU。mux 按模式/租约/新鲜度选源；CM 用 `/scan_nav` 与 3D 点云高度带；门控再做租约、急停、超速、倾角、超时与硬限幅。
7. **结束**：到达→停车→`ARRIVED`→释放 AUTO 租约→上传轨迹；取消/失败→停车→`CANCELLED`/`ABORTED`→上传已走轨迹与原因。

### 4.4 重规划触发、抖动抑制、无路可走

| 触发 | 检测（初始目标） | 动作 |
|---|---|---|
| 新目标 | BT `GoalUpdated` | 立即重规划 |
| 路径被挡 | 前视 1.5 m 出现致命/内切代价，或 `ValidatePath` 失败 | 去抖 0.2–0.3 s 后重规划；CM 先保底减速/停车 |
| 进度停滞 | 0.15 m/5 s 无进展（比默认 0.5 m/10 s 紧） | HOLD→清局部栅格→有限重试 |
| 规划失败 | 无解或 1.0 s 超时 | 重试 ≤2 次+清栅格/等待；仍失败→HOLD 报 `NAV_NO_PATH` |
| 定位/地图失效 | AMCL 健康度、TF 超时、地图丢失 | 停车 HOLD/FAULT，不重规划 |
| 动态障碍 | MPPI 局部让行/减速；持续占用 | 必要时停；消失 1 s 且路径有效再走 |

- **节拍**：检查 5–10 Hz，实际重规划 ≤1 Hz，最小间隔 0.5 s；连续 3 次无改善→HOLD。Nav2 默认 Jazzy BT 重算约 0.333 Hz、恢复重试 6 次，含 `Spin 1.57 rad`、`BackUp 0.30 m@0.15 m/s`、`Wait 5 s`，且无后向安全校验——**改用自研 BT**：重试 2 次；清栅格→等 1 s→仅后向安全时倒车 ≤0.25 m（0.15 m/s）→再等；默认不旋转；必须时限 0.3 rad 且四向安全。
- **抖动抑制**：smoother 限加/减速（0.8/1.2 m/s²）、死区；MPPI 降 `temperature`、提高 PathAlign/PathFollow、保留 CostCritic；膨胀 0.55–0.65 m、`cost_scaling_factor` 3–5；CM 连续帧确认（trigger 2/release 3）；重规划去抖；AMCL 仅小位移更新。目标：直线跟踪误差 ≤0.2 m，无明显蛇行。
- **无路可走**：① 清栅格+等 1 s 重规划；② 未知区阻挡不放开 `allow_unknown`，转 HOLD 请人补图/遥操作；③ 后向安全时有限脱困 ≤0.25 m；④ 仍失败停车报 `NAV_NO_PATH`、保留现场、不重启不丢图；⑤ 操作员改点/遥控驶出/取消。**不做**长距盲目探索、不自动降安全间距、不反复旋转。
- **拒绝原因**：出界、障碍/墙内、间距过小、未知区、超长、地图不符、车辆非 IDLE、无 AUTO 租约。

### 4.5 初始参数（设计起点，需实测）

| 参数 | 初始值 |
|---|---|
| 分辨率/局部 costmap | 0.05 m；局部 5 m×5 m rolling，update 5–10 Hz；若自动速度提到 0.8 m/s，需扩到 6 m 或缩短视界 |
| 机器人半径/膨胀 | 0.30–0.32 m / 0.55–0.65 m（按实测 footprint；过大在窄道“无路”） |
| 规划 | Smac 2D，`allow_unknown:false`，tolerance 0.1–0.2，planning_time 1.0 s |
| 控制 | MPPI 20 Hz、`time_steps=56`、`model_dt=0.05`、`batch_size=1000–1500`；`vx_max=0.6`、`vx_min=-0.2`、`wz_max=1.2`、`ax_max=0.8`、`ax_min=-1.2`、`az_max=2.0` |
| 平滑 | 20 Hz；max `[0.6,0,1.2]`、min `[-0.2,0,-1.2]`；accel `[0.8,0,2.0]`、decel `[-1.2,0,-3.0]`；`velocity_timeout=0.5 s`；先 `OPEN_LOOP` |
| Collision Monitor | stop 前 0.55 m/侧 0.25 m；slowdown 1.2 m；approach 1.0 s；`source_timeout=0.3–0.5 s`；trigger 2/release 3；3D 加 pointcloud 源，`min_height=0.10`、`max_height=1.20`、`min_range=0.3` |
| 任务 | ≤30 点、总长 ≤300 m、间距 ≥0.3 m、净空 ≥0.4 m；航点 0.25 m、终点 0.15 m+0.30 rad |

## 5. 安全设计

### 5.1 分层

| 层 | 载体 | 职责 | 独立性 |
|---|---|---|---|
| L0 | 物理急停、安全继电器、刹车 | 常闭回路断使能/动力，硬件锁存 | 独立于软件/主机/网络 |
| L1 | 安全 MCU | 心跳 200 ms、轮速闭环、限速/限流、倾角/堵转/过流、急停锁存、上电自检 | 独立供电/芯片；不随 AppImage 升级 |
| L2 | `safety_supervisor` | 模式、租约/急停验签、新鲜度、最终门控、硬限速、MCU 心跳、状态机、事件 | 与 nav/comm 分进程；防 OOM |
| L3 | Collision Monitor、smoother、传感超时 | 近场停车/减速、指令平滑、传感失效停车 | 与 Nav2 同机；**不宣称硬实时/安全认证** |
| L4 | Nav2/BT | 路径、重规划、进度检查 | 非安全认证，不得作唯一保护 |
| L5 | App/云 | 监督、租约申请、软急停、告警 | 不在安全闭环；失效导向停车 |

原则：默认停止、失效安全、不自动恢复、单一权威、纵深防御、共因隔离。与主机真正独立的只有 L0/L1；L2/L3 共用 Jetson，不能算独立硬件保护。

### 5.2 急停

- **物理急停**：按下即断使能/刹车，软件不可覆盖；MCU 锁存并上报；解除需现场按钮复位+显式复位（v1 需本地/维护终端确认，云端不能单方面清除），复位后 IDLE、不自动运动。
- **软件急停（含云端安全参与者）**：App 或**云端/控制台安全参与者**（已认证、具 e-stop 权限）经**可靠 DataChannel** 发急停→车端 safety 锁存，同时云端经 WSS 记审计（请求/下发/车端确认/结果）。急停帧不受租约/模式限制，`lease_id` 可为空；车端验签/验身份/验 e-stop 权限。**无媒体会话时没有可靠 DC 可用，云端只能记录请求，不得显示“已停车”或当作已下发**；若链路已断，App 急停同样不可达，但**车端仍因租约/命令超时/Wi‑Fi 断而停车**；UI 须写明“软件急停需会话/链路，现场物理急停始终有效”。解除需当前/新租约+显式二次确认，解除后 IDLE、不续跑 mission。
- **碰撞停车**：CM stop→L2 置 HOLD/FAULT 并记事件；堵转/过流由 MCU、冲击由 IMU（可选）补充；CM 触发的障碍清除且路径有效可按规则恢复，MCU 故障需人工复位。

### 5.3 控制租约与命令

- **租约**：App/云经 **REST 发起申请/释放**；云端签名租约（Ed25519）的**下发、续约、撤销与状态经 WSS 二进制**，App 也从 REST/WSS 读取租约状态。字段：`lease_id`、`session_id`、`robot_id`、`mission_id?`、`operator_identity`、`scopes`（`teleop`/`auto`）、`max_vx`、`max_wz`、`ttl_ms=1000`、`nonce`、`issued_at`、`sig`。**`scope=auto` 必须绑定 `mission_id`**，并与当前会话一致；车端预置公钥验签，以**本地单调时钟的收包时刻 + TTL** 判过期，不信任手机/云端 UTC；云每 300 ms 续约，WSS 丢帧由 TTL 兜底。租约按会话生效，会话结束删房时云端应同步 revoke；车端以租约+会话绑定为准。
- **单一控制者**：同车同时只有一个有效租约；新租约须旧租约释放或过期后生效；换手先停车。释放/撤销：过期、操作员释放、急停、模式切换、mission 结束、故障、会话删房、云主动 revoke。
- **控制命令只走 LiveKit DataChannel**：可靠通道承载 `arm/release/急停/mode` 切换（`seq`、`lease_id`、`session_id`；`arm` 带目标 mode 与 `mission_id`；`estop` 见例外）；lossy 通道承载速度帧 `control.velocity`（20 Hz、最新值语义、`seq`、`lease_id`、`vx`、`wz`、`hold`、`t_send_ms` 仅诊断）。**所有控制帧都带 `lease_id`**；车端顺序：验租约/签名→验 `lease_id`/`session_id`→验 `seq`（丢重复/过旧）→验新鲜度 **≤300 ms**（按车端收包时间）→验模式/范围→限幅→mux。坏帧只丢帧；连续 300 ms 无有效速度帧则零速。
- **急停例外（已确认）**：急停帧可带当前 `lease_id`，无租约时允许为空；鉴权不依赖租约——**App 或云端安全参与者**（已认证、具 e-stop 权限）可发，车端验签/验身份/验权限；保证 IDLE/FAULT 也能急停。**无媒体会话时没有可靠 DC，云端只能记录请求**，不得视为已下发；云端审计记录请求/下发/车端确认/结果。解除仍需有效租约+显式二次确认。其余 `arm/release/mode` 没有有效租约一律拒绝。
- **AUTO 租约与 mission 启动**：AUTO 租约 `scope=auto` 必须绑定 `mission_id` 且与当前会话一致；mission 启动必须同时满足“AUTO 租约有效 + 当前会话内 reliable DataChannel `arm`”，仅有 REST 创建或 WSS 下发不启动。mission 期间每 300 ms 经 WSS 续约；WSS 断/续约停→TTL 到期→零速，AUTO 进 **HOLD（`LINK_LOST`/`CLOUD_LOST`）**，不自动续跑；重连后须新租约+显式 arm/恢复。v1 不提供“断网继续跑”选项；未来若做，须单独安全验收。
- LiveKit Robotics/Teleop 指南同样要求“把命令当不可信输入、校验每帧、单一控制者、失联停车、本地限幅”，与本设计一致；该指南明确这些不替代硬件联锁与 MCU 安全系统。租约签发/状态放 REST/WSS 而非 DataChannel，是为了三端同一份状态、可审计与可回放。

### 5.4 模式与仲裁

模式：IDLE、MANUAL、AUTO、HOLD（暂停，带 `reason`：`OBSTACLE/REPLAN/STUCK/LINK_LOST/CLOUD_LOST` 等）、FAULT（人工复位）、ESTOP、MAPPING（维护，仅本机/遥控）。转换约束：
- IDLE→MANUAL：有效租约+arm+首帧有效命令；MANUAL→IDLE：释放/命令超时/租约过期。
- IDLE→AUTO：mission 接受 + AUTO 租约（`scope=auto`、绑定 `mission_id`）+ 当前会话 reliable `arm`；AUTO→HOLD（`OBSTACLE/REPLAN/STUCK`）：碰撞/路径无效/进度停滞/规划失败；AUTO→HOLD（`LINK_LOST/CLOUD_LOST`）：命令超时、DataChannel 断、WSS 失联致租约将过期或会话结束；AUTO→IDLE：到达/取消/失败。
- **HOLD 恢复规则**：`OBSTACLE/REPLAN/STUCK` 类在障碍清除≥1 s+路径有效+门控允许且租约仍有效时可自动恢复；**`LINK_LOST/CLOUD_LOST` 类必须重连、取得新租约并显式 arm/恢复，不自动续跑**；任何 HOLD 连续 >20 s 或累计 3 次→需人工。
- 失联/租约过期：**不自动恢复**；重连后须新租约+显式 arm。FAULT/ESTOP：人工复位+自检，不自动。MAPPING 仅本地维护触发，无自动任务。
- **优先级**（高→低）：硬件急停/安全回路 > MCU 故障 > L2 故障（租约/链路、定位失效、超速、倾覆）> MANUAL > AUTO > HOLD/IDLE；软件不能屏蔽硬件/MCU 故障。
- **接管**：AUTO 期间接管必须显式请求，经“取消任务→零速确认→切 MANUAL”；scope 变化需经 REST/WSS 重新签发租约，再以可靠 DataChannel 发 `arm`。不允许 AUTO 与摇杆同时驱动；AUTO 与 MANUAL 互斥，换手先停。

### 5.5 检测、看门狗与失联

| 监控 | 阈值（初始目标） | 响应/恢复 |
|---|---|---|
| 物理急停 | 硬件回路+MCU | 断使能/刹车、锁存；现场释放+显式复位 |
| MCU 心跳 | 20 Hz；超时 200 ms | MCU 刹车、故障位；重新握手+人工 arm |
| 命令新鲜度 | `/cmd_vel_safe` >300 ms 无更新 | 零速；按模式进 HOLD/IDLE |
| 租约 | REST 申请/释放；WSS 签发/续约/撤销；TTL 1000 ms、续约 300 ms；`scope=auto` 绑定 `mission_id` | 零速；AUTO→HOLD（`LINK_LOST`/`CLOUD_LOST`）；MANUAL→IDLE；重连后重新租约+arm |
| 会话/房间 | 云端按会话建房/删房；会话结束 revoke 租约；车端只入当前会话 room | 离开 room、丢弃该会话控制帧；AUTO→HOLD/IDLE；删房后令牌失效；无媒体会话时急停只能记录请求 |
| 控制链路（DataChannel） | 速度帧 300 ms 无有效帧；可靠命令段断开 | 零速；AUTO→HOLD（`LINK_LOST`）；MANUAL→IDLE；不自动续跑 |
| 云 WSS 链路 | 心跳 1 s；续约中断或失联 >2 s | 租约到期→零速；AUTO→HOLD（`CLOUD_LOST`）；MANUAL 停车；重连后新租约+显式 arm |
| LiDAR | age >0.3–0.5 s；空帧/全 inf | CM/门控停车；传感器类不自动恢复，重新 arm |
| IMU | age >0.2 s；NaN/饱和 | 停车、FAULT |
| 定位 | σxy>0.35 m 或 σyaw>0.25 rad 持续 1 s；0.5 s 内跳 >0.5 m/0.35 rad；TF 缺 >0.5 s | 停车、FAULT/HOLD；原地重定位/设初始位姿+人工 arm |
| 打滑 | 轮速 vs IMU/LiDAR 速度差 >30% 持续 0.5 s；编码器 age >0.2 s | 限速 0.3 m/s，持续则停车；人工确认 |
| 超速 | 实测 >0.9 m/s 或 >指令+0.25 m/s 持续 300 ms | 停车、FAULT |
| 倾覆 | pitch/roll >8° 预警、>12° 持续 200 ms 停车 | FAULT；人工复位；坡道重新评估 |
| 碰撞/堵转 | CM stop；MCU 过流/堵转；IMU 冲击（可选） | 停车；CM 类可 HOLD 恢复，MCU 类 FAULT |
| 进度 | 0.15 m/5 s | HOLD→重规划；3 次/20 s 升级人工 |
| 主机/进程 | systemd `WatchdogSec=5`；nav/comm 重启 | 进程重启→IDLE；MCU 心跳兜底 |
| 温度/磁盘 | 结温 >85 °C 降速、>95 °C 停车；磁盘 >90% 停记录 | 告警；不自动运动 |

**链路丢失的结论**：控制链路断、租约过期或 WSS 失联（租约无法续）→立即零速（车端 watchdog 兜底）；AUTO 进 **HOLD（`LINK_LOST`/`CLOUD_LOST`）**，不自动续跑；重连后须新租约+显式 arm/恢复。v1 不提供“断网继续跑”。视频断但控制/租约在：不强制停车，提示降级并限速 0.3 m/s，由操作员决定是否继续。

### 5.6 失效树（简化）

```mermaid
flowchart TD
  TOP["顶事件：非预期运动导致碰撞/越界"] --> OR0{{"OR"}}
  OR0 --> AND1{{"AND：危险指令且安全门未拦截"}}
  OR0 --> AND2{{"AND：停车能力失效"}}
  AND1 --> A1["过期/乱序/重放/伪造指令"]
  AND1 --> A2["模式串扰或越界指令"]
  AND1 --> A3["安全门失效：CM 漏检/L2 失效/MCU 未执行"]
  AND2 --> B1["急停/刹车回路失效"]
  AND2 --> B2["MCU 看门狗/限流同时失效"]
  A1 -.->|"缓解"| M1["签名租约+seq+新鲜度+单调时钟+本地限幅"]
  A2 -.->|"缓解"| M2["单权威 mux+模式状态机+单租约"]
  A3 -.->|"缓解"| M3["高度带+多源传感+独立单元+MCU 独立心跳+故障注入"]
  B1 -.->|"缓解"| M4["常闭急停回路+双路断电+定期按压测试"]
  B2 -.->|"缓解"| M5["独立 MCU+硬件限流+上电自检+不自动使能"]
```

**共因说明**：L2/L3 与 Nav2 共用 Jetson 的 CPU、电源与时钟，“CM 漏检 + safety 失效”不是独立保护；真正独立的是 L0/L1。要求无单软件故障路径；MCU 看门狗、急停回路、电源是单点，须上电自检并周期性验证（如开机做一次“心跳丢失→刹车”自检）。

## 6. 协议与接口契约

### 6.1 通道职责（按 lead 统一契约）

| 通道 | 承载 | 方向 | 规格（目标） | 不承担 |
|---|---|---|---|---|
| WebRTC 视频轨（LiveKit） | 前视；后续可多路（按会话入房） | 车→SFU→App | H.264 720p@15，1.2–2.0 Mbps；弱网 640×360@10 ≤0.6 Mbps；关键帧 1–2 s | 控制、遥测、点云、mission |
| WebRTC DataChannel（可靠） | `arm/release/急停/mode` 控制命令（App 或云端安全参与者；带 `seq`、`lease_id`；`estop` 的 `lease_id` 可为空） | App/云端安全参与者→车 | 可靠数据包 ≤15 KiB（实际数百 B）；无服务端缓存；丢帧由重发/状态机/TTL 兜底 | 租约签发/续约/撤销、遥测、点云、轨迹、mission、大对象 |
| WebRTC DataChannel（lossy） | 速度帧 `control.velocity`、可选心跳 | App→车 20 Hz | 每帧 <300 B；最新值优先；不重传 | 租约/急停/mission/遥测（必须走可靠或 WSS） |
| WSS 二进制 | **签名租约签发/续约/撤销与状态**、遥测 10 Hz、实时抽稀点云、轨迹批次、mission 命令/事件、避障事件、审计/心跳、急停请求/结果记录 | 双向（云↔车；App 经云读取） | Protobuf3；**单帧硬上限 512 KiB**；实时点云建议 ≤64 KiB/帧；轨迹/遥测分帧；点云/轨迹分块带 offset/total/sha、可 LZ4；保序可靠 | 实时控速；急停不作为唯一到达路径；静态地图大文件 |
| REST（JSON） | 鉴权/配对、**租约申请/释放**、mission 创建/取消、地图元数据、配置、升级清单、设备信息、**静态地图/大文件 HTTPS 分块下载** | App/车↔云 | HTTPS；幂等键；审计 | 实时控制/高频遥测 |
| gRPC/HTTPS | 云端内部、批量地图/轨迹/日志、升级包 | 云内部/车↔云 | mTLS；可重试；不参与安全闭环 | 控制 |
| MQTT | 未选 | — | 车队遥测未来评估；v1 不加 broker | — |
| LiveKit Portal for ROS | 未选 | — | 仅远程诊断/可视化实验候选；不用于控制/急停/租约 | 安全闭环 |
| （可选，未来）LiveKit data track | 仅作为遥测/点云的弱网优化试验项，默认不启用 | — | 需三端联测时延/背压/缓存后另议，不改变安全边界 | 租约、急停、审计、默认数据面 |

- **为什么**：速度控制要低时延、抗队头，走 lossy DataChannel；`arm/release/急停/mode` 要可靠，走可靠 DataChannel；租约、遥测、点云、轨迹、mission/避障事件走 WSS 二进制，三端同一份状态、可缓存、可分块、可背压、可审计；业务动作走 REST。LiveKit 只承载视频+控制命令。文档事实：可靠数据包上限 15 KiB、lossy 建议 ≤1300 B、无服务端缓存，因此任何“已发出”都按可能丢失处理。
- **租约路径**：REST 发起申请/释放→云端签发→**WSS 下发/续约/撤销**→车端 safety 验签并维护 `/roveplot/lease`；App 从 REST/WSS 读状态。**`scope=auto` 必须绑定 `mission_id`，并与当前会话一致**；LiveKit DataChannel 不签发、不续约租约，只在控制帧里携带 `lease_id`。这样租约状态与控制命令解耦，WSS 断时租约自然过期，车端不依赖“最后一条命令”。
- **会话与入房**：云端**按会话建房**（自动 mission 会话绑定 `mission_id`；遥控/接管会话可独立）并在结束时**删房**；自托管 LiveKit 无 token 撤销，**删房=令牌失效**。车端保持 WSS 设备在线，收到会话令牌后才入房，**不再常驻“一车一 room”**；会话结束/删房时离开 room、丢弃该会话控制帧，云端同时 revoke 租约。**无媒体会话时没有可靠 DC，云端急停只能记录请求，不得显示已停车**。每会话内：车发布视频；操作员 token 在持租约时给控制发送权限（急停权限可独立授予）；**云端安全参与者**（已认证、具 e-stop 权限）可发急停；其余只读。车端只接受租约中 `operator_identity` 的速度/arm/release/mode，以及有 e-stop 权限的已认证参与者（含云端安全参与者）的急停帧；控制订阅缓冲 1–4 帧，只应用最新有效帧。
- **只出站**：车端仅主动发起 WSS、HTTPS、WebRTC（含 TURN）；不开放入站端口；本地诊断走本机 socket/SSH 跳板，不上公网。DDS 不出车；禁止 rosbridge/ros2-web-bridge 暴露公网。
- **LiveKit Robotics 取舍**：其文档建议 data track 传传感器、RPC 做租约；本裁决改为 WSS 二进制+WSS 租约，以三端一致、缓存/背压/审计为先；data track 仅作未来弱网优化评估，RPC 不作租约裁决，Portal 不进安全闭环。

### 6.2 消息草案

通用：WSS 二进制用 Protobuf3 帧（`type`、`seq`、`ts_utc`、`t_mono_ms`、`robot_id`、`session_id/lease_id/mission_id` 按需）；JSON 仅 REST/诊断。**协议字段只用 `mission_id`**；车端内部 `task_id` 与之 1:1 映射（仅用于 Nav2 action/日志内部键）。时间戳成对出现；安全判断用车端 `t_mono_ms` 与收包时间。

- **Lease（WSS 二进制；REST 发起申请/释放；云→车）**：`LeaseGrant {lease_id, session_id, robot_id, mission_id?, operator_identity, scopes:["teleop"]|["auto"], max_vx, max_wz, ttl_ms:1000, nonce, issued_at, sig}`；`scope=auto` 时 `mission_id` 必填且与当前会话绑定；续约同结构（新 nonce，每 300 ms）；`LeaseRevoke {lease_id, reason}`；车→云 `LeaseAck {lease_id, nonce, accepted, reason, t_mono_ms}`；App 经 REST/WSS 读取同一租约状态。车验签、`robot_id`、`mission_id`（auto）、TTL、单调时钟。
- **Control（LiveKit DataChannel，App/云端安全参与者→车）**：可靠段 `{kind:"arm"|"release"|"mode"|"estop", seq, lease_id, session_id, ...}`（`arm` 带 `mode` 与 `mission_id?`；`mode` 目标模式；`estop` 带 `source:"app"|"cloud_safety"`、`operator_identity`、`nonce`、`sig?`）；lossy 段 `{kind:"velocity", seq, lease_id, vx, wz, hold, t_send_ms}`，`vx` m/s、`wz` rad/s（左正），建议 `vx∈[-0.3,0.5]`、安全层硬限 `[-0.4,0.8]`。**每个控制帧都带 `lease_id`**（急停例外可空）；`seq` 每会话单调。车端按 §5.3 校验；坏帧只丢帧。**mission 启动 = AUTO 租约（`scope=auto`+`mission_id`）有效 + 当前会话 reliable `arm`**；两者缺一不启动。
- **急停例外（确认）**：急停帧可带当前 `lease_id`，无租约时可为空；鉴权不依赖租约——**App 或云端安全参与者**（已认证、具 e-stop 权限）可发，车端验签/验身份/验权限；保证 IDLE/FAULT 也能急停。**无媒体会话时没有可靠 DC，云端只能记录请求**，不得视为已下发或已停车；云端审计记录请求/下发/车端确认/结果。`estop_reset` 受 §5.2 约束（需有效租约+显式确认）。`arm/release/mode` 无有效租约一律拒绝。Arm 语义是“确认现场安全”，App 用按住/滑轨确认。
- **Telemetry（WSS 二进制，车→云，10 Hz；长字段可省略/差分）**：含 `robot_id`、`t_mono_ms`、`t_utc`、`pose{frame:"map",x,y,yaw,sigma_xy,sigma_yaw}`、`vel{vx,wz}`、`mode`、`hold_reason`、`mission{mission_id,state,wp_index}`、`safety{estop,collision,tilt,overspeed,lease_ok,loc_ok,lidar_ok,mcu_fault}`、`batt{pct,voltage}`、`link{rtt_ms,loss}`；原始约 200–400 B/帧、16–32 kbps。App 的遥测订阅由云端从同一 WSS 流转发/聚合。
- **Mission**：REST `MissionCreate {mission_id, idempotency_key, robot_id, map_id, waypoints:[{id,x,y,yaw?,tol_m?}], options{max_vx, stop_at_end, allow_reverse}}` → `{accepted, validation:[{index,ok,reason}], plan_preview?}`；云经 WSS 二进制下发 `MissionCommand{mission_id,...}`；车回 `MissionEvent{mission_id,state:QUEUED|RUNNING|HOLD(REASON)|ARRIVED|ABORTED|CANCELLED, wp_index, reason}`。重复 `idempotency_key` 不重复执行；`HOLD_REASON` 含 `OBSTACLE|REPLAN|STUCK|LINK_LOST|CLOUD_LOST`。车端内部可继续用 `task_id` 关联 Nav2/日志，但对外/协议一律 `mission_id`。
- **Path/Trajectory**：路径 `map` 帧 `{x,y,yaw}`（rad）；车端内部 `nav_msgs/Path`。轨迹 `{mission_id, map_id, frame:"map", t0_utc, sample_hz:10, samples:[{t_ms,x,y,yaw,vx,wz}], events:[{t_ms,code,wp_index,detail}]}`；WSS 二进制分块上传（≤512 KiB/帧，sha256），单 mission ≤2 MB 原始量级。**v1 轨迹是 map 帧 SE(2) 位姿在 3D 点云中的渲染，不是 6DoF 状态估计**；坡道 z 取自高度图并标注。
- **PointCloud（WSS 二进制，实时）**：`{map_id?, frame:"map"|"base_link", t_mono_ms, encoding:"xyz_i16+u8_i", scale, offset, n, voxel_m, codec:"none"|"lz4", offset_bytes, total_bytes, sha256, data}`；实时按需 1–2 Hz、体素 0.10–0.15 m、≤3 万点/帧、**建议 ≤64 KiB/帧**；WSS 单帧硬上限 512 KiB；LZ4 仅作压缩。App 只渲染视野/抽稀；车端不因手机慢降低控制频率。**静态地图快照不走 WSS**，改 HTTPS 分块（见 Map）。
- **Map（REST 元数据 + HTTPS 分块内容）**：`MapInfo {map_id, version, frame:"map", origin{x,y,yaw}, resolution:0.05, width, height, bbox, height_band, checks{grid_sha256, cloud_sha256}}`；2D 栅格（PGM/PNG）与 3D 点云快照经 HTTPS 分块下载（可 LZ4/zstd，分块 ≤512 KiB，带 offset/total/sha256）；车端只在 IDLE 切换。
- **Event（WSS 二进制，可靠）**：`{event_id, robot_id, t_utc, t_mono_ms, severity, code, mission_id?, data}`。事件码建议：`2001 LEASE_EXPIRED`、`2002 CMD_STALE`、`2003 LIDAR_TIMEOUT`、`2004 LOCALIZATION_LOST`、`2005 IMU_TIMEOUT`、`2006 MCU_HEARTBEAT_LOST`；`3001 ESTOP_HW`、`3002 ESTOP_SW`、`3003 COLLISION_STOP`、`3004 OVERSPEED`、`3005 TILT`、`3006 STALL`、`3007 ESTOP_UNROUTED`（无媒体会话，仅记录请求）；`4001 NAV_NO_PATH`、`4002 NAV_STUCK`、`4003 REPLAN`、`4004 RECOVERY`；`5001 LINK_LOST`、`5002 LEASE_REVOKED`、`5003 CLOUD_LOST`、`5004 SESSION_CLOSED`。与 02/03 共用枚举。
- **权限/签名**：租约、arm/release/mode、急停的签名/身份校验在 safety 或 verified bridge 通道完成；**云端安全参与者**须是已认证且具 e-stop 权限的参与者（身份/角色由云端签发并在会话中校验）；bridge 不“代为签发”；云端审计记录急停请求/下发/车端确认/结果，并落 WSS/数据库。

### 6.3 时间、坐标、单位

- **坐标系**：REP‑105 `map→odom→base_link→{laser_link, imu_link, camera_link}`；`base_link` 为车体旋转中心约定点；REP‑103：x 向前、y 向左、z 向上，右手系；yaw 逆时针为正（rad）；速度 m/s、rad/s；里程 m；`map` 局部 ENU（x 东、y 北、z 上），原点靠近场地。平面位姿用 `x,y,yaw` 或四元数 `(0,0,sin(yaw/2),cos(yaw/2))`，不得混用欧拉序。
- **时间**：机器人 NTP/PTP 对 UTC + 单调时钟；每条记录带 `t_utc` 与 `t_mono_ms`；安全/租约/新鲜度只用单调时钟与车端收包时间；NTP/PTP 步进 >50 ms 记事件但不阻断本地安全；手机/云时间仅显示；3D 建图的 LiDAR–IMU 同步独立于 NTP（PPS/PTP 目标偏差 <1 ms）。
- **精度**：JSON 中长度 m、角度 rad；显示层换算 km/h、°；地图/轨迹 3 位小数；点云 `int16` 量化 + `scale/offset`，毫米级，误差 ≤2 cm（待标定）；禁止用手机 UTC 判命令有效性。

### 6.4 QoS/版本兼容

传感流 BestEffort 防旧帧堵塞；命令/租约/安全状态 Reliable+KeepLast(1)。3D `/points` 走 Reliable+`LARGE_DATA`，或按 RTAB-Map 建议 `qos:=1`；否则共享内存段过小会丢帧。Humble/Jazzy 的 `Twist`/`TwistStamped`、MPPI/CM 参数差异需单独适配与验收；22.04 不承诺与 24.04 同一 YAML。

## 7. 资源与延迟预算（均为设计目标）

| 资源 | 目标（假设，待实测） |
|---|---|
| CPU（6 核 A78AE） | 平均 ≤4 核、峰值 ≤5.5 核；安全/通信预留约 1 核；先测后绑核 |
| 内存（8 GB） | 常驻 ≤6.0 GB、硬上限 6.5 GB；2D 配置 2.5–3.5 GB；3D 建图模式 3.5–6.0 GB（与自动导航不并行） |
| 磁盘 | 系统 15–20 GB；2 个 release ≤2×6 GB；地图 0.2–1 GB/场地；rosbag 环形 4–8 GB；日志 1–2 GB；建议 128 GB SSD |
| AppImage | 压缩 1.2–2.5 GB、解包 3–6 GB（含 ROS 2/Nav2/SLAM/bridge；需 PoC） |
| 启动/恢复 | 上电到 safety READY ≤15 s、整栈 IDLE ≤45 s、热重启 ≤30 s、升级切换 ≤10 s、回滚 ≤60 s |

| 链路 | 目标（p50/p95） | 说明 |
|---|---|---|
| 障碍→碰撞停车 | ≤100/150 ms | 扫描 50–100 ms+处理 20–50 ms+门控 20 ms；MCU 制动另计 |
| 主机指令→MCU | ≤40/60 ms | 20–50 Hz+串口/CAN+MCU 周期 |
| 物理急停 | ≤100 ms（含机械） | 常闭回路独立于主机 |
| 控制链路失联/租约过期→停车 | ≤1.2 s | TTL 1.0 s+门控 50 ms+制动；MCU 心跳兜底 200 ms |
| 遥控端到端（App→车） | ≤150/300 ms | 网络 RTT 30–80 ms+云中继/抖动+车端 30–60 ms；弱网更差，靠本地兜底 |
| 视频端到端 | ≤300/600 ms | 采集/硬编 60–100 ms+网络+SFU+Android 解码 |
| WSS 遥测 | 10 Hz，端到端 ≤300 ms（目标） | 弱网可降 5 Hz；不参与控制 |
| 任务校验/预规划 | ≤500/1000 ms | 车端校验+干跑；100 m 见方全局规划可能数百 ms，超时降级仅校验 |
| 重规划 | ≤500/1000 ms | Smac 官方 75 m 路径 PC 级 243 ms（仅参考）；Orin 实测后定 |
| 实时点云 | 1–2 Hz，帧 ≤64 KiB（压缩后） | 按需订阅；手机慢不反压控制 |
| WSS 帧/静态地图 | WSS 单帧硬上限 512 KiB；实时点云建议 ≤64 KiB/帧；静态地图/大文件走 HTTPS 分块 | 分块带 offset/total/sha；大文件不挤占 WSS 实时面 |

带宽（每车）：视频 1.2–2.0 Mbps；WSS 遥测 10 Hz×~300 B+事件/心跳 ≈30–50 kbps；实时点云 1 Hz×64 KiB ≈0.5 Mbps；地图快照 2–15 MB 按需（HTTPS 分块）；轨迹 ≤2 MB/mission。**常态上行 2–4 Mbps、峰值 ≤8 Mbps**；4G 上行 <2 Mbps 时停实时点云、视频降 360p，控制/遥测保底；地图/轨迹/升级排在 IDLE。

## 8. AppImage 工程方案

### 8.1 交付与安装布局

交付：`RovePlot-Car-<ver>-ubuntu24.04-arm64.AppImage`（可选 22.04 兼容件）、`manifest.json`（sha256、Ed25519 签名、最低 JetPack/Ubuntu/协议/map schema）、`install.sh`、systemd/udev 模板、SBOM、构建元数据。生产：`install.sh` 用 `AppImage --appimage-extract` 解包到 `/opt/roveplot/releases/<ver>/`，`/opt/roveplot/current` 符号链接原子切换；装 unit、udev 规则、`roveplot` 用户；`/etc/roveplot/` 放设备身份/配置；`/var/lib/roveplot/` 放地图/轨迹/bag/更新；`/var/log/roveplot/` 日志。`systemctl enable --now roveplot-safety roveplot-comm roveplot-nav`。开发可直接 `./*.AppImage`（必要时 `--appimage-extract-and-run`）。**生产不直接 FUSE 挂载**：安装时解包一次，启动路径稳定、可 A/B 回滚，避免 24.04 上 FUSE 差异与 systemd 挂载生命周期；`--appimage-extract-and-run` 每次解压到临时目录，不适合生产。安装需 root，运行以 `roveplot` 用户（`dialout`、`video` 组），不 root、不 setuid。

### 8.2 AppDir、AppRun 与 ROS 2 运行时

- 构建在 `ubuntu:24.04` arm64 容器完成；ROS 2 Jazzy 前缀（或自建 `/opt/roveplot/ros`）+ 自研包 + 必要系统库进 AppDir；`linuxdeploy-aarch64.AppImage`（或 `ldd` 闭包脚本）收依赖，`appimagetool-aarch64.AppImage` 出 type 2 AppImage（两 arm64 工具资产已核实存在）。
- **AppRun**：设 `APPDIR`、`AMENT_PREFIX_PATH`、`LD_LIBRARY_PATH`（先 bundled 非系统库，后系统库）、`PYTHONPATH`、`ROS_DISTRO`、`RMW_IMPLEMENTATION`、`ROS_DOMAIN_ID`、`FASTDDS_BUILTIN_TRANSPORTS`、`ROS_LOG_DIR`、`RCUTILS_*`；按子命令 exec `roveplot-safety|nav|comm|ctl`；`exec` 传信号；必要时 `sd_notify`。**可重定位**：不得依赖 `/opt/ros` 绝对路径；`pluginlib` 靠 `AMENT_PREFIX_PATH` 的 ament index；Python 用安装前缀；RPATH `$ORIGIN` 或 AppRun 的 `LD_LIBRARY_PATH`。
- **携带**：ROS 2 运行时、Nav2、robot_localization、slam_toolbox、RTAB-Map 依赖、PCL/OpenCV 等非系统库、LiveKit C++ SDK、bridge/CLI/配置。**不携带**：glibc/ld-linux、systemd、udev、内核/驱动、JetPack BSP、CUDA/cuDNN/TensorRT、NVENC/`nvv4l2` 插件、固件、许可组件；硬件编码用 JetPack 插件，不可用则软编降级。Python/glibc/ABI 与 OS 绑定，**24.04 与 22.04 必须分别构建**。PoC 门禁：在**没有 `/opt/ros`** 的干净 Jetson 上从制品启动 Nav2+SLAM+自研节点。

### 8.3 FUSE 与无 FUSE

type 2 runtime 的官方 README 称现代 runtime 静态链接 libfuse2、目标系统不再需要 libfuse2；但仍依赖内核 FUSE、`/dev/fuse`、`fusermount`。旧式 runtime/旧构建仍需 `libfuse2`（24.04 为 `libfuse2t64`）；官方 FUSE 排障页较旧，以实际 runtime 验证。生产走解包运行，不依赖上述；应急用 `--appimage-extract-and-run` 或 `APPIMAGE_EXTRACT_AND_RUN=1`。Docker 内不挂 FUSE（官方建议 extract-and-run）；Docker 只用于构建/仿真。

### 8.4 不能打包的边界

udev 规则与设备权限（`/dev/ttyTHS*` MCU、`/dev/ttyUSB*`/`/dev/ttyACM*` LiDAR、`/dev/video*`、`/dev/bus/usb`）须由 `install.sh` 写 `/etc/udev/rules.d/99-roveplot.rules`，用序列号/`by-id` 建固定链接（如 `/dev/roveplot-mcu`、`/dev/roveplot-lidar`）并设组权限；不能依赖枚举顺序。仍不能打包：内核/驱动/BSP、systemd unit、limits/rtprio、sysctl、网络配置、设备树、安全启动/固件。MCU 固件独立签名升级。设备私钥/云密钥不进 AppImage；首次安装生成放 `/etc/roveplot/`（0600，最好 TPM/安全存储，待确认）。

### 8.5 systemd 与自启（草案）

```ini
# /etc/systemd/system/roveplot-safety.service（关键）
[Unit]
Description=ROVEPLOT safety supervisor
After=local-fs.target
Before=roveplot-comm.service roveplot-nav.service
StartLimitIntervalSec=60
StartLimitBurst=5
[Service]
Type=notify
NotifyAccess=main
User=roveplot
Group=roveplot
SupplementaryGroups=dialout video
EnvironmentFile=-/etc/roveplot/roveplot.env
StateDirectory=roveplot
LogsDirectory=roveplot
RuntimeDirectory=roveplot
ExecStart=/opt/roveplot/current/bin/roveplot-safety
WatchdogSec=5
Restart=on-failure
RestartSec=1
TimeoutStopSec=10
KillMode=mixed
NoNewPrivileges=true
ProtectSystem=strict
ProtectHome=true
PrivateTmp=true
OOMScoreAdjust=-900
MemoryMax=1G
[Install]
WantedBy=multi-user.target
```

- `roveplot-comm`、`roveplot-nav` 同模板：`Requires=roveplot-safety`、`After=network-online.target`（comm）、`MemoryMax=2G/4G`、`Restart=on-failure/always`、`RestartSec=2/3`，`ExecStart=/opt/roveplot/current/bin/roveplot-{comm,nav}`。`WatchdogSec` 需进程周期 `sd_notify("WATCHDOG=1")`；`Type=notify` 需自检通过后 `READY=1`；若不做 `sd_notify`，用 `Type=exec`+外部监控，不要裸 `simple`。**不要 `PrivateDevices=true`**（会隐藏设备）；用 udev/组权限，稳定后收紧 `DeviceAllow=`。`ProtectSystem=strict` 下需写目录用 `StateDirectory`/`LogsDirectory`/`RuntimeDirectory` 或 `ReadWritePaths=`。
- 自启：`multi-user.target` 拉起 safety→（网络就绪）comm→nav；`After=network-online.target` 不阻塞本地安全启动；断网可本地建图/维护，auto 任务因无租约不可用。上电/重启一律 IDLE，不自动 arm。

### 8.6 日志与记录

journald 收 stdout/stderr；`ROS_LOG_DIR=/var/log/roveplot/ros`；轮转上限 2 GB；rosbag2（MCAP）环形记录 `/scan_nav`、`/odom`、`/tf`、`/cmd_vel_*`、`/safety/state`、`/plan`，可选 `/amcl_pose`、`/points`（仅事故窗口）；分段 ≤512 MB、总量 4–8 GB；故障触发“前 5 min+后 60 s”保存并上传。结构化事件/轨迹写 `/var/lib/roveplot/`，含 `t_mono_ms/t_utc/mode/lease_id/mission_id`（内部 `task_id` 映射）；默认不录原始视频；如录需符合隐私要求并告知。健康指标（CPU/内存/磁盘/温度/心跳/LiDAR 帧率/AMCL 协方差/控制时延/网络 RTT/丢包/视频码率）1 Hz 汇总、本地保留 7 天（假设）。

### 8.7 更新与回滚

- 云端签名 manifest+预签名 HTTPS；`roveplot-updater` 由 timer/云端触发；仅 IDLE、零速、无租约/任务/故障、电量 ≥30% 或充电、磁盘余量 ≥2 倍包体积；升级期禁 arm。可选 zsync 增量；v1 整包。
- 流程：验 manifest/签名/兼容性→下载 `updates/<ver>/` 验 sha256→解包 `releases/<ver>/`（与 current 隔离）→预检（ELF 依赖、配置/map schema、launch 可解析、`roveplotctl preflight`，不使能电机）→原子切 `current`（`ln -sfn`+`mv -Tf`）→重启 safety/comm/nav→等 READY+自检（传感器帧、MCU 握手、地图、无故障）≤60 s→成功保留 N-1（建议 2 个旧版）→清旧版。
- 失败/超时/自检失败/回滚指令→切回上一版重启验证；保留失败版本与日志。断电：`current` 原子替换前不生效；替换后未完成自检的版本由 updater 的 `pending` 状态在下次启动检查，失败自动切回（启动计数防死循环）。`roveplotctl rollback` 供现场；云端回滚需认证且仅 IDLE 生效。**不做 AppImage 自我覆盖**：制品存 `artifacts/`，运行解包目录，便于回滚/审计；zsync 仅开发分发。MCU 固件/JetPack 独立走维护窗口；App 升级前校验最低 MCU/JetPack 版本。

### 8.8 arm64 构建流水线

原生 arm64 runner（自托管 Jetson/Ampere 或 CI arm64），QEMU 仅冒烟。阶段：单测→容器内 colcon 构建（锁依赖/镜像 digest）→组装 AppDir→依赖闭包/裁剪（排除 glibc/NVIDIA 库/调试符号，检查绝对路径/RPATH/ldd 无 `/opt/ros` 残留）→生成 AppImage（无 FUSE 容器里用 `--appimage-extract-and-run` 调工具）、签名、manifest/SBOM→干净 24.04 arm64 容器/VM 烟测→Jetson HIL（启动/自检/传感器/MCU 心跳/安全子集）→制品库→金丝雀→放量。22.04 兼容件独立流水线/HIL/发布说明。可复现目标“同锁版本可重建+SBOM”，不承诺 bit‑for‑bit。

### 8.9 与 `.deb` / Docker 对比

| 维度 | AppImage+安装脚本（选定） | `.deb`+apt 仓库 | Docker |
|---|---|---|---|
| 依赖/交付 | 单文件自包含；集成靠脚本 | apt 解析，系统集成最好 | 镜像自包含，需容器/NVIDIA runtime |
| 多发行版 | 每个 Ubuntu/glibc 单独构建 | 同样需分别构建；仓库管理 | 基础镜像/驱动版本构建 |
| 硬件 | 直接访问；组权限由脚本装 | 包脚本可配置 | 需映射设备/组/host 网络/GPU，复杂 |
| 升级/回滚 | 解包+A/B 符号链接，可控 | apt 版本/降级 | 拉镜像/切 tag |
| 权限/体积 | 运行非 root；较易控制体积 | 共享系统库；最小 | 通常最大；隔离不等于安全 |
| 适用 | 试点/小批量、离线现场、单一交付物 | 规模车队、已有 apt 运维 | 云/仿真/CI；不用于车端安全闭环 |

结论：按需求以 AppImage+安装脚本为主；规模化后可加“薄 `.deb` 壳”只装 systemd/udev/用户/版本登记并调用解包目录，不把 ROS 依赖交给 apt；Docker 只用于构建/仿真/云。最大代价是系统集成自研与 ROS 2 重定位 PoC 风险。

## 9. 交叉调研：Android/云端约束反向影响车端

| 来源约束 | 对车端要求 | 结论 |
|---|---|---|
| Android 后台/Doze/厂商省电；来电/锁屏/切网中断 WebRTC | 租约短、车端单调计时、控制 300 ms 新鲜度、断链即停；不依赖 App 保活 | 安全不建立在“App 在线”上；Android 前台服务是体验，不是安全前提 |
| Wi‑Fi/5G 切换、RTT 抖动、丢包 | 速度帧走 lossy+seq，按车端收包时间判新鲜；租约经 WSS 续约、以 TTL 兜底；命令走可靠 DataChannel 但以状态机+TTL 兜底 | 控制不要求“可靠有序”；安全不依赖网络质量 |
| 弱网/视频与点云争带宽 | 视频自适应降码率；实时点云按需/抽稀/可关；地图/轨迹/升级排队 | 控制/遥测保底；点云/视频可降级，不能反压控制 |
| Android 硬解兼容 | H.264 Baseline/Main 720p@15、关键帧 1–2 s；360p 降级；H.265 仅可选 | 车端编码为 Android 兼容让路 |
| 手机 GPU/内存 | 实时点云体素 0.10–0.15 m、≤3 万点/帧；地图 0.05–0.10 m 分块；2.5D 栅格+3D 点云双件 | 车端按“手机可渲染”产出；原始点云不直推 |
| 轨迹回放/存储 | 10 Hz SE(2) 轨迹+事件，≤2 MB/mission，压缩分块；云端保留策略 | 无视频也可复原过程；轨迹可离线生成/回放 |
| 手机/云时间不可信 | 安全/租约/命令失效全用单调时钟+车端收包时间；UTC 仅显示/日志 | 时间同步是可观测性问题，不是安全前置；NTP/PTP 同步用于日志与点云关联 |
| 云端/SFU 故障、升级 | 云不能下发安全关键“继续”；云失联→AUTO 进 HOLD（`CLOUD_LOST`）；升级只在 IDLE | 车端默认停；云只做签发/中继/存储/监管 |
| 多操作员/换手 | 按会话建房/删房、单租约、单控制者；换手先停；会话结束删房=令牌失效；操作员身份绑定租约 | 车端以租约+会话绑定为准；无媒体会话时急停只记请求；App UI 与车端不一致以车端为准 |
| mission 中云失联 | WSS 失联→租约不能续→TTL 内零速；AUTO 进 HOLD（`CLOUD_LOST`），不自动续跑；重连后新租约+arm/恢复 | v1 不提供“断网继续”；若未来要求，需重做安全论证（边缘租约/本地任务）并单独验收 |

## 10. 验证计划与验收指标

**测试层级**：单元/静态（租约验签、seq/重放、状态机、限幅、地图包、AppRun、`systemd-analyze verify`）；SIL（Gazebo/rosbag 回放 2D/3D 建图与 AMCL、BT、`tc netem` 丢包/乱序）；HIL（Jetson+真实 MCU+台架轮+LiDAR/IMU；急停/心跳/过流/倾角/编码器断开）；整车（10 m×20 m、坡道 ≤8°、窄道、动态障碍；Android 4G/Wi‑Fi 切换/锁屏/来电/后台；云端断网/LiveKit 重启）；故障注入（kill 进程、拔传感、断网、断电、NTP 跳变、盘满、CPU/内存 stress、高温、升级断电）；升级/回滚（错签名、不兼容、健康检查失败、启动挂起、断电窗口）。

| 验收项 | 目标（未实测） |
|---|---|
| 物理急停 | 任意速度/模式/断网/主机死机生效；≤100 ms 到零转矩；复位不自动运动 |
| 心跳/失联 | MCU 心跳丢失 200 ms 内刹车；控制链路断/租约过期/WSS 失联 ≤1.2 s 停车；AUTO 进 HOLD（`LINK_LOST`/`CLOUD_LOST`），不自动续跑；重连后新租约+arm |
| 控制安全 | 命令超时 300 ms 停车；无租约/重放/乱序/越界/伪造命令 100% 拒绝；mission 无 AUTO 租约（`scope=auto`+`mission_id`）或当前会话无 reliable `arm` 不启动；限速/限角速度含故障注入不越界 |
| 会话/标识/急停例外 | 会话结束删房后令牌不可再用；车端只入当前会话 room；协议字段只用 `mission_id`（内部 `task_id` 1:1）；无媒体会话急停仅记录请求、不误报已停；云端安全参与者急停可送达并审计 |
| 碰撞停车 | 0.6 m/s 直线、障碍进入 stop 区到停 ≤150 ms（软件层）+MCU 制动；平地有效停车距离 ≤0.3 m（目标） |
| 定位 | 正常运行不跳变；遮挡/搬动后 2 s 内识别并停车；重定位可恢复；以场地测试为准 |
| 循迹/重规划 | 直线跟踪误差 ≤0.2 m；航点 0.25 m、终点 0.15 m+0.30 rad；遇障重规划 ≤1 s（p95，100 m 级场地）；无路/失败进 HOLD 并报 `NAV_NO_PATH`，不盲撞 |
| 2D/3D 与兼容 | 2D 配置建图/定位/自动任务可完成；3D 可出点云地图与 2D 栅格、手机可看降采样点云；升级不改导航接口；3D 建图与自动导航不并行 |
| 启动/恢复 | 上电到 IDLE ≤45 s；进程崩溃安全停车并恢复；重启 IDLE |
| 升级/回滚 | 验签；失败自动回滚 ≤60 s；升级中断电不破坏旧版；升级期不可 arm |
| 资源 | 常驻内存 ≤6 GB、CPU 平均 ≤4 核；关键线程最坏调度延迟、端到端时延记录在验收报告 |
| 安全测试 | 急停、心跳丢失、拔 LiDAR、定位丢失、超速/倾覆、过流堵转、伪租约、弱网场景全部通过或记录偏差；仅 L0/L1 可宣称独立保护 |

## 11. 风险与未决问题

**风险**：① 3D 建图长走廊/低特征/振动漂移或回环误匹配、点云与栅格不一致→建图限速 0.3 m/s、固定高度带、保留 bag、FAST-LIO/ICP 备选、PoC 门禁；② 3D→2D 栅格质量（坡度/噪声/悬空物）→标定、地面分割、保险杠/超声补盲，必要时独立 2D 安全 LiDAR；③ Orin 上 Smac+MPPI+RTAB-Map 争 CPU/内存→建图/导航互斥、局部 costmap 限制、stress 测试、降级 RPP/降全局分辨率；④ AppImage 内 ROS 2 不可重定位→干净机 PoC、自建前缀、`$ORIGIN`、不打包 NVIDIA 库；⑤ 22.04/Humble 维护成本→v1 只承诺 24.04，22.04 单独流水线/验收；⑥ 弱网/Android 后台→短租约+快速重连/arm、视频/点云自适应，与 02/03 联测；⑦ MCU 协议/安全责任未定→尽早冻结协议与故障码，硬件急停先行，不宣称认证；⑧ 无 3D 重定位→地图变动需重定位/重图；⑨ 安全测试不足→台架+整车+故障注入；⑩ 数据/隐私→默认不录视频、鉴权、保留期与删除策略；⑪ 会话建房/删房与租约 revoke 时序（自托管无 token 撤销）→车端校验 `session_id`+租约+`mission_id` 绑定；云端删房同时 revoke；无会话急停只记录，避免“已删房仍能控”或“误报已停”。

**未决问题**：1) 量产以 2D 还是 3D LiDAR 为基线？3D 型号/时间同步能力？2) MCU 归属、心跳/故障码/急停复位语义、固件升级，以及是否需要 PL/SIL 评估？3) 断链 HOLD 的恢复交互是否统一为“重新申请租约+按住/滑轨确认”；App 租约状态以 REST 查询为主、WSS 推送为辅是否足够（本稿两者都有，待 02/03 确认字段）？4) 3D 验收的精度/范围/更新频率；若 Orin 不达标，是否接受 v1 仅 2D 栅格+实时点云（不建 3D 地图）？5) 是否接受“安装解包后运行”，还是一定要每次直接 FUSE 执行？6) 多地图/多场地切换是否进 v1（本稿单 active 地图）？7) 摄像头分辨率/低照度/是否多路，Orin 硬编实际可用性？8) 谁提供测试场地/坡道/障碍/弱网环境？关键指标需实测回填；9) PPS/PTP 硬件改造的成本与交期？10) 接口冻结：事件码、地图包、轨迹、REST/WSS Protobuf schema 需与 02/03 同周评审；**会话粒度（mission 会话/接管会话）、room 命名与删房时序、云端安全参与者账号/权限模型**需 02/03 确认。

## 12. 来源清单（访问日期：2026-12-25）

> 搜索端点不可用，以下均通过直接抓取官方文档/官方仓库原始文件核对；`docs.ros.org` 部分页面被反爬拦截，改用其 GitHub 官方源。标注“源码/默认参数”的条目为官方仓库内容。

**ROS 2 / REP / Ubuntu / Jetson**
- ROS 2 Jazzy Ubuntu 安装（官方文档源）：https://raw.githubusercontent.com/ros2/ros2_documentation/jazzy/source/Installation/Ubuntu-Install-Debs.rst
- REP 2000（ROS 2 发布与平台）：https://raw.githubusercontent.com/ros-infrastructure/rep/master/rep-2000.rst
- REP 105（坐标系）：https://raw.githubusercontent.com/ros-infrastructure/rep/master/rep-0105.rst
- REP 103（单位/坐标约定）：https://raw.githubusercontent.com/ros-infrastructure/rep/master/rep-0103.rst
- ROS 2 Domain ID：https://raw.githubusercontent.com/ros2/ros2_documentation/jazzy/source/Concepts/Intermediate/About-Domain-ID.rst
- Ubuntu 发布周期：https://ubuntu.com/about/release-cycle
- NVIDIA JetPack（JetPack 7 基于 Ubuntu 24.04、支持 Orin）：https://developer.nvidia.com/embedded/jetpack
- NVIDIA Jetson Orin Nano Super Developer Kit：https://www.nvidia.com/en-us/autonomous-machines/embedded-systems/jetson-orin/nano-super-developer-kit/
- NVIDIA Jetson Orin 系列：https://www.nvidia.com/en-us/autonomous-machines/embedded-systems/jetson-orin/

**Nav2（官方文档源与 Jazzy/Humble 源码、默认参数）**
- Nav2 文档入口：https://docs.nav2.org/
- Jazzy 默认参数：https://raw.githubusercontent.com/ros-navigation/navigation2/jazzy/nav2_bringup/params/nav2_params.yaml
- Jazzy 导航 launch：https://raw.githubusercontent.com/ros-navigation/navigation2/jazzy/nav2_bringup/launch/navigation_launch.py
- Jazzy `controller_server.cpp`（TwistStamped）：https://raw.githubusercontent.com/ros-navigation/navigation2/jazzy/nav2_controller/src/controller_server.cpp
- Jazzy 默认 BT：https://raw.githubusercontent.com/ros-navigation/navigation2/jazzy/nav2_bt_navigator/behavior_trees/navigate_through_poses_w_replanning_and_recovery.xml
- Humble `controller_server.hpp`（Twist）：https://raw.githubusercontent.com/ros-navigation/navigation2/humble/nav2_controller/include/nav2_controller/controller_server.hpp
- Humble `nav2_mppi_controller` / `nav2_collision_monitor` 包清单：https://raw.githubusercontent.com/ros-navigation/navigation2/humble/nav2_mppi_controller/package.xml 、 https://raw.githubusercontent.com/ros-navigation/navigation2/humble/nav2_collision_monitor/package.xml
- `NavigateThroughPoses.action`：https://raw.githubusercontent.com/ros-navigation/navigation2/main/nav2_msgs/action/NavigateThroughPoses.action
- MPPI 配置：https://raw.githubusercontent.com/ros-navigation/docs.nav2.org/rolling/docs/configuration_and_development/configuration_guide/controller_plugins/mppi_controller/configuring_mppic.md
- Collision Monitor 配置：https://raw.githubusercontent.com/ros-navigation/docs.nav2.org/rolling/docs/configuration_and_development/configuration_guide/core_servers/collision_monitor/configuring_collision_monitor_node.md
- Collision Monitor 概述（不提供硬实时安全认证）：https://raw.githubusercontent.com/ros-navigation/docs.nav2.org/rolling/docs/configuration_and_development/configuration_guide/core_servers/collision_monitor/index.md
- Velocity Smoother：https://raw.githubusercontent.com/ros-navigation/docs.nav2.org/rolling/docs/configuration_and_development/configuration_guide/core_servers/configuring_velocity_smoother.md
- Voxel Layer（3D 压成 2D、`z_voxels` 上限 16）：https://raw.githubusercontent.com/ros-navigation/docs.nav2.org/rolling/docs/configuration_and_development/configuration_guide/core_servers/costmap_2d/costmap_plugins/voxel.md
- Smac Planner 概述：https://raw.githubusercontent.com/ros-navigation/docs.nav2.org/rolling/docs/configuration_and_development/configuration_guide/planners_plugins/smac/index.md
- Regulated Pure Pursuit：https://raw.githubusercontent.com/ros-navigation/docs.nav2.org/rolling/docs/configuration_and_development/configuration_guide/controller_plugins/configuring_regulated_pp.md

**SLAM / 定位**
- slam_toolbox README（ROS 2 分支）：https://raw.githubusercontent.com/SteveMacenski/slam_toolbox/ros2/README.md
- RTAB-Map ROS 2 README（Jazzy 包、大点云 QoS/LARGE_DATA）：https://raw.githubusercontent.com/introlab/rtabmap_ros/ros2/README.md
- FAST-LIO README：https://raw.githubusercontent.com/hku-mars/FAST_LIO/master/README.md
- LIO-SAM README：https://raw.githubusercontent.com/TixiaoShan/LIO-SAM/master/README.md
- robot_localization README：https://raw.githubusercontent.com/cra-ros-pkg/robot_localization/ros2/README.md
- pointcloud_to_laserscan README：https://raw.githubusercontent.com/ros-perception/pointcloud_to_laserscan/rolling/README.md

**AppImage / systemd**
- AppImage 快速开始：https://docs.appimage.org/introduction/quickstart.html
- 运行/解包：https://docs.appimage.org/user-guide/run-appimages.html
- FUSE 排障（libfuse2t64、extract-and-run）：https://docs.appimage.org/user-guide/troubleshooting/fuse.html
- 原生二进制打包：https://docs.appimage.org/packaging-guide/from-source/native-binaries.html
- type2-runtime README（静态 libfuse2、FUSE 挂载）：https://raw.githubusercontent.com/AppImage/type2-runtime/main/README.md
- appimagetool 发布（含 aarch64）：https://github.com/AppImage/appimagetool/releases
- linuxdeploy 发布（含 aarch64）：https://github.com/linuxdeploy/linuxdeploy/releases
- systemd.service：https://www.freedesktop.org/software/systemd/man/latest/systemd.service.html

**LiveKit / WebRTC（接口边界）**
- Data packets（可靠 ≤15 KiB、lossy 建议 ≤1300 B、无服务端缓存）：https://docs.livekit.io/transport/data/packets.md
- Data tracks（lossy、保序、帧建议 <1200 B）：https://docs.livekit.io/transport/data/data-tracks.md
- Text streams：https://docs.livekit.io/transport/data/text-streams.md
- Robotics Teleoperation – Robot（身份、租约、校验每帧、失联停车、本地限幅、硬件联锁）：https://docs.livekit.io/robotics/teleop/robot.md
- LiveKit Robotics 索引（含 Portal for ROS）：https://docs.livekit.io/robotics/llms.txt

**Android（交叉约束）**
- 前台服务：https://developer.android.com/develop/background-work/services/fgs
- Doze 与 App Standby：https://developer.android.com/training/monitoring-device-state/doze-standby
