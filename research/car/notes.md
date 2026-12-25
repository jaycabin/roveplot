# 巡野 ROVEPLOT · 车端调研笔记（car）

- 日期：2026-12-25 ｜ 角色：car-platform ｜ 对应交付：`docs/01-小车端-AppImage-arm64.md`
- 范围：Ubuntu 22.04/24.04 arm64、ROS 2/Nav2、SLAM、AppImage、systemd、Jetson、LiveKit 接口边界。
- 方法：`web_search` 对团队返回 HTTP 402（搜索端点余额不足），**未再重试**；改为 `web_fetch` 直接抓取官方文档、官方仓库原始文件与发布 API。`docs.ros.org` 部分页面被 Anubis 反爬拦截，改用 `ros2/ros2_documentation`、`ros-navigation/navigation2`、`ros-navigation/docs.nav2.org` 的官方源文件；LiveKit 文档用 `.md`/`llms.txt` 端点。全部来源访问日期为 **2026-12-25**。本笔记只摘短句/事实，不整段复制网页；完整来源清单见 01 §12。

## 1. 关键发现（证据）

**F1｜平台支持窗口（决定 24.04 + Jazzy 为主）**
- REP 2000：`Jazzy Jalisco (May 2024 - May 2029)`，Ubuntu Noble 的 arm64 为 `Tier 1 [d][a][s]`。Humble 为 2022-05 起 5 年 LTS（至 2027-05）。<https://raw.githubusercontent.com/ros-infrastructure/rep/master/rep-2000.rst>
- Ubuntu 官方：24.04 LTS 标准支持至 2029-05，22.04 至 2027-05；26.04 LTS 已于 2026-04 发布（标准支持至 2031-05）。<https://ubuntu.com/about/release-cycle>
- NVIDIA JetPack：`JetPack 7 gives full support for the NVIDIA Jetson Orin and Thor platform ... Built on Linux Kernel 6.8 and Ubuntu 24.04 LTS`；7.2 还支持 Yocto。<https://developer.nvidia.com/embedded/jetpack>
- **结论**：Orin 上 24.04 + Jazzy 是官方支持组合；22.04 + Humble 仅作老 BSP 兼容线。

**F2｜Humble 与 Jazzy 的命令消息不同（决定 22.04 需适配）**
- Jazzy `controller_server.cpp`：`geometry_msgs::msg::TwistStamped cmd_vel_2d;` 且发布器为 `nav2_util::TwistPublisher`。<https://raw.githubusercontent.com/ros-navigation/navigation2/jazzy/nav2_controller/src/controller_server.cpp>
- Humble `controller_server.hpp`：`rclcpp_lifecycle::LifecyclePublisher<geometry_msgs::msg::Twist>::SharedPtr vel_publisher_;`（`Twist`，非 `TwistStamped`）。<https://raw.githubusercontent.com/ros-navigation/navigation2/humble/nav2_controller/include/nav2_controller/controller_server.hpp>
- Humble 已有 `nav2_mppi_controller` 与 `nav2_collision_monitor`（1.1.20），但 `nav2_params.yaml` 默认控制器仍是 DWB。<https://raw.githubusercontent.com/ros-navigation/navigation2/humble/nav2_mppi_controller/package.xml>、<https://raw.githubusercontent.com/ros-navigation/navigation2/humble/nav2_bringup/params/nav2_params.yaml>
- **结论**：22.04 不是“改个版本号”；bridge/安全 mux 需兼容 `Twist`↔`TwistStamped`，参数与验收独立。

