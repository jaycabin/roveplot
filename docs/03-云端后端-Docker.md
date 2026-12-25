# 03 · 云端后端（Docker）— 巡野 ROVEPLOT

> 版本：v0.3 方案评审稿 ｜ 2026-12-25 ｜ 作者：云平台架构
> 配套文档：[04 系统架构与跨端契约](04-系统架构与接口契约.md)、[01 小车端 AppImage](01-小车端-AppImage-arm64.md)、[06 安全、验收与路线图](06-安全-验收-路线图.md)、[调研笔记](../research/backend/notes.md)。
> **口径基线（lead 最终裁决）**：REST 只做控制面（JSON）；WSS 唯一承载遥测、实时抽稀点云、轨迹批次、任务/避障事件与签名租约（含 300 ms 续约、撤销）；LiveKit 只承载视频与控制命令（速度帧 lossy 约 20 Hz；`arm/release/estop/mode` 走可靠 DataChannel）；车端只出站、不开放入站端口；租约 TTL 默认 1000 ms、REST 申请/释放、WSS 下发/续约/撤销；云端链路丢失默认 HOLD、不自动续跑；安全闭环永远在车端。
> 除标"已核实"的外部事实外，本文所有延迟、并发、容量、成本数字均为**设计目标或估算**，不是实测结果或报价。
> **定稿记录**：2026-12-25 lead 已接受 §10.5 的 D1–D10（Keycloak OIDC、SeaweedFS 默认、Valkey 默认、按会话建房、512 KiB/64 KiB、统一命名、start 前 AUTO 租约+arm、急停安全参与者、`/v1/ws-tickets`、双状态字段），已同步 00/04/06；实现与验收以本定稿口径为准。

---

## 0. 结论摘要

1. **v1 强制单机 Docker Compose，而不是 K8s。** 参考栈为：LiveKit OSS SFU、Go 编写的 `api` / `realtime-gateway` / `worker`、PostgreSQL + TimescaleDB、Valkey（Redis 协议兼容）、SeaweedFS（S3 兼容）、Caddy、Keycloak、step-ca；Egress 录制与观测栈作为可选 profile。单机满足 1 台车试点到约 100 台车 / 20 路并发视频的参考规模，代价是单点故障与维护窗口；拆分阈值见 §2.4。
2. **LiveKit OSS（Apache-2.0）是唯一合理的 SFU 选择。** 它自带信令、房间/令牌、NAT 穿透与内嵌 TURN、Android/Go/JS 等 SDK、数据通道与独立 Egress，且本身构建在 Pion 之上；自研 Pion 等于重做 LiveKit，mediasoup 只做媒体层、信令/鉴权/录制/客户端都要自己拼。必须先接受三个"自托管缺口"：自托管没有 token 撤销、webhook 不保证送达、没有 LiveKit Cloud 的分析/观测面；对应设计是短 TTL、按会话建房并删房、主动对账（§2.3、§3.3）。
3. **实时链路严格分工，避免"两条数据面互相打架"。** LiveKit 只传车端相机视频和控制命令：速度帧走 lossy、最新值、约 20 Hz；`arm/release/estop/mode` 走可靠 DataChannel，并且**每个控制帧都带 `lease_id` 与 `seq`**。遥测 10 Hz、实时点云 1–2 Hz、轨迹 1 Hz 批次、任务/避障事件、签名租约全部走 WSS 二进制（Protobuf3，握手用文本 JSON）。点云不进入可靠数据包（官方上限：reliable 15 KiB/包、lossy 建议 ≤1300 B，且无服务端缓存）。[S5][S6]
4. **控制权 = 短时签名租约 + 显式 arm，不是"一个长连接"。** `POST /v1/robots/{id}/control-leases` 创建、`DELETE` 释放；云端经 WSS 每 300 ms 下发新签名的 `LeaseGrant`（TTL 默认 1000 ms、新 nonce），车端用**本地单调时钟**按收包时刻 + TTL 判过期；App 每 300 ms 通过 WSS 发送 `lease_renew`，中断即过期。App 取得租约后仍须在可靠 DataChannel 发 `arm`，车端才把速度帧视为有效。WSS 丢失 → 租约 ≤1 s 过期 → 车端零速、任务 HOLD；DataChannel 丢失 → 300 ms 无有效速度帧即零速。**云端只可能让车更早停，不可能让车在不满足车端条件时动。**
5. **安全关键语义全部在车端，云端只做传输、监管、审计。** 硬件急停 > 车端安全监督器 > 车端任务/手动 > 云端编排 > App。云端不接受"已停止"的推断，只展示车端确认的状态；急停以 App 的可靠 DataChannel 为主路径、REST/WSS 留审计与回执；物理急停不可远程解除。软件急停解除需有效租约 + 二次确认 + 车端自检。
6. **认证不自研 passkey/OTP。** 人用 **Keycloak OIDC + passkeys/WebAuthn**，TOTP 作为兜底；Android 用系统浏览器/Custom Tabs + Authorization Code + PKCE；租约、任务、LiveKit token 全部由后端签发短时凭证。设备用**一次性进入码 + 设备密钥 + 短时 mTLS 客户端证书**（step-ca 签发、定期轮换）；`devices.example.com` 在 Caddy 做 mTLS，`api.example.com` 面向用户。**D1 定稿：Keycloak OIDC 替代自研 passkey/OTP 接口**，04 已同步；实施细节见 §8.1、§10.5。
7. **数据层按"热数据在 SQL、资产在对象存储、在线态在内存"切分。** 轨迹/遥测/事件进入 TimescaleDB 超表；连续聚合只保留降采样结果；地图/点云派生包、录像、导出、备份进 SeaweedFS；在线会话、租约续约状态、限流桶、跨实例扇出用 Valkey，但 Valkey 不是权威数据源。PostgreSQL 是唯一事务真相；Valkey 可整体丢失后重建在线态。
8. **对象存储不能再默认 MinIO 社区版做基线。** 官方仓库已于 2026-04 归档、README 明示"不再维护"且社区版改为仅源码分发，AGPLv3；AIStor 免费/商业版是另一条产品线。[S50] 本方案默认 **SeaweedFS**（Apache-2.0、`weed mini` 支持单机生产、S3 接口含预签名/多段上传/生命周期），保留 S3 API 以便替换为 RustFS、AIStor 或云对象存储。[S49][S53] 同理，缓存基线建议 **Valkey（BSD-3）** 而非 Redis 8（RSALv2/SSPLv1/AGPLv3 三选一）。[S51][S52]
9. **许可证要显式管理。** LiveKit Server/Egress/Protocol/SDK 为 Apache-2.0；Pion MIT；mediasoup ISC；Caddy Apache-2.0；Keycloak Apache-2.0；step-ca Apache-2.0；Prometheus/OTel/Alloy Apache-2.0。风险项：TimescaleDB 的连续聚合/压缩在 `tsl/` 下，受 Timescale License 约束（自用免费、对再分发/向第三方暴露数据库接口有条件）；Grafana/Loki/Tempo 为 AGPLv3；Redis 8 三许可；MinIO AGPLv3。商业发行前必须做许可证审查与 SBOM。[S46][S47][S59][S60][S61]
10. **参考 SLO（设计目标）**：控制速度帧端到端 p95 ≤150 ms（4G ≤300 ms）、视频玻璃到玻璃 p95 ≤500 ms、遥测/WSS 事件到端 p95 ≤300 ms、租约建立 p95 ≤1 s、1000 ms 租约在 WSS 断链后 ≤1 s 内失效、车端 300 ms 命令超时为零速；单机可用性目标 99.5%（不含机房/ISP 故障），Postgres PITR RPO ≤5 min、RTO ≤1 h；参考规模 100 台车、20 路并发视频、30 个 WSS 订阅者、单机 8 vCPU/16 GB/500 GB，需用 `lk load-test` 与自研压测复核。成本模型见 §9，不引用供应商现价。

### 0.1 关键取舍一览

| 决策 | 选择 | 主要理由 | 被否决项 | 复发条件 |
|---|---|---|---|---|
| SFU | LiveKit OSS 自托管 | 完整信令/令牌/SDK/TURN/数据通道；Apache-2.0；在 Pion 之上 | 自研 Pion、mediasoup | 需要与 LiveKit 不兼容的媒体编排或成本优化时再评估，先不重写 |
| 控制面语言 | Go 模块化单仓（api/realtime-gateway/worker） | 官方 Go server SDK + `lksdk` 参与者客户端；静态二进制；并发长连接 | Node/Python 微服务、Kotlin | 团队栈或某服务需要独立扩缩时再拆进程，不先拆仓库/集群 |
| 传感面 | WSS + Protobuf3 | 三端同一状态；可分块、缓存、背压、审计；避开 DataChannel 包上限 | DataChannel 传遥测/点云、MQTT | 实测 WSS 成为瓶颈时再评估 data track，需保持同一租约/审计边界 |
| 租约 | REST 申请/释放，WSS 签名续约，TTL 1 s | 云端权威、车端可验签、断链快速失效；与 01 安全状态机一致 | 长 TTL 心跳、DataChannel 下发租约 | 只有车端能力/安全评审通过后才允许调整 TTL 边界 |
| 数据库 | PostgreSQL 16 + TimescaleDB（v1） | 事务/RLS/分区成熟；超表 + 连续聚合减少自研降采样 | 纯时序库、单表分区 | 法务不接受 TSL 时切"纯 PostgreSQL + 物化视图/BRIN" |
| 对象存储 | SeaweedFS（S3 API） | MinIO CE 已归档且改为源码分发；SeaweedFS Apache-2.0、单机可用 | MinIO CE、AIStor 免费版、Garage/AGPL | 商业支持/运维能力足够时换 AIStor 或云 S3；接口不变 |
| 缓存/在线态 | Valkey | BSD-3、Redis 协议兼容、LiveKit 只需 Redis 协议 | Redis 8（三许可）、内存内直连 | 必须验证 LiveKit 与 Valkey 的兼容性后再冻结 |
| 用户认证 | Keycloak OIDC + passkey | 不自研 WebAuthn/MFA；可接企业 IdP；Android 标准 PKCE | 自研 `/v1/auth/passkey/*`、仅密码 | 若要求零外部 IdP 组件，改为"内置 IdP 轻量模式"需安全评审（不推荐 v1） |
| 入口 | Caddy（LiveKit 官方 Compose 指南同款） | 自动 HTTPS/ACME、反代、客户端证书校验；与 LiveKit 文档一致 | Traefik | 需要内置路由级限流/多团队路由时再评估 Traefik |
| 部署 | Docker Compose 单机 | 自托管交付、运维最小、LiveKit 官方推荐 host 网络 | K8s/多机首发 | >25–30 并发会话、HA 99.9%、多区域、录制/观测吃满 CPU 时拆分 |

---

## 1. 需求、SLO、假设与非目标

### 1.1 功能需求（云端承接部分）

- 用户与组织：OIDC 登录、passkey/TOTP、MFA（管理操作）、角色（owner/operator/viewer/technician）、邀请/移除、审计。
- 机器人：出厂进入码、一次性配对绑定、解绑；设备 mTLS 证书与令牌轮换/吊销；在线态、能力上报（协议/固件/相机/点云能力）。
- 会话说服：为 App/控制台签发 LiveKit 房间与令牌；向车端经 WSS 推送媒体会话参数；会话结束删房。
- 控制：REST 申请/释放租约；WSS 每 300 ms 下发签名租约/续约/撤销；App 每 300 ms 经 WSS 续租；可靠 DataChannel 承载 `arm/release/estop/mode`；lossy 速度帧；全部控制动作审计。
- 任务：创建/预览/启动/暂停/恢复/取消；车端自动重规划的事件与路径镜像；AUTO 租约与任务状态耦合；断链 HOLD；以车端状态为准。
- 数据：遥测、实时抽稀点云、轨迹批次、任务/避障事件、地图资产；分页/回放/ETag/缓存；默认不录像，显式开启才录制。
- 审计与运维：谁在何时对哪台车做了什么（成功/失败/原因）；指标、日志、追踪、备份、恢复、升级。

### 1.2 SLO（设计目标，需样机验证）

| 维度 | 目标 | 测量点/说明 |
|---|---|---|
| 控制速度帧时延 | p95 ≤150 ms（5G/Wi-Fi 近场）；4G ≤300 ms | App 发出 → 车端收到；SFU 转发 + 网络，不含人体反应 |
| 视频端到端 | p95 ≤500 ms（Wi-Fi p95 ≤300 ms） | 玻璃到玻璃，720p/15–25 fps、1.2–2.0 Mbps；弱网降 360p ≤0.6 Mbps |
| 遥测可见延迟 | WSS 车→云→App p95 ≤300 ms；UI 额外 ≤200 ms | 10 Hz 遥测；不参与控制 |
| 租约建立 | p95 ≤1 s；机器人 ACK 超时 1.5 s 返回失败 | REST 请求到车端验签 ACK；App 侧可立即显示"申请中" |
| 租约失效 | WSS 断链/续约中断后 ≤1 s 车端零速；DataChannel 断链 ≤300 ms 零速 | 车端本地单调时钟 + 命令新鲜度；以车端日志为准 |
| 任务开始 | 预览就绪后点按 → 车端 ACTIVE ≤1 s + 网络 RTT | 需 AUTO 租约 + arm + 车端二次校验 |
| 事件到达 | 任务/避障事件 p95 ≤300 ms；任务状态以车端事件为准 | 事件不可丢；WSS 重连后按 seq 补发/查询 |
| 静态地图加载 | 10 MB 派生包在 20 Mbps 下 ≤10 s，命中缓存 ≤1 s | 分块 + 预签名 + 离线缓存；首屏只取视野块 |
| 实时点云 | 1–2 Hz，5k–30k 点/帧，建议 ≤64 KiB/帧 | 丢旧帧，不积压；不进入安全闭环 |
| REST | 读 p95 ≤300 ms；写 p95 ≤500 ms；1% 错误预算 | 不含大文件传输与导出；API 与 DB 同机 |
| 容量（参考） | 100 台车注册；20 路并发视频会话（各 1 机器人 + 1 操作员 + 1 观众）；30 个 WSS 订阅者；遥测 10 Hz；1000 REST rps 峰值余量 | 8 vCPU/16 GB/500 GB NVMe/1 Gbps；需按实际负载复核 |
| 可用性 | 单机 99.5%/月（不含机房/ISP/客户网络）；有 HA profile 时 99.9% | 计划维护 ≤2 h/月；SFU 重启后 30 s 内恢复会话；WSS 客户端 5 s 内重连 |
| 数据可靠性 | Postgres PITR RPO ≤5 min、RTO ≤1 h；对象存储 RPO ≤15 min、RTO ≤4 h | 每日全量 + WAL 归档 + 对象同步；每季度恢复演练 |
| 成本 | 参考规模下 ≤约 4–6 美元/台车/月（仅算力/存储/流量，按 §9 示例参数、不含人力与合规） | 带宽（尤其 TURN/观看端）是最大变量；以实际账单替换 |
| 安全 | OWASP ASVS L2 基线；跨租户隔离测试必过；日志零完整令牌/密钥；上传校验与配额；审计可重建 | 详见 §8、§11 |

### 1.3 假设

- 单区域、单部署；默认**单租户试点**，但所有表带 `org_id` 并启用 RLS，保留多租户能力（同一部署多租户只作为过渡，不作为强隔离承诺）。
- 云端主机为 x86_64 Linux（Ubuntu 24.04 LTS），有固定公网 IPv4、可解析域名和 1 Gbps 级对称带宽；LiveKit 使用 host 网络；TURN 独立域名；管理员可 SSH（仅密钥、限制来源）。
- 车端 Ubuntu 24.04 + ROS 2 Jazzy 为主基线（22.04 + Humble 兼容），AppImage 解包 + A/B + systemd；车端只出站，能解析并访问 `api.`/`devices.`/`media.`/`turn.`/`s3.`/`auth.` 域名。断链默认 HOLD 已与车端对齐（见 [D1]）。
- Android 8+（建议 10+）、arm64-v8a；LiveKit Android SDK；前台服务可运行；App 用系统浏览器做 OIDC + PKCE。
- 视频 1 路前视相机（后续可多路），H.264 720p@15–25 fps、1.2–2.0 Mbps；首版无音频、无云端推理、无多车编队。
- 用户身份由 Keycloak 管理；若客户已有 IdP，可通过 OIDC 联邦替换，不要求本地密码。
- 证书：公网域名使用 ACME（HTTP-01/DNS-01）；内网/离线部署使用内部 CA，根证书需预装到车端与 Android（作为后续能力，不纳入 v1 默认）。
- 交付边界：v1 不包含 K8s、Helm、多区域、计费、SaaS 控制台、云端避障/调度、移动推送网关、RLS 之外的数据加密硬件（HSM）集成。

### 1.4 非目标

- 云端不参与实时避障、刹车、速度闭环；不提供绕过车端安全监督的"手动直连"或"强制前进"。
- 不承诺断网续跑；不做"云端失联继续任务"（需单独安全论证与验收）。
- 不用 Web 控制台做手柄遥控（v1 控制台只读/回放/审计；后续如开放必须复用同一租约/arm 流程）。
- 不默认录制/存储视频；不做云端人脸/车牌识别或内容审查。
- 不把 MQTT/NATS 引入为 v1 设备接入协议；不运行 Kubernetes；不承诺跨区域低延迟。
- 不提供 LiveKit Cloud 的托管分析、全局边缘调度、token 撤销等自有能力（自托管没有）。
- 不实现设备固件 OTA 包签名与分发（可后续复用对象存储 + 签名清单）。

### 1.5 与现有契约的关系

本文以 04 与 01 的最新版本为准。lead 已接受 §10.5 的 D1–D10 并同步 00/04/06/01：Keycloak OIDC、SeaweedFS 默认、Valkey 默认、按会话建房、WSS 512 KiB/点云 64 KiB、统一 `robot_id`/`mission_id`、start 前 AUTO 租约 + arm、急停安全参与者（无会话只记录请求）、`/v1/ws-tickets`、双状态字段。**实现以定稿口径为准；剩余验证项见 §12 与 notes。**

---

## 2. 架构、服务拆分与选型

### 2.1 部署与数据流总图

```mermaid
flowchart TB
  subgraph CAR["车端 · Ubuntu 24.04 arm64 · AppImage（只出站）"]
    CORE["roveplot-core / safety supervisor / MCU watchdog"]
    COMM["roveplot-comm<br/>GStreamer H.264 · LiveKit 参与者 · WSS 二进制"]
    CORE --- COMM
  end

  subgraph CLIENT["用户侧"]
    APP["Android App<br/>OIDC · LiveKit · WSS · 点云/轨迹"]
    WEB["Web 控制台<br/>只读/回放/审计"]
  end

  subgraph EDGE["单机 Docker Compose 主机（固定公网 IP + 域名）"]
    CADDY["Caddy<br/>443/tcp · 80/tcp · ACME · 反代 · mTLS(devices)"]
    subgraph RT["实时面"]
      LK["LiveKit SFU（host network）<br/>7880/tcp（仅本机）· 7881/tcp<br/>7882-7892/udp · TURN 5349/tcp · 443/udp"]
      GW["realtime-gateway（Go）<br/>WSS 二进制 · 租约续约 · 扇出"]
      EGR["LiveKit Egress（可选）<br/>仅机器人相机轨"]
    end
    subgraph CP["控制面"]
      API["api（Go）<br/>REST · OIDC 校验 · RBAC · 审计"]
      WK["worker（Go）<br/>派生/归档/清理/对账"]
      IDP["Keycloak（Java）<br/>OIDC · passkey/TOTP"]
      CA["step-ca（Go）<br/>设备 CA"]
      OBJ["SeaweedFS（S3 API）<br/>地图/派生包/录像/备份"]
      PG[("PostgreSQL 16 + TimescaleDB")]
      VK[("Valkey")]
    end
    OBS["可选观测 profile<br/>OTel Collector · Prometheus · Loki · Tempo · Grafana"]
    CADDY --> API & GW & IDP
    CADDY -. "反代 wss 7880 / s3 / auth" .-> LK & OBJ
    GW --> VK & PG
    GW --> LK
    API --> PG & VK & OBJ
    WK --> PG & OBJ
    LK --> VK
    EGR --> LK & OBJ & VK
    IDP --> PG
    CA --> API
    API & GW & WK --> OBS
  end

  COMM -- "WSS 443：租约/遥测/点云/轨迹/事件" --> CADDY
  COMM -- "WebRTC 443/UDP：视频 + 控制 DataChannel" --> LK
  COMM -- "mTLS 443" --> CADDY
  APP -- "HTTPS/WSS 443" --> CADDY
  APP -- "WebRTC" --> LK
  WEB -- "HTTPS/WSS 443（只读）" --> CADDY
  APP -. "控制命令/视频" .-> LK
```

