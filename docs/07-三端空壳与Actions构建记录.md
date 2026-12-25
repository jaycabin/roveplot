# 07 · 三端空壳与 GitHub Actions 构建记录

> 日期：2026-12-25（Asia/Shanghai；Actions 日志为 UTC）· 仓库：<https://github.com/jaycabin/roveplot>（公开）
> 性质：三端空壳的构建与验收记录；**不是生产实现或实车/真机/真实云端验证**。源码范围与边界见 [shell/README.md](../shell/README.md)。

## 1. 本轮目标与执行方式

目标：按 `docs/01`–`docs/04` 的方向，先做出三端可运行的最小空壳，并实际得到：

1. Ubuntu arm64 车端 AppImage；
2. Android debug APK；
3. 云端 Docker 镜像（可载入的 tar.gz）。

执行约束：**不做本机构建**。所有编译、打包、APK 签名、AppImage 组装、Docker 构建与烟雾测试都在 GitHub Actions 的 `ubuntu-latest` runner 上进行。本机只做源码编辑、静态检查、从 Actions 下载产物和文件级复核。

凭证：使用用户此前提供、经用户同意重新找回的 `jaycabin` GitHub token 创建仓库和推送；token 未写入仓库、Release 或日志，本记录不包含 token 值。GitHub Actions 发布使用 runner 自动签发的 `GITHUB_TOKEN`。

## 2. 工作流

文件：[`.github/workflows/build-shells.yml`](../.github/workflows/build-shells.yml)

| Job | Runner | 关键步骤 | 产物 |
|---|---|---|---|
| `car`（Car AppImage arm64） | ubuntu-latest | `go test ./...`；交叉编译 `GOOS=linux GOARCH=arm64` 与 host amd64 静态二进制；`apt` 安装 `squashfs-tools/file/binutils/qemu-user`；下载 `type2-runtime` 与 `appimagetool`；`shell/scripts/build-appimage.sh` 组装；host x86_64 AppImage 做 extract/run、HTTP 与 501 冒烟；arm64 二进制用 qemu 执行 `version/check`；`file` 与 ELF 校验 | `roveplot-car_0.1.0-shell_arm64.AppImage` |
| `android`（Android APK debug） | ubuntu-latest | JDK 17；使用 runner 预装 Android SDK 的 `sdkmanager` 安装 `platforms;android-35`、`build-tools;35.0.0`；Gradle 8.9 + AGP 8.7.3 + Kotlin 2.1.0；`gradle :app:assembleDebug`；`apksigner verify`；`aapt2 dump badging` | `roveplot-pilot_0.1.0-shell_debug.apk` |
| `cloud`（Cloud Docker image） | ubuntu-latest | `go test ./...`；`docker build`（`golang:1.27-alpine` → `scratch`，非 root 65532）；只读容器启动；curl `/healthz`、`/api/v1/shell`、首页、业务 501；`docker image inspect`；`docker save | gzip`；`docker load -i` 复验 | `roveplot-cloud_0.1.0-shell_docker.tar.gz` |
| `release`（仅 tag `v*`） | ubuntu-latest | 下载三个 `release-*` artifact；生成总 `SHA256SUMS.txt`；使用 `GITHUB_TOKEN` 创建 GitHub Release | Release 资产 |

触发条件：推 `main`（忽略纯文档/截图/原型改动）、推 `v*` 标签、手动 `workflow_dispatch`。并发组按 ref 取消旧构建。

## 3. Actions 运行记录