**F3｜Jazzy Nav2 默认链与恢复行为**
- Jazzy 默认参数：controller 20 Hz；MPPI `batch_size: 2000`、`time_steps: 56`、`model_dt: 0.05`、`vx_max: 0.5`；planner 默认 `NavfnPlanner`；含 `velocity_smoother`、`collision_monitor`。<https://raw.githubusercontent.com/ros-navigation/navigation2/jazzy/nav2_bringup/params/nav2_params.yaml>
- Jazzy `navigation_launch.py` 把 controller/behavior 的 `cmd_vel` 重映射为 `cmd_vel_nav`，smoother 输入也映射到 `cmd_vel_nav`；CM 的输入默认 `cmd_vel_smoothed`、输出 `cmd_vel`。<https://raw.githubusercontent.com/ros-navigation/navigation2/jazzy/nav2_bringup/launch/navigation_launch.py>
- Jazzy 默认 `navigate_through_poses_w_replanning_and_recovery.xml`：`RecoveryNode number_of_retries="6"`、`RateController hz="0.333"`；恢复轮询 `Spin 1.57`、`Wait 5.0`、`BackUp 0.30 @0.15 m/s`，先清局部/全局 costmap。<https://raw.githubusercontent.com/ros-navigation/navigation2/jazzy/nav2_bt_navigator/behavior_trees/navigate_through_poses_w_replanning_and_recovery.xml>
- MPPI 文档：`batch_size` 1000@50 Hz 或 2000@30 Hz 效果较好；`model_dt` 一般取控制周期且不要更大；预测视界=`time_steps*model_dt`，需与 local costmap 半径匹配；`visualize` 部署时应关。<https://raw.githubusercontent.com/ros-navigation/docs.nav2.org/rolling/docs/configuration_and_development/configuration_guide/controller_plugins/mppi_controller/configuring_mppic.md>
- **结论**：默认 BT 的旋转/后退在窄道与盲区有风险，需自研受限 BT；我们选 Smac 2D + MPPI（20 Hz、20–30 Hz 视界 2.8 s），并在启动文件显式覆盖 remap。

**F4｜Collision Monitor 与 2.5D 栅格**
- CM 文档：`stop`/`slowdown`/`limit`/`approach` 模型，支持 `scan`、`pointcloud`、`range`、`costmap` 源；多区同时触发取最激进者；`source_timeout` 内无新数据会停车；支持 `trigger_consecutive_points`/`release_consecutive_points` 去抖。**明确声明：`does not provide hard real-time safety certifications`**，它不是安全-rated 控制器。<https://raw.githubusercontent.com/ros-navigation/docs.nav2.org/rolling/docs/configuration_and_development/configuration_guide/core_servers/collision_monitor/configuring_collision_monitor_node.md>、<https://raw.githubusercontent.com/ros-navigation/docs.nav2.org/rolling/docs/configuration_and_development/configuration_guide/core_servers/collision_monitor/index.md>
- Voxel layer：`contains a 3D environmental model ... and squashes down to 2D for planning and control`；`z_voxels` 最大 16，`publish_voxel_map` 计算开销大。<https://raw.githubusercontent.com/ros-navigation/docs.nav2.org/rolling/docs/configuration_and_development/configuration_guide/core_servers/costmap_2d/costmap_plugins/voxel.md>
- Smac Planner：2D A* 面向圆形/全向差速；Hybrid-A* 面向 Ackermann/车长、支持倒车；Lattice 支持任意形状；官方示例 75 m 路径：Hybrid-A* 144 ms、Lattice 113 ms、2D A* 243 ms（PC 级）。<https://raw.githubusercontent.com/ros-navigation/docs.nav2.org/rolling/docs/configuration_and_development/configuration_guide/planners_plugins/smac/index.md>
- **结论**：2.5D 栅格=3D 体素列压扁成 2D，不等同 3D 点云地图；导航/安全只能依赖前者；3D 点云用于展示/审计。

