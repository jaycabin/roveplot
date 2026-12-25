# 第三方组件、字体与设计资源说明

本文件覆盖 `roveplot/` 设计包内**随附**的第三方资源。设计方案中提到的 ROS 2 / Nav2 / LiveKit / Keycloak 等软件不在本包内分发；正式实现时需按各自许可证随行。

## 随附软件

| 组件 | 版本/来源 | 许可证 | 说明 |
|---|---|---|---|
| Three.js（含 OrbitControls） | r180，<https://threejs.org/>；打包为 `prototype/shared/three.iife.js` | MIT | 许可证全文见 `prototype/shared/LICENSE-three.txt`。仅用于原型 3D 演示；生产 Android 的渲染方案见 `docs/02-Android-APK.md`。 |
| Noto Sans SC | Google Fonts / Noto CJK，`prototype/shared/fonts/NotoSansSC-VF.ttf` | SIL Open Font License 1.1 | 许可证见 `prototype/shared/fonts/OFL-NotoSansSC.txt`。 |
| Instrument Sans | Google Fonts，`prototype/shared/fonts/InstrumentSans-VF.ttf` | SIL Open Font License 1.1 | 许可证见 `prototype/shared/fonts/OFL-InstrumentSans.txt`。 |
| IBM Plex Mono | Google Fonts，`prototype/shared/fonts/IBMPlexMono-Regular.ttf` | SIL Open Font License 1.1 | 许可证见 `prototype/shared/fonts/OFL-IBMPlexMono.txt`。 |

## 设计资源与技能

- **Lucian UX/UI Prompt**（<https://lucianlabs.dev/uxui-prompt/>）：原型移植了其部分交互元素。元素代码为 MIT；每个移植组件文件/代码块首行保留了原版权注释；具体 ID、用途与适配见 `docs/05-UIUX与动效规范.md` 及各原型 `NOTES.md`。
- **Taste Skill 2.6**（<https://github.com/Leonxlnx/taste-skill>）：用于设计方向筛选、版式/动效与视觉走查流程；本包不随附其代码。
- **普通语言文案原则**：用于中文界面文案与错误信息写作；不随附代码。

## 原型数据与资产

- `prototype/shared/site.js` 中的「北仓 A 区」点云、机器人、障碍、路线、任务与历史回放全部由代码生成，是**模拟数据**，不是实机扫描、实测轨迹、真实视频或用户数据。
- 原型中的前视画面是对点云/场景的程序化示意，并标注「模拟视频」；未使用第三方照片或视频素材。
- 原型图标为手写/内联 SVG 或由各自作者提供，未使用未授权图标包。如后续引入 Lucide 等图标，请在对应目录补充其许可证（Lucide 为 ISC）。

## 文中提及但不随包分发的技术

ROS 2、Nav2、slam_toolbox、RTAB-Map、LiveKit、Keycloak、step-ca、Caddy、PostgreSQL、TimescaleDB、Valkey、SeaweedFS、Docker 等名称仅用于方案说明与选型对比；其许可证、商标与分发义务由实际部署时的对应项目决定。商业发布前需对照 `docs/03-云端后端-Docker.md` 与 `research/*/notes.md` 做许可证与 SBOM 审查；本说明不构成法律意见。

## 说明

本包是 v0.1 设计评审稿，不含生产构建产物（AppImage、APK、Docker 镜像）。如后续加入第三方代码/图片/字体，请在同一目录或对应原型目录补充来源、许可证与署名信息。


## 三端空壳构建链（2026-12-25 追加）

以下项目仅在 GitHub Actions 构建或作为构建产物的一部分使用；完整许可文本由对应项目发布页/仓库提供，发布二进制前应随发行包附带。

| 项目 | 用途 | 许可 / 链接 |
|---|---|---|
| AppImage type2-runtime | 被嵌入 arm64 车端 AppImage 的官方 runtime（从 `AppImage/type2-runtime` continuous release 下载） | MIT（© probonopd 等，LICENSE 文件）；<https://github.com/AppImage/type2-runtime> |
| AppImage appimagetool | CI 中生成 AppImage（不随产物发布） | MIT（© AppImage 作者，LICENSE 文件）；<https://github.com/AppImage/appimagetool> |
| Go | 编译车端/云端空壳，CI 工具链 | BSD-3-Clause；<https://go.dev/doc/license> |
| Kotlin / kotlinx | Android 空壳源码语言与 Gradle 插件 | Apache-2.0；<https://github.com/JetBrains/kotlin> |
| Jetpack Compose / AndroidX / Material Components | Android 空壳 UI 依赖（按 AAR 内的 NOTICE 保留） | Apache-2.0；<https://developer.android.com/jetpack/androidx> |
| Android Gradle Plugin / Gradle | CI 中的 Android 构建 | Apache-2.0（AGP）/ Apache-2.0（Gradle）；<https://developer.android.com/build> · <https://gradle.org/license/> |
| GitHub Actions | CI runner 与官方 action（checkout、setup-go、setup-java、setup-android、setup-gradle、upload/download-artifact、action-gh-release） | 各 action 仓库的 MIT 等许可；不进入发布二进制 |

云端空壳镜像为 `FROM scratch`，只包含自研静态 Go 二进制，不分发基础镜像中的第三方文件；车端 AppImage 为其自研 Go 静态二进制、shell 启动脚本与上述 MIT runtime 的组合。Android debug APK 包含 Kotlin 标准库与 Compose/AndroidX 的编译产物，发布前须按 release 流程随包附带相应 NOTICE（本轮仅做构建链空壳）。