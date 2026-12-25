# 云端后端调研笔记（ROVEPLOT / Docker）

- 调研日期：2026-12-25（UTC）；访问日期均为该日。
- 方法：`web_search` 端点当时返回 402（余额不足），未使用搜索摘要；改为直接抓取官方文档、官方仓库 README/LICENSE、GitHub raw 与 RFC 原文。LiveKit 文档支持在 URL 后加 `.md` 取干净的 Markdown；Docker 文档支持 `.md`；GitHub API 在限流前核对了许可与仓库状态。下文"已核实"均指直接读到原文，非转述。
- 结论与设计写在 [`docs/03-云端后端-Docker.md`](../../docs/03-云端后端-Docker.md)；本笔记只记录发现、证据与待验证项。Lead 已于 2026-12-25 接受 D1–D10 定稿口径（Keycloak、SeaweedFS、Valkey、按会话建房、512 KiB/64 KiB、统一命名、start 前 AUTO 租约+arm、急停安全参与者、ws-tickets、双状态字段）。

## 1. 关键发现（按对方案的影响排序）

### 1.1 LiveKit：能力齐全，但"自托管不等于 Cloud"

- 许可是干净的：LiveKit Server、Egress、Protocol、Android/Go SDK 均为 Apache-2.0；Pion 为 MIT；LiveKit server 是用 Go 写的、基于 Pion WebRTC。来源：[LiveKit repo](https://github.com/livekit/livekit)、[README](https://github.com/livekit/livekit/blob/master/README.md)、[Pion](https://github.com/pion/webrtc)、[Egress](https://github.com/livekit/egress)。
- 自托管能力齐全：官方有 [VM 指南](https://docs.livekit.io/transport/self-hosting/vm/)（Docker Compose + Caddy + Redis + TURN 生成器），[部署文档](https://docs.livekit.io/transport/self-hosting/deployment/) 明确"Docker 内推荐 host 网络"；单机容量：官方称每个房间可到约 3000 参与者（[self-hosting](https://docs.livekit.io/transport/self-hosting/)；实际以基准为准）。[Benchmarks](https://docs.livekit.io/transport/self-hosting/benchmark/) 是 16 核机器、720p 会议场景 150 发布/150 订阅约 85% CPU；本产品每会话只有 1 路相机视频，不能直接线性外推，但说明 8 核跑 20 路需实测。
- **自托管没有 token 撤销**：[tokens & grants](https://docs.livekit.io/frontends/reference/tokens-grants/) 明确 token revocation 是 Cloud-only；自托管移除参与者/改权限不会使旧 token 失效。对策：短 TTL（≤10 min）、会话级房间、结束 `DeleteRoom`、旧房名不复用、不向被移除者重签。官方说 LiveKit 会主动刷新在线参与者 token，因此**被移除者只要还连着，仍可能持刷新后的 token**——所以业务层"结束会话/删房/不再续租约"比只踢出参与者更关键。
- **令牌默认值是坑**：同一文档明确"省略的权限默认授予"；只写 canSubscribe 仍能发布。必须显式写 `canPublish/canPublishData/canSubscribe`；观众必须两个发布权限都 false。
- **Webhook 不保证送达**：[webhooks & events](https://docs.livekit.io/intro/basics/rooms-participants-tracks/webhooks-events/) 说"no guarantees around delivery"，有重试、按序投递但可能丢。只能作提示，不能作租约/在线态真相；在线态以 WSS 心跳 + `RoomService.ListParticipants` + DB 对账为准。
- **数据通道不是可靠消息队列**：[data packets](https://docs.livekit.io/transport/data/packets/)：reliable 每包可用载荷上限 15 KiB（协议 16 KiB），lossy 为兼容 MTU 建议 ≤1300 B；reliable 是 best-effort，服务器不缓存、"test" 期间断线包直接丢。文档明确"reliable 并不保证送达"。因此 arm/release/estop/mode 必须 App 侧重试 + 同 ID 幂等 + 车端 ACK + 最终 WSS 事件对账；不能把数据通道当唯一真相。
- **DataTrack/RPC 不是本方案数据面**：[data tracks](https://docs.livekit.io/transport/data/data-tracks/) 是低延迟有损、可自动重发布；[RPC](https://docs.livekit.io/transport/data/rpc/) 是请求-响应。它们成熟且对机器人有用，但三端契约（含 Android/Go 支持差异）、缓存/审计/回放/背压不如 WSS；本产品按 lead 裁决统一：遥测/点云/轨迹/租约走 WSS，LiveKit 只视频+控制命令。
- **机器人安全建议**：[robotics](https://docs.livekit.io/robotics/) 与 [robot teleop](https://docs.livekit.io/robotics/teleop/robot/) 明确：把每条命令当不可信输入、校验 malformed/过期/乱序、单一控制器、失联停车、本地限幅、安全监督与 MCU 独立。我们的租约/arm/TTL/看门狗设计与此一致，且保留"物理急停永远优先"。
- **低延迟**：[playout delay hints](https://docs.livekit.io/robotics/media/performance/low-latency/playout-delay/) 推荐遥操作 0–10 ms；zero jitter buffer 目前仅 Rust SDK（[zero-jitter](https://docs.livekit.io/robotics/media/performance/low-latency/zero-jitter/)）。因此不同客户端存在差异，首版用 room-level 0–10 ms，并实测 Android/浏览器。
- **Egress**：[egress self-hosting](https://docs.livekit.io/transport/self-hosting/egress/) 要求独立部署、使用同一 Redis、≥4 CPU/4 GB（RoomComposite 2–6 CPU）；[egress API](https://docs.livekit.io/reference/other/egress/api/) 要求 token 有 `roomRecord`，输出可写 S3；[egress overview](https://docs.livekit.io/transport/media/ingress-egress/egress/) 说明 Egress 作为 `kind=EGRESS` 参与者只订阅所需轨。结论：默认关；只录机器人相机轨；客户端永不持 `roomRecord`。
- **Go SDK 可作参与者**：[server-sdk-go README](https://github.com/livekit/server-sdk-go) 有 "Interacting as a participant"（`lksdk.ConnectToRoom`）与 `ConnectToRoomWithToken`（源码 room.go），可避免把 API secret 放车端；[Android SDK](https://github.com/livekit/client-sdk-android) 与 [changelog](https://github.com/livekit/client-sdk-android/blob/main/CHANGELOG.md)（2.32.0）显示 data track、E2EE、断线重连在持续演进。**风险**：Go SDK 的 participant 路径在官方文档中主要面向 bot/服务端；车端高频控制/Datachannel 行为需专门压测。
- **许可注意**：[LiveKit LICENSE](https://github.com/livekit/livekit/blob/master/LICENSE)（Apache-2.0）；消费者需关注 Egress 镜像内 Chrome/GStreamer 的第三方许可与 CVE 更新节奏。

### 1.2 对象存储：MinIO 社区版已不适合作为默认依赖（重要）

- [minio/minio](https://github.com/minio/minio) 仓库 **已归档（2026-04 最后 push）**；README 开头写明"THIS REPOSITORY IS NO LONGER MAINTAINED"，社区版改为**源码分发、不再提供预编译二进制/Docker 官方维护**，并引导到 AIStor Free/Enterprise。许可为 AGPLv3。对自托管产品意味着：继续用旧镜像将没有安全更新，且 AGPL 需合规评估。访问日期 2026-12-25。
- 替代：[SeaweedFS](https://github.com/seaweedfs/seaweedfs)（Apache-2.0，active）README 说明 `weed mini` 单机生产可用、S3 网关支持预签名、多段上传、生命周期、CORS、条件读写、对象锁等；[RustFS](https://github.com/rustfs/rustfs)（Apache-2.0，active，较新）；Garage AGPL-3.0；AIStor Free 是免费许可但非 OSS。本方案选 SeaweedFS 默认，保留 S3 API 可替换。
- 需回归：LiveKit Egress 以 S3 兼容 endpoint 上传（多段/分片、Content-Type、region/签名）；Caddy 反代 `s3.` 时 Host 头与预签名签名匹配；浏览器 CORS；对象锁/生命周期是否满足审计归档。

### 1.3 许可与状态（2026-12-25 核对）

| 组件 | 许可/状态 | 备注 |
|---|---|---|
| LiveKit Server/Egress/Protocol/SDK | Apache-2.0 | 自托管无 Cloud 的分析/撤销/部分观测 |
| Pion | MIT | LiveKit 的基础 |
| mediasoup | ISC | README 自述 "minimalist: just handle the media layer; signaling agnostic"；与自研 Pion 都要自己拼信令/鉴权/录制/客户端 |
| Redis 8 | RSALv2 / SSPLv1 / AGPLv3 三选一（7.2 及以前 BSD-3） | [LICENSE.txt](https://github.com/redis/redis/blob/unstable/LICENSE.txt) |
| Valkey | BSD-3 | 需与 LiveKit 兼容回归（LiveKit 文档只写 Redis） |
| TimescaleDB | Apache-2.0 + Timescale License 混合；`tsl/` 下源码（含 `continuous_aggs`、`compression`）为 TSL | 自用免费；再分发/向第三方暴露 DB 接口有条件，商业发行需法务；纯 PostgreSQL 回退 |
| Grafana / Loki / Tempo | AGPLv3 | 可选观测 profile；Alloy/Prometheus 为 Apache-2.0 |
| Keycloak | Apache-2.0 | passkey/WebAuthn、TOTP、OIDC；[docs](https://www.keycloak.org/docs/latest/server_admin/) |
| Zitadel / authentik / Ory | AGPL-3.0 / MIT（enterprise 子目录另许可） / Apache-2.0 | 备选 IdP |
| step-ca | Apache-2.0 | 短时设备证书；[docs](https://smallstep.com/docs/step-ca/) |
| coturn | BSD 系 | 外部 TURN 备选；[repo](https://github.com/coturn/coturn) |
| Caddy / Traefik | Apache-2.0 / MIT | Caddy 官方核心不内置 rate_limit；[caddy-ratelimit](https://github.com/mholt/caddy-ratelimit) 是第三方模块，需 xcaddy；Traefik 有内置 RateLimit |
| EMQX | BSL 1.1 | 不适合作为默认开源依赖；Mosquitto 为 EPL-2.0 OR BSD-3 | 本方案 v1 不引入 MQTT broker |
| MinIO | AGPLv3，仓库归档/源码分发 | 不再作默认基线 |
| pgBackRest | MIT | 备份 |

### 1.4 网络与 Docker

- [LiveKit ports](https://docs.livekit.io/transport/self-hosting/ports-firewall/)：7880 API/WS、7881 ICE/TCP、7882+ UDP mux、3478 TURN/UDP、5349 TURN/TLS、50000–60000 默认 UDP 范围；文档说 7880 应在终止 TLS 的 LB 后、多实例 API 同质。TURN 未用 LB 时 TLS 端口需为 443（但会与 Caddy 冲突，需第二 IP / L4 SNI / 独立 TURN，见 03 §7.2）。
- [config-sample.yaml](https://github.com/livekit/livekit/blob/master/config-sample.yaml)：`turn.udp_port` 建议 443（未跑 HTTP/3 时）；`turn.udp_port` 可设 443；`tls_port` 默认 5349；`per_user_relay_allocation_limit: 24`、`per_allocation_permission_limit: 32`、`ttl_seconds: 300`；默认拒绝受限 peer CIDR；`rtc.udp_port: 7882-7892` 用于 mux；`rtc.tcp_port` 不能放 LB 或 TLS 后。我们采用 UDP mux + TURN 443/5349 + 7881。
- 严格网络（只允许 TCP 443）是最大不确定性：单 IP 上 443/tcp 被 Caddy 占用；可行方案是第二公网 IP/独立 TURN（coturn + LiveKit `rtc.turn_servers` 共享密钥）或 L4 SNI 分流。需客户网络预检，不应假设 TURN 一定能通。
- [Docker packet filtering](https://docs.docker.com/engine/network/packet-filtering-firewalls/)：容器发布端口走 nat 表，先于 ufw 的 INPUT/OUTPUT，**Docker 与 ufw 不兼容**；Docker 会改 FORWARD/开启 IP forward，host 网络没有 Docker 端口发布保护。→ 用云安全组 + DOCKER-USER/主机防火墙，7880 禁止公网，数据库/缓存不发布。
- [host networking](https://docs.docker.com/engine/network/drivers/host/)：host 模式下 `ports` 被忽略；LiveKit 官方要求 Docker 内用 host 网络以优化性能/UDP range。
- [Compose in production](https://docs.docker.com/compose/how-tos/production/)：官方接受单服务器生产，并建议用单独 `compose.production.yaml`、restart policy、日志聚合；这与"单机 Compose 作为 v1 交付"一致，但需自担 SPOF。

### 1.5 身份、Android、可观测性等

- **passkey/OIDC**：Keycloak 文档覆盖 WebAuthn/TOTP/passkeys；原生 App 用 Authorization Code + PKCE（[RFC 8252](https://www.rfc-editor.org/rfc/rfc8252)）、OAuth 2.0 Security BCP（[RFC 9700](https://www.rfc-editor.org/rfc/rfc9700)）、WebAuthn（[W3C](https://www.w3.org/TR/webauthn-2/)）。自研 WebAuthn/OTP 是安全风险；本方案建议 Keycloak，D1 已获 lead 接受。Keycloak 默认 TOTP/恢复码；邮箱/短信 OTP 需扩展，不在 v1 默认承诺。
- **mTLS**：Caddy `tls` 指令支持 `client_auth`（require_and_verify）；Caddy 源码/测试里有 `{http.request.tls.client.fingerprint}`、`subject` 等占位符，可把证书指纹传给上游（Caddy 侧写头、后端只信任来自 Caddy 的内网连接）。step-ca 负责短时设备证书；本地 Caddy 校验链 + 后端按指纹查吊销；根密钥离线。Caddy 文档：[tls directive](https://caddyserver.com/docs/caddyfile/directives/tls)、[automatic HTTPS](https://caddyserver.com/docs/automatic-https)。
- **Android 后台**：[Android FGS types](https://developer.android.com/develop/background-work/services/fgs/service-types) 中 `connectedDevice` 用于"需要网络连接的外部设备交互"，需 `FOREGROUND_SERVICE_CONNECTED_DEVICE`，运行时前提含 `CHANGE_NETWORK_STATE` 等（或蓝牙/USB 权限）；远程遥控必须用前台服务 + 常亮，退后台应释放控制；省电/Doze/厂商限制需真机测。Android 13+ 通知权限、Android 14+ FGS 类型声明、Android 15 限制需纳入测试矩阵。Android SDK 2.32 changelog 显示 data track/E2EE/重连在演进：不能用旧版文档假设能力。
- **Caddy vs Traefik**：Caddy 与 LiveKit 官方 Compose 指南一致，自动 HTTPS/配置短；Traefik 的内置 [RateLimit](https://doc.traefik.io/traefik/middlewares/http/ratelimit/) 更完整，但本方案按 org/user/device 的业务限流必须在 Go 层 + Valkey 完成，IP 级限流只是粗限。Caddy 官方核心里没有 rate_limit（第三方模块需 xcaddy），不能依赖。
- **MQTT/NATS**：[MQTT 5.0](https://docs.oasis-open.org/mqtt/mqtt/v5.0/mqtt-v5.0.html) 的 QoS 0/1/2 与 [NATS JetStream](https://docs.nats.io/nats-concepts/jetstream) 至少一次/回放适合设备消息；但 v1 只有 WSS 一条设备通道，加 broker 意味着第二套鉴权/重连/QoS/双写一致性。MQTT QoS 1 仍可能重复/丢失业务语义，NATS 至少一次也需幂等。→ v1 不引入；当出现海量低频消息或客户强制 MQTT 时再评估。
- **TimescaleDB**：TSL 是"source-available、自用免费、对托管/再分发有条件"；连续聚合/压缩源码在 `tsl/`（已检查 `tsl/src/continuous_aggs/create.c`、`tsl/src/compression/create.c` 存在），其许可不是 Apache-2.0。若客户/法务不接受，回退原生分区 + BRIN + 物化视图。[TSL](https://github.com/timescale/timescaledb/blob/main/tsl/LICENSE-TIMESCALE)、[CAGG 文档](https://docs.tigerdata.com/api/latest/continuous-aggregates/)。
- **PostgreSQL**：RLS、声明式分区、BRIN、PITR 都有成熟文档；跨租户以 RLS + 查询过滤 + 对象前缀 + WSS 订阅校验 + 独立测试为准，不能只靠 RLS。
- **观测**：OTel Collector + Prometheus（Apache）+ Loki/Grafana/Tempo（AGPL）是能力与许可的折中；Grafana Alloy 为 Apache-2.0，可作采集层；AGPL 组件作为可选 profile、原样分发、附许可证。对自托管客户，若其已有监控，优先接 OTLP。
- **成本**：没有任何供应商现价被采用。03 给出参数化公式与"示例假设"算例（$0.04/vCPU·h、$0.02/GB 出站等），明确标注"非报价"；带宽/TURN/观看时长是最大变量。上线前应用实际询价替换。

## 2. 被否决/保留的选项

- 自研 Pion SFU：不选；LiveKit 本身基于 Pion，重写会重复信令/NAT/TURN/SDK/录制，且安全验证成本高。
- mediasoup：不选 v1；可信、能控，但"媒体层 only"，需要自建信令/鉴权/租约/客户端/录制/TURN/对账。团队规模不支持；若未来 LiveKit 媒体拓扑成为硬约束，再局部评估。
- 纯 MQTT/NATS 设备接入：不选 v1；与"车端只出站 + 一条 WSS + REST"的简化模型冲突；未来按客户需求做桥接。
- MinIO CE：不选；源码分发 + 归档 + AGPL。
- Redis 8：不作首选；Valkey 作为默认，回退 Redis 需法务与兼容性评估。
- 自研 passkey/OTP：不选；用 Keycloak（或客户 IdP）。
- 默认录像/全房间 Egress：不选；隐私/成本/许可/资源风险；仅轨道级、显式授权、默认关。
- K8s 首发：不选；单机 Compose 已经覆盖试点到参考规模；拆分阈值明确后再评估。

## 3. 待验证/待确认（除 03 §12 外）

1. LiveKit + Valkey 兼容性（单机/多实例/Egress 队列/限流）；若失败回退 Redis 并做法务评估。
2. 自托管 LiveKit 的 token 刷新与"被移除参与者仍持刷新 token"具体行为；实测踢出/删房/重建流程。
3. Go SDK `lksdk` 作为车端 participant 在 20 Hz 控制、Datachannel ack/重连、H.264 发布上的稳定性（与 C++/Rust SDK 对比）。
4. TURN/TLS 443 的严格网络方案（第二 IP/外部 coturn/L4 SNI）；客户网络端口预检。
5. Egress → SeaweedFS S3（多段、预签名/区域/签名）与 Caddy 反代 Host 头的兼容性；CORS。
6. SeaweedFS `weed mini` 的单机可靠性/快照/升级；是否需要更成熟的分布式对象存储。
7. Timescale TSL 商业分发法务意见；纯 PG 回退的性能基准（轨迹 10 Hz × 100 车）。
8. 原生 Caddy 限流不可依赖；Go 层令牌桶 + Valkey 的性能/正确性基准；是否需要前置云 WAF/清洗。
9. Keycloak 的内存/启动/升级成本与 passkey 在 Android Custom Tabs 中的实际体验；客户是否接受 IdP 组件。
10. 100 台/20 路/2 观众/20% TURN 的 8 核参考机实测（`lk load-test` + 自研 WSS/DB 压测），以及真实视频码率分布。
11. 地图格式/压缩（LZ4+八叉树）在目标 Android 机型的解码/内存；是否 v2 采用 Draco。
12. 具体保留期/合规/多租户/HA 目标（业务与法务输入）。

## 4. 主要来源（访问 2026-12-25，UTC）

**LiveKit**：[Ports & firewall](https://docs.livekit.io/transport/self-hosting/ports-firewall/) · [Self-hosting](https://docs.livekit.io/transport/self-hosting/) · [Deployment](https://docs.livekit.io/transport/self-hosting/deployment/) · [VM guide](https://docs.livekit.io/transport/self-hosting/vm/) · [Egress self-hosting](https://docs.livekit.io/transport/self-hosting/egress/) · [Benchmarks](https://docs.livekit.io/transport/self-hosting/benchmark/) · [Data packets](https://docs.livekit.io/transport/data/packets/) · [Data tracks](https://docs.livekit.io/transport/data/data-tracks/) · [RPC](https://docs.livekit.io/transport/data/rpc/) · [Tokens & grants](https://docs.livekit.io/frontends/reference/tokens-grants/) · [Room service API](https://docs.livekit.io/reference/other/roomservice-api/) · [Webhooks](https://docs.livekit.io/intro/basics/rooms-participants-tracks/webhooks-events/) · [Egress overview](https://docs.livekit.io/transport/media/ingress-egress/egress/) · [Egress API](https://docs.livekit.io/reference/other/egress/api/) · [E2EE](https://docs.livekit.io/transport/encryption/) · [Robotics](https://docs.livekit.io/robotics/) · [Robot teleop](https://docs.livekit.io/robotics/teleop/robot/) · [Playout delay](https://docs.livekit.io/robotics/media/performance/low-latency/playout-delay/) · [Codecs](https://docs.livekit.io/transport/media/advanced/) · [Android quickstart](https://docs.livekit.io/transport/sdk-platforms/android/) · [config-sample.yaml](https://github.com/livekit/livekit/blob/master/config-sample.yaml) · [LiveKit repo](https://github.com/livekit/livekit) · [Go SDK](https://github.com/livekit/server-sdk-go) · [Android SDK](https://github.com/livekit/client-sdk-android) · [Android changelog](https://github.com/livekit/client-sdk-android/blob/main/CHANGELOG.md) · [Egress repo](https://github.com/livekit/egress) · [Helm](https://github.com/livekit/livekit-helm)。
**WebRTC/媒体**：[Pion](https://github.com/pion/webrtc) · [mediasoup](https://github.com/versatica/mediasoup) · [coturn](https://github.com/coturn/coturn) · [RFC 8656 TURN](https://www.rfc-editor.org/rfc/rfc8656)。
**Docker/代理**：[Docker firewalls](https://docs.docker.com/engine/network/packet-filtering-firewalls/) · [Host networking](https://docs.docker.com/engine/network/drivers/host/) · [Compose in production](https://docs.docker.com/compose/how-tos/production/) · [Caddy automatic HTTPS](https://caddyserver.com/docs/automatic-https) · [Caddy tls](https://caddyserver.com/docs/caddyfile/directives/tls) · [caddy-ratelimit](https://github.com/mholt/caddy-ratelimit) · [Traefik rate limit](https://doc.traefik.io/traefik/middlewares/http/ratelimit/)。
**身份/安全**：[Keycloak admin](https://www.keycloak.org/docs/latest/server_admin/) · [RFC 8252](https://www.rfc-editor.org/rfc/rfc8252) · [RFC 9700](https://www.rfc-editor.org/rfc/rfc9700) · [WebAuthn](https://www.w3.org/TR/webauthn-2/) · [OIDC Core](https://openid.net/specs/openid-connect-core-1_0.html) · [step-ca](https://smallstep.com/docs/step-ca/) · [Zitadel](https://github.com/zitadel/zitadel) · [authentik](https://github.com/goauthentik/authentik) · [Kratos](https://github.com/ory/kratos) · [Hydra](https://github.com/ory/hydra)。
**数据**：[PostgreSQL RLS](https://www.postgresql.org/docs/current/ddl-rowsecurity.html) · [Partitioning](https://www.postgresql.org/docs/current/ddl-partitioning.html) · [BRIN](https://www.postgresql.org/docs/current/brin.html) · [PITR](https://www.postgresql.org/docs/current/continuous-archiving.html) · [TimescaleDB](https://github.com/timescale/timescaledb) · [TSL](https://github.com/timescale/timescaledb/blob/main/tsl/LICENSE-TIMESCALE) · [CAGG](https://docs.tigerdata.com/api/latest/continuous-aggregates/) · [SeaweedFS](https://github.com/seaweedfs/seaweedfs) · [MinIO](https://github.com/minio/minio) · [RustFS](https://github.com/rustfs/rustfs) · [Garage](https://github.com/deuxfleurs-org/garage) · [Redis license](https://github.com/redis/redis/blob/unstable/LICENSE.txt) · [Valkey](https://github.com/valkey-io/valkey) · [pgBackRest](https://github.com/pgbackrest/pgbackrest)。
**消息/观测**：[MQTT 5.0](https://docs.oasis-open.org/mqtt/mqtt/v5.0/mqtt-v5.0.html) · [NATS JetStream](https://docs.nats.io/nats-concepts/jetstream) · [OTel Collector](https://opentelemetry.io/docs/collector/) · [Prometheus](https://github.com/prometheus/prometheus) · [Grafana](https://github.com/grafana/grafana) · [Loki](https://github.com/grafana/loki) · [Tempo](https://github.com/grafana/tempo) · [Alloy](https://github.com/grafana/alloy)。
**Android**：[FGS types](https://developer.android.com/develop/background-work/services/fgs/service-types)。
**内部**：[01 小车端](../../docs/01-小车端-AppImage-arm64.md) · [04 契约](../../docs/04-系统架构与接口契约.md) · [06 安全验收](../../docs/06-安全-验收-路线图.md) · [03 云端方案](../../docs/03-云端后端-Docker.md)。

## 5. 复现/核验命令（便于复核）

```bash
# LiveKit 文档：URL 后加 .md 可取 Markdown
curl -sL https://docs.livekit.io/transport/self-hosting/ports-firewall.md
curl -sL https://docs.livekit.io/transport/data/packets.md
# 许可/仓库状态
curl -sL https://api.github.com/repos/minio/minio | grep -E '"archived"|"license"|"pushed_at"'
curl -sL https://raw.githubusercontent.com/minio/minio/master/README.md | head -20
# 端口/证书/压测（目标主机）
ss -lntup
curl -sI https://turn.example.com:5349   # TLS 握手；不要在公网暴露 7880
lk load-test --help
```