说明：车端 `roveplot-comm` 不持有 LiveKit API secret，只持有云端经 WSS 下发的**房间级 LiveKit token**；`api`/`worker` 才持有 API key/secret。图表中 `CADDY -.-> LK` 表示 `media.` 域名的 WSS 信令经由 Caddy 反代到 LiveKit 7880；WebRTC 媒体与 TURN 由 LiveKit host 网络直接承载。图示 Web 控制台不参与控制，仅观看/回放/审计（v1）。

### 2.2 服务拆分（模块化单仓，独立进程）

| 服务 | 语言/许可 | 职责 | 数据/存储 | 扩缩与故障域 |
|---|---|---|---|---|
| `api` | Go，Apache-2.0（自研） | 用户/组织/角色；机器人/配对；会话与 LiveKit token；租约 REST 入口与状态；任务/地图/轨迹/审计查询；上传预签名；录制授权；Webhook 接收；限流 | PostgreSQL（事务真相）；Valkey（限流/幂等缓存/在线态读）；SeaweedFS（元数据对象） | 无状态，可多副本（同一主机内）；故障不影响已建立的媒体/控制，WSS 续约与 REST 受影响 |
| `realtime-gateway` | Go，Apache-2.0（自研） | 设备/用户 WSS 长连接；Hello/鉴权/订阅；遥测/点云/轨迹/事件扇出；租约签名、300 ms 续约、撤销与 ACK；任务命令下发；机器人在线态；设备 mTLS 指纹校验；限速与背压 | PostgreSQL（事件/租约/任务持久化、审计入队）；Valkey（在线态、pub/sub、限流、幂等）；LiveKit RoomService（建房/删房/发 token） | 有状态长连接；单实例参考规模 ≤500 连接；扩多实例需 Valkey pub/sub，WebSocket 按房间/机器人粘性路由；崩溃后客户端 5 s 内重连 |
| `worker` | Go，Apache-2.0（自研） | 消费 outbox：地图校验与派生包生成、ETag/分块清单、轨迹归档、保留期清理、录像状态对账、LiveKit 会话对账、备份状态、导出、审计归档 | PostgreSQL（outbox/任务表）；SeaweedFS；对象存储备份 | 无状态，可多副本；幂等消费（`FOR UPDATE SKIP LOCKED` + 去重键） |
| `livekit` | Go，Apache-2.0（官方镜像） | SFU：视频发布/订阅、DataChannel 转发、内嵌 TURN/STUN、房间/参与者管理、webhook | 内存（房间）；Valkey（多实例/分布式时）；`config.yaml`、TURN 证书 | 单机单实例；重启丢房间与参与者，客户端自动重连/重入；必须 host 网络；端口清单见 §7.2 |
| `egress`（可选） | Go + Chrome，Apache-2.0 | 只录制机器人相机轨（轨道/参与者级 Egress），写 S3；不做默认/全房间合成；默认关闭 | Valkey（任务队列）；SeaweedFS（输出）；Chrome 沙箱 | 每实例 ≥4 vCPU/4 GB；RoomComposite 2–6 vCPU；仅按需启用；不做安全链路 |
| `postgres` | TimescaleDB 镜像（PostgreSQL 16 基线） | 事务数据、遥测/轨迹超表、连续聚合、RLS、审计 | 本地 NVMe 卷；WAL 归档到 S3 | 单主；备份/恢复见 §7.5；TSL 许可注意事项见 §5.2 |
| `valkey` | Valkey，BSD-3 | LiveKit 共享状态/消息（如果多实例）、限流桶、租约续约缓存、在线态、pub/sub 扇出；**不作为持久真相** | 内存 + 可选 AOF；重启可丢 | 单实例；带密码，仅本机/内网；LiveKit 通过 loopback 连接（host 网络） |
| `seaweedfs` | SeaweedFS，Apache-2.0 | S3 API：地图原始/派生包、录像、备份目标、导出；私有 bucket + 短时预签名 | 本地磁盘卷；可加副本/外部 S3 | 单机 `weed mini`；数据目录单独磁盘/卷；对象清单在 Postgres 中做权威索引 |
| `caddy` | Go，Apache-2.0 | TLS/ACME 终止；`api.`、`app.`、`auth.`、`media.`、`devices.`、`s3.` 路由；访问日志；安全头；客户端速率/连接限制；mTLS | 证书/ACME 账户卷；Caddyfile | 单点；重启秒级；HTTP/3 可选；**不是限流主战场**（应用层限流为主） |
| `keycloak` | Java，Apache-2.0 | OIDC 提供方；passkey/WebAuthn、TOTP、管理员 MFA；用户/组/客户端；登录主题 | 同一 PostgreSQL 实例的独立 `keycloak` schema/database（或独立小库）；会话 | 较重（约 0.7–1.5 GB 堆内存，视版本/负载）；可降级为外部 OIDC；**仅管理面使用，设备不入 Keycloak** |
| `step-ca` | Go，Apache-2.0 | 内部 CA：设备客户端证书签发/轮换；API 代理签发，不直接暴露管理面 | CA 根/中间密钥（离线备份）；SQLite/Postgres 存储 | 可选（v1 目标，试点可用预置证书）；根密钥离线保管 |
| `web`（静态） | TypeScript/React 等，团队选择 | 控制台前端；Caddy 托管静态资源 | 无 | 只读控制台；CSP、CORS 按 §10.3 |
| 观测 profile | OTel Collector/Prometheus/Loki/Tempo/Grafana，许可见 §7.7 | 指标、日志、追踪、告警、看板 | Prometheus TSDB、Loki 对象存储、Tempo 对象存储（SeaweedFS 子 bucket 或本地卷） | 可选；故障不影响业务；AGPL 合规见 §8.8 |

**为什么是"模块化单仓 + 三个进程"而不是微服务？** 自托管客户的可观测性/升级能力有限；v1 的团队规模无法承受 8–10 个服务的独立版本、schema 与发布。三进程的拆分依据是**故障域与扩缩特征不同**：`api` 短请求、`realtime-gateway` 长连接、`worker` 异步任务。共享一个 Go 模块、一套领域模型与数据库迁移；跨进程只通过 PostgreSQL 事务/outbox + Valkey 事件，不通过网络 RPC 堆叠。未来拆 `control-service`、`map-service` 时，现有的 outbox 与表边界直接复用。

**为什么 `api` 与 `realtime-gateway` 分开？** WSS 连接对延迟和重启极敏感；API 发布/重启不应切断所有在途遥测与租约续约。两者在本机通过 loopback 与 PostgreSQL/Valkey 协作；Caddy 分别反代 `/v1/*` 与 `/v1/ws`。`realtime-gateway` 是租约续约的签名者，也是在线态的持有者；`api` 只负责租约的创建/释放与状态查询。**签名私钥只放在 `realtime-gateway`（或独立 secret 卷）**，`api` 不持有租约签名密钥，减少暴露面。

### 2.3 SFU 选型：LiveKit OSS vs mediasoup vs 自研 Pion

| 维度 | LiveKit OSS（选） | mediasoup | 自研 Pion |
|---|---|---|---|
| 许可 | Server/Egress/Protocol/SDK 均 Apache-2.0 | ISC | MIT |
| 产品完整性 | 信令、房间、参与者、令牌、SFU、内嵌 TURN、Webhook、Egress/Ingress、SDK、分布式的官方方案 | 只做媒体层；README 明确"signaling agnostic / don't mandate any signaling protocol / minimalist media layer"[S27] | WebRTC 协议栈/库，不是开箱可用的 SFU 产品 |
| 机器人/Android 集成 | 官方 Android、Go（`lksdk` 可作参与者）、JS、C++、Rust、Python 等；Robotics/Teleop 文档覆盖控制租约/失联停车建议 | 需自行选择客户端库与信令；Android 侧要写客户端集成 | 需要自己写 SDK/信令/浏览器互操作/SFU 转发；工程量最大 |
| 自托管与离线 | 完整自托管；无 LiveKit Cloud 依赖；官方提供 Compose + Caddy + TURN 的 VM 方案；平台本身可完全离线 | 可离线，但全部周边自建 | 可离线，但全部自建 |
| TURN/NAT | 内嵌 TURN，与信令/鉴权集成；同时支持外部 TURN（`rtc.turn_servers`） | 需要 coturn 等独立部署 | 需要 coturn 或 Pion TURN + 自建鉴权 |
| 录制 | 独立 Egress 服务（Apache-2.0），S3 输出，按轨道录制；资源占用明确 | 需自建录制/转码链路 | 全部自建 |
| 数据通道 | 数据包 reliable 15 KiB / lossy ≤1300 B，无服务端缓存；DataTrack/RPC 可选但不进本方案主链路 | 自带 DataProducer/Consumer，需自建信令 | 自建 |
| 局限/风险 | 自托管无 token 撤销、无 Cloud 分析/观测；webhook 不保证送达；版本迭代快；Egress 带 Chrome 需跟进 CVE；`paused`/权限语义需自己封装 | 研发量：信令、鉴权、租约、房间、SDK 适配、录制、TURN、监控全自建，至少数月，安全风险高 | 最高，且 LiveKit 已基于 Pion，属于重复造轮子 |
| 结论 | **采用**。把 LiveKit 当"媒体/控制传输层"，业务鉴权、租约、任务、审计全部在我们 Go 层 | 不采用 v1；如未来出现 LiveKit 无法满足的媒体拓扑，可局部评估 | 不采用 |

**LiveKit 自托管的三个硬事实**（设计必须吸收，不能假设）：
1. **自托管没有 token 撤销**。移除参与者/修改权限不会让旧 token 失效，只能靠短 TTL、房间生命周期和服务端拒绝重签[已核实，S7]。我们使用：房间级 token TTL ≤10 min；会话结束 `DeleteRoom`；不向已移除参与者重发；每会话新房间名（含 robot_id + 随机 nonce），不复用长期房间。LiveKit 持续给在线参与者刷新 token（reconnect 能力），但被踢参与者无法凭旧 token 重新入**新**房间。
2. **Webhook 是"尽力而為"**，没有送达保证，存在重试与乱序;DRY。事件只能作为提示，不能作为权限/租约真相[已核实，S9]。在线态/租约/会话对账以 `realtime-gateway` 的心跳、`RoomService.ListParticipants` 与数据库状态为准；webhook 消费失败不影响安全判定。
3. **数据通道不持久**。可靠数据包是"best-effort with retransmission"，服务器不缓存，断开期间发送的包会丢[已核实，S5]。因此：`arm/release/estop/mode` 需要 App 侧重试 + 同一 ID 幂等 + 车端 ACK；租约/任务/审计走 WSS + PostgreSQL，绝不依赖数据通道作为唯一真相。

**离线与许可证风险结论**：LiveKit Server/Egress/Protocol/SDK 的 Apache-2.0 许可对闭源商业交付友好；自托管无需 LiveKit Cloud 订阅，核心功能完全离线可用。要单独核对 Egress 镜像内的 Chrome/GStreamer 第三方许可与安全更新，不把 Egress 当作默认组件；LiveKit Cloud 的 token 撤销/分析/观测不因购买 OSS 而获得，设计上已用短 TTL、对账与自建观测替代。若客户要求"绝不引入任何 AGPL 组件"，Grafana/Loki/Tempo 与 MinIO 需移除；本方案已用 SeaweedFS/OTel 替代对象存储与采集层，但 Grafana/Loki 观测 profile 仍需单列合规选项。

### 2.4 Compose 单机：为什么是"必须"，以及何时拆机/K8s

**v1 必须把单机 Docker Compose 作为唯一认证交付形态**，理由不是"技术做不到多机"，而是：
- 自托管客户要求"一条命令起栈"；Docker Compose 官方文档明确单服务器是生产部署的最简形式，LiveKit 官方 VM 指南也是 Docker Compose + Caddy + Redis + TURN 的组合[已核实，S4][S36]。
- LiveKit 在 Docker 内要求 host 网络，且媒体端口是 UDP range；单机可以把 host 网络、TURN、Caddy、同机 Redis 的端口冲突/防火墙/NAT 一次调通。多机前必须先证明单机端口矩阵与 TURN 回退能工作，否则 K8s 只会把网络问题放大。
- 单机 4–8 vCPU 对 100 台车/20 路会话足够；K8s 的控制面/CNI/Ingress 对 UDP/TURN、host 网络与有状态存储的复杂度，和 v1 的价值不成比例。

**但单机是明确 SPOF**：Docker daemon/内核/LiveKit/DB 任一故障都会中断服务。因此必须做到：车端本地安全（已由 01 保证）；Postgres PITR 与对象存储异地备份；所有后端镜像固定 digest；升级有回滚；监控备份年龄；并在合同中把单机 99.5% 与 HA 版 99.9% 明确区分（§9 成本）。

**拆分触发条件（任一成立即启动拆分评估）**：

| 信号 | 拆分动作 |
|---|---|
| 持续 >25–30 路并发视频会话，或 LiveKit 峰值 CPU >60%、网卡 >60% | 将 LiveKit/TURN/Egress 数据面迁到独立主机；`api`/`realtime-gateway`/DB 先在原机；LiveKit 多实例需要 Valkey，并注意"一个房间只能落在一个 SFU 节点" |
| 注册车 >250–300、WSS 并发 >500 或遥测峰值 >3000 帧/s | `realtime-gateway` 多副本 + Caddy 按 `robot_id`/连接粘性路由 + Valkey pub/sub；Postgres 拆出独立主机/托管 |
| 需要 99.9% 或计划维护 ≤15 min/月 | 两节点主备：Caddy L4/L7 双活、LiveKit 多实例、Postgres 备库/托管、对象存储副本；先做有状态数据的 HA，再做无状态 |
| 录制成为常态或 Egress 并发 >2 | 独立 Egress 主机池；`livekit/egress` 与 Chrome 独立维护；录制写入独立/异地对象存储 |
| 多区域/跨境数据驻留 | 每区域一套 Compose/控制面；LiveKit 按区域部署；数据驻留与备份策略按区域配置；不做跨区房间调度 |
| 多租户成为对外 SaaS | 引入独立租户隔离单元（每租户/每组织独立数据库/对象前缀/或独立部署），RLS 只是一层；计费/配额/审计独立；此时再考虑 K8s 或按租户部署 |

**K8s 的门槛**：只有当至少 3 个节点、需要自动扩缩/自愈、团队有 K8s 运维经验、并且能解决 LiveKit host 网络与 UDP/TURN（专用节点池、L4 LB、不做 L7 终止 TURN）时才上。LiveKit 有官方 Helm chart（[S68]）；届时将 PostgreSQL/对象存储外置或用 Operator 管理，SFU 用 hostNetwork/专用节点池，Egress 单独池，WebSocket 网关用 sticky + Valkey。**v1 的 K8s 交付不在范围内**；Compose 迁移路径是：外部化 DB/对象存储/备份 → 拆数据面 → 拆 WSS 网关 → 最后才是编排平台。

### 2.5 组件选型的补充结论（详见 §9、§10 与 notes）

- **Node/Python 后端**：可以作为控制台 BFF 或运维脚本，但不建议作为控制/租约主链路。Go 的静态二进制、低内存、HTTP/WS 并发与官方 LiveKit server SDK + `lksdk` 房间客户端可直接复用；数据库访问用 `pgx`，指标用 OTel Go SDK。
- **消息队列**：v1 **不引入 MQTT/NATS**。设备接入只有 WSS 一条出站长连接；业务动作走 REST。异步任务用 PostgreSQL outbox + `FOR UPDATE SKIP LOCKED`（worker），跨进程 fanout 用 Valkey pub/sub。MQTT 5.0 的 QoS 1/2 与 NATS JetStream 的至少一次/回放确实适合车队消息，但引入第二个有状态 broker 会带来鉴权、重连、QoS 语义、双写一致性与运维成本；MQTT 的 QoS 也不是端到端业务幂等[已核实，S55][S56]。只有出现"海量低频车队消息、客户强制要求 MQTT 接入、或跨系统事件总线"时，才加 MQTT/NATS 网关，并把 WSS 网关的适配层保留为唯一业务入口。
- **gRPC**：内部服务间不需要 gRPC；v1 用 HTTP/JSON + PostgreSQL/Valkey，调试面更小。若未来拆服务，优先考虑 gRPC/Connect + mTLS；对车端的 gRPC 也只在"升级包/批量日志"等非实时场景评估，不用于控制/急停。
- **Caddy vs Traefik**：Caddy 与 LiveKit 官方 Compose 指南一致，自动 HTTPS、配置短、客户端证书校验可用；Traefik 有内置 RateLimit 中间件、Docker provider 更强[已核实，S33]，但 WebRTC/TURN 的 L4 需求仍需额外设计，而且**限流必须在应用层按 org/user/device 做**，Traefik 的 IP 级限流解决不了业务配额。Caddy 的官方构建**不内置** `rate_limit`（`caddy-ratelimit` 是独立的非官方模块，需要 xcaddy 编译）[已核实，S32]，因此本方案不依赖 Caddy 做业务限流，改由 Go 中间件 + Valkey 令牌桶完成；Caddy 只做 IP 级连接/请求粗限与静态资源缓存。
- **Redis vs Valkey**：LiveKit 只要求 Redis 协议；Valkey 的 BSD-3 许可更干净。**风险**：LiveKit 官方文档写的是 Redis，尚未看到对 Valkey 的官方背书；必须在验收中用单机与多实例场景跑通 LiveKit（房间、TURN credentials、Egress、限流缓存）后再冻结。若 LiveKit 与 Valkey 出现不兼容，回退到 Redis 8（需接受 AGPL/RSAL/SSPL 三许可评估）。Valkey 只存可重建状态，**不得存"最后一个真相"**。
- **Keycloak vs 其他 IdP**：Keycloak Apache-2.0、WebAuthn/passkey、TOTP、OIDC、组/角色映射与主题定制齐全，资料多；代价是 JVM 内存与升级节奏。Zitadel 为 AGPL-3.0（需评估）；Authentik 为 MIT（含 enterprise 子目录另行许可）；Ory Kratos/Hydra 为 Apache-2.0 但组件更多、装配成本高（许可信息见 [S70][S71][S72][S73]）。本方案选择 Keycloak；对 50 台车以下的自托管可把它放在"轻量认证"profile（或对接客户 IdP）以节省内存，但接口不变（仍是 OIDC）。

---

## 3. 实时链路设计

### 3.1 通道职责（与 01/04 对齐）