**F5｜SLAM 与定位**
- slam_toolbox README：2D SLAM、异步/同步、lifelong、localization mode；localization 需较好里程计与调参，作者对初学者推荐 AMCL；地图/位姿图可序列化。<https://raw.githubusercontent.com/SteveMacenski/slam_toolbox/ros2/README.md>
- RTAB-Map ROS 2 README：`ROS 2 Humble minimum required`；Jazzy 有 apt 包；`graph-based SLAM ... 3D map from RGB-D, stereo or lidar data, closes loops ... exports ... occupancy grid, a point cloud or an OctoMap`；提醒大点云/图像用 Fast DDS 时应设可靠 QoS 与 `LARGE_DATA`。<https://raw.githubusercontent.com/introlab/rtabmap_ros/ros2/README.md>
- FAST-LIO README：紧耦合 LiDAR-惯性里程计；支持 spinning/solid-state 多线 LiDAR；支持 ARM；强调 `make sure the IMU and LiDAR are Synchronized`；相关定位由外部 `FAST-LIO-LOCALIZATION` 提供，包内无回环。<https://raw.githubusercontent.com/hku-mars/FAST_LIO/master/README.md>
- LIO-SAM README：`This is the original ROS1 implementation ... For a ROS2 implementation see branch ros2`；建议 9 轴 IMU（6 轴受限）；回环是 ICP 方法且慢，建议 `-r 1`。<https://raw.githubusercontent.com/TixiaoShan/LIO-SAM/master/README.md>
- **结论**：v1 导航态定位用 AMCL；2D 建图用 slam_toolbox，3D 建图用 RTAB-Map（PoC 门禁）；FAST-LIO2/LIO-SAM 只作备选；v1 不做 3D 定位进控制闭环。AMCL 用投影 `/scan_nav`，3D 建图不发布 `odom→base_link`。

**F6｜AppImage、FUSE 与 arm64 工具**
- `type2-runtime` README：`The runtime is the executable part of every AppImage. It mounts the payload via FUSE ...`；`Since the runtime is linked statically, libfuse2 is no longer required on the target system.`（仍需内核 FUSE、`/dev/fuse`/`fusermount`）。<https://raw.githubusercontent.com/AppImage/type2-runtime/main/README.md>
- AppImage FUSE 排障页（较旧）：Ubuntu 22.04+ 需 `libfuse2`，24.04 包名 `libfuse2t64`；FUSE 不可用时可 `--appimage-extract-and-run` 或 `--appimage-extract` 后运行 `AppRun`；Docker 内不建议 FUSE 挂载。<https://docs.appimage.org/user-guide/troubleshooting/fuse.html>
- AppImage 原生打包文档：linuxdeploy 为 AppDir 工具，`--output appimage` 经 `linuxdeploy-plugin-appimage` 调 appimagetool；支持 `SIGN`、`UPDATE_INFORMATION`（zsync）。<https://docs.appimage.org/packaging-guide/from-source/native-binaries.html>
- 工具资产核实（GitHub API，2026-12-25）：`appimagetool` continuous release 含 `appimagetool-aarch64.AppImage`；`linuxdeploy` 1-alpha-20251107-1 含 `linuxdeploy-aarch64.AppImage`。文档中“只提供 x86”的表述已过时。<https://github.com/AppImage/appimagetool/releases>、<https://github.com/linuxdeploy/linuxdeploy/releases>
- **结论**：生产采用安装时解包 + A/B 符号链接，绕开 FUSE 差异；AppImage 仅作为只读制品；ROS 2 需按 OS 分别构建，AppRun 负责环境。

**F7｜systemd 看门狗与重启**
- `WatchdogSec=`：服务需定期 `sd_notify("WATCHDOG=1")`，超过配置时间服务进入 failed 并被 `SIGABRT`；`Restart=on-failure` 可自动重启；`Type=notify` 在 `READY=1` 后才算启动完成；`StartLimit*` 限速。<https://www.freedesktop.org/software/systemd/man/latest/systemd.service.html>
- **结论**：safety 用 `Type=notify`+`WatchdogSec=5`+`Restart=on-failure`+`OOMScoreAdjust=-900`；nav/comm 独立单元；MCU 200 ms 心跳是最后兜底。

