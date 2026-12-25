# 巡野 ROVEPLOT · 三端空壳（GitHub Actions 构建）

> **当前状态**：三端均已在 GitHub Actions 上通过；首批产物见 [Release v0.1.0-shell](https://github.com/jaycabin/roveplot/releases/tag/v0.1.0-shell)（commit `a62fa1b`）。完整运行记录、校验和与验收边界见 [docs/07](../docs/07-三端空壳与Actions构建记录.md)。
>
> **边界先说清楚**：这里是三端“可构建、可启动、可检查”的空壳，用来验证构建链路与最小进程边界。它不是生产实现，也没有在真实车辆、真实手机或真实云端上验证；车端没有控制面，手机端没有联网/权限/控制功能，云端没有媒体、实时、数据或身份服务。
>
> 产品工作名「巡野 ROVEPLOT」，最终命名待定。设计与安全边界见 [`../docs/`](../docs/)；实现状态见 [`../README.md`](../README.md)。

## 1. 产物从哪里来

**所有三端编译、打包都在 GitHub Actions 的 `ubuntu-latest` runner 上完成，不在开发机/本机编译。** 唯一工作流：

- [`.github/workflows/build-shells.yml`](../.github/workflows/build-shells.yml)
- 触发：推到 `main`、推 `v*` 标签、手动 `workflow_dispatch`
- 推送 tag（例如 `v0.1.0-shell`）会额外运行 `release` job，把三个产物和 `SHA256SUMS.txt` 发到 GitHub Release
- 每个 job 同时上传验证日志（`car-verify`、`android-verify`、`cloud-verify`），发布 job 只收三个 release artifact

三端产物的目标文件名：

| 端 | 产物 | 架构 / 签名 | 构建要点 |
|---|---|---|---|
| 车端 | `roveplot-car_0.1.0-shell_arm64.AppImage` | Ubuntu arm64；Go 静态二进制 + 官方 AppImage type-2 runtime | Actions 上 `GOARCH=arm64` 交叉编译 `roverd`；`appimagetool` 指定 `runtime-aarch64`；host 构建 x86_64 AppImage 做冒烟，arm64 在 runner 上优先用 `qemu-aarch64` / `qemu-aarch64-static` 跑 Go 二进制（不可用时跳过执行并只做 `file`/ELF 校验） |
| Android | `roveplot-pilot_0.1.0-shell_debug.apk` | debug 签名（Android debug keystore）；minSdk 26 / targetSdk 35 | Kotlin 2.1.0 + Jetpack Compose（AGP 8.7.3 / Gradle 8.9）；`assembleDebug`；`apksigner verify` + `aapt2 dump badging` |
| 云端 | `roveplot-cloud_0.1.0-shell_docker.tar.gz` | Docker；linux/amd64；scratch + 静态 Go；非 root `65532` | Actions 上 `docker build`；`docker run --read-only` 启动后 curl 健康检查与业务 501，再 `docker save | gzip` |

另：车端会构建一个 `roveplot-car_0.1.0-shell_x86_64.AppImage` 仅用于 runner 上的 host 冒烟测试，不进入 Release 的三端交付集合。

首批 Release：<https://github.com/jaycabin/roveplot/releases/tag/v0.1.0-shell>。发布运行：[51793058209](https://github.com/jaycabin/roveplot/actions/runs/51793058209)。

> GitHub Actions 使用 runner 自带的 `GITHUB_TOKEN` 发布 Release；仓库不需要也不应保存个人 token。

## 2. 车端空壳（`car/`）

```text
car/
  go.mod
  main.go            只含：version / check / serve（只读 HTTP API + 内嵌状态页）
  main_test.go       httptest 单测
  web/index.html     内嵌只读状态页（CSP、无外部资源）
  packaging/         AppRun（POSIX sh）、desktop、SVG icon
```

可用命令（在产物解包/挂载后的环境；AppImage 直接接收同样参数）：

```sh
roverd version
roverd check
roverd serve --listen 127.0.0.1:8090
```

只读 HTTP 面：

| 路径 | 方法 | 行为 |
|---|---|---|
| `/` | GET | 内嵌“车端空壳”状态页；在浏览器里读 `/api/v1/status` |
| `/healthz` | GET | `{ok:true, service:"roveplot-car", version, arch, mode:"shell"}` |
| `/api/v1/status` | GET | 空壳状态 JSON：`safety.mode=HOLD`、所有硬件 `not_connected`、`cloud.connected=false` |
| `/api/v1/control/*` | 任意 | **501** `not_implemented`；不接收速度、接管、急停或任务 |
| 其他 `/api/*` | 任意 | 404 JSON |

没有的东西：传感器接口、Nav2/避障、电机输出、安全 MCU、硬件/软件急停、租约、arm、云端/WSS/LiveKit。状态页的 `HOLD` 只是“没有控制能力”的空壳表达，**不能用于安全验收或实车**。

AppImage 打包（[`scripts/build-appimage.sh`](scripts/build-appimage.sh)）：

- AppDir 含 `AppRun`、`usr/bin/roverd`、desktop 与 SVG 图标；`AppRun` 是 POSIX shell，只 exec `roverd`。
- runtime 从 `AppImage/type2-runtime` 的 `continuous` release 取 `runtime-aarch64`；`appimagetool` 从 `AppImage/appimagetool` 的 `continuous` release 取，显式 `--runtime-file`。
- 若 `appimagetool` 不可用，脚本兜底为 `mksquashfs` + 官方 runtime 拼接；两种路径都会用 ELF 头校验目标架构（AArch64=0xB7，x86-64=0x3E）。
- 这不是生产 AppImage 路线：没有更新信息（zsync）、没有签名、没有 A/B/symlink/systemd；这些属于 `docs/01` 的后续实现。

## 3. Android 空壳（`android/`）

```text
android/
  settings.gradle.kts / build.gradle.kts / gradle.properties
  app/build.gradle.kts
  app/src/main/AndroidManifest.xml
  app/src/main/kotlin/dev/roveplot/pilot/MainActivity.kt
  app/src/main/res/drawable/ic_launcher.xml
```

- 单 Activity + 单屏空壳：品牌、状态面板、检查按钮、四个占位页签；无状态持久化、无数据。
- **不申请任何危险/网络权限**（无 INTERNET、位置、相机、存储、前台服务），没有网络库/地图 SDK/渲染器；包内没有原型点云或服务地址。APK 清单只含 AndroidX 自动生成的应用内签名权限 `dev.roveplot.pilot.DYNAMIC_RECEIVER_NOT_EXPORTED_PERMISSION`（非用户可授权权限）。
- 版本选择（首次空壳可按 Actions 日志复核）：Gradle 8.9、AGP 8.7.3、Kotlin 2.1.0（Compose 编译器插件同版本）、Compose UI/Foundation 1.7.6、Material3 1.3.1、Activity Compose 1.9.3、JDK 17。
- `compileSdk=35`、`targetSdk=35`、`minSdk=26`。**与 `docs/02` 约定的 target/compileSdk 36 仍有差距**：首次空壳选用已知可用的 API 35 工具链以打通 Actions；正式发布前须按 `docs/02` 升到 36 并复验，不能用此 debug APK 做商店提交。
- debug 签名仅供安装/验收构建链路；正式发布签名、AAB/商店分发、16 KB 页大小、数据安全表单等均在 `docs/02` 中另行落地。

## 4. 云端空壳（`cloud/`）

```text
cloud/
  go.mod / main.go / main_test.go
  web/index.html
  Dockerfile
  compose.yaml
  .dockerignore
```

- 只读 HTTP 面：`/healthz`、`/api/v1/shell`、`/` 说明页；其他 `/api/*` 一律 501。
- 镜像：`golang:1.27-alpine` 多阶段构建静态 linux/amd64 `cloudd`，最终 `scratch`，`USER 65532:65532`，`EXPOSE 8080`；无 shell、无包管理器、无额外文件。
- 镜像内只有空壳二进制；不包含 LiveKit、`realtime-gateway`、PostgreSQL/TimescaleDB、Valkey、SeaweedFS、Keycloak、step-ca 或 Caddy。**它不能作为 `docs/03` 的部署替代。**
- `compose.yaml` 是本空壳的本地运行示例（只读根文件系统、仅绑定回环 `127.0.0.1:8080`），不是完整云端编排。

## 5. 构建/验收步骤（看 Actions 而非本地）

1. 推 `main` 或手动触发 `Build shells`；三个 job 分别在 Actions 上运行。
2. 通过后，在 Actions 日志/验证 artifact 中核对：
   - 车端：`go test ./...`、`file` 显示 arm64 AppImage、`qemu-aarch64` 或 `qemu-aarch64-static` 跑 `roverd-linux-arm64 version/check`（本次构建已执行）、host x86_64 AppImage extract/run 后 `/healthz` `/api/v1/status`、控制面 501。
   - Android：`gradle :app:assembleDebug`、`apksigner verify --print-certs`、`aapt2 dump badging` 中包名/版本/targetSdk。
   - 云端：`go test ./...`、`docker build`、只读容器启动、`/healthz` `/api/v1/shell`、业务 501、`docker image inspect`、容器内 `version`。
3. 推 `v0.1.0-shell` 标签后，`release` job 将产物发布到 GitHub Release；下载后用 SHA256 核对。
4. 具体运行链接、运行 ID、校验和与验收结论见 [`../docs/07-三端空壳与Actions构建记录.md`](../docs/07-三端空壳与Actions构建记录.md)。

## 6. 明确未验证 / 未实现

- 没有在本机编译；**只有 GitHub Actions 的构建结果**能证明可构建性。本地只做源码/配置静态检查与下载产物后的文件级校验。
- 没有在真实 Ubuntu arm64 / Jetson 上执行 arm64 AppImage；Actions 验证了 ELF/AppImage 架构、arm64 Go 二进制在 qemu 下的运行、以及同一打包脚本的 x86_64 host AppImage 运行。AppImage 在真机上的 FUSE/无 FUSE 启动、权限、systemd 均未验证。
- 没有在 Android 真机/模拟器上安装运行 APK；只验证了 debug 构建与签名/清单。没有 UI 自动化、TalkBack、不同 Android 版本/厂商后台测试。
- 没有真实云端服务、数据持久化、视频、机器人连接或网络测试；容器 smoke 仅覆盖 HTTP 壳。
- 所有端都没有实车安全验证、性能/容量/延迟实测；空壳中的 `HOLD`/`not_implemented`/“未连接”是**真实状态描述**，不是对生产能力的声明。

## 7. 许可与再分发

- AppImage runtime：`AppImage/type2-runtime`（MIT，版权 probonopd 等）；构建工具 `AppImage/appimagetool`（MIT），只在 CI 使用、不进入 Release。
- 其他依赖（Go、Kotlin、Compose、AGP、Gradle 等）在构建时下载，不重新分发源代码；发布镜像中仅含自研 Go 空壳二进制（scratch 基础镜像）与 runtime。详见 [`../THIRD_PARTY_NOTICES.md`](../THIRD_PARTY_NOTICES.md)。