| 通道 | 传输/格式 | 承载内容 | 频率/语义 | 权威/边界 |
|---|---|---|---|---|
| 控制面 | HTTPS REST + JSON + OIDC/设备令牌 | 登录/配对/机器人/任务/地图/轨迹/租约申请释放/审计/录制 | 按需；写操作幂等 | 事务真相在 PostgreSQL；REST 不参与实时控制 |
| 传感与监管面 | WSS 443 / 二进制 Protobuf3；文本 JSON 仅 Hello/Welcome/Subscribe/Ping | 签名租约、续约、撤销、遥测、实时点云、轨迹批次、任务/避障事件、路径更新、设备事件 | 遥测 10 Hz（可降 5 Hz）；点云 1–2 Hz；轨迹 1 Hz 批次；租约 300 ms | **租约与状态的权威通道**；事件不可丢；点云/遥测可丢旧帧 |
| 媒体与操控面 | WebRTC / LiveKit 房间 + DataChannel | 相机视频；速度帧（lossy）；`arm/release/estop/mode`（可靠） | 视频 15–25 fps/1.2–2.0 Mbps；速度 20 Hz；其他按事件 | SFU 只负责转发；机器人侧应用校验租约/身份/序号/新鲜度；**不承载遥测/大点云** |
| 资产面 | HTTPS + S3 预签名（上传/下载） | 地图原始/派生包、录像、导出、离线缓存 | 按需；大文件分块/断点续传 | 元数据在 PostgreSQL；对象在 SeaweedFS；短时 URL、ETag/sha256 |
| 运维面 | 内网 HTTPS / OTLP / Prometheus | 健康、指标、日志、追踪、备份 | 按需 | 不暴露公网；OTel Collector 汇集 |

**职责边界的四个"不要"**：不要让 LiveKit 承载遥测/点云（包上限、无服务端缓存、难回放）；不要让 WSS 承载实时速度帧（队头阻塞，影响"松手即停"）；不要让 DataChannel 成为租约/任务的真相（无审计、无持久化）；不要让 App 直连车端（车端只出站、NAT 不可达）。[S5][S6]

### 3.2 会话建立与 LiveKit 房间/令牌

```mermaid
sequenceDiagram
  participant A as App
  participant API as api
  participant GW as realtime-gateway
  participant R as 车端 rover-comm
  participant L as LiveKit
  A->>API: POST /v1/robots/{id}/session
  API->>API: RBAC/在线/角色检查
  API->>L: CreateRoom(r-{robot_id}-{nonce}, max_participants, playout 0–10ms)
  API->>GW: 登记会话；签发机器人房间令牌（仅本会话）
  GW-->>R: WSS MediaSessionStart{room, url, token, expires_at}
  R->>L: 以 dev:{robot_id} 加入，发布 camera 轨
  API-->>A: 201 {session_id, room, url, token, expires_at}
  A->>L: 以 op:{session_id} 加入（订阅视频；可发数据）
  A->>GW: WSS Hello(ws_ticket / 短时 access token) 订阅遥测/点云/事件
```

- **按会话建房**（04）：房间名 `rp-{robot_id}-{nonce}`，`nonce` 每次会话随机生成、不可复用；会话结束 `DeleteRoom`。自托管无 token 撤销，按会话新房 + 删房 + 短 TTL 是唯一可靠的"失效"手段（§2.3）。01 已同步为按会话入房/结束删房（每会话令牌，无会话不入房）；落地时验证入房时延与重连。
- **令牌能力表**（全部由服务端签发；客户端不得自选 identity/room）：

| 参与者 | identity 格式 | roomJoin | canPublish | canPublishSources | canPublishData | canSubscribe | TTL |
|---|---|---|---|---|---|---|---|
| 机器人 | `dev:{robot_id}` | ✓ | ✓（仅相机） | `["camera"]` | ✓（仅 ACK/事件） | ✗（不需要看视频） | 10 min，可重取 |
| 操作员 | `op:{session_id}` | ✓ | ✗ | — | ✓ | ✓ | 10 min |
| 只读观众（控制台/第二手机） | `vw:{session_id}` | ✓ | ✗ | — | **✗** | ✓ | 10 min |
| 云端安全参与者（可选，云端发起急停） | `svc:estop:{session_id}` | ✓ | ✗ | — | ✓ | ✗ | 60 s，按次 |
| Egress | 服务端 API 创建 | 服务端 | — | — | — | — | 不向客户端发令牌 |

> 注意：LiveKit 文档明确"省略的权限默认授予"：只写 `canSubscribe:true` 仍可发布视频和数据。因此**每个令牌都必须显式写 `canPublish`/`canPublishData`/`canSubscribe`**，观众令牌必须两者都置 false。[S7] `hidden` 仅用于云端安全参与者，避免出现在操作员 UI 中。
- 房间参数：`max_participants=4`（机器人 + 1 操作员 + 最多 2 观众；仅操作员可控制），`min_playout_delay=0`、`max_playout_delay=10` ms（机器人遥操作低延迟；04 推荐值，按实测调整）[S15]；`empty_timeout=30–60 s`、`departure_timeout=10–20 s`。数据通道不受 playout 影响。
- **谁能发布 `ctl`**：LiveKit 层只有拿到 `canPublishData=true` 的参与者才能发数据；**唯一获得该权限的是已认证的 owner/operator 会话**，观众与机器人不代表人类操作员。**业务层**：机器人只接受当前有效租约 `operator_identity` 发出的 `arm/release/mode/velocity`；其他 participant（含无租约的 operator）的帧一律丢弃并记事件；`estop` 例外（§3.3）。云端安全参与者发 `estop` 时，机器人识别 `svc:estop:` 身份并验证可选的云端签名。
- 自托管 token 无撤销：删除参与者/改权限不会使旧 token 立即失效；TTL 内旧 token 仍可能重连。控制面必须：不向被移除者重签；结束时删房；不重建同名房；每会话换 nonce。**不要把 LiveKit token 当会话撤销令牌**。
- 视频：机器人发布 H.264 720p@15–25 fps（弱网 640×360@10）；多路相机使用独立命名轨 `front_camera`/`rear_camera`；LiveKit 支持 H.264/VP8/VP9/AV1，浏览器/Android 交互优先 H.264；Simulcast/Dynacast 可选以减少无效发送。[S69][S18]

### 3.3 控制租约：短时签名、300 ms 续约、arm 与急停例外

**状态机（云端）**：`requested → pending(await robot ACK) → active → releasing/revoking → released/expired/revoked`；任何时刻每台车最多一个 `active/pending` 租约；`lease_epoch` 每车单调递增，旧 epoch 的 grant 被车端拒绝。App 首次半开失败（机器人不在线/模式冲突/急停中/已有任务/已有租约）返回 409/423，不排队、不抢占。**抢占仅限管理员紧急停/显式撤销后重新申请**，不存在"新操作员自动把旧操作员顶掉"。

- **申请**：`POST /v1/robots/{id}/control-leases`，body `{scope:"teleop"|"auto", ttl_ms?:1000, mission_id?:…, session_id?:…}`。前置：存在有效媒体会话（机器人已入房）；机器人 `IDLE`（teleop）或 `PREVIEW_READY`/`READY`（auto）；无有效急停/定位正常/无其他租约；auto 必须绑定 mission 且与车端任务 ID 一致。云端在 DB 事务中锁机器人行、递增 epoch、写 `pending`，向车端发 `LeaseGrant`，等 `LeaseAck`（≤1.5 s）。ACK 通过转 `active` 并返回 `201`；车端拒绝返回 423 + 原因；超时撤销并返回 `503 LEASE_NOT_ACKED`（可重试，但重试必须同 `Idempotency-Key`）。
- **续约**：App 以 WSS 每 300 ms 发送 `lease_renew{lease_id}`；`realtime-gateway` 校验会话/角色/租约状态/续约新鲜度后，重新签 `LeaseGrant`（同 `lease_id`、新 `nonce`、`expires_at = now + ttl_ms`、同 epoch）下发；车端 ACK。车端过期只认"本地单调时钟 + 收包时刻 + TTL"（默认 1000 ms），不信任云端/手机 UTC；`expires_at` 仅用于展示与对账。App 停止续约、WSS 断开、验签失败、租约被撤销均按过期处理。`ttl_ms` 可配置，但安全边界建议 **800–2000 ms**，默认 1000 ms；任何调整需车端安全评审与实测（§10.5）。
- **arm**：租约不等于运动。操作员在可靠 DataChannel 发送 `arm{lease_id, session_id, mode:"teleop"|"auto", mission_id?, seq}`；车端校验租约/身份/模式/任务/安全状态后才进入 armed；armed 后仍需连续有效速度帧（≤300 ms 新鲜度）才动。**任何链路恢复都不得自动 re-arm**，必须重新申请/续租并显式 arm；auto 任务同样需要 AUTO 租约 + arm（与 01 一致）。
- **释放**：`DELETE /v1/control-leases/{id}` → 云端向车端发 `LeaseRevoke` → 车端立即清租约并零速、ACK；App 同时（或先）在可靠 DataChannel 发 `release` 以最快零速。任何一条路径成功都安全；幂等。App 在 `onStop/onPause`、松手、切后台、网络断开时立即调用。车端在没有有效速度帧时 300 ms 内零速，不依赖释放消息到达。
- **管理员撤销/急停**：`POST /v1/control-leases/{id}/revoke`（owner/admin + step-up + 原因）→ revoke；`POST /v1/robots/{id}/estops` 记录并触发急停（不等于解除租约，由车端事件决定后续）。
- **急停例外（必须按 01 实现）**：急停帧可带当前 `lease_id`，**无租约（未接管/IDLE/FAULT/ESTOP 已触发）时 `lease_id` 必须允许为空**；鉴权不依赖租约，发送者须是**已认证且具 e-stop 权限的参与者**（owner/operator 会话，或云端安全参与者）；`viewer` 无 `canPublishData`，不能发。车端验身份（participant identity + 可选云端签名）后锁存 `SOFT_ESTOP`；`arm/release/mode` 没有有效租约一律拒绝。急停帧与速度帧用不同 topic，避免被 lossy 帧覆盖；App 显示"已发送/已确认/未确认"，并在无法确认时提示"现场物理急停始终有效"；`HARD_ESTOP` 只能现场复位。**不再等待云端确认才生效**。
- **云端/控制台急停（安全参与者，D8 定稿）**：owner/admin 触发时，云端先审计，再让"云端安全参与者"（`svc:estop:`）以可靠 DataChannel 发 `estop`（仅当存在有效媒体会话/房间时）；**无会话时只记录请求并明确返回"未能下发"**，由车端本地安全、租约过期与现场急停兜底；**不通过 WSS 伪造急停成功**。WSS 不承担急停下发，只承担审计与事件/状态回传；WSS 签名急停不作为 v1 路径。
- **租约与任务互斥**：`teleop` 租约与任何非终态任务互斥；接管运行中任务须先显式暂停/取消任务、确认零速，再申请 `teleop` 租约并 arm。`auto` 租约仅用于绑定任务的执行；任务终态/取消/ESTOP 后云端撤销 auto 租约，车端同时撤销。禁止 AUTO 与 MANUAL 同时驱动；换手先停车（01）。
- **App 存活与租约**：App 必须在 WSS 上每 300 ms `lease_renew`（04/01 口径）；如果 App 因省电/后台/网络切换停发，租约 ≤1 s 失效、任务 HOLD、手动零速。Android 侧须把"控制中"作为前台服务 + 常亮页面；退后台必须主动释放并显示"未接管"。

```mermaid
sequenceDiagram
  participant A as App
  participant GW as realtime-gateway
  participant R as 车端
  participant L as LiveKit
  A->>GW: WSS lease_renew (每 300ms, lease_id)
  GW->>GW: 校验会话/租约/新鲜度
  GW-->>R: LeaseGrant(新 nonce, expires_at=now+1000ms, 同 epoch)
  R->>R: 验签/epoch/本地单调时钟刷新到期
  R-->>GW: LeaseAck(lease_id, nonce)
  A->>L: DataChannel arm(lease_id, session_id, seq)
  L-->>R: arm
  R-->>GW: WSS lease_state(armed=true)
  loop 20Hz
    A->>L: DataChannel ctl(lease_id, seq, vx, wz, t_send_ms)
    L-->>R: ctl
    R->>R: 验租约/身份/seq/新鲜度≤300ms/限幅/安全监督
  end
  A->>L: DataChannel estop (可空 lease_id)
  L-->>R: estop → SOFT_ESTOP 锁存
  R-->>GW: WSS estop_applied / event
  A->>GW: REST POST /estops（审计，异步）
```

### 3.4 控制命令的 DataChannel 消息（可靠 vs lossy）

| topic | 类型/可靠性 | 帧 | 去向 | 约定 |
|---|---|---|---|---|
| `ctl` | lossy，约 20 Hz，最新值优先 | `{kind:"velocity", seq:uint32, lease_id, vx, wz, hold:bool, t_send_ms}` | App → 车 | ≤300 B；`vx` 前进为正、`wz` 左转为正；含 `lease_id`；旧序号/超期/超限丢弃；`hold=true` 表示零速意图；不重传 |
| `lease` | reliable | `{kind:"arm"|"release", seq, lease_id, session_id, mode?, mission_id?, reason?}` | App → 车 | 必须带有效租约（`release` 可带）；重复帧幂等；车端回 ACK（`lease` 或 WSS 事件） |
| `mode` | reliable | `{kind:"mode", seq, lease_id, target_mode, mission_id?, reason?}` | App → 车 | 只允许在已 arm 的租约内切换；最终由车端状态机裁决；车端回 ACK |
| `estop` | reliable，独立 topic | `{kind:"estop", estop_id, seq, lease_id?, operator_identity, source, reason?}` | App/云端安全参与者 → 车 | `lease_id` 可为空；不依赖租约；ACK 前重发同一 `estop_id`（如每 100–150 ms，持续至收到 ACK 或 2 s）；车端按 `estop_id` 去重；同时 App 调 REST 审计 |
| `estop_reset` | reliable | `{kind:"estop_reset", seq, lease_id, confirm_token?}` | App → 车 | 仅在车端自检通过、当前/新租约有效、二次确认后；最终由车端决定；`HARD_ESTOP` 永不可远程复位 |
| `ack` | reliable | `{ack_id, kind, seq, accepted, reason?}` | 车 → App | 仅作为快速回执；**最终状态以 WSS 事件 + 车端事件为准**；App 不得因 ACK 推断"已停止" |

- 可靠数据包**不是保证送达**（无服务端缓存、有限重传；15 KiB/包上限），所以 `arm/release/estop/mode` 必须"带同一 `seq`/`estop_id` 重试 + 车端幂等 + 状态最终对账"；`estop` 必须持续重发到 ACK 或超时并显示"未确认"。[S5]
- 所有 DataChannel 控制帧都校验 participant identity；`ctl` 还须满足租约的 `operator_identity` 与 `lease_id`/epoch 匹配。`arm/release/mode` 的 `seq` 按会话单调递增；车端记录"已接受的最大 seq"窗口，丢弃重复/过旧帧（防重放）；`estop` 独立按 `estop_id` 去重，不因序号回退而拒绝（急停优先）。
- 速度上限由云端 `LeaseGrant.max_vx/max_wz` 下发并只作为上限；车端再按站点/模式/障碍裁剪（云不能放宽车端硬限）。默认云遥控 ≤0.5 m/s，任务 0.6 m/s（01/06）。

### 3.5 WSS 协议：握手、帧、订阅与消息定义

**端点与认证**：设备 `wss://devices.example.com/v1/ws`（mTLS + 设备令牌）；App/控制台 `wss://api.example.com/v1/ws`（OIDC access token 或一次性 `ws_ticket`）。首帧必须是文本 `Hello`（≤5 s 未完成则关闭 4408），内容含 `protocol_version`、`client_type`、`token` 或 `ticket`、`robot_id?`、`boot_id`、`fw_version`、`capabilities`、`last_acked{stream→seq}`；服务端回 `Welcome{server_time_ms, session_id, heartbeat_ms, server_caps, resume:{…}}`。**不在 URL 放长期令牌**；令牌不写日志；浏览器优先用 `POST /v1/ws-tickets` 换 30 s 单次票。设备只出站，由车端主动建连。

**二进制帧**：`type:u8 | flags:u8 | seq:u32 | payload`（与 04 一致），`seq` 按 `(连接, type)` 递增，重连后从 Hello 的 `last_acked` 续；payload 为 Protobuf3。单帧**硬上限 512 KiB**，实时点云建议 ≤64 KiB/帧；大消息用 `chunk_index/chunk_count` 分块（携带 sha256），**静态地图大块走 HTTPS，不经 WSS 长传**；01/04 已同步该口径。文本帧仅用于 `Hello/Welcome/Subscribe/Unsubscribe/Ping/Pong/Ack/Error`。

| type | 名称 | 方向 | 可靠性/语义 | 关键字段 |
|---|---|---|---|---|
| 1 | `Telemetry` | 车→云→App | 最新值；10 Hz，可降 5 Hz；不落全量 | `boot_id, sample_seq, t_mono_ms, t_utc_ms, pose{x,y,yaw,sigma}, vel{vx,wz}, mode, hold_reason, task{mission_id,state,wp_index}, safety{estop,collision,tilt,overspeed,lease_ok,loc_ok,lidar_ok,mcu_fault}, batt, link{rtt,loss}` |
| 2 | `PointCloudChunk` | 车→云→App | 可丢旧帧；1–2 Hz；LZ4/i16 量化 | `map_id?, map_version?, frame, t_mono_ms, encoding, scale, offset, n, voxel_m, codec, offset_bytes/total_bytes, sha256, data` |
| 3 | `TrajectoryBatch` | 车→云 | 至少一次/幂等；1 Hz 或每 20 点；持久化 | `mission_id, map_version, batch_seq, samples[{t_rel_s,x,y,yaw,vx,wz,mode,loc_quality}]` |
| 4 | `MissionEvent` | 车→云→App | 不可丢；持久化；终态唯一来源 | `mission_id, seq, kind, at_rel_s, t_robot_ms, t_received_ms(server), payload, message, trace_id` |
| 5 | `PathUpdated` | 车→云→App | 不可丢；覆盖旧路径 | `mission_id, plan_version, points[{x,y,yaw}], distance_m, eta_s, avoided, reason` |
| 6 | `LeaseGrant/LeaseRevoke` | 云→车 | 可靠；ACK；TTL 兜底 | `lease_id, epoch, scope, operator_identity, session_id, robot_id, max_vx, max_wz, ttl_ms, nonce, issued_at_ms, expires_at_ms, sig` |
| 7 | `LeaseAck` | 车→云 | 幂等；上送状态 | `lease_id, nonce, accepted, reason, t_mono_ms, armed` |
| 8 | `MissionCommand` | 云→车 | 可靠、幂等；ACK/事件 | `mission_id, command_id, command, waypoints… / options / reason` |
| 9 | `DeviceEvent` | 车→云 | 至少一次；事件码见 01 | `event_id, t_utc, t_mono_ms, severity, code, mission_id?, data` |
| 10 | `Ack` | 双向 | 传输级/业务级确认 | `ack_id, for_type, for_seq, accepted, reason` |

**协议约束**：Protobuf 字段编号一旦发布只增不改；`reserved` 保留废弃字段；`capabilities` 协商版本；未知可选字段忽略、必需能力缺失拒绝（04 §4.8）。对外统一用 `mission_id`；车端内部 `task_id` 仅作 1:1 映射（D6 已同步）。机器人的 `t_utc_ms` 可缺失/异常，**云端记录 `received_at` 并以此排序/展示**；安全判定永远用车端本地单调时钟，不用云端时间。

**订阅与扇出**：App/控制台 Hello 后发 `Subscribe{robot_id, topics, since}`；`realtime-gateway` 校验角色与 org 后订阅。遥测/点云使用"每连接只留最新值"的合并队列；轨迹批次/任务事件/租约/急停进入持久化队列（DB/outbox）并给每订阅者一个游标。订阅者可随时 `Unsubscribe`；控制台可一次订阅多台车，但每连接有 topic/速率/带宽配额。慢消费者：点云/遥测丢弃旧帧；事件队列超过水位则断开（close 1013），客户端重连后按 `since` 补拉，不阻塞生产者。

### 3.6 QoS、重连、序号、幂等与时钟