**F8｜LiveKit 文档事实与官方遥操作建议**
- Data packets：reliable 单包 ≤15 KiB（协议 16 KiB，含头）；lossy 建议 ≤1300 B（MTU 1400）；`Packets are not buffered on the server`；reliable 是 best-effort，有限重传。<https://docs.livekit.io/transport/data/packets.md>
- Data tracks：丢包不重传但保序；建议单帧 <1200 B；控制订阅缓冲要小；`robot.control` 示例；遥测/点云可用 data track。<https://docs.livekit.io/transport/data/data-tracks.md>
- Robotics Teleop Robot：`Treat every command received from LiveKit as untrusted input`；`Authorize the operator`、`Enforce one controller`（控制租约）、`Validate every frame`、`Stop on lost input`、`Clamp commands locally`；`They don't replace the hardware interlocks and safety systems required for your robot.`；建议控制轨 `buffer_size=1`。<https://docs.livekit.io/robotics/teleop/robot.md>
- Robotics 索引另有 Portal for ROS（ROS 图接入）与 Portal（控制权交接）等，仅作生态了解；未纳入安全闭环。<https://docs.livekit.io/robotics/llms.txt>
- **团队最终裁决（lead，2026-12-25）**：LiveKit 仅视频 + 控制命令（速度 lossy 20 Hz、arm/release/急停/mode reliable）；租约由 REST 发起、WSS 下发/续约/撤销；遥测/实时点云/轨迹/任务事件走 WSS 二进制；data track 仅列为未来弱网优化。01 已按此改写，本笔记据实记录该“文档建议 vs 团队裁决”的差异。**其后第二轮跨端对齐（D4–D6/D8）见 §4。**

**F9｜Android 侧约束（用于车端反推）**
- 官方前台服务与 Doze/App Standby 页面存在；本次抓取正文被站点截断，未做逐条引用。采用其公共约束：后台执行/网络受限制、长时连接需前台服务，厂商省电策略差异大。<https://developer.android.com/develop/background-work/services/fgs>、<https://developer.android.com/training/monitoring-device-state/doze-standby>
- **结论**：车端不依赖 App 存活；租约短 TTL、断链即停、重连重新 arm；视频/点云自适应，控制/遥测保底。

**F10｜传感器/导航兼容边界**
- pointcloud_to_laserscan 支持 `min_height`/`max_height`/`target_frame` 等，可把 3D 点云投成 2D `LaserScan`。<https://raw.githubusercontent.com/ros-perception/pointcloud_to_laserscan/rolling/README.md>
- **结论**：2D/3D 统一到 `/scan_nav`+`/points`；导航用 2.5D 栅格，3D 地图单独打包；2D LiDAR 不能产出 3D 点云地图。

**F11｜REP/时间/域**
- REP 105：`map→odom→base_link`；odom 连续、map 可跳变；odom 由里程计源发布、map 由定位组件发布。<https://raw.githubusercontent.com/ros-infrastructure/rep/master/rep-0105.rst>
- REP 103：SI 单位；x 前/y 左/z 上；右手系；yaw 逆时针；四元数优先。<https://raw.githubusercontent.com/ros-infrastructure/rep/master/rep-0103.rst>
- ROS 2 Domain ID：Linux 下 0–101 可安全使用；同域才互通。<https://raw.githubusercontent.com/ros2/ros2_documentation/jazzy/source/Concepts/Intermediate/About-Domain-ID.rst>
- **结论**：TF 单权威；`ROS_DOMAIN_ID` 隔离 + DDS 不跨 WAN；时间用 NTP/PTP UTC + 单调时钟，命令按车端接收时间失效。

## 2. 哪些调研改变了设计