| 运行 | 关联 commit | 事件 | 结果 | 说明 |
|---|---|---|---|---|
| [51790206231](https://github.com/jaycabin/roveplot/actions/runs/51790206231) | `7d9f54b` | push | failure | 三个 job 均未启动：私有仓库 Actions 免费分钟耗尽（见 §4） |
| [51791677891](https://github.com/jaycabin/roveplot/actions/runs/51791677891) | `7d9f54b` | workflow_dispatch（仓库改为公开后） | failure（cloud success） | car：`qemu-user-static` 是虚拟包；android：`setup-android@v3` 调用了已被移除的 `sdkmanager tools` |
| [51791959580](https://github.com/jaycabin/roveplot/actions/runs/51791959580) | `26d1d33` | push | **success** | car 1m01s、cloud 51s、android 3m26s；三端全部通过 |
| [51793058209](https://github.com/jaycabin/roveplot/actions/runs/51793058209) | `a62fa1b`（tag `v0.1.0-shell`） | tag push | **success** | car / android / cloud 全部成功；`release` job 成功创建 Release |

### 3.1 车端（运行 51791959580）

- `go test ./...` 通过；Go 1.27.x 交叉编译成功，commit 写入为 `26d1d33`。
- host `roveplot-car_0.1.0-shell_x86_64.AppImage` 使用 `APPIMAGE_EXTRACT_AND_RUN=1` 成功运行（`host-run-mode.txt` 记录 `extract-and-run supported`）。
- host HTTP 冒烟通过：`/healthz` 返回 `{"arch":"amd64","mode":"shell","ok":true,"service":"roveplot-car","version":"0.1.0-shell"}`；`/api/v1/status` 返回 `safety.mode=HOLD`、`remote_control=false`、`arm=false`、硬件 `not_connected`、`cloud.connected=false`；`/` 含“车端空壳”；`POST /api/v1/control/estop` 返回 501。
- arm64：
  - `arm64-version.txt`：`roveplot-car 0.1.0-shell (linux/arm64, commit 26d1d33)` —— 由 `qemu-aarch64`（`qemu-user` 包）执行 arm64 静态二进制得到。
  - `arm64-check.txt`：`SHELL / HOLD（不是硬件状态，也不是实车验证）`，无控制面。
  - `appimage-file.txt` / `arm64-file.txt`：`ELF 64-bit LSB pie executable, ARM aarch64, version 1 (SYSV), static-pie linked, stripped`。
  - AppImage 大小约 3.01 MiB；本地读取 ELF 头 `e_machine=0xB7`，在 runtime 后偏移 936,456 处发现 `hsqs`（SquashFS）magic，与官方 runtime 大小一致。
- **没有验证**：在真实 Ubuntu arm64/Jetson 上通过 FUSE 或无 FUSE 启动 AppImage；systemd、更新信息、签名、A/B 安装；真实车辆/安全行为。

### 3.2 Android（运行 51791959580）

- `gradle :app:assembleDebug --no-daemon` 成功；APK 约 8.0 MiB（Actions artifact 8,312,050 B）。
- `apksigner verify --print-certs`：`Verifies`；APK Signature Scheme v2 为 true；签名证书 `CN=Android Debug, O=Android, C=US`（debug key，非发布签名）。
- `aapt2 dump badging` 关键字段：
  - `package: name='dev.roveplot.pilot' versionCode='1' versionName='0.1.0-shell' ... compileSdkVersion='35'`
  - `targetSdkVersion:'35'`
  - `application-label:'巡野空壳'`
  - launchable activity `dev.roveplot.pilot.MainActivity`
- 清单未申请 INTERNET、位置、相机、存储或前台服务权限（`aapt2 dump permissions` 仅有 AndroidX 自动生成的 `dev.roveplot.pilot.DYNAMIC_RECEIVER_NOT_EXPORTED_PERMISSION` 应用内签名权限）；Android 空壳是单 Activity 的 Compose 页面（品牌、状态、检查按钮、四个占位页签）。
- **没有验证**：真机/模拟器安装与启动、不同 Android 版本/厂商兼容、TalkBack、UI 自动化、真实网络/账号/地图/控制（均未实现）。`compileSdk/targetSdk=35`，与 `docs/02` 的 36 目标有差距；**不能用于 Play 提交**。

### 3.3 云端（运行 51791959580）

- `go test ./...` 通过；[`Dockerfile`](../shell/cloud/Dockerfile) 多阶段构建成功：`golang:1.27-alpine` 编译 linux/amd64 静态 `cloudd`，最终 `FROM scratch`，`USER 65532:65532`。
- 只读容器启动后：
  - `/healthz`：`{"arch":"amd64","mode":"shell","ok":true,"service":"roveplot-cloud","version":"0.1.0-shell"}`；
  - `/api/v1/shell`：`shell=true`，只有 `api=up`，其余服务 `not_implemented`，能力位全部 false；
  - `/` 含“云端空壳”；`POST /api/v1/leases` 返回 501；
  - 容器内 `version` 输出 `roveplot-cloud 0.1.0-shell (linux/amd64, commit 26d1d33)`。
- 镜像 inspect：`linux/amd64 user=65532:65532`，运行 51791959580 记录大小 2,854,380 B；最终 tag 运行记录 2,854,373 B。
- `docker save | gzip` 产物约 2.72 MiB；tag 运行中执行 `docker load -i`，输出 `Loaded image: roveplot-cloud:0.1.0-shell`（见 `cloud-verify/docker-load.txt`），随后再次 inspect 成功。
- 本地文件级复核：解压 tar.gz 后 `manifest.json` 指向 OCI 风格 `blobs/sha256/…`；应用层含 `app/cloudd`，为 6,627,488 B 的 ELF（`e_machine=0x3E`，x86-64）；config 中 `User=65532:65532`、`Entrypoint=["/app/cloudd"]`、`Cmd=["serve"]`、`Env=["ROVEPLOT_CLOUD_LISTEN=:8080"]`。
- **没有验证**：真实 Docker 部署编排、数据库/LiveKit/WSS/身份等（均未实现）；仅在 Actions 中用 Docker 构建、运行、save 并（最终运行）load。

## 4. 失败、原因与修复

1. **私有仓库被账单/额度拦住（运行 51790206231）**
   - 三个 job 均未分配 runner；annotation 原文：`The job was not started because recent account payments have failed or your spending limit needs to be increased.`
   - GitHub 账单用量 API 显示 2026-12 账户已使用 Actions Linux 2,584 分钟、Windows 99 分钟、Linux ARM 30 分钟（合计 2,713 分钟），超过 Free 计划私有仓库每月 2,000 分钟；支出限额为 0。
   - 处理：向用户说明并征得确认后，将仓库由私有改为公开（设计/原型/空壳中无凭证）；公共仓库的标准 runner 使用免费。公开后 job 正常分配 runner。
2. **车端装包失败（运行 51791677891）**
   - `apt-get install qemu-user-static` 在当前 runner（Ubuntu 新版本）报 `Package 'qemu-user-static' has no installation candidate`（虚拟包，由 `qemu-user-binfmt*` 提供）。
   - 修复：改为安装 `qemu-user`（提供 `qemu-aarch64`），并在验证步骤里自动识别 `qemu-aarch64` 或 `qemu-aarch64-static`；若都没有则跳过执行并记录（仍用 `file`/ELF 检查架构）。运行 51791959580 中 qemu 执行成功。
3. **Android SDK 初始化失败（运行 51791677891）**
   - `android-actions/setup-android@v3` 执行 `sdkmanager tools`，新版 cmdline-tools 已移除 `tools` 包，退出码 1。
   - 修复：不再使用该 action；直接使用 runner 预装的 `/usr/local/lib/android/sdk` 与其中的 `sdkmanager` 接受许可并安装 `platforms;android-35`、`build-tools;35.0.0`。运行时把 `ANDROID_HOME` / `ANDROID_SDK_ROOT` 写入 `GITHUB_ENV`。

## 5. 最终发布与校验和

- Tag：[`v0.1.0-shell`](https://github.com/jaycabin/roveplot/releases/tag/v0.1.0-shell)（commit `a62fa1b`；公开仓库）
- Tag 运行：[51793058209](https://github.com/jaycabin/roveplot/actions/runs/51793058209) — 2026-12-25 13:33:43Z 至 13:36:05Z，三端与 release job 全部成功；Release 发布于 13:36:02Z。
- 本地下载目录（不进 Git）：`dist-shells/`；已用 `sha256sum -c SHA256SUMS.txt` 验证三个文件与 Release 校验和一致。

| 产物（Release 资产） | 大小（字节） | SHA-256 |
|---|---|---|
| `roveplot-car_0.1.0-shell_arm64.AppImage` | 3,475,976 | `e20ecb67e433d04f73347b5bbb10a14734ca3ea243bf065e26c3cbf3bba89754` |
| `roveplot-pilot_0.1.0-shell_debug.apk` | 8,723,691 | `686439be0a709dae663795dabbcfc671f1cd1f8dea3c0cf77ee8244b2a512498` |
| `roveplot-cloud_0.1.0-shell_docker.tar.gz` | 2,851,041 | `374591899c901a748ecbaeb4c5d45a25ff2108d2dc09458272c0a89fb8e42c6f` |
| `SHA256SUMS.txt` | 316 | （包含以上三行） |

**最终产物的本地复核（只验证、不构建）**

- 从 Release 下载后 `sha256sum -c SHA256SUMS.txt`：三项全部 `OK`。
- 车端 AppImage：ELF 头 `e_machine=0xB7`（AArch64）、`e_type=3`；在偏移 936,456 处找到 SquashFS `hsqs` magic，后接 2,539,520 B 负载；Actions 中 qemu 运行 arm64 二进制输出 commit `a62fa1b`，host x86_64 AppImage extract-and-run 冒烟通过。
- Android APK：本地（ASCII 临时路径）`apksigner verify` 返回 `Verifies`，v2 签名通过，签名者证书为 Android Debug；`aapt2 dump badging` 确认包名 `dev.roveplot.pilot`、versionName `0.1.0-shell`、label `巡野空壳`、targetSdk 35。`aapt2 dump permissions` 显示无 INTERNET/位置/相机/存储/前台服务权限；只有 AndroidX 自动生成的应用内 signature 权限 `dev.roveplot.pilot.DYNAMIC_RECEIVER_NOT_EXPORTED_PERMISSION`。
- Docker tar.gz：解压后 `manifest.json` 指向两层（`app/cloudd` 与一个空层）；`cloudd` 为 6,627,488 B、`e_machine=0x3E`（x86-64）的静态 ELF；config 为 `amd64/linux`、`User=65532:65532`、`Entrypoint=["/app/cloudd"]`、`Cmd=["serve"]`、`ROVEPLOT_CLOUD_LISTEN=:8080`。Actions 内真实 `docker load -i` 成功。
- 仍未验证：在真实 Ubuntu arm64/Jetson 上运行 arm64 AppImage（FUSE 与 extract-and-run 均未在真机验证）；Android 真机/模拟器安装与 UI 交互；完整生产云端栈。产物是空壳，不应对外发布或装到实车。

## 6. 验收边界（不要越过）

- 已验证：源码可编译/单测通过、可产出三端文件、文件架构/签名/清单字段、AppImage 的 x86_64 host 提取运行、arm64 二进制 qemu 运行、Docker 镜像构建与容器 smoke、下载后的文件级复核。
- 未验证：真实 arm64 设备上的 AppImage 启动、真机 Android 安装/交互、真实云端部署与外部网络、TLS/账号/租约/媒体、安全性能与容量、真实机器人和任何硬件安全功能。
- 该产物是“空壳”，不是 `docs/01`–`04` 的实现；生产化前仍需按 `docs/06` 的 M1–M6 与 P0 决策推进。

## 7. 复现方式

- 在 GitHub Actions 页面打开 [Build shells](https://github.com/jaycabin/roveplot/actions/workflows/build-shells.yml)，选择 `Run workflow`（main）。
- 或推送代码/标签（tag `v*` 会额外触发 `release` job）。
- 本机只用于源码检查与下载产物复核；不要依赖本机 SDK/Go/JDK 构建。
- 设计包其余内容见 [`README.md`](../README.md)；空壳说明见 [`shell/README.md`](../shell/README.md)。