| 主题 | 策略 |
|---|---|
| 遥测 | 传输 WSS 有序；**业务允许丢旧**：云端只保留每车最新遥测 + 内存环形窗口；Timescale 落库采用 1 Hz 降采样（或配置 1–10 Hz），全量 10 Hz 只用于实时扇出。序号按 `boot_id` 连续；旧帧不覆盖新值。 |
| 实时点云 | 每帧带 `t_mono_ms`、`map_version`；云端不做重传；队列满时丢最旧；重连后只需最新帧；App 按 `map_version` 丢弃旧地图版本帧。不持久化（如需快照，另走显式上传）。 |
| 轨迹 | 车端每 1 Hz 或 20 点批量上传；云端按 `(mission_id, batch_seq)` 幂等落库；重连后从环形缓存补发；缺失批次在任务结束后由车端重传或 REST 请求补齐；**不得用插值伪造轨迹**；缺口记录 `gap` 并在回放中标注。 |
| 任务/事件/租约/急停 | 不可丢。车端本地先落环形/持久日志，再上传；云端 ACK 高水位；重连按 `last_acked` 补发；事件以 `(mission_id, seq)`、租约以 `(lease_id, epoch, nonce)`、急停以 `estop_id` 幂等；终态只信车端。 |
| 重连 | 客户端指数退避 + 抖动（0.5→1→2→5→10 s，上限 30 s），重连前刷新令牌/租约；WSS `Hello` 带 `last_acked` 与 capabilities；服务端回 `Welcome` + 服务器时间 + 建议心跳（1 s）。租约重连不自动恢复，必须重新申请/续约 + arm；任务链路类 HOLD 不自动续跑。LiveKit SDK 自带重连/重订阅；若 token 过期或房间已删，经 WSS 重新握手/媒体会话重建。 |
| 心跳 | WSS 双向 1 s ping/pong；服务端 15 s 无 pong/无消息判定离线并撤销在线态；LeaseGrant 每 300 ms 独立于心跳。车端离线 → 云端标记并停止自动续约（不会产生新的运动授权）。 |
| 时钟 | 车端 NTP/PTP + 单调时钟；WSS Welcome 带 `server_time_ms`，车端/App 记录偏移用于展示与日志；安全判定（命令新鲜度、租约过期）只用本地单调时钟；`t_utc_ms` 仅作关联/展示；偏差 >1 s 上报质量事件；服务端记录 `received_at`；回放使用任务相对时间，不依赖手机时钟。 |
| 幂等键 | REST 写操作 `Idempotency-Key`（24 h）；`MissionCommand.command_id`、`TrajectoryBatch.batch_seq`、`MissionEvent.seq`、`EstopFrame.estop_id`、`LeaseGrant.nonce`；DB 唯一约束兜底；重放同键返回同结果，不重复执行。 |
| 防重放 | TLS/mTLS；OIDC 令牌短 TTL + audience/issuer/非对称验签；租约 Ed25519 + 1 s TTL + epoch 单调 + nonce 单调；数据通道 `lease_id`/`seq`/身份/新鲜度；`estop_id` 去重；REST 幂等键 + 任务 revision（`If-Match`）；所有写入审计 `trace_id`。 |

### 3.7 失联与故障的链路行为（与 04/01 一致）

| 故障 | 控制/任务行为 | 云端可观测 | 说明 |
|---|---|---|---|
| App 松手/退后台/被杀/断网 | 300 ms 无有效速度帧 → 零速；租约 ≤1 s 过期；AUTO → HOLD，不自动续跑 | 租约状态 `expired`；WSS 断开；任务进入 HOLD（来自车端事件） | App 的"已发送"≠"已确认"；UI 三态 |
| 云端 WSS 失联 | 租约无法续期 → ≤1 s 过期 → 零速；AUTO → HOLD（LINK_LOST/CLOUD_LOST）；手动 → IDLE | WSS 离线、租约超时、最后事件时间；**不推断终态** | 重连后须新租约 + arm/恢复 |
| LiveKit/SFU 故障（WSS 仍通） | 控制/视频中断；300 ms 无有效命令即零速；租约可续但无 arm/命令不会运动；AUTO：视频断但控制/租约在**不强制停车**，按 01 降速 0.3 m/s 并显著提示；控制轨断则 HOLD | LiveKit 房间/参与者指标；WSS 仍在线；车端事件 | 不自动恢复运动；重连重 arm |
| 云端 API/DB 故障 | 已建立 WSS 的租约续约由 `realtime-gateway` 继续（若其与 DB/Valkey 可用）；若 DB 不可用则无法写审计/任务，**停止续约**（宁可停） | `/readyz` 失败；WSS 仍可能连接；审计缺口告警 | 保守策略：DB 写失败时租约续约失败 |
| 时钟漂移 | 租约/命令以车端本地单调时钟为准 | 报告时间偏移；日志对齐用 `received_at` | 不因云/手机时钟错乱而误判 |
| 硬件急停 | 车端切断电机；软件只能读 | 事件 `3001 ESTOP_HW`；UI 明确"现场处理" | 云端无解除入口 |

> 任务状态的 P0 规则：**车端 `task.state` 为运动权威；云端不得凭 HTTP 超时、WSS 静默或心跳丢失，把任务写成 ARRIVED/COMPLETED/FAILED/CANCELLED/ESTOP。** 云端可标记 `link_lost`/`stale`（状态未知）并最终以车端事件对账；超时只触发告警/人工介入，不推进终态。

---

## 4. 控制与任务流程

### 4.1 配对、登录与角色

**绑定（车只出站）**：① 出厂/运维把一次性进入码写入车端；车首次启动生成设备密钥（优先 TPM/安全元件，否则 0600 文件），用进入码调用 `POST /v1/devices/enroll` 提交 CSR；② 云端登记设备与公钥、签发短时客户端证书（step-ca）并登记设备令牌；③ 车端在本地屏幕/维护页展示一次性绑定码 QR（`POST /v1/devices/pairing-codes`，5 min、一次性、只存哈希）；④ 已登录且有绑定权限的用户在 App 扫码，`POST /v1/devices/claim` 绑定到组织；⑤ 车端经 WSS 收到 `paired`，写审计；解绑需 owner 二次确认（step-up）、吊销租约与证书、清配对。**绑定码在车端本地生成展示，不在公网提供入站配对接口**；若车端无屏，可在本地维护终端或安装时打印。绑定必须同时校验设备证书/序列号与一次性码（01/04）。

**登录**：App 用系统浏览器（Custom Tabs）走 Keycloak Authorization Code + PKCE（RFC 8252[已核实，S38]；OAuth 2.0 Security BCP[已核实，S39]），passkey/WebAuthn（W3C[已核实，S40]）为主、TOTP/恢复码为兜底；access token 10–15 min，refresh token 轮换并存 Android Keystore；管理动作（解绑、撤销租约、解除软件急停、开启录制、导出）要求 `auth_time` 新鲜或 IdP 二次认证。浏览器控制台走同一 OIDC；生产建议 BFF（HttpOnly/Secure/SameSite cookie），v1 可用 PKCE + 内存令牌并配置 CSP。API 验证 JWT 的签名（JWKS 缓存）、`iss/aud/exp/nbf`、org 与角色；角色映射由 Keycloak 组/属性 → 后端 `roles`，**以服务端为准，不信任客户端声明的角色/org**。首版不做自研 OTP 短信/邮箱发送；TOTP 或客户 IdP 自带 MFA。若产品必须支持邮箱/短信 OTP，需另评估 Keycloak 扩展/外部 IdP，不纳入 v1 默认范围。

| 角色 | 机队/设备管理 | 租约/arm/速度 | 任务 | 急停/解除 | 回放/审计 | 录制/导出 |
|---|---|---|---|---|---|---|
| owner | 绑定/解绑/角色/撤销 | 可（含 AUTO） | 可 | 可；解除需车端自检 + 二次确认 | 可 | 可（需显式授权） |
| operator | 否 | 可 | 可 | 可；解除同上 | 可读 | 否（默认） |
| viewer | 否 | 否（LiveKit 无 data 权限） | 否 | 否（只读状态） | 可读 | 否 |
| technician | 仅维护模式/诊断（显式开关 + 审计） | 默认否 | 否 | 否（可读/上报） | 可读 | 否 |
| service/设备 | 设备自身注册/上报 | 只接收租约；发 ACK/事件 | 执行任务 | 仅上报 | 自身数据 | 否 |

`technician` 维护模式默认关闭，进入需 owner 授权 + 审计；`viewer` 在 LiveKit 永不被授予 `canPublishData`（意味着不能急停）。急停权限与租约解耦，但只授予 owner/operator 会话（以及按需的云端安全参与者）。

### 4.2 任务（Mission/Task）：车端权威，云端镜像与审计

- **生命周期（D7 定稿：start 前 AUTO 租约 + arm）**：App 创建草稿 → 请求车端预览（云经 WSS 下发 `MissionCommand`；车端校验地图版本/定位/模式/点数/可达性并回预览结果）→ 就绪 → 申请 **AUTO 租约**（`scope=auto` 且绑定 `mission_id`）→ App 在可靠 DataChannel 发 `arm(mode=auto)`（此时未 start，车端只进入"已授权待命"）→ `start`（车端二次校验：已 arm、地图/定位/模式/租约均有效）→ 车端 `RUNNING` → 到达/取消/失败/急停。**没有 AUTO 租约 + arm + start，任务不得运动**（01）。
- **云端状态**：保留 04 的 API 工作流状态（`DRAFT/PREVIEWING/READY/STARTING/ACTIVE/PAUSED/REPLANNING/HOLDING/COMPLETED/ABORTED/ESTOPPED/FAILED`）用于交互；另存**车端权威状态** `robot_task_state ∈ {QUEUED,RUNNING,HOLD,PAUSED,ARRIVED,ABORTED,CANCELLED,ERROR,ESTOP}`，**仅由车端事件写入**。UI 的状态 = 工作流 + 车端状态映射；终态（ARRIVED/ABORTED/CANCELLED/ERROR/ESTOP）只能来自车端事件。**云端超时/失联不得推进终态**；最多把 `link_state=offline` 并显示"状态未知，等待车端恢复"，由对账补齐。
- **HOLD**：链路丢失/租约过期/障碍/无路/定位异常等由车端进入 HOLD，原因随事件上报（`OBSTACLE/REPLAN/STUCK/LINK_LOST/CLOUD_LOST/...`）。障碍类可按车端规则自恢复；链路/租约/急停类不自动续跑；必须重连、重新租约、显式 arm/恢复。云端不自动发送 resume。
- **重规划**：车端避障/重规划完全本地决策；`replan_started/replan_ready/reroute_started/avoided/holding` 与 `PathUpdated{plan_version}` 实时上行；云端只记录/转发/展示，不批准路径。若 `plan_version` 乱序，丢弃旧版；路径/事件保留审计。无可行路径 → `HOLDING`，不冒险通过。
- **接管**：AUTO 期间不能直接切手动。App 先请求暂停/取消任务 → 车端确认零速 → 释放/撤销 AUTO 租约 → 申请 `teleop` 租约 → 重新 `arm`。AUTO 与 MANUAL 互斥，换手先停。
- **任务与云失联**：WSS/租约无法续 → 车端进入 HOLD（默认，v1 不提供断网续跑）；云端仅记录"链路中断"，车端恢复后以其状态对账；恢复不自动续跑，需重新租约 + arm + 操作员确认。
- **事件契约**：`MissionEvent{mission_id, seq, kind, at_rel_s, t_robot_ms, t_utc_ms, data, message}`；云端补 `received_at`, `trace_id`。事件码与车端 01 共用枚举（2001–5003 等）。任务轨迹为 map 帧 SE(2)+必要 z/高度，不是 6DoF（01）。

```mermaid
stateDiagram-v2
  [*] --> DRAFT
  DRAFT --> PREVIEWING: 请求预览
  PREVIEWING --> DRAFT: 拒绝/需修改
  PREVIEWING --> READY: 预览成功
  READY --> STARTING: AUTO 租约 + arm 后 start
  STARTING --> READY: 车端拒绝
  STARTING --> ACTIVE: 车端接受 + arm
  ACTIVE --> PAUSED: 暂停/接管准备
  ACTIVE --> REPLANNING: 车端重规划
  REPLANNING --> ACTIVE: 新路径生效
  REPLANNING --> HOLDING: 无可行路径
  PAUSED --> ACTIVE: 显式恢复（重新 arm）
  HOLDING --> ACTIVE: 车端规则允许/人工恢复
  ACTIVE --> COMPLETED: 车端 ARRIVED
  ACTIVE --> ABORTED: 取消
  PAUSED --> ABORTED: 结束
  ACTIVE --> ESTOPPED: 急停
  HOLDING --> ESTOPPED: 急停
  ESTOPPED --> PAUSED: 软件急停解除后（不续跑）
```

### 4.3 REST API 草案（`/v1`，JSON；未列出的均需 OIDC/设备认证 + RBAC）

| 方法/路径 | 作用 | 权限/备注 |
|---|---|---|
| `GET /v1/auth/me` | 当前用户/组织/角色/能力 | 登录后；OIDC 授权码流程不对接 `/v1/auth/passkey/*`（§8.1） |
| `POST /v1/devices/enroll` | 出厂进入码换设备身份/证书/令牌 | 进入码一次性；返回 `robot_id` 与设备证书；限流 |
| `POST /v1/devices/pairing-codes` | 车端申请一次性绑定码 | 仅设备令牌；TTL 5 min；只存哈希 |
| `POST /v1/devices/claim` | App 消费绑定码 | owner；二次确认；写绑定审计 |
| `POST /v1/robots/{id}/unpair` | 解绑 | owner + step-up；吊销租约/证书；审计 |
| `GET /v1/robots`、`GET /v1/robots/{id}` | 列表/详情（在线、任务、告警、能力） | RBAC；ETag/短缓存；不返回密钥 |
| `POST /v1/robots/{id}/session` | 创建实时会话/房间/LiveKit 令牌/WS 参数 | owner/operator/viewer；准备媒体令牌并推送车端；返回 `session_id, livekit_url, token, ws_url, expires_at` |
| `POST /v1/robots/{id}/control-leases` | 申请 `teleop`/`auto` 租约 | owner/operator；`Idempotency-Key`；409/423 冲突；等待车端 ACK（≤1.5 s） |
| `DELETE /v1/control-leases/{id}` | 释放租约 | 持有人/owner；幂等；向车端 revoke |
| `POST /v1/control-leases/{id}/revoke` | 管理员撤销 | owner + step-up + 原因；审计 |
| `POST /v1/robots/{id}/estops` | 急停请求（审计 + 通过可用链路触发） | owner/operator；不依赖租约；返回请求状态（不等同已停止）；`estop_id` 幂等 |
| `POST /v1/robots/{id}/estop-release` | 软件急停解除请求 | 需有效租约（或刚申请的新租约）+ 二次确认 + 车端自检；`HARD_ESTOP` 拒绝；审计 |
| `GET /v1/robots/{id}/events` | 设备事件（分页/游标） | 只读；可 `after_seq` |
| `POST /v1/robots/{id}/missions/preview` | 提交航点草稿并请求车端预览 | operator/owner；幂等；返回 `mission_id`；地图版本校验 |
| `POST /v1/missions/{id}/start`、`pause`、`resume`、`abort` | 任务控制 | 状态机 + 幂等 + `If-Match` revision；start 需 AUTO 租约且已 arm；车端终态权威 |
| `GET /v1/missions`、`GET /v1/missions/{id}` | 列表/详情（含事件、路径、轨迹摘要） | 分页；缓存 ETag |
| `GET /v1/missions/{id}/events` | 任务事件（分页/游标） | 不可变；支持 `after_seq` |
| `GET /v1/missions/{id}/trajectory?from=&to=&mode=raw|1s|1m&cursor=` | 轨迹范围/降采样 | 上限/分页；ETag；详见 §6 |
| `GET /v1/maps`、`GET /v1/maps/{id}?version=` | 地图/版本清单 | 版本化；ETag |
| `POST /v1/maps/{id}/versions`、`POST /v1/maps/versions/{vid}/complete` | 创建上传会话（返回预签名 URL）/完成上传 | 仅设备令牌；配额/校验；worker 派生后 `ready` |
| `GET /v1/maps/{id}/versions/{ver}/manifest` | 派生包清单/分块/预签名 | 权限检查；短时 URL；缓存 |
| `POST /v1/ws-tickets` | 换取 30 s 单次 WSS 票 | 浏览器优先；绑定 org/robot/用途 |
| `GET /v1/audit`、`GET /v1/events` | 审计/系统事件 | owner（或获授权的 viewer）；游标分页；不可改 |
| `POST /v1/recordings`、`GET /v1/recordings/{id}` | 申请/查询机器人相机录制 | owner + 显式同意 + step-up；默认关闭；Egress 可选；审计 |
| `GET /healthz`、`GET /readyz`、`/metrics` | 健康/就绪/指标 | 仅内网；不公开业务数据 |

**写操作规范**：`Idempotency-Key` 必填于创建/状态转换；服务端保存 `(org, key, actor, route, request_hash, response)` 24 h；同键不同体返回 `IDEMPOTENCY_CONFLICT`；同键同体返回原结果（不重复执行）。任务状态转换用 `If-Match: revision` 或 body.revision 乐观锁；车端事件驱动状态推进。所有响应带 `trace_id`；错误体 `{"error":{"code","message","retryable","details","trace_id"}}`（契约见 [D2] §4.7）。

### 4.4 错误码（对客户端稳定；message 可本地化）

| code | HTTP | 含义/动作 |
|---|---|---|
| `AUTH_REQUIRED` / `AUTH_INVALID` / `AUTH_EXPIRED` / `AUTH_STEP_UP_REQUIRED` | 401/403 | 登录/令牌/二次认证；刷新或重新登录 |
| `FORBIDDEN`、`ORG_MISMATCH` | 403 | 角色/租户不允许；不得重试 |
| `ROBOT_OFFLINE`、`ROBOT_NOT_PAIRED`、`ROBOT_DISABLED` | 503/409 | 车端 WSS 不在线/未绑定/停用；稍后重试或换车 |
| `LEASE_CONFLICT`、`LEASE_NOT_ACKED`、`LEASE_EXPIRED`、`LEASE_REVOKED`、`LEASE_SCOPE_MISMATCH` | 409/423/503 | 已有租约/车端未 ACK/过期/被撤销/用途不符；重新申请；`LEASE_CONFLICT` 不自动抢占 |
| `MODE_CONFLICT`、`LOCALIZATION_LOW`、`ESTOP_ACTIVE`、`HARD_ESTOP_ACTIVE`、`TASK_ACTIVE` | 423/409 | 模式/安全/任务互斥；按提示先暂停/解除/现场处理 |
| `MAP_VERSION_STALE`、`MAP_VERSION_RETIRED`、`MAP_PROCESSING` | 409/410/202 | 重新加载地图/等待派生 |
| `MISSION_STATE_INVALID`、`WAYPOINT_UNREACHABLE`、`PATH_BLOCKED`、`PREVIEW_EXPIRED` | 409/422 | 状态机/车端校验；不改终态 |
| `IDEMPOTENCY_CONFLICT`、`REVISION_CONFLICT` | 409 | 同键不同体/版本冲突；读最新后重试 |
| `PROTOCOL_UNSUPPORTED`、`CAPABILITY_REQUIRED` | 426/400 | 升级客户端/降级 |
| `PAYLOAD_TOO_LARGE`、`UNSUPPORTED_MEDIA_TYPE`、`CHECKSUM_MISMATCH` | 413/415/422 | 上传/帧超限/损坏 |
| `RATE_LIMITED`、`QUOTA_EXCEEDED` | 429 | 读 `Retry-After`，指数退避 + 抖动 |
| `SERVICE_UNAVAILABLE`、`INTERNAL` | 503/500 | 重试幂等请求；显示服务异常；不伪造成功 |

---

## 5. 数据模型与存储

### 5.1 实体与关键字段/索引（PostgreSQL；所有业务表带 `org_id`，ULID/UUIDv7 主键，`timestamptz`）