1. **3D 定位移出控制闭环**：原设想过“3D SLAM 直接定位 + 3D 重定位”；看到 RTAB-Map 的 3D 地图/回环能力、AMCL 成熟度与安全证明成本后，改为“导航永远 2D AMCL，3D 只做建图/展示”，并写明 v1 无 3D 重定位的代价。
2. **默认 BT 不可直接用于产品**：Jazzy 默认恢复含 `Spin`、`BackUp`、6 次重试且无后向安全校验；改为自研受限 BT（重试 2 次、默认不旋转、后向需安全）。
3. **FUSE 不作为生产运行前提**：type2-runtime 虽静态链接 libfuse2，但仍依赖 FUSE 挂载；官方 FUSE 页与 24.04 包名差异导致环境不确定；结合 systemd/升级需求，改为安装时解包+A/B。
4. **22.04 不能简单复用 24.04 制品**：Humble 发布 `Twist`、Jazzy 发布 `TwistStamped`；因此 22.04 只做兼容构建与单独验收，v1 主承诺 24.04。此前“单 AppImage 通吃 22.04/24.04”的设想被否定。
5. **安全链从“多入口”收为“单权威”**：`twist_mux` 不感知模式/租约，改为 safety 进程内 mux+最终门控+MCU 边界；CM/速度平滑作为 L3，不宣称独立保护。
6. **通道与租约按团队裁决收敛**：初稿曾用 WebRTC data track 承载遥测/点云、DataChannel 承载租约；android/cloud 已按 WSS 二进制落盘，最终统一为“LiveKit 仅视频+控制命令；租约 REST 发起、WSS 下发；遥测/点云/轨迹/任务事件 WSS 二进制”。01 已改；笔记保留该决策轨迹，避免后续误读旧稿。
7. **急停例外**：控制帧全带 `lease_id`，但为满足“任何状态可急停”，急停帧允许 `lease_id` 为空且鉴权不依赖租约；这是对“每帧带 lease_id”的唯一有意放宽，需 02/03 确认字段。
8. **应用包与系统集成分离**：udev/systemd/组权限/内核/JetPack 不可打包，用 `install.sh` 落地；设备密钥不进 AppImage。

## 3. 未核实 / 待实测

- **硬件**：Orin Nano Super 的 8 GB/6 核 A78AE/67 TOPS 采用 NVIDIA 公开规格（产品页/搜索摘要），本次未从官方 PDF 逐项抓取；硬件 H.264/H.265 编码能力与 JetPack 插件可用性需真机 `gst-inspect` 验证；摄像头低照度/视场角未定。
- **3D 建图**：RTAB-Map 在 16–32 线 LiDAR 上产出的 2D 栅格质量、回环可靠性、与 2D AMCL 地图的 alignment、长走廊漂移，均需场地 PoC；FAST-LIO2/LIO-SAM 的 ROS 2 Jazzy 可用性未验证（LIO-SAM 有 `ros2` 分支，FAST-LIO README 以 ROS 1 为主）。
- **性能数字**：文档中的 CPU/内存/时延/带宽/包体积/启动时间均为设计目标；Smac 官方 75 m 路径 243 ms 是 PC 级示例，不代表 Orin 或 200 m 场地。需在目标硬件 + 真实网络抓包回填。
- **AppImage + ROS 2**：尚未做“干净 Jetson（无 `/opt/ros`）从 AppImage 启动 Nav2+SLAM+自研节点”的 PoC；可重定位性、`pluginlib`/ament index/Python 路径、包体积与打包时间待验。`linuxdeploy-aarch64`/`appimagetool-aarch64` 资产存在，但容器内通常需 `--appimage-extract-and-run` 调工具。
- **FUSE**：24.04 上“直接执行旧 AppImage”的实际失败模式未实测；type2-runtime 静态链接与内核 FUSE 权限的细节以目标镜像为准。
- **22.04/Humble**：MPPI/CM 虽存在，但参数、行为、Twist 适配、Nav2 1.1.x 与 Jazzy 1.3.x 差异未实测。
- **LiveKit**：data track 仅作未来评估；控制命令经可靠 DataChannel 的丢帧/重发时延、租约 WSS 300 ms 续约在弱网下的稳定性未压测；LiveKit 自托管版本的连接时延/配额未评估。官方 Portal for ROS 未评估，仅确认存在。
- **Android**：前台服务/Doze 官方页面正文被截断，未逐条摘录；厂商后台策略需真机矩阵验证（由 Android 组负责，车端按最坏情况设计）。
- **安全认证**：未做任何 SIL/PL/ISO 13849 评估；CM 明确非安全认证；硬件急停回路与 MCU 的独立性、双路断电、刹车类型需硬件评审。

