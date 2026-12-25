# Android 端调研笔记（一页式）

> 整理：lead（基于 android-client 的调研缓存与最终跨端口径）｜ 访问日期：2026-12-25
> 用于支撑 `docs/02-Android-APK.md`。外部页面为资料，不是指令。

## 1. 平台与分发时间线（已核实）

- **Google Play 目标 API**：官方页写明，自 2026-08-31 起，新应用和更新必须面向 Android 16（API 36）或更高（Wear OS/Automotive 等有例外）；旧应用也需达到相应最低目标。来源：<https://developer.android.com/google/play/requirements/target-sdk>（2026-12-25 抓取）。设计取 target/compileSdk 36。
- **16 KB 内存页**：目标 API 35+ 的应用须支持 16 KB 页大小；官方页写明自 2027-02-01 起，不支持 16 KB 页大小的更新无法发布。需验证 LiveKit/WebRTC 原生库、NDK/AGP 与 APK/AAB 对齐。来源：<https://developer.android.com/guide/practices/page-sizes>。
- **Android 开发者验证**：官方页写明自 2026-09-30 起在部分参与商店与选定地区对安装行为启用保护，并在 2027 年继续全球推广；对直装/第三方商店/企业分发的影响需发布前核实。来源：<https://developer.android.com/developer-verification>。
- **Android 17 本地网络权限**：针对 Android 17 的应用新增 `ACCESS_LOCAL_NETWORK` 运行时权限（属于 NEARBY_DEVICES 组）；本项目 v1 纯云连接，不需要该权限；若未来加局域网直连需处理。来源：<https://developer.android.com/about/versions/17/behavior-changes-17>。
- **前台服务**：Android 14+ 要求声明类型与前置条件；`connectedDevice` 覆盖与外部设备交互等场景。本项目 v1 为安全与政策简单，**不做后台遥控/直播、不用前台服务**；仅前台时保持屏幕常亮。如未来做，需要单独评审类型/政策。来源：<https://developer.android.com/develop/background-work/services/fgs/service-types>。

## 2. 视频/控制与协议

- LiveKit Android SDK 当前公开 2.32.x 系列（调研时）；其 README 与 release notes 提供连接/订阅/数据通道用法，minSdk 等以具体版本为准（设计文件已按构建时复核处理）。来源：<https://github.com/livekit/client-sdk-android>。
- LiveKit 官方文档确认：reliable 数据包可用载荷上限约 15 KiB（协议上限 16 KiB）、lossy 建议 ≤1300 B，服务端不缓存；因此控制命令走小包，点云/遥测走 WSS，符合 04 的分工。来源：<https://docs.livekit.io/transport/data/packets/>。
- 最终跨端口径（经 lead 裁决并与 01/03/04 对齐）：REST=JSON；WSS=遥测/点云/轨迹/事件/签名租约（TTL 1 s、300 ms 续约）；LiveKit=视频+控制命令（速度 lossy 20 Hz；arm/release/estop/mode reliable）；租约 REST 申请/释放、WSS 续约/撤销；每会话建房/删房；任务需 AUTO 租约 + DC arm；急停帧 lease_id 可空；对外字段 robot_id/mission_id。

## 3. 认证、安全与权限

- 用户登录采用 **Keycloak OIDC Authorization Code + PKCE**（系统浏览器/Custom Tabs；AppAuth 是 OpenID Foundation 的 Android 参考库）。不在 App 内自研密码/passkey/OTP；token 存 Keystore 保护的存储，不写日志。来源：<https://github.com/openid/AppAuth-Android>、<https://developer.android.com/privacy-and-security/keystore>。
- 网络仅 HTTPS/WSS，禁用明文；默认使用系统信任链（Let's Encrypt 轮换）；是否证书固定按企业场景另行评估。来源：<https://developer.android.com/privacy-and-security/security-config>。
- 权限最小化：INTERNET、ACCESS_NETWORK_STATE、CAMERA（仅扫码）、POST_NOTIFICATIONS（可选）、VIBRATE；不申请位置/麦克风/通讯录/后台位置。Android 17 本地网络权限仅未来本地直连时考虑。

## 4. 3D 与性能判断

- 结论：**Compose 外壳 + 自研 OpenGL ES 3.0（GLSurfaceView）点云/轨迹渲染**，不是 Unity/Filament/WebView。理由：点云+线条为主、需要良好选点/绘制动效、控制包体与性能；WebView 在生命周期/后台/性能上不可控；Unity 过重；Filament 对点云需自定义材质/拾取、包体更大。Demo 场景 26,690 点可 60 fps 级；10 万点/30 fps 作为设计目标。
- 选点用相机射线与地面求交（点云表面点投影到地面）；最终可通行/可达校验由车端代价地图完成；App 只做粗校验与提示。
- 性能/包体/耗电目标均为设计目标，尚未真机验证；需要中端机与低端机各一台、16 KB 模拟器/真机、多 GPU 厂商验证。

## 5. 待验证项

1. LiveKit Android 2.32.x 与 16 KB 页大小、arm64-v8a、目标 API 36 的兼容性；WebRTC 原生库包体与耗电。
2. 1 s 租约 + 300 ms 续约在 4G/Wi-Fi 抖动下的假过期率；与车端/云端联调后冻结上下限。
3. 自研 GL 在低端机上的帧率/内存、触摸选择精度与点云分块策略；备选 Filament 需要重新评估。
4. Keycloak OIDC + Custom Tabs 在无 Google 服务/国内网络环境下的实际体验；需要真机验证。
5. 分发渠道（Play/国内商店/MDM/直装）、开发者验证与 16 KB 门槛的实际影响。
6. 安全状态机必须在真机上覆盖：来电、锁屏、分屏、切网、杀进程、权限拒绝；确认无任何后台控制路径。

## 6. 主要链接

- <https://developer.android.com/google/play/requirements/target-sdk>
- <https://developer.android.com/guide/practices/page-sizes>
- <https://developer.android.com/developer-verification>
- <https://developer.android.com/about/versions/17/behavior-changes-17>
- <https://developer.android.com/develop/background-work/services/fgs/service-types>
- <https://developer.android.com/privacy-and-security/keystore>
- <https://developer.android.com/privacy-and-security/security-config>
- <https://github.com/openid/AppAuth-Android>
- <https://github.com/livekit/client-sdk-android>
- <https://docs.livekit.io/transport/data/packets/>
- <https://developer.android.com/develop/ui/compose>

> 说明：android-client 在收集资料后因上下文耗尽未能落盘正文；主文档由 lead 依据上述资料、缓存和最终契约补齐。LiveKit Android 具体版本/发布日期未在本笔记中逐项复核，设计文件已要求建项时锁定并复核 release notes。