| 表 | 关键字段 | 索引/约束 |
|---|---|---|
| `orgs` | `id, name, slug, status, settings` | unique(slug) |
| `users` | `id, idp_subject, email, display_name, status` | unique(idp_subject), unique(email) |
| `memberships` | `org_id, user_id, role, state, created_at` | PK(org_id,user_id)；role 枚举 owner/operator/viewer/technician |
| `robots` | `id, org_id, name, serial, model, status, public_key, cert_fingerprint, fw_version, capabilities jsonb, last_seen_at, lease_epoch bigint, settings` | unique(org_id,serial)；index(org_id,status)；lease_epoch 行锁递增 |
| `device_certs` | `id, robot_id, org_id, fingerprint_sha256, serial, not_before, not_after, revoked_at, reason` | unique(fingerprint_sha256)；index(robot_id, not_after)；revoked 查询 |
| `pairing_codes` | `id, org_id, robot_id, code_hash, expires_at, used_at, used_by` | index(robot_id, expires_at)；仅存哈希；一次性 |
| `sessions` | `id, org_id, robot_id, operator_id, room_name, nonce, status, started_at, ended_at, max_participants, livekit_room_sid` | partial unique(robot_id) active；index(org_id, started_at desc)；不存 LiveKit token |
| `control_leases` | `id, org_id, robot_id, session_id, operator_id, operator_identity, scope teleop|auto, mission_id, status, lease_epoch, ttl_ms, max_vx, max_wz, issued_at, expires_at, released_at, revoke_reason, last_nonce` | **partial unique(robot_id) WHERE status IN ('pending','active')**；index(org_id, robot_id, expires_at)；epoch 单调 |
| `missions` | `id, org_id, robot_id, map_id, map_version, created_by, workflow_state, robot_task_state, revision, speed_limit_mps, avoidance_policy, link_loss_policy, started_at, ended_at, error_code, summary jsonb` | index(org_id, robot_id, created_at desc)；index(org_id, workflow_state)；robot_task_state 仅由车端事件更新 |
| `mission_waypoints` | `mission_id, seq, x, y, yaw, tol_m, hold_s, label` | PK(mission_id, seq) |
| `mission_events` | `id, org_id, mission_id, robot_id, seq, kind, at_rel_s, t_robot_ms, received_at, payload jsonb, trace_id` | unique(mission_id, seq)；index(mission_id, at_rel_s)；不可变 |
| `mission_paths` | `id, mission_id, plan_version, points bytea, distance_m, eta_s, avoidance jsonb, created_at` | unique(mission_id, plan_version) |
| `maps` / `map_versions` / `map_chunks` | `maps(map_id text, org_id, name, active_version)`；`map_versions(id, org_id, map_id, version, status, source, frame_id, bounds, origin, point_count, resolution_m, raw_prefix, derived_prefix, manifest jsonb, sha256, ready_at)`；`map_chunks(map_version_id, node_key, level, point_count, size_bytes, sha256, object_key, bounds)` | unique(org_id,map_id)；unique(org_id,map_id,version)；manifest 不可变；chunk 按 `(map_version_id, level, node_key)` |
| `recordings` | `id, org_id, robot_id, session_id, mission_id, egress_id, status, started_at, ended_at, object_key, size_bytes, duration_s, sha256, retention_until, consent_by, created_at` | 仅 owner 授权创建；按保留期清理；访问审计 |
| `audit_log` | `id, org_id, actor_type, actor_id, action, resource_type, resource_id, result, request_id, trace_id, ip, details jsonb, prev_hash, hash, occurred_at` | 月分区；append-only；index(org_id, occurred_at desc)；hash 链；归档到对象存储 |
| `idempotency_keys` | `org_id, key, actor_id, route, request_hash, status, response_code, response_body, resource_id, expires_at` | PK(org_id,key)；过期清理 |
| `outbox` | `id, org_id, topic, payload jsonb, available_at, attempts, locked_at, completed_at` | `FOR UPDATE SKIP LOCKED`；唯一去重键 |
| `telemetry_samples`（超表） | `recorded_at, org_id, robot_id, boot_id, seq, t_robot_ms, t_mono_ms, mode smallint, hold_reason smallint, x,y,yaw real, vx,wz real, battery_pct, loc_quality, safety bigint, extra jsonb` | 时间索引；`unique(robot_id, recorded_at, seq)`；1 Hz 降采样落库 |
| `trajectory_points`（超表） | `recorded_at, org_id, robot_id, mission_id, seq, t_rel_s, t_robot_ms, x,y,z, yaw, vx,wz, mode, loc_quality` | 时间索引；`unique(mission_id, recorded_at, seq)`；按任务/机器人查询 |
| `device_events`（普通表/分区） | `id, org_id, robot_id, boot_id, seq, event_id, severity, code, t_utc, t_mono_ms, mission_id, payload` | unique(robot_id, boot_id, event_id)；index(org_id, t_utc desc) |
| `robot_commands` | `id, org_id, robot_id, mission_id, command_id, type, payload, status, created_at, acked_at, error` | unique(command_id)；支持对账/重发窗口 |

### 5.2 RLS、约束与 TimescaleDB

- **RLS**：所有业务表 `ENABLE/FORCE ROW LEVEL SECURITY`，策略 `org_id = current_setting('app.org_id')::uuid`；应用连接先 `SET LOCAL app.org_id`（事务内），worker 每个任务显式设 org 上下文；`api` 用非 owner 角色，迁移用独立角色；禁止把 RLS 当唯一防线（所有查询仍带 `org_id` 过滤）。管理/审计读取用独立只读角色。跨租户测试必须覆盖 REST、WSS 订阅、对象预签名、轨迹/事件分页。[S42]
- **关键约束**：`control_leases` 单活跃租约用 partial unique；`robots.lease_epoch` 行锁递增；`missions` 用 revision 乐观锁 + 车端事件更新 `robot_task_state`；`mission_events`、`trajectory_points` 唯一键幂等；`audit_log` 无 UPDATE/DELETE 权限，按日链式哈希 + 每日根签名（可选 WORM 归档）。
- **超表**：`trajectory_points` 按 `recorded_at` 日分块（或周）；`telemetry_samples` 按日。Valkey 不存唯一真相；Valkey 丢失后由 DB 重建在线态。
- **连续聚合（TSL 功能）**：`telemetry_1m`（1 min avg/max/min，按 org/robot/mode）、`telemetry_1h`、`trajectory_1s`（回放降采样）、`trajectory_1m`（长区间概览）。`add_continuous_aggregate_policy` 每分钟刷新；开启 real-time aggregation 供最近数据即时查询；`add_compression_policy` 对超表 24 h 后压缩（segmentby `org_id,robot_id`）；`add_retention_policy` 清理。CAGG 是 TSL；见 §5.3。
- **纯 PostgreSQL 回退**：若法务要求全 Apache-2.0，停用 Timescale 扩展；`trajectory_points`/`telemetry_samples` 改为原生声明式分区（月）+ BRIN(`recorded_at`)+ 每任务/机器人索引；worker 生成物化视图/汇总表；不改变 API/数据契约。[S43][S44]
- **备份**：pgBackRest 全量每周 + 增量每日 + WAL 连续归档到独立 bucket；PITR；恢复演练；Keycloak 库同实例/同备份；`pg_dump --schema-only` 与迁移版本入库。RPO ≤5 min、RTO ≤1 h（§1.2）。

### 5.3 保留期、隐私与审计

| 数据 | 默认保留 | 说明 |
|---|---|---|
| 遥测原始（1 Hz 落库） | 14 天（压缩后；可配 7–30 天） | 全量 10 Hz 不落库；1 min/1 h 聚合保留 180 天/2 年 |
| 任务轨迹 | 90 天热存；之后归档到对象存储（Parquet/压缩） | 默认按 01/04 的保留口径；超期归档或删除可配 |
| 任务/事件/路径/指令 | 任务 90 天；审计 180 天 | 终态与事件不可变；审计只增不改 |
| 地图/点云派生包 | 90 天未被引用后归档/删除 | 旧版本可按配置保留；被任务引用/审计需要时延长 |
| 录像/截图 | **默认 0（不开启）**；开启后默认 7 天，可配 | 仅显式授权、仅机器人相机轨、不录操作员音视频；访问/导出审计 |
| 审计 | 180 天在线 + 更长对象存储归档 | 合规要求可延长；WORM/对象锁可选（SeaweedFS 支持合法保留/对象锁）[S49] |
| 实时点云 | 不落库 | 仅实时转发/可选快照显式上传 |

**隐私**：地图/点云/视频可能含场地、人员、车牌等敏感信息；采用最小收集、短保留、租户隔离、访问审计、默认不录制；删除/导出按 org 执行并留审计；备份加密（磁盘/对象 SSE + 密钥分离）；日志脱敏（§8.8）；对外分享只读、可过期、可脱敏（后续）；跨境/数据驻留按客户部署区域决定。视频录制默认关闭，开启需 owner 授权 + 现场告知/内部合规流程；不提供云端人脸/车牌识别。

**审计**：记录 `actor_type/actor_id`、动作（登录、绑定、解绑、租约创建/续约/释放/撤销、arm、任务开始/暂停/取消、急停与解除、地图发布、录制开启/访问、导出、角色变更、设备证书轮换/吊销、配置变更）、资源、结果、原因、`trace_id`、请求 ID、IP（可脱敏/截断）、时间；不记录完整令牌/密钥/视频/点云内容。审计链按日聚合哈希并签名；每日校验；异常可追溯到请求。

---

## 6. 点云、地图与轨迹的存储与分发

### 6.1 地图资产流水线

1. 车端在 IDLE 切换地图；原始快照为 PCD/PLY（2D LiDAR 方案为 PGM/PNG + 2.5D 挤出），附 `MapInfo{map_id, version, frame, origin, bounds, resolution, source, checks}`。
2. 设备用设备令牌 `POST /v1/maps/{id}/versions` 创建上传会话 → 云端返回 S3 预签名 multipart URL（只允许写 `org/{org}/robots/{robot}/maps/{map}/{ver}/raw/`，限大小/类型/过期时间）→ 车端直传（只出站）。
3. 车端经 WSS 发 `MapUpdated` 或调用 `complete`；`worker` 校验 sha256/大小/格式，生成**移动端派生包**：主清单 `manifest.json`、八叉树分块、可选 2D 栅格/缩略图；全部写入 `derived/`，校验通过后置 `ready` 并广播事件。
4. App 取 `GET /v1/maps/{id}/versions/{ver}/manifest`（短缓存 + ETag）→ 按视野/相机 LOD 请求分块（预签名 HTTPS，`Cache-Control: private, max-age=31536000, immutable`；版本化路径不可变）→ 校验 `sha256`/CRC 后写入本地 LRU 缓存（按 `(org, map_id, version)`）。
5. 旧版本不原地覆盖；`map_id` 稳定、`version` 递增；任务/航点/轨迹均带版本；不一致返回 `MAP_VERSION_STALE`；旧版本可按策略归档/下架，App 明确显示。

### 6.2 点云格式与压缩

| 层 | 内容 | 格式/压缩 | 大小预算 |
|---|---|---|---|
| 原始地图 | PCD/PLY/PGM 等 | 原始文件；不做在线解码；默认不可直接下载给 App | 单版本 ≤200 MB（超限拒绝/分卷） |
| 派生静态包 | 八叉树节点 + 量化 XYZ/i16 + 强度 u8（可选 RGB） | Morton 排序 + LZ4 块；节点 ≤512 KiB；带 magic/version/原点/scale/bounds/CRC/sha256；每节点可独立解码 | 参考 10 m×20 m、5–10 cm 地图约 5–30 MB；首屏只取 5–20 个节点（约 2–8 MB） |
| 实时点云 | 5k–30k 点/帧，1–2 Hz，体素 0.10–0.15 m | 同一量化 + LZ4；建议 ≤64 KiB/帧；WSS 分块（≤512 KiB 硬上限）；只带增量/可见 ROI | 单帧 ~40–120 KiB；客户端可要求降密/降频 |
| 2D/2.5D | 占用栅格/PNG + 挤出 | 明确 `source="2d_lidar_extruded"`；UI 不得称"真 3D 点云" | 单图 <5 MB |

- **v1 不引入 Draco/LAZ/COPC**：Draco 需要额外 wasm/native 解码器，主要面向网格/点云压缩，收益需基准；LAZ/COPC 偏测绘生态，Android/浏览器/三端一致成本高。八叉树 + Morton + int16 + LZ4 可实现、可验证、无专利/许可包袱；v2 若实测体积或解码成为瓶颈，再评估 Draco（保留 magic/version 字段与旁路 manifest）。[S66]
- **版本与坐标**：`map_version` 绑定 `frame_id`、原点和外参版本；外参变化必须产生新版本或显式 `extrinsics_version`（01）；禁止旧外参拼新点云。地面机器人 z 来自高度图，UI 标注；不要伪造 6DoF。
- **内容校验**：拒绝 NaN/Inf、越界、超点数、超尺寸、解压比异常、可执行/未知格式；LZ4 块必须带解压后大小和上限（防炸弹）；worker 不解包到可执行路径；不执行上传内容；畸形文件隔离并告警。上传配额按 org/robot/大小/频率限制。
- **ETag/缓存**：对象内容寻址（sha256），清单带 `ETag`（清单 sha256）；版本化分块 URL 不可变；`If-None-Match` 返回 304；预签名 TTL 10 min（不写入日志）；浏览器下载需 CORS allow-list（仅 `app.example.com`）；Android 直连；离线缓存 LRU + 最近版本保留；缓存清理不影响在线地图。

### 6.3 实时点云与轨迹

- **实时点云（WSS）**：车端按当前地图坐标系抽稀，`PointCloudChunk` 1–2 Hz；云端只做鉴权/扇出/丢弃旧帧；不持久化；App 只在"点云/地图"页订阅，按网络/电量降频或退化为"仅静态地图"。选点校验仍在车端，实时点云不是安全依据。
- **轨迹（WSS 批次 + REST 分页）**：车端 10 Hz 记录 `PoseSample`（t_rel、x/y/z、yaw、v、wz、mode、定位质量），1 Hz 或每 20 点 `TrajectoryBatch`；云端按 `(mission_id, batch_seq)` 幂等写 Timescale 超表；断网后环形缓存补传；缺口标注，不插值造假。
- **回放**：API 先取任务元数据/事件（相对时间 `t_rel`），再取轨迹；`GET /v1/missions/{id}/trajectory?from=&to=&mode=raw|1s|1m&limit=&cursor=`，游标 `(recorded_at, seq)`；单页上限（如 5000 点）与总范围上限；`mode=1s/1m` 走连续聚合，原始 `raw` 走 10 Hz；`ETag`/`If-None-Match`；超长任务分页。回放进度用任务相对时间，不依赖手机时钟；`plan_version` 变化可叠加显示；gap 显式标注。
- **字典与版本**：事件码/错误码/能力字段共享枚举；地图/轨迹/事件均带 `map_version`；旧客户端只读未知字段；协议版本由 Hello 协商。

### 6.4 容量与带宽预算（设计目标，需实测）

| 项目 | 估算公式/假设 | 参考值（100 车、20 路并发） |
|---|---|---|
| 单车上行（正常） | 视频 1.2–2.0 Mbps + 遥测 10 Hz×300 B≈0.024 Mbps + 实时点云 ≤64 KiB×1 Hz≈0.5 Mbps + 事件/轨迹 | 约 2–4 Mbps；峰值允许 8 Mbps；弱网先停点云、降视频 |
| 云出口（观看） | 每观众 1.2–2.0 Mbps（视频）+ ≤0.5 Mbps（点云）+ 遥测；TURN 中转按会话翻倍 | 20 路 × 平均 2 观众 × 2 Mbps ≈ 80 Mbps；点云另加 ≤20 Mbps；20% TURN 追加约 20–40 Mbps；1 Gbps 网卡有充足余量 |
| WSS 接入 | 遥测 10 Hz×100 车=1000 帧/s；事件/轨迹/点云另计 | 单网关目标 ≤2000 帧/s、≤500 连接；需压测 |
| 遥测存储 | 1 Hz × 100 车 × 约 200 B（含行开销）× 14 天 | 约 24–40 GB 原始；压缩后显著下降；连续聚合远小于此 |
| 轨迹存储 | 10 Hz × 2 h/日 × 100 车 × 30 天 × 约 40 B | 约 8.6 GB 原始；压缩/归档后更小；不含索引/WAL |
| 地图对象 | 30 次建图/日 × 10 MB × 90 天 + 旧版本 | 约 27 GB；单版本 200 MB 上限；需配额 |
| 录像（可选） | 3 录制小时/日 × 1.5 Mbps × 7 天 | 约 14 GB；30 天约 60 GB；默认关闭 |
| 备份/余量 | DB + 对象 + WAL 归档，本地+异地；预留 30% 磁盘 | 参考主机 500 GB NVMe（不含长期录像）；有录像时 ≥1 TB |

> 以上为**工作假设**：2 小时/日任务、30 个建图日、100 台车、20 路并发、每路 2 观众、TURN 20%。若 100 台车全部 24×7 以 10 Hz 遥测 + 10 Hz 轨迹常发，需重新做容量评审（遥测落库可降到 0.2–1 Hz、轨迹按任务、提高保留期压缩）。路由/带宽/TURN 占比须用真实账单与 `lk load-test` 复核。

---

## 7. 自托管部署（Docker Compose）

### 7.1 服务清单与网络

| 服务 | 镜像/构建 | 网络与端口 | 卷 | profile/备注 |
|---|---|---|---|---|
| `caddy` | `caddy:2.x` 固定 digest | bridge；发布 `80/tcp`、`443/tcp`（可选 443/udp HTTP/3）；反代 `api:8080`、`rtgw:8081`、`keycloak:8080`、`seaweedfs:8333`、`host.docker.internal:7880`（via `extra_hosts: host-gateway`） | `caddy_data`, `caddy_config`, Caddyfile | 必备；`devices.` site 启用 `tls.client_auth` + 指纹头 |
| `livekit` | `livekit/livekit-server:vX` 固定 digest | **host network**；无 Docker 端口映射；7880 仅本机/防火墙限制，7881/tcp、7882-7892/udp、5349/tcp、443/udp、3478/udp（可选） | `livekit.yaml`, `turn.crt/key` | 必备；`--config`；host 网络性能与 UDP 必需 |
| `api` | 自建 Go 镜像（distroless/非 root） | bridge；仅内网 `8080`；Caddy 反代 | 只读根文件系统；临时卷 | 必备；`/readyz`、`/metrics` |
| `rtgw` | 自建 Go 镜像 | bridge；仅内网 `8081`；Caddy 反代 `/v1/ws`、`/v1/ws-tickets` | 同上 | 必备；租约签名私钥挂载（只读 secret） |
| `worker` | 自建 Go 镜像 | bridge；无外部端口 | 同上 | 必备；可多副本 |
| `postgres` | `timescale/timescaledb:…-pg16` 固定 digest | bridge；仅内网 5432；不发布公网 | `pgdata` 独立 NVMe | 必备；`shared_buffers` ~25% RAM；WAL 归档 |
| `valkey` | `valkey/valkey:8.x` | bridge + 绑定 `127.0.0.1:6379` 供 host 网络 LiveKit；密码 | `valkeydata`（可选 AOF） | 必备；`maxmemory-policy noeviction`；不存唯一真相 |
| `seaweedfs` | `chrislusf/seaweedfs:…`（`weed mini`） | bridge；S3 8333 仅内网；Caddy `s3.` 反代；admin 仅本机 | `weed_data`（独立盘/卷） | 必备；私有 bucket；S3 预签名对外走 `s3.` |
| `keycloak` | `quay.io/keycloak/keycloak:…` 固定 digest | bridge；仅内网 8080；Caddy `auth.` 反代 | 独立 DB schema/数据库 | 必备（或替换为客户 IdP）；`--optimized`；内存 limit |
| `step-ca` | `smallstep/step-ca:…` | bridge；仅内网；API 通过 provisioner 调用 | `ca_data`（根/中间密钥离线备份） | v1 目标；试点可用预置设备证书 |
| `egress` | `livekit/egress:vX` | bridge；无入站；连接到 host LiveKit（`ws://host.docker.internal:7880`，内网）、Valkey、S3 | 无持久化（输出到 S3） | `profiles: ["recording"]`；≥4 CPU/4 GB；仅机器人相机轨 |
| `backup` | `pgbackrest` 或自建 job | bridge；无端口 | 备份卷/对象存储 | 定时全量/增量/WAL；校验 |
| `otel-collector`、`prometheus`、`alertmanager`、`loki`、`grafana`、`tempo`（可选） | 官方镜像固定 digest | bridge；Grafana 仅 `127.0.0.1:3000` 或经 Caddy 管理域名 + 登录；其余不发布 | 观测卷/对象存储 | `profiles: ["observability"]`；AGPL 合规见 §8.8 |
| `web`（静态） | 控制台构建产物 | 由 Caddy 提供静态文件 | 只读 | 可选独立构建；CSP/CORS |