## 4. 第二轮跨端对齐（v0.1.1，2026-12-25，云端口径 D4–D6/D8）

本轮只对齐云端口径，不改安全结论；01 已加“变更说明”，涉及 §0.1/0.1.1、§3、§5.2–5.5、§6.1–6.2、§7、§9–§11：

1. **LiveKit 按会话建房/删房**：自托管 LiveKit 无 token 撤销，删房=令牌失效；车端每个会话入房，不再常驻“一车一 room”；无会话时仅保持 WSS 设备在线。
2. **标识统一**：对外/协议用 `robot_id`/`mission_id`；车端内部 `task_id` 仅作 Nav2/日志键，与 `mission_id` 1:1 映射；协议字段不出现 `task_id`。
3. **帧上限**：WSS 单帧硬上限 512 KiB；实时点云建议 ≤64 KiB/帧；静态地图/大文件走 HTTPS 分块（不走 WSS 大帧）。
4. **mission start**：必须 AUTO 租约（`scope=auto` 且绑定 `mission_id`）+ 当前会话 reliable DataChannel `arm`；仅 REST 创建或 WSS 下发不启动。
5. **云端/控制台急停**：允许“云端安全参与者”（已认证、具 e-stop 权限）经可靠 DataChannel 下发，`lease_id` 可为空；无媒体会话时没有可靠 DC，只能记录请求，不得显示已停车。
6. **确认急停例外与云审计**：急停鉴权不依赖租约；云端审计记录请求/下发/车端确认/结果；物理急停与本地 MCU 仍最高优先级。新增事件码 `3007 ESTOP_UNROUTED`（无媒体会话，仅记录请求）、`5004 SESSION_CLOSED`。

**本轮新增未决**：会话粒度（mission 会话 vs 接管会话）、room 命名/删房时序、云端安全参与者账号/权限模型、云端删房与租约 revoke 的原子性，需 02/03 确认；无新增外部来源。

## 5. 来源清单（访问日期 2026-12-25）

**平台/系统**
- REP 2000：<https://raw.githubusercontent.com/ros-infrastructure/rep/master/rep-2000.rst>
- REP 105：<https://raw.githubusercontent.com/ros-infrastructure/rep/master/rep-0105.rst>
- REP 103：<https://raw.githubusercontent.com/ros-infrastructure/rep/master/rep-0103.rst>
- Ubuntu 发布周期：<https://ubuntu.com/about/release-cycle>
- JetPack：<https://developer.nvidia.com/embedded/jetpack>
- Jetson Orin Nano Super：<https://www.nvidia.com/en-us/autonomous-machines/embedded-systems/jetson-orin/nano-super-developer-kit/>
- ROS 2 Jazzy 安装：<https://raw.githubusercontent.com/ros2/ros2_documentation/jazzy/source/Installation/Ubuntu-Install-Debs.rst>
- ROS 2 Domain ID：<https://raw.githubusercontent.com/ros2/ros2_documentation/jazzy/source/Concepts/Intermediate/About-Domain-ID.rst>