### 7.2 公网端口、DNS 与防火墙（云主机侧；车端不开放入站）

| 端口/协议 | 用途 | 暴露建议 |
|---|---|---|
| 80/tcp | ACME HTTP-01、HTTP→HTTPS | 必须（若用 DNS-01 可关）；仅 Caddy |
| 443/tcp | HTTPS（api/app/auth/console/devices/s3）；LiveKit 信令 `media.` 反代到 7880 | 公网；Caddy。**TURN/TLS 5349 不影响 443/tcp** |
| 443/udp | 内嵌 TURN/UDP（推荐；与 HTTPS 不冲突）；可选 HTTP/3 | 公网；LiveKit |
| 5349/tcp | 内嵌 TURN/TLS（受限网络） | 公网；LiveKit；证书 `turn.` 域名 |
| 3478/udp | TURN/UDP（兼容旧客户端；可按需） | 可选；LiveKit |
| 7881/tcp | WebRTC ICE/TCP 回退 | 公网；LiveKit |
| 7882–7892/udp | ICE/UDP Mux（建议范围 ≥vCPU 数；替代 50000–60000） | 公网；LiveKit；不给 7880 暴露 |
| 7880/tcp | LiveKit API/WS 信令（仅本机 Caddy 反代） | **不对公网**；host 网络下无 Docker 端口控制，需主机防火墙显式拒绝公网输入 |
| 5432/6379/8080/8081/8083/8082/9000/9090 | DB/缓存/后端/管理面 | 仅内网/本机；不发布公网；SSH 隧道/堡垒；SSH 仅密钥 + 来源限制 |
| UDP relay range（如 `turn.relay_range_start/end`） | TURN 中继端口（默认 1024–30000；建议收窄） | 仅按需与安全组策略；做 TURN 回退测试后决定；避免与其他服务冲突 |
| 22/tcp | 运维 SSH | 管理网/IP allow-list；禁用密码；fail2ban 可选 |

**防火墙要点（已核实）**：Docker 的端口发布通过 iptables/nftables 在 nat 表提前分流，**UFW 会被绕过**；Docker 还会改写 FORWARD/设置 IP forward，可能与主机防火墙冲突。不要依赖 UFW 作为公网边界：优先用云安全组 + 主机防火墙（`DOCKER-USER` 链 / nftables）并只发布必要端口；host 网络的 LiveKit 不受 Docker 端口发布保护，必须用主机防火墙限制 7880 等；不要把 Docker socket 挂进任何业务容器。[S34][S35]

**域名与证书**：`api.example.com`（REST/WSS）、`app.example.com`（控制台）、`auth.example.com`（Keycloak）、`media.example.com`（LiveKit WSS，Caddy→7880）、`devices.example.com`（设备 mTLS REST/WSS）、`s3.example.com`（SeaweedFS S3 预签名）、`turn.example.com`（TURN/TLS 5349，与 LiveKit 配置 `turn.domain` 完全一致）、可选 `admin.example.com`（Grafana/管理）。Caddy 自动 ACME（Let's Encrypt/ZeroSSL）；80 端口用于 HTTP-01；A 记录全部指向固定公网 IP；IPv6 可选，若启用需同步配置 UDP/TURN 与防火墙。TURN 证书单独挂在 LiveKit：可用 DNS-01 通配符证书（`*.example.com`，由部署脚本/Caddy DNS 插件签发并共享卷），或为 `turn.` 单独签发；证书轮换需重载 LiveKit；证书到期/失败必须告警。内网/离线用内部 CA 根证书预置到车端与 Android，**不作为 v1 默认**（浏览器/Android 信任链复杂）。

**TURN 与严格网络**：内嵌 TURN + `turn.udp_port=443` 覆盖允许 UDP/443 的网络；`turn.tls_port=5349` 覆盖允许 TCP 出站的网络；若客户网络**只允许 TCP 443**，单 IP 下 443/tcp 已被 Caddy 占用，需 (a) 第二条公网 IP/独立 TURN 主机（coturn，BSD-3，LiveKit `rtc.turn_servers` 共享密钥），或 (b) L4 LB 按 SNI 分流 443 → Caddy 与 TURN（TLS 终止/透传方案需专项验证）。**这是 v1 最主要的网络验收风险**：先做端口探测矩阵，再决定是否交付第二条 IP/外置 coturn。[S28][S29][S1]
- 内嵌 TURN 的凭证由 LiveKit 自动签发（默认 TTL 300 s），限制每个身份中继分配数（默认 24）与 peer CIDR（默认拒绝私网/环回/链路本地）；不要放开 `allow_restricted_peer_cidrs`；用 `deny_peer_cidrs` 限制为必要的媒体网段（`turn` 配置见官方 config-sample）[S19]。
- 车端出站目标：443/tcp（WSS/HTTPS/TURN-TLS/LiveKit 信令）、UDP 7882–7892（ICE）、7881/tcp（ICE/TCP）、443/udp 与 3478/udp（TURN）、以及可能的 5349/tcp；**无任何车端入站**；本地诊断走本机 socket/SSH 跳板，DDS/rosbridge 不出车（01）。

### 7.3 LiveKit 配置要点（自托管）

```yaml
port: 7880
rtc:
  tcp_port: 7881
  use_external_ip: true          # 云主机经 NAT 时；直连公网可用 node_ip 显式指定
  udp_port: 7882-7892            # UDP mux；不使用 50000–60000 大范围
redis:
  address: 172.17.0.1:6379      # host 网络 LiveKit 访问发布到 127.0.0.1 的 Valkey（示例用 docker bridge 网关）
keys:
  <api-key>: <api-secret>       # secret 由 compose secrets/安装脚本生成；不要入库
turn:
  enabled: true
  domain: turn.example.com
  tls_port: 5349
  udp_port: 443
  cert_file: /etc/livekit/turn.crt
  key_file: /etc/livekit/turn.key
  ttl_seconds: 300
  per_user_relay_allocation_limit: 24
  relay_range_start: 40000      # 可按需收窄；确保与主机端口不冲突
  relay_range_end: 40999
webhook:
  api_key: <api-key>
  urls:
    - http://127.0.0.1:8080/internal/livekit/webhook   # 只在本机可达；验签
```

- 实际生成值以部署脚本为准；LiveKit 因 `network_mode: host`，其 `redis.address` 需用宿主机可达地址（例如 `127.0.0.1:6379` 或 docker bridge 网关 IP；Caddy 反代可用 `host.docker.internal:7880` 并加 `extra_hosts`）。`use_external_ip` 的 STUN/自检在云 NAT 场景需验证；自建机房直连公网则设 `node_ip`/`use_external_ip:false`。若使用外部 TURN（coturn）改 `rtc.turn_servers`，不要把 TURN 密钥混入内嵌配置。
- 机器人/操作员侧的 LiveKit URL 分别下发；媒体令牌只经 WSS/REST 交付；**LiveKit API secret 只给 `api`、`rtgw`（如建房/删房/SendData）与 Egress，不进车端/App**。
- 自托管 `port` 7880 在 host 网络下会监听所有接口；**用主机防火墙/安全组拒绝公网访问 7880**，仅允许本机 Caddy 访问；验证 `ss -lntup` 与外部端口扫描。

### 7.4 主机规格与容量

| 档位 | 规格（设计目标） | 适用 | 备注 |
|---|---|---|---|
| 试点 | 4 vCPU / 8 GB / 100 GB SSD / 1 Gbps 对称 / 固定公网 IP | 1–3 路并发视频、10–20 台车、无录制 | 04/01 的起步配置；LiveKit + 全部服务同机；内存偏紧，Keycloak/观测需精简 |
| 参考 | 8 vCPU / 16 GB / 500 GB NVMe / 1 Gbps（或更高） | 100 台车、20 路并发、30 观众、最多 2 路 Egress、1 周观测保留 | 本方案主推；DB 与对象存储同机但独立卷；备份异地 |
| 录制/观测重载 | 12–16 vCPU / 32 GB / 1 TB+ NVMe / 1 Gbps+ | 录制常态、长保留、完整观测栈 | Egress 每并发约 4 CPU/4 GB（RoomComposite 2–6 CPU）；建议 Egress 独立主机 |
| 高可用 | 2 主机 + 负载均衡 + 备库 + 对象副本 | 需 99.9% 的客户 | 不属 v1 Compose 单机；拆分见 §2.4 |

- CPU：LiveKit 负载受"每路发布/订阅/转发"影响，官方基准在 16 核上以 720p 会议场景测得~150 发布+150 订阅（85% CPU）；本产品每会话只有 1 路机器人视频、1–2 个观众，单机 8 核应能覆盖 20 路，但必须用 `lk load-test` 在目标主机验证，预留 2 倍 CPU 余量。TURN 中继、Egress、Keycloak、Postgres、观测会争抢 CPU，**不要把 LiveKit 的 CPU 配额算满**。带宽通常比 CPU 更早成为瓶颈（观看端/TURN）。
- 磁盘：Postgres 数据/WAL 与对象存储分卷；WAL 归档与备份不要和 PG 数据挤在同一卷；`pgdata` 使用 NVMe；对象存储可用大容量 SSD/HDD（地图/录像对随机 IOPS 要求低于 DB）；监控磁盘 >80% 告警；容器日志轮转（`json-file` max-size/max-file 或 journald）避免打满。
- 内核/网络：关闭透明大页对 PG 的影响（按 PG 建议）；`net.core.somaxconn`/文件描述符按负载调；LiveKit 主机启用 BBR 可选；NTP（chrony）必须；UDP 端口缓冲区与 `nf_conntrack` 监控。Jetson 车端不运行云端组件。

### 7.5 备份、恢复、升级

- **备份**：pgBackRest 全量（周）+ 增量（日）+ WAL 归档（连续）→ 独立 S3 bucket（与本机对象存储分离；若在同一 SeaweedFS，须异地/异盘同步）；`pg_dump --schema-only` 与迁移版本入库；seaweedfs 数据目录做文件级快照/复制或 `weed` 同步到异地（至少复制地图/审计/备份）；Caddy/Keycloak/配置/密钥（加密）另行备份；**PG 备份必须可恢复**，不是"有备份文件"。
- **恢复**：PITR 到故障前；恢复后启动 `api/rtgw/worker` 并确认 LiveKit 房间重建/客户端重连；对象存储校验；租约全部按过期处理，任务 HOLD；不自动续跑。季度恢复演练并记录 RTO/实际数据缺口。
- **升级**：固定镜像 tag + digest；读 release notes（LiveKit、Keycloak、Timescale、Caddy、Postgres 大版本需独立计划）；升级前备份 + 校验 + 选维护窗口；暂停新会话/新租约；按"DB 迁移（向后兼容）→ 后端 → 网关 → LiveKit（最后/单独）"顺序发布；升级后跑冒烟+端口/证书/租约/急停回归；回滚用上一镜像 digest + DB 备份（迁移只向前，回滚需兼容策略）。**禁止 `latest` 自动拉取**；禁止在线升级 Postgres 主版本（先逻辑/物理复制或停机）。Timescale 扩展升级遵循其版本兼容矩阵。
- **对象存储**：升级/迁移前校验对象完整性；S3 API 兼容是契约（SeaweedFS→其他 S3 可迁移）；记录 bucket/prefix/版本策略。

### 7.6 监控、日志与告警

- **可选观测栈**：OTel Collector（接收 OTLP，处理/脱敏/采样）→ Prometheus（指标）/Loki（日志，经 OTel→Loki 或 Alloy）/Tempo（追踪，采样 5–10%，错误全采）+ Grafana + Alertmanager。采集器与 SDK 用 OTel 保持可替换；不把业务逻辑绑到某厂商。Grafana/Loki/Tempo 为 AGPLv3，作为可选 profile、原样容器、附带许可证与源获取声明；如客户不接受 AGPL，改为仅 Prometheus + 自建告警 Webhook/客户自有观测。[S58][S59][S60][S61][S62]
- **必备指标**：API 延迟/5xx/429；WSS 连接数/重连/鉴权失败/回放 gap；租约创建成功/冲突/超时、续约滞后、ACK 丢失；机器人 online/offline 抖动；LiveKit 参与者/房间/TURN 占比/丢包/抖动/RTT（LiveKit `:6789/metrics`）；Postgres 连接/复制/WAL/长事务/锁；Valkey 内存/evict（应为 0）；SeaweedFS 容量/5xx；证书到期（Caddy 指标/ACME 失败）；备份年龄与最近恢复校验；磁盘/CPU/网络；Egress 队列/失败率；Keycloak 登录失败/内存。
- **必备告警**：证书 <14 天；备份失败/超 26 h；租约超时率 >1%；WSS 重连率 >5%/5 min；LiveKit 房间/参与者异常下降；TURN 分配失败；DB 磁盘 >80%、WAL 延迟、复制中断；对象存储错误率；API p95 超 SLO 持续；登录暴力破解；跨租户 403 异常；`ESTOP` 事件；磁盘/内存 >90%；主机时间偏移 >1 s；容器重启次数。告警需带 trace 与 runbook 链接。
- **日志脱敏**：结构化 JSON；字段白名单；**绝不记录** Authorization/Cookie/令牌、设备私钥、完整预签名 URL、密码/OTP、视频帧/点云内容、精确的家庭地址等；`t_mono_ms`/`t_utc_ms`/`trace_id`/`lease_id`/`mission_id`/`session_id` 可留（内部标识）；IP 可截断/按合规保留；异常堆栈不携带请求体；访问日志不记录 query 中的票据；日志与审计分离（审计不可改）；保留 30–180 天可配；导出需审批。日志采集侧（OTel）再做一次脱敏，防止 SDK 误打。**禁止把生产日志发到外部 SaaS 默认开启**。
- **追踪**：`traceparent` 贯穿 App→Caddy→API/WSS→DB；任务/租约/急停强制 trace；高频遥测不打 trace 或极低采样；LiveKit 侧用其会话指标/correlation（不能强制全量 OpenTelemetry）；跨端排障用 `trace_id` + `session_id` + `lease_id` + 时间对齐。

### 7.7 Egress/录制（默认关闭，隐私优先）

- 只在 `profiles: ["recording"]` 启动；`api` 持有 `roomRecord` 权限（服务端 API key/secret），客户端不持有。**只录机器人相机轨**（MediaSource/Track 级 Egress），不做全房间 Composite、不录操作员麦克风/屏幕；按会话/任务生成一个 MP4/HLS；输出到私有 bucket + 短时预签名；录制状态在 UI 明确显示，开始前 owner 显式授权并审计；租户可全局禁用。
- Egress 每实例 ≥4 vCPU/4 GB；RoomComposite 2–6 vCPU；并发录制时需独立主机；Chrome 需尽快跟进安全更新；Egress 需要 Valkey + LiveKit WS + S3；健康检查与失败重试；中断产生不完整文件需标记 `partial`，不当作完整录像。保留期默认 7 天（可配），到期由 worker 清理并留审计；访问/下载/导出审计。
- 隐私：录像可能含第三方；需现场告知、最小范围、保留期、删除机制；访问需权限+审计；不支持公开链接；E2EE 与 Egress 不兼容（Egress 需解密），v1 不启用 E2EE；如启用 E2EE，录制须关闭或另行设计。自托管 OSS 无云端托管合规承诺。

---

## 8. 安全设计与威胁缓解

### 8.1 身份、令牌与作用域

- **用户**：OIDC Authorization Code + PKCE（Android Custom Tabs；浏览器同）；passkey（WebAuthn）优先，TOTP/恢复码兜底；管理员强制 MFA；access token 10–15 min，refresh 轮换；scopes：`fleet.read`、`fleet.control`、`mission.write`、`map.read`、`audit.read`、`recording.manage`、`admin`；JWT 校验签名/iss/aud/exp/nbf 与 org；角色映射以服务端为准。管理动作需 `auth_time ≤5 min` 或 IdP step-up。**不自研 passkey/OTP 密码学**：Keycloak 提供 OIDC/WebAuthn/TOTP；若客户已有 IdP，改 issuer/JWKS 即可。**D1 已定稿**：04 已改为 OIDC/Keycloak；API 只保留 `/v1/auth/me`/logout 薄接口，不在 API 实现 WebAuthn（§10.5）。[S37][S38][S39][S40]
- **设备**：出厂进入码 → 设备密钥/CSR → step-ca 签发短时客户端证书（7 天，提前 48 h 轮换）+ 设备令牌（15 min，按需刷新）；设备只出站；`devices.` 在 Caddy 校验 mTLS（`client_auth` require_and_verify + 内部 CA），Caddy 用受信占位符把证书指纹/主题传给网关，网关再按指纹查 DB/吊销状态（不信任客户端自带的转发头）；应用层仍校验设备令牌与 robot_id。证书吊销 = 标记指纹 revoked + 停止续签 + 拒绝握手；丢失设备可远程撤销并通知用户；CA 根密钥离线保管，中间证书轮换；mTLS 与令牌双因子不互相替代。`grpc`/批量地图/升级包若未来使用，也走 mTLS。
- **服务间**：同一 Docker 网络 + 只监听内网；`realtime-gateway` 的租约签名私钥放独立 secret 卷，按轮换周期更新（车端预置多把公钥，`kid` 选择）；LiveKit API secret、S3 密钥、DB/Keycloak 密钥由安装脚本生成、存 Docker secrets/文件（0600），不入库、不入 Git、不进镜像；备份加密。
- **JWT 作用域**：用户 token 不直接当 LiveKit token；LiveKit token 单独由 API 签发，仅房间级权限；设备 token 不能访问用户 API（不同 issuer/aud/角色）；`viewer` 永远拿不到 `canPublishData`；服务账号仅内部/按需短期 token。最小权限原则：`api` 的 DB 角色无 DDL；`worker` 只能所需表；迁移角色仅 CI/运维；应用角色不能读其他 org（RLS + 查询过滤）。
- **杂项**：CORS 仅 `app.` 域名；CSP（控制台）禁内联脚本（按前端构建）；安全头 HSTS、X-Content-Type-Options、Referrer-Policy；上传文件名不落路径（用 ULID + 哈希）；无 SQL 拼接（参数化）；所有日志过脱敏；SSRF 风险（LiveKit webhook URL、IdP URL 由配置固定，不接受用户输入；Egress 自定义模板 URL 在 v1 禁用）。

### 8.2 网络、限流与 DDoS