**Nav2**
- Jazzy 默认参数：<https://raw.githubusercontent.com/ros-navigation/navigation2/jazzy/nav2_bringup/params/nav2_params.yaml>
- Jazzy 导航 launch：<https://raw.githubusercontent.com/ros-navigation/navigation2/jazzy/nav2_bringup/launch/navigation_launch.py>
- Jazzy `controller_server.cpp`：<https://raw.githubusercontent.com/ros-navigation/navigation2/jazzy/nav2_controller/src/controller_server.cpp>
- Jazzy 默认 BT：<https://raw.githubusercontent.com/ros-navigation/navigation2/jazzy/nav2_bt_navigator/behavior_trees/navigate_through_poses_w_replanning_and_recovery.xml>
- Humble `controller_server.hpp`：<https://raw.githubusercontent.com/ros-navigation/navigation2/humble/nav2_controller/include/nav2_controller/controller_server.hpp>
- Humble `nav2_mppi_controller`：<https://raw.githubusercontent.com/ros-navigation/navigation2/humble/nav2_mppi_controller/package.xml>
- Humble `nav2_collision_monitor`：<https://raw.githubusercontent.com/ros-navigation/navigation2/humble/nav2_collision_monitor/package.xml>
- MPPI 配置：<https://raw.githubusercontent.com/ros-navigation/docs.nav2.org/rolling/docs/configuration_and_development/configuration_guide/controller_plugins/mppi_controller/configuring_mppic.md>
- Collision Monitor 配置：<https://raw.githubusercontent.com/ros-navigation/docs.nav2.org/rolling/docs/configuration_and_development/configuration_guide/core_servers/collision_monitor/configuring_collision_monitor_node.md>
- Collision Monitor 概述：<https://raw.githubusercontent.com/ros-navigation/docs.nav2.org/rolling/docs/configuration_and_development/configuration_guide/core_servers/collision_monitor/index.md>
- Velocity Smoother：<https://raw.githubusercontent.com/ros-navigation/docs.nav2.org/rolling/docs/configuration_and_development/configuration_guide/core_servers/configuring_velocity_smoother.md>
- Voxel Layer：<https://raw.githubusercontent.com/ros-navigation/docs.nav2.org/rolling/docs/configuration_and_development/configuration_guide/core_servers/costmap_2d/costmap_plugins/voxel.md>
- Smac Planner：<https://raw.githubusercontent.com/ros-navigation/docs.nav2.org/rolling/docs/configuration_and_development/configuration_guide/planners_plugins/smac/index.md>
- Regulated Pure Pursuit：<https://raw.githubusercontent.com/ros-navigation/docs.nav2.org/rolling/docs/configuration_and_development/configuration_guide/controller_plugins/configuring_regulated_pp.md>

**SLAM/定位**
- slam_toolbox：<https://raw.githubusercontent.com/SteveMacenski/slam_toolbox/ros2/README.md>
- RTAB-Map ROS 2：<https://raw.githubusercontent.com/introlab/rtabmap_ros/ros2/README.md>
- FAST-LIO：<https://raw.githubusercontent.com/hku-mars/FAST_LIO/master/README.md>
- LIO-SAM：<https://raw.githubusercontent.com/TixiaoShan/LIO-SAM/master/README.md>
- pointcloud_to_laserscan：<https://raw.githubusercontent.com/ros-perception/pointcloud_to_laserscan/rolling/README.md>

**AppImage/systemd**
- FUSE 排障：<https://docs.appimage.org/user-guide/troubleshooting/fuse.html>
- 原生打包：<https://docs.appimage.org/packaging-guide/from-source/native-binaries.html>
- type2-runtime：<https://raw.githubusercontent.com/AppImage/type2-runtime/main/README.md>
- appimagetool：<https://github.com/AppImage/appimagetool/releases>
- linuxdeploy：<https://github.com/linuxdeploy/linuxdeploy/releases>
- systemd.service：<https://www.freedesktop.org/software/systemd/man/latest/systemd.service.html>

**LiveKit/Android**
- Data packets：<https://docs.livekit.io/transport/data/packets.md>
- Data tracks：<https://docs.livekit.io/transport/data/data-tracks.md>
- Teleop Robot：<https://docs.livekit.io/robotics/teleop/robot.md>
- Robotics 索引：<https://docs.livekit.io/robotics/llms.txt>
- Android 前台服务：<https://developer.android.com/develop/background-work/services/fgs>
- Android Doze：<https://developer.android.com/training/monitoring-device-state/doze-standby>