- 仅暴露 §7.2 端口；管理端口不公网；SSH 限源 + 密钥；Docker socket 不挂载；容器非 root、`cap_drop: ALL`、只读根文件系统（LiveKit/Egress 按需放宽）；镜像扫描（Trivy/Grype）+ SBOM + 固定 digest；定期重建基础镜像。
- **限流（应用层为主，Valkey 令牌桶 + 内存突发）**：登录/回调（按 IP + 账号）；配对码申请/消费（按设备/IP/org，防枚举）；`control-leases` 创建（按用户/机器人，防刷）；`lease_renew`（每个租约每 300 ms 1 次，超出丢弃）；WSS 消息速率（每连接：控制 50/s、遥测 20/s、点云 4/s；超出关闭/降级）；REST 读 20/s/用户、写 5/s/用户（按档位可配）；上传并发/字节配额；WS 连接数/org；任务创建频率；Egress 并发。返回 429 + `Retry-After`，审计高频触发者；登录/配对失败指数退避；重复失败封禁（可配）。Caddy 仅做连接数/请求体/IP 粗限，**Traefik/Caddy 的 IP 级限流不替代业务配额**。
- **DDoS/滥用**：单机无法吸收大流量攻击；公网入口前置云厂商 L4/L7 清洗/防火墙（或客户边界设备），限制 SYN/连接/UDP 放大；Turn 只对已鉴权参与者签发短期凭证，限制 relay allocation/peer CIDR；避免开放 TURN 给任意目标；对 TURN 带宽做监控与配额（每 org/会话）；默认不暴露 admin；监控异常 TURN 出站/入口（可能被当作中继滥用）。WSS 握手超时、首帧大小、文本帧大小、帧数限制；**不要对媒体端口做源 IP 白名单**（手机/车网络动态），改用 TURN 凭证与令牌。
- **租约/急停滥用**：没有有效租约不能 arm/ctl；viewer 不能发数据；急停不依赖租约，但任何人乱发急停只会导致停车（fail-safe）且有速率限制/审计；管理员撤销/解绑/录制开启需 step-up；企业可按需启用"双人确认"（后续）。

### 8.3 租户隔离与审计

- **租户边界**：单部署多租户只作为过渡；强隔离用"每客户一部署"（v1 推荐）。多租户时：Postgres RLS + 全查询 org 过滤 + 应用校验；对象前缀 `org/{id}/`、预签名 URL 绑定具体对象；Valkey 键前缀 `org:{id}:`；LiveKit 房间名/令牌只对目标房间；WSS 订阅校验 org；`worker` 任务携带 org；缓存键含 org；日志/指标尽量带 org 但控制基数；跨租户测试（含 IDOR、预签名、WSS 订阅、轨迹/地图/审计）必须全过。数据库超级用户/迁移角色不用于业务；审计读权限独立。
- **审计**：覆盖 §5.3 的动作；审计写入与业务事务同库（能同事务则同事务，至少 outbox 保证最终一致）；append-only + 日哈希链 + 根签名；禁止应用角色 UPDATE/DELETE；定期完整性校验；异常告警（审计断裂、夜间管理员操作、异常 IPC 登录）；保留 180 天（可配）；导出需审批/水印；审计不含敏感载荷。
- **上传内容**：内容类型白名单（PCD/PLY/PGM/PNG + 派生包），大小/点数/分辨率上限；多段上传完成后服务端校验，不与"已上传即信任"混用；解压炸弹、NaN/Inf、路径穿越、脚本/HTML/SVG 等可执行内容拒绝；对象私有、禁 CORS 通配；worker 以非 root、只读挂载处理，不执行上传文件；Egress 输入只来自可信 LiveKit 房间（不是用户 URL）；恶意点云导致内存/CPU 耗尽：限制点数/解压后大小/超时，隔离失败版本。
- **E2EE/隐私**：v1 不启用端到端加密（E2EE 会阻止 Egress/webhook 之外的服务端观测，且密钥分发最终由云端做，收益有限；E2EE 不保护房间元数据/信令，LiveKit 文档也说明信令/API 只受 TLS 保护）。如客户强制要求 E2EE：需独立设计密钥分发、禁用 Egress、确认 DataChannel 控制帧加密与车端/Android SDK 兼容，列为后续。传输层 TLS 1.2+（建议 1.3）、WebRTC DTLS-SRTP、WSS over TLS、对象存储 HTTPS；静态数据磁盘加密/对象 SSE 可按需启用；日志脱敏（§7.6）；不收集与功能无关的数据。

### 8.4 威胁与缓解（摘要）

| 威胁 | 缓解 |
|---|---|
| 手机/令牌被盗 | 短 access token、refresh 轮换 + Keystore、passkey/TOTP、设备级撤销、租约 1 s 过期、异常登录告警、管理 step-up |
| 恶意/失陷设备 | 单设备证书/令牌、mTLS、短证书、指纹吊销、任务/遥测隔离、配额、异常行为检测（地图/轨迹防污染） |
| 重放控制帧 | TLS + 租约签名/TTL/epoch/nonce、participant identity 绑定、车速帧 seq + 新鲜度 300 ms、estop_id 去重、时间不同步告警 |
| 双端抢控 | 单活跃租约 partial unique、行锁/epoch、车端本地校验、接管前暂停、审计；管理员撤销不等于自动抢占 |
| 伪造急停/滥用 | 急停 fail-safe；viewer 无 data 权限；限流；审计；物理急停优先；云端安全参与者按次令牌 |
| 跨租户读取 | RLS + 查询过滤 + 对象前缀 + WSS 订阅校验 + 预签名绑定；测试覆盖 |
| 对象/上传攻击 | 私有无列表、短时预签名、内容校验、非执行 worker、配额、CORS allow-list |
| Web/管理面 | CSP、无内联、CORS、安全头、管理域名独立/限源、无公网 DB/Redis/7880 |
| DDoS/中继滥用 | 前置清洗、限流、TURN 凭证/分配/peer 限制、带宽监控、fail2ban |
| 供应链 | 固定 digest、SBOM、扫描、许可证审查、最小镜像、及时更新 Chrome/LiveKit/Keycloak/Postgres |
| 日志/备份泄露 | 脱敏、加密备份、最小权限、访问审计、保留期、密钥分离 |

---

## 9. 容量与成本模型（假设透明，不引用供应商现价）

### 9.1 成本公式

`月成本 ≈ 计算（vCPU×小时 + 内存×小时）+ 存储（块存储 + 对象 + 备份）+ 网络（入站通常不计费/少量；出站按 GB）+ 可选服务（Egress 资源、观测 SaaS）+ 人力运维`。带宽是最难压缩的变动项：**观看端出站 = 会话数 × 观众数 × 平均视频码率 × 时长 × (1 + TURN 追加比例)**；TURN 中继可使该会话的出口与入口各多一份；录制额外产生存储与 Egress CPU。不要用"平均码率"掩盖弱网/TURN 占比与 p95。

### 9.2 参考算例（示例参数，仅用于展示算法，**不是任何供应商报价**）

假设：100 台车；20 路并发视频会话（每路 1 操作员+1 观众，平均 1.5 Mbps、6 h/日、30 天）；TURN 占 20%；云主机 8 vCPU/16 GB；500 GB 块存储；对象/备份 200 GB；计算单价示例 $0.04/vCPU·h、$0.006/GB·h；出站示例 $0.02/GB；对象示例 $0.02/GB·月。则：
- 计算：8×0.04×730 + 16×0.006×730 ≈ 234 + 70 = **$304/月**（未含 Egress/观测；若含 Keycloak/同机观测的 CPU，应在 8 核算例中预留，否则上 12–16 核）。
- 视频流量：20×1.5 Mbps×2 观众×6 h×30 天 ≈ 20×1.5×2×6×30×3600/8/1024 ≈ **5.9 TB/月**出站；TURN 20% 追加约 1.2 TB（入口+出口）；点云/遥测/事件另计约 0.2–0.5 TB。按示例价约 **$140–180/月**。
- 存储：500 GB + 200 GB 对象/备份，按示例价约 $20–30/月；备份异地另计。
- 合计（不含人力、Egress、观测授权、SMTP、域名、合规）约 **$500–600/月**，约 **$5–6/台车/月**；若云出站单价更高（很多云为 $0.05–0.09/GB 量级，需以实际询价为准），流量项会翻 2–4 倍；若用自有机房/10 Gbps 共享带宽，固定带宽成本可能低于云出站，但需自担冗余/运维。**更换任何单价前请重算，不以此作为报价。**
- 自托管（客户自有硬件）：固定成本 ≈ 服务器（一次性）+ 1 Gbps 上行/固定 IP 月费 + 电力/机位/备份介质 + 运维人力；100 台车场景下，带宽/固定 IP 常是主要持续成本。收入模式（设备/订阅/服务）未定，不在本文范围。

### 9.3 降本杠杆与容量触发

- 优先降本：默认不录像；只让需要的观众订阅视频；720p/15 fps 与自适应降 360p；按需实时点云（页面隐藏即停）；不长期保留原始遥测；不保留旧地图版本；不在云端转码（视频由车端 H.264 编码，SFU 转发为主）；用 Egress 轨道级而非 RoomComposite；避免跨区/TURN 比例过高（网络诊断）。 
- 容量触发：见 §2.4。成本随观看时长/人数线性增长，随录制和保留期增长更快；每台车/每会话的带宽配额与成本看板应作为运营指标；对客户可选配额（并发会话数、每日录像分钟、保留天数）。

---

## 10. 交叉调研：车端、Android、浏览器如何反向约束云端

### 10.1 车端（AppImage，Ubuntu 24.04 + Jazzy 主基线，22.04 + Humble 兼容）

- 只出站 + 出站端口矩阵（§7.2）；不开放入站；本地诊断不上公网。NAT 类型未知，必须让 TURN/UDP 443、TURN/TLS、ICE/TCP、UDP mux 与 LiveKit 信令全部可回退；客户端连接失败时展示具体失败阶段（DNS/TLS/信令/ICE/TURN）。 
- LiveKit Go SDK 含 `lksdk` 参与者客户端（`ConnectToRoomWithToken`），可在不持有 API secret 的情况下发布视频/收发数据；需验证 DataChannel/数据包、重连、数据包大小与 20 Hz 频率性能；若车端用 C++/Rust/Python，同样有官方 SDK；**api secret 绝不落车端**。车端发布 H.264 720p（GStreamer 硬编）；弱网 640×360@10；关键帧 1–2 s；无音频（v1）。[S21][S22]
- 设备证书/令牌存储：优先 TPM/安全元件，否则 `/var/lib/roveplot/...` 0600；AppImage 解包目录只读，密钥/缓存必须放持久数据目录；A/B 升级后证书不丢；时间同步（chrony/NTP）必须在启动自检；租约验签公钥随镜像/升级预置，支持 `kid` 轮换。 
- 车端安全：租约 TTL 1000 ms/续约 300 ms、命令新鲜度 300 ms、MCU 心跳 200 ms、状态机/HOLD 规则以 01 为准；云端所有接口只减少权限/触发停车，不提供"绕过安全监督"的参数；速度帧 `hold` 语义、e-stop 空 lease_id、任务状态权威、任务/手动互斥需在联调前逐条对齐。 
- 车端 WSS 缓冲：断网期间环形缓存最近 N 分钟遥测/事件/轨迹，恢复后按 seq 补发；超过上限要显式报告 gap（不伪造）；WSS 单帧 512 KiB 上限与 01 一致；Local 64 KiB 实时点云建议需联调确认。 
- 车端本地 A/B/systemd 与云端无关；云端的发布/升级清单不得要求车端在任务中重启；AppImage 启动自检慢于 LiveKit 重连时，媒体会话需支持稍后加入/重建。

### 10.2 Android（APK）

- LiveKit Android SDK（数据包/数据轨、重连、E2EE 等随版本演进）；控制仅用已纳入的 DataChannel 方案，不引入 data track 遥测；需验证 20 Hz 发送、可靠 `arm/release/estop/mode`、消息大小限制、后台/锁屏/网络切换行为；App 必须在 `onStop/onPause` 释放租约并提示未接管。 
- **前台服务**：机器人遥控属于"与外部设备/网络交互"，Android 14+ 使用 `connectedDevice` 类型 FGS（声明 `FOREGROUND_SERVICE_CONNECTED_DEVICE`，满足网络状态等前提）；Android 12+ 对后台启动 FGS 的限制、Android 13+ 通知权限、Doze/厂商省电需实测；退后台应默认释放控制、只保留只读观看（或按产品定义），不允许后台静默控制；`viewer` 类操作不需要 FGS。[S65]
- OIDC + passkey：Custom Tabs + PKCE，避免 WebView 登录；refresh token 存 Keystore；生物识别解锁本地会话；登录/令牌刷新失败时清租约并提示。 
- 网络：Wi-Fi/4G 切换会断 WSS/LiveKit；需快速重连、重新租约/arm；弱网降视频/点云；App 需显示"已断开/未确认"，不可乐观显示。WSS 订阅与 LiveKit 视频只有观众/操作员端需要；点云 5k–30k 点/帧、LUT 缓存、LZ4 解码在低端机内存/帧率目标由 Android 文档定义。 
- 包体/电量：LiveKit/WebRTC 原生库占 APK 体积（按 ABI 拆分）；点云解码/渲染避免主线程；地图/轨迹走 HTTP 缓存；电量优化（退后台停订阅、降频）不能影响"控制时零速/租约过期"的安全语义。 
- 权限最小化：相机/麦克风不是操作员必需（v1 无音频），不申请；通知仅用于前台服务与告警；位置不用于云端控制。 

### 10.3 浏览器控制台（只读/回放/审计）

- 通过 Caddy 提供；OIDC 登录；WebSocket/WebRTC 需要 CORS/CSP 与正确 TLS；浏览器视频要求 H.264（H.265 不支持），与车端编码一致；后台标签页可能暂停/降频视频，不做控制。 
- 点云/轨迹渲染在浏览器端（WebGL/WASM/Worker），控制台只按视野/时间拉取分块与分页；`manifest`/分块缓存与 ETag；`s3.` 需要 CORS allow-list；大文件不要一次拉全量；导出走短时预签名 URL 并审计。 
- 管理动作（审阅、解绑、撤销租约、导出、录制）要 step-up + 二次确认；控制台不显示其他租户数据；审计/回放页不做可写操作；避免在 URL/本地存储放 token；CSP 禁止第三方脚本；XSS 防护与依赖审计。 
- 浏览器 WebRTC 的 NAT/防火墙比 Android 更严格；同样是 443/TURN 覆盖问题；Web 只读观众可用性影响演示与客户验收，但不影响车端安全。 

### 10.4 与车端/Android 的契约同步清单（联调门禁）

- 单一协议版本 `protocol_version` + `capabilities`；字段/枚举/错误码/事件码清单与应用版本矩阵；生成 Protobuf/OpenAPI 作为唯一 IDL，客户端生成代码；禁止手写两份不一致的字段。 
- 需要冻结：`mission_id` 命名（vs `task_id`）；`robot_id`（vs `car_id`）；WSS 单帧上限（512 KiB vs 64 KiB）与分块规则；按会话房间（04）vs 每车一房（01）；`LeaseGrant` 签名字段/序列化（Ed25519 覆盖哪些字段、`kid`）；`lease_renew` 的发起与频率；AUTO 租约与 arm 的时序；急停空 `lease_id` 与云端参与者的权限；WSS 急停补发是否支持；点云/轨迹字段与 LZ4 块格式；时间字段命名与语义；`viewer`/`technician` 的 LiveKit 权限；录像同意流程；设备 mTLS 的证书签发/轮换/吊销与主机名。 
- 联调顺序：设备入网/mTLS → Hello/能力协商 → 媒体会话/视频 → 租约/续约/arm/速度帧/急停 → 任务预览/start/replan/HOLD/终态 → 遥测/点云/轨迹/回放 → 地图上传/派生/缓存 → 录制（可选）→ 故障注入/恢复。

### 10.5 定稿口径（Lead 已接受 D1–D10，同步 00/01/02/04/06）

| 编号 | 主题 | 定稿口径 | 落地/验证注意 |
|---|---|---|---|
| D1 | 用户认证 | Keycloak OIDC + passkey/WebAuthn/TOTP；API 只保留 `/v1/auth/me`/logout 等薄接口；不自研 passkey/OTP | 04 已同步；Android 用 Custom Tabs + PKCE；如要求邮箱/短信 OTP 需另行扩展 |
| D2 | 对象存储 | SeaweedFS 默认（S3 API 可替换）；MinIO CE 不随产品分发 | 00/04 已同步；回归 Egress→SeaweedFS 多段上传、预签名、Caddy 反代/CORS |
| D3 | 缓存/在线态 | Valkey 默认（Redis 协议）；不作为唯一真相 | 需与 LiveKit 兼容回归；失败则回退 Redis 并做法务评估 |
| D4 | LiveKit 房间 | 每会话建房（`robot_id` + 随机 nonce），结束删房；车端每会话入房，不常驻 | 01/04 已同步；验证入房时延、重连、删房后令牌失效 |
| D5 | WSS 帧大小 | 单帧硬上限 512 KiB；实时点云建议 ≤64 KiB/帧；静态地图走 HTTPS 分块 | 01/04 已同步；写入生成 IDL 并压测 |
| D6 | 命名 | 对外统一 `mission_id`/`robot_id`；车端内部 `task_id` 仅 1:1 映射 | 01/04 已同步；检查遥测/事件/API/回放字段一致 |
| D7 | AUTO 任务 | `POST start` 前须有绑定 `mission_id` 的 `scope=auto` 租约 + reliable DataChannel `arm(mode=auto)`；车端 start 时二次校验 | 04 流程已同步；车端拒绝/失败路径与 App 提示需联调 |
| D8 | 急停 | App 可靠 DC 为主 + REST/WSS 审计；云端/控制台急停由"安全参与者"（已认证、具 e-stop 权限）经可靠 DC 下发；**无媒体会话只记录请求**，不得显示已停止 | 01 需实现安全参与者身份/权限；WSS 仅审计/事件；物理急停优先 |
| D9 | WSS 认证 | `POST /v1/ws-tickets` 换 30 s 单次票；Hello 携带短时 ticket/access token；URL 不放长期令牌 | 04 已收录；设备 mTLS + 设备令牌仍为首选；票据日志脱敏 |
| D10 | 任务状态 | 双字段：`workflow_state`（云端交互）+ `robot_task_state`（车端权威）；终态只由车端事件写，云端超时不得推进终态 | 04 已写入；UI 映射与"状态未知"展示需测试 |

---

## 11. 验收指标、故障演练与风险

### 11.1 验收清单（MVP 门禁）

| 域 | 验收项 | 通过标准（设计目标） |
|---|---|---|
| 功能 | 绑定/解绑、会话、视频、租约/续约/arm、速度帧、急停/解除、任务预览/start/pause/resume/abort、重规划事件、轨迹回放、地图上传/派生/下载、审计 | 全流程可重复；异常路径有明确错误码；不出现"未确认却显示成功" |
| 控制时延 | App 输入→车端收到速度帧；租约建立；800 ms/1 s 失效 | p95 ≤150 ms（近场）/≤300 ms（4G）；租约 p95 ≤1 s；断链 ≤1 s 零速、≤300 ms 命令超时（样机实测）；以车端日志为准 |
| 视频 | 720p/15–25 fps、首帧、切换/重连、弱网降级、TURN-only | 首帧 ≤2 s（良好网络）；p95 玻璃到玻璃 ≤500 ms；丢包/抖动下不静默卡死；自动回退提示 |
| 并发/容量 | 20 路并发视频+30 订阅者+100 车遥测；24 h soak | CPU <60–70%（8 vCPU 参考机）、无 OOM、无 fd/连接泄漏、WSS 重连 <5 s、无租约假活；1.5× 峰值短时通过 |
| 网络矩阵 | UDP 开放/仅 443/UDP 443/TURN/TLS、ICE/TCP、IPv6（可选） | 各场景至少一条可用媒体路径；失败可诊断（DNS/TLS/信令/ICE/TURN）；TURN 占比与带宽可观测 |
| 数据 | 地图版本/断点续传/校验/离线缓存；轨迹分页/回放/缺口；保留/删除/导出；备份恢复 | 校验失败拒绝；版本不一致拒绝；回放不依赖手机时钟；PITR 演练达到 RPO/RTO |
| 安全 | 认证/授权矩阵、跨租户、重放、越权、上传攻击、令牌泄露日志、限流、审计完整性、依赖扫描 | 全部通过；高危 0；中危有 owner/期限；日志无完整令牌/密钥；审计可重建操作链 |
| 隐私 | 录制默认关闭、开启需授权+指示、访问审计、保留清理；运营数据最小化 | 测试租户可禁用录制；录像/预签名 URL 不泄露；删除在期限内完成 |
| 可运维 | 一键部署/升级/回滚/备份/恢复/证书轮换/密钥轮换；监控告警 | 新环境 1 小时内起栈；升级失败可回滚；证书自动续期告警；备份年龄告警 |
| 兼容 | 协议版本/capabilities 协商；旧 App/车端兼容；未知字段容忍 | 至少兼容一个小版本；不支持的能力显式降级；不允许静默假装可用 |

### 11.2 故障演练矩阵（必做；记录检测时间、恢复时间、是否出现未受控运动）

| 场景 | 注入 | 期望（安全优先） | 验收证据 |
|---|---|---|---|
| 严格 NAT / UDP 全封 | 客户端网络封 UDP，仅开 TCP 443/5349 | 媒体/TURN 回退成功；控制时延满足弱网目标；失败时有明确原因 | 网络矩阵报告、TURN 占比、车端日志 |
| TURN 不可用 | 关闭内嵌 TURN/阻断 5349/443udp | 已有会话不"假装"可用；新会话失败可重试；车端进入 HOLD/零速；不自动切不安全通道 | 告警、客户端三态、车端零速时间 |
| SFU 重启/崩溃 | `docker restart livekit` | 房间丢失；客户端自动重连/重建会话；租约续约与 WSS 不中断时车端因无 arm/命令零速；任务按规则 HOLD；重连后重新申请/arm | 重连时间、车端 HOLD/零速日志、事件 |
| WSS 断开 | 断 `realtime-gateway`/网络 | 租约 ≤1 s 失效、手动零速、AUTO HOLD；App 显示未确认/离线；重连后不自动续跑 | 车端 TTL/看门狗日志；云端租约/事件 |
| DB 故障/只读 | 停 Postgres 或切只读 | API 503；WSS 租约不再续期（保守）；现有车端按 TTL 保护；无审计丢失时拒绝继续控制；恢复后对账 | 错误码、审计缺口、恢复一致性 |
| Valkey 故障 | 重启/清空 | 在线态可重建；LiveKit 受影响时按 SFU 故障处理；租约/任务真相不丢（在 PG） | 重连、租约状态、性能 |
| 对象存储故障 | 停止 SeaweedFS/打满磁盘 | 地图/录像/审计归档失败可重试；不影响实时控制；上传/下载失败可诊断；磁盘恢复后校验 | 告警、重试、数据完整性 |
| Keycloak 故障 | 停止 IdP | 已有 access token 在 TTL 内可用；到期后无法登录/刷新；管理员操作失败；设备控制不依赖 IdP（mTLS/租约） | 错误码、token 过期行为 |
| 时钟漂移 | 车端/主机时间 ±30 s、±5 min、NTP 失步 | 租约/命令按车端本地单调时钟安全生效；JWT/对账有时间窗错误但不导致运动；告警 | 车端日志、租约 TTL、告警 |
| 磁盘满/日志暴涨 | 填满 `/var/lib/docker` 或日志卷 | 提前告警；PG 只读/停止；WSS 保守停止续约；车端安全；清理后恢复；不丢已确认审计 | 告警、磁盘指标、恢复步骤、日志轮转 |
| 证书过期/ACME 失败 | 阻止续期 | 到期前 14 天告警；到期后新会话/上传失败，不静默；已有媒体按连接存活；回滚证书 | 证书监控、浏览器/客户端错误可诊断 |
| 迁移/升级失败 | 故意让 DB 迁移/新镜像失败 | 旧版本可回滚；租约/任务/审计不丢；客户端显示不可用；不自动续跑 | 回滚演练记录、数据校验 |
| 备份恢复 | 从 PITR/全量恢复到新主机 | 达到 RPO/RTO；LiveKit 房间重建、客户端重连；租约全过期；任务 HOLD；审计链完整 | 恢复记录、RTO、数据核对 |
| Egress 崩溃/Chrome 更新 | 停止 Egress/占用 CPU | 不影响控制/实时；录制标记 partial/失败；不占满主机；重试/限额；磁盘满告警 | 录制状态、资源隔离、告警 |

### 11.3 主要风险与缓解

| 风险 | 级别 | 缓解/触发 |
|---|---|---|
| 自托管 LiveKit 无 token 撤销；被踢用户 TTL 内重连 | 高 | 短 TTL、按会话建房、结束删房、nonce 不复用、不重签、控制租约 1 s；验收攻击场景 |
| 可靠性被误解为"保证送达" | 高 | 契约明确 best-effort；重试+幂等+ACK+状态对账；UI 三态；车端 watchdog/TTL 兜底 |
| TURN/严格网络不可用 | 高 | 网络矩阵、TURN 回退、第二 IP/coturn 方案、上线前客户环境预检；必要时本地 Wi-Fi 直连作为后续 |
| 单机 SPOF/维护 | 高 | 备份/PITR/演练；HA 档位；明示 SLA；升级窗口；客户端重连；车端本地安全 |
| 带宽/TURN 成本失控 | 中高 | 观看人数配额、自适应码率、点云按需、默认不录像、TURN 占比看板、出站账单告警、按需扩区域 |
| 对象存储/数据库许可（MinIO/Timescale/AGPL） | 中 | SeaweedFS/纯 PostgreSQL 回退；法务审查；SBOM；可选观测；不默认启用 AGPL 组件 |
| 点云/地图兼容与性能 | 中 | 版本化/分块/LOD/校验；低端机基准；2.5D 标识；服务端派生统一格式；必要时 Draco |
| 跨端契约漂移（命名/房间/帧上限/租约时序） | 高 | §10.4 冻结清单；生成 IDL；契约测试；每版本回归；lead 统一裁决 |
| 认证/IdP 组件成本与可用性 | 中 | Keycloak 轻量 profile/外部 IdP；设备 mTLS 独立于 IdP；MFA 管理动作；登录失败告警 |
| 浏览器/Android 后台与网络切换 | 中 | 前台服务类型、退后台释放控制、重连+重租约+arm、弱网降级；样机实测 |
| 录制隐私/合规 | 中 | 默认关闭；仅机器人相机轨；授权/指示/保留/审计；E2EE 与录制二选一；合规评审 |
| 证书/时间同步/密钥管理 | 中 | chrony/NTP 监控；ACME 告警；step-ca 根离线；KMS/TPM 可选；密钥轮换与备份 |
| 供应链/版本升级（LiveKit/Chrome/Keycloak/PG） | 中 | 固定 digest、SBOM、扫描、维护窗口、回滚、盯安全公告；不追 latest |
| 安全事件响应/审计链维护 | 中 | 最小权限、审计完整性、日志脱敏、演练、联系人/升级路径；客户配合流程 |

---

## 12. 未决问题（需 lead/产品/客户确认后冻结）

1. **租约 TTL 边界**：默认 1000 ms 已定；可配置的安全下限/上限（本文建议 800–2000 ms）需车端时延/抖动实测后确认；是否允许 600 ms 之类更短值？需安全评审。
2. **房间模型**：已定稿按会话建房/结束删房（D4）；仍需实测车端入房、离开与媒体重连的首帧时延，并验证删房后旧令牌确实无法重入。
3. **WSS 帧上限**：已定稿硬上限 512 KiB、实时点云建议 ≤64 KiB、静态地图走 HTTPS（D5）；待写入生成 IDL 并在三端压测确认分块策略。
4. **ID 命名**：对外已统一为 `mission_id`/`robot_id`（D6）；车端内部 `task_id` 映射与旧固件兼容窗口、日志/事件中的历史字段迁移仍需落地。
5. **用户认证**：已定稿 Keycloak OIDC + passkey/TOTP（D1）；仍待确认是否需要邮箱/短信 OTP（Keycloak 默认仅 TOTP/恢复码/passkey）、是否对接客户 IdP、SCIM/组织同步、Keycloak 轻量 profile 与外部 IdP 交付边界。
6. **对象存储**：SeaweedFS 是否满足 Egress 的 S3 兼容（多段上传、预签名、Caddy 反代 Host 校验、CORS）；是否改用 AIStor 免费版/客户 S3；MinIO 是否在客户环境中已存在（若客户自带，不随产品分发）。
7. **Timescale TSL 法务**：商业发行是否接受 Timescale License？如不接受，是否接受纯 PostgreSQL 回退；连续聚合→物化视图的刷新延迟/性能需验证。
8. **录制与隐私**：首版是否完全关闭录制？若客户要求，授权/告知/保留/访问/删除流程、E2EE 取舍、控制台只读是否足够；云端安全参与者急停的合规责任与审计归属。
9. **云端/控制台急停**：D8 已定稿"安全参与者 + 可靠 DC；无会话只记录请求"；仍需确定 v1 控制台是否开放该入口、谁可触发（仅 owner？）、安全参与者令牌/身份命名与审计字段；SFU 故障时只能依赖本地/现场急停，是否接受。
10. **规模/网络**：目标客户实际并发、TURN 占比、是否有只允许 TCP 443 的企业网络、能否提供第二公网 IP/独立 TURN；100 台/20 路只是参考。
11. **多租户与数据驻留**：v1 是按客户独立部署还是同部署多租户；数据保留期/删除/导出/跨境要求；审计保留是否 ≥180 天；是否有等保/ISO/行业合规要求。
12. **高可用与备份目标**：单机 99.5% 是否可接受；是否需 HA/双活/跨地域；RPO/RTO 是否按 §1.2；备份加密密钥由谁保管/能否托管 KMS。
13. **观测组件许可**：是否接受 Grafana/Loki/Tempo AGPL profile；客户是否已有 Prometheus/日志平台；是否要求全部自研/无 AGPL。
14. **E2EE**：是否有客户强制要求端到端加密（将限制 Egress、服务端观测，并需自定义密钥分发）；如需要，需单独安全设计。
15. **容量峰值**：视频码率、并发观看人数、点云帧率/点数、地图规模、录制时长与保留期的产品上限；用于把 §6.4/§9 的估算变成合同配额。

---

## 13. 来源清单（真实 URL；访问日期：2026-12-25，UTC）

**LiveKit（官方文档/仓库，已核实）**
- [S1] Ports and firewall — <https://docs.livekit.io/transport/self-hosting/ports-firewall/>
- [S2] Self-hosting overview — <https://docs.livekit.io/transport/self-hosting/>
- [S3] Deploying LiveKit（TURN、host networking）— <https://docs.livekit.io/transport/self-hosting/deployment/>
- [S4] Virtual machines（Compose + Caddy + Redis）— <https://docs.livekit.io/transport/self-hosting/vm/>
- [S5] Data packets（reliable 15 KiB、lossy ≤1300 B、无服务端缓存）— <https://docs.livekit.io/transport/data/packets/>
- [S6] Data tracks — <https://docs.livekit.io/transport/data/data-tracks/>
- [S7] Access tokens & grants（省略权限默认授予；自托管无 token 撤销）— <https://docs.livekit.io/frontends/reference/tokens-grants/>
- [S8] Room service API（CreateRoom 参数/SendData/UpdateParticipant）— <https://docs.livekit.io/reference/other/roomservice-api/>
- [S9] Webhooks & events（无送达保证）— <https://docs.livekit.io/intro/basics/rooms-participants-tracks/webhooks-events/>
- [S10] Egress overview — <https://docs.livekit.io/transport/media/ingress-egress/egress/>
- [S11] Egress self-hosting（≥4 CPU/4 GB；RoomComposite 2–6 CPU；Redis 队列）— <https://docs.livekit.io/transport/self-hosting/egress/>
- [S12] Egress API — <https://docs.livekit.io/reference/other/egress/api/>
- [S13] Robotics — <https://docs.livekit.io/robotics/>
- [S14] Build the robot app（控制帧/安全校验/失联停车/本地限幅）— <https://docs.livekit.io/robotics/teleop/robot/>
- [S15] Playout delay hints（遥操作 0–10 ms）— <https://docs.livekit.io/robotics/media/performance/low-latency/playout-delay/>
- [S16] Benchmarks（16 核 720p 会议场景）— <https://docs.livekit.io/transport/self-hosting/benchmark/>
- [S17] Encryption overview（E2EE 与信令边界）— <https://docs.livekit.io/transport/encryption/>
- [S18] Android quickstart — <https://docs.livekit.io/transport/sdk-platforms/android/>
- [S19] config-sample.yaml（TURN/Redis/端口）— <https://github.com/livekit/livekit/blob/master/config-sample.yaml>
- [S20] LiveKit server README（Go + Pion；Apache-2.0）— <https://github.com/livekit/livekit>
- [S21] LiveKit Go SDK README（server API + lksdk 参与者）— <https://github.com/livekit/server-sdk-go>
- [S22] Android SDK changelog（data track、E2EE、重连修复）— <https://github.com/livekit/client-sdk-android/blob/main/CHANGELOG.md>
- [S23] LiveKit Egress（Apache-2.0）— <https://github.com/livekit/egress>
- [S24] Pion WebRTC（MIT）— <https://github.com/pion/webrtc>
- [S25] mediasoup（ISC；signaling agnostic；media layer only）— <https://github.com/versatica/mediasoup>
- [S26] LiveKit Android SDK — <https://github.com/livekit/client-sdk-android>
- [S27] LiveKit server LICENSE（Apache-2.0）— <https://github.com/livekit/livekit/blob/master/LICENSE>
- [S28] coturn（BSD 许可；TURN/STUN）— <https://github.com/coturn/coturn>
- [S29] RFC 8656 TURN — <https://www.rfc-editor.org/rfc/rfc8656>

**网络、代理、Docker**
- [S30] Caddy automatic HTTPS — <https://caddyserver.com/docs/automatic-https>
- [S31] Caddy `tls` directive（client_auth）— <https://caddyserver.com/docs/caddyfile/directives/tls>
- [S32] caddy-ratelimit（非官方模块，需 xcaddy 编译）— <https://github.com/mholt/caddy-ratelimit>
- [S33] Traefik RateLimit middleware — <https://doc.traefik.io/traefik/middlewares/http/ratelimit/>
- [S34] Docker packet filtering and firewalls（Docker 与 ufw 不兼容）— <https://docs.docker.com/engine/network/packet-filtering-firewalls/>
- [S35] Docker host networking — <https://docs.docker.com/engine/network/drivers/host/>
- [S36] Use Compose in production — <https://docs.docker.com/compose/how-tos/production/>

**身份、设备与安全标准**
- [S37] Keycloak Server Administration（WebAuthn/passkeys、OTP、OIDC）— <https://www.keycloak.org/docs/latest/server_admin/>
- [S38] RFC 8252 OAuth 2.0 for Native Apps — <https://www.rfc-editor.org/rfc/rfc8252>
- [S39] RFC 9700 OAuth 2.0 Security Best Current Practice — <https://www.rfc-editor.org/rfc/rfc9700>
- [S40] W3C Web Authentication (WebAuthn) Level 2 — <https://www.w3.org/TR/webauthn-2/>
- [S41] step-ca documentation（短时证书/ACME/设备证明）— <https://smallstep.com/docs/step-ca/>
- [S67] OpenID Connect Core 1.0 — <https://openid.net/specs/openid-connect-core-1_0.html>
- [S65] Android foreground service types（connectedDevice 及权限要求）— <https://developer.android.com/develop/background-work/services/fgs/service-types>

**数据库与存储**
- [S42] PostgreSQL Row Security Policies — <https://www.postgresql.org/docs/current/ddl-rowsecurity.html>
- [S43] PostgreSQL Table Partitioning — <https://www.postgresql.org/docs/current/ddl-partitioning.html>
- [S44] PostgreSQL BRIN indexes — <https://www.postgresql.org/docs/current/brin.html>
- [S45] PostgreSQL Continuous Archiving and PITR — <https://www.postgresql.org/docs/current/continuous-archiving.html>
- [S46] TimescaleDB repository and mixed license — <https://github.com/timescale/timescaledb>
- [S47] Timescale License — <https://github.com/timescale/timescaledb/blob/main/tsl/LICENSE-TIMESCALE>
- [S48] Timescale continuous aggregates API — <https://docs.tigerdata.com/api/latest/continuous-aggregates/>
- [S49] SeaweedFS（Apache-2.0；weed mini；S3 预签名/多段/生命周期）— <https://github.com/seaweedfs/seaweedfs>
- [S50] MinIO README（仓库归档、源码分发、AIStor Free/Enterprise）— <https://github.com/minio/minio>
- [S66] Google Draco（点云/网格压缩，供 v2 评估）— <https://github.com/google/draco>
- [S64] pgBackRest（MIT）— <https://github.com/pgbackrest/pgbackrest>

**缓存与消息**
- [S51] Redis LICENSE（8.x：RSALv2 / SSPLv1 / AGPLv3）— <https://github.com/redis/redis/blob/unstable/LICENSE.txt>
- [S52] Valkey（BSD-3）— <https://github.com/valkey-io/valkey>
- [S53] RustFS（Apache-2.0；S3 兼容对象存储候选）— <https://github.com/rustfs/rustfs>
- [S54] Garage（AGPL-3.0；S3 兼容）— <https://github.com/deuxfleurs-org/garage>
- [S55] MQTT Version 5.0（OASIS；QoS 0/1/2）— <https://docs.oasis-open.org/mqtt/mqtt/v5.0/mqtt-v5.0.html>
- [S57] EMQX（BSL 1.1；未采用为默认）— <https://github.com/emqx/emqx>
- [S56] NATS JetStream（至少一次/持久化/回放）— <https://docs.nats.io/nats-concepts/jetstream>

**可观测性**
- [S58] OpenTelemetry Collector — <https://opentelemetry.io/docs/collector/>
- [S59] Prometheus — <https://github.com/prometheus/prometheus>
- [S60] Grafana（AGPL-3.0）— <https://github.com/grafana/grafana>
- [S61] Loki（AGPL-3.0）— <https://github.com/grafana/loki>
- [S62] Tempo（AGPL-3.0）— <https://github.com/grafana/tempo>
- [S63] Grafana Alloy（Apache-2.0）— <https://github.com/grafana/alloy>
- [S68] LiveKit Helm chart — <https://github.com/livekit/livekit-helm>
- [S69] LiveKit Codecs & more（H.264/VP8/VP9/AV1）— <https://docs.livekit.io/transport/media/advanced/>
- [S70] ZITADEL（AGPL-3.0）— <https://github.com/zitadel/zitadel>
- [S71] authentik（MIT；enterprise 子目录另行许可）— <https://github.com/goauthentik/authentik>
- [S72] Ory Kratos（Apache-2.0）— <https://github.com/ory/kratos>
- [S73] Ory Hydra（Apache-2.0）— <https://github.com/ory/hydra>

**产品内部与辅助来源（非外部事实）**
- [D1] ROVEPLOT 01 小车端方案 — `docs/01-小车端-AppImage-arm64.md`（2026-12-25 版本）
- [D2] ROVEPLOT 04 架构与跨端契约 — `docs/04-系统架构与接口契约.md`（2026-12-25 版本）
- [D3] ROVEPLOT 06 安全、验收与路线图 — `docs/06-安全-验收-路线图.md`（2026-12-25 版本）
- [D4] 本任务调研笔记 — `research/backend/notes.md`（含更多逐项链接与检索记录）

> 说明：Web 搜索端点在本次调研中返回 402（余额不足），以上均通过直接抓取官方文档/仓库（含 `.md` 文档源与 GitHub raw）核对，访问日期为 2026-12-25 UTC。外部事实以链接内容为准；设计性数字均为本方案目标/估算。
