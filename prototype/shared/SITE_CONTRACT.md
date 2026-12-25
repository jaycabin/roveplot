# 共享演示场地与 3D 底座约定

本目录是 lead 维护的共享资产，**移动端与云端原型都只读、不要改这里**。需要新增的代码放到各自目录。

## 文件

- `tokens.css`：颜色、字阶、圆角、动效令牌，以及 `--ux-*` Lucian 桥接。移动端与云端都从 `../shared/tokens.css` 引入。
- `fonts/`：本地字体（Noto Sans SC、Instrument Sans、IBM Plex Mono）与 OFL 文本。不要从 CDN 取字体。
- `three.iife.js`：Three.js r180 + OrbitControls 的 IIFE 打包，普通 `<script>` 引入后得到 `window.THREE` 和 `window.OrbitControls`。不是 ES module，`file://` 可直接打开。约 700 KB。
- `site.js`：固定演示场地「北仓 A 区」、点云数据与可选模拟器 `RoveSim`。普通脚本，引入后得到 `window.ROVE_SITE`、`window.RoveSim`。

## 引入顺序

```html
<link rel="stylesheet" href="../shared/tokens.css">
<script src="../shared/three.iife.js"></script>
<script src="../shared/site.js"></script>
```

页面里所有 UI 都放在一个带 `.rp-app` 的根元素内，默认夜间主题；在 `<html>` 上设置 `data-theme="light"` 切到日光主题。地图画布永远保持深色「光学舱」，不要跟随主题变浅。

## 坐标与点云

- 地图坐标 `{x, y}`：米，x 向东、y 向北；高度 `z` 向上。地图范围 `bounds = {minX:0,maxX:20,minY:0,maxY:12,height:3.4}`。
- 点云 `ROVE_SITE.pointCloud.positions` 是 `Float32Array`，已经是 Three.js 的 **Y-up** 场景坐标：`scene(x, elevation, mapY)`。直接 `new THREE.BufferAttribute(positions, 3)` 即可。
- 点云颜色 `pointCloud.colors` 是线性 RGB 的 `Float32Array(3n)`，可直接配 `THREE.PointsMaterial({ vertexColors: true, size: ... })`。颜色从矿绿 `#4d7767` 过渡到暖骨白 `#f2ecdc`，地面更暗，高处/货架更亮。
- 动态障碍物单独成云：`pointCloud.obstacle.positions/colors/count`，为琥珀色。检测到障碍前不要显示；触发后可用淡入/显现动效。障碍物属性在 `ROVE_SITE.avoidance.obstacle`（中心、半长宽、高、半径、标签）。
- 转换路线点：`ROVE_SITE.util.toScene(p.x, p.y, 0)` 返回 `[x, 0, y]`。
- 点云约 26,700 个基础点 + 1,228 个障碍点。移动端请使用 `sizeAttenuation` 合理的点大小（约 0.03–0.055 m），不要逐点建 mesh。
- 演示场地不是实机扫描；界面与说明中要保留「原型 · 模拟数据」标识。不要宣称是实机点云或真实算法输出。

## 路线与模拟数据

- `ROVE_SITE.start`：起点 `{x:2.3, y:2.9, yaw}`。
- `ROVE_SITE.waypoints`：4 个航点，`{id,label,x,y}`，坐标合法、均能通过。
- `ROVE_SITE.plannedPath`：从起点经过 4 个航点的平滑折线（地图坐标数组）。总长约 14.75 m。
- `ROVE_SITE.avoidance`：
  - `obstacle`：位于 `(8.55, 3.30)` 的周转箱（约 1.1 × 0.84 m，半径 0.66 m）。
  - `triggerDistance` / `switchDistance`：沿计划线约 5.09 m 处，机器人在这里发现障碍并停车，之后原地重规划。
  - `switchPoint`：绕行线起点。
  - `reroutePath`：从 `switchPoint` 经南侧绕行、再经过 2/3/4 号点到达终点的平滑折线，约 11.02 m。
  - `addedMeters`：绕行增加约 1.35 m；`replanDelaySec`：1.1 s；`clearanceM`。
- `ROVE_SITE.history`：两条历史任务（含轨迹、事件、时长、距离），用于行程/回放。第一条含避障，第二条无避障。
- `ROVE_SITE.mission`：`title`「A 区夜班巡检」、`target`「冷却泵房」、`plannedDistanceM`、`cruiseSpeed` 0.6、`etaSec`。
- `ROVE_SITE.robot`：`name`「巡野 01」、`model` X1、电量 78%、定位误差 0.06 m、巡航 0.6 m/s、本地最大 0.8 m/s、云端遥控上限 0.5 m/s。
- `ROVE_SITE.pois`：充电位、A/B 区货架、冷却泵房、待检区、入口等标注。
- 速度 0.6 m/s 下约 28 s 完成；原型可以把模拟时间倍率设为 1.6×（默认），但必须在页面上保留「演示加速」或「模拟数据」之类的标识，不能让观者以为是实机实时性能。

### 使用共享模拟器（推荐）

```js
const sim = new RoveSim(ROVE_SITE, { speed: 0.6, timeScale: 1.6 });
sim.start();
// 每帧（或 setInterval）调用：
sim.update(dtSeconds);
// 读取：
sim.pose // {x, y, yaw}
sim.trajectory // [{x, y}, ...] 已走轨迹（地图坐标）
sim.phase // idle | running | replanning | paused | estopped | arrived
sim.routePhase // following | avoiding | replanning | rerouting | rerouted | arrived
sim.track // planned | reroute
sim.obstacleVisible // 是否已发现障碍
sim.elapsedSim // 模拟任务时间（秒）
sim.distance / sim.totalDistance / sim.remaining / sim.progress
sim.nextWaypointIndex // 下一个尚未通过的航点索引
sim.events // [{kind,label,detail,at,distance}]，含 obstacle_detected / replan_ready / avoided / waypoint_reached / arrived / estopped 等
```
- `sim.pause()` / `sim.resume()`；`sim.estopNow()` 立即急停；`sim.releaseEstop()` 解除并进入暂停，需再 `resume()` 才继续。E-stop 是安全演示，不要用动画延迟它。
- 模拟器只是在演示数据上插值，不代表真实 Nav2 规划。原型里不要把它包装成“已验证的规划算法”。
- 若不需要模拟器，也可只使用 `plannedPath`、`reroutePath`、`avoidance`、`history` 数据自己实现运动与切换；状态语义保持一致。

## 3D 实现提示

- 场景 Y-up，地图地面在 `y=0`。建议相机初始在场地西南上方看向中心，允许拖拽环绕 / 双指缩放；俯视切换可改为近似正交或高角度透视。
- 轨迹/路线不要用 `Line` 直接追求粗线宽（WebGL 多数平台限定 1px）。用 `TubeGeometry`、挤出扁平带、实例化小圆柱或叠加线；至少保证在手机 3x DPR 上可读。这个属于 UI 设计自由度，但颜色语义必须一致：
  - 计划路线：蓝图蓝 `--rp-map-sky`，虚线或细线；
  - 已走轨迹：骨白 `--rp-map-bone`，实线；回放播放头/当前段可用橙；
  - 机器人/当前位姿：橙 `--rp-map-orange`，带朝向；
  - 障碍/注意：琥珀 `--rp-map-amber`；
  - 急停/危险：红 `--rp-map-red`；
  - 正常/在线：薄荷绿 `--rp-map-mint`。
- 选点模式关闭旋转拖拽，tap 命中地面或点云后投影到 `y=0`，限制在场地内，并检查与障碍/墙体/货架的最小间距（原型可用近似半径）；不可通行点要明确拒绝并说明原因，不要静默忽略。浏览模式下可以旋转/缩放但不添加点。
- 俯视/仰视、浅色主题下，地图画布的背景仍是 `--rp-map-bg`，点云仍用固定深色画布上的暖色。若需要切换点云密度，使用 Three.js 的 drawRange 或抽稀数据，不要重建很多次。
- 点云显现、路线绘制、重规划、轨迹增长的动效各自只做一次；`prefers-reduced-motion: reduce` 或设置 `document.documentElement.classList.add('rp-reduce-motion')` 时直接显示终态。

## 截图自检

```sh
node roveplot/tools/shot.cjs --url roveplot/prototype/mobile/index.html --out roveplot/shots/check-mobile.png --w 412 --h 915 --mobile --wait 2500
node roveplot/tools/shot.cjs --url roveplot/prototype/console/index.html --out roveplot/shots/check-console.png --w 1440 --h 900 --wait 2500
```
`--js` 可以在截图前执行一段 JS 来切到特定状态，例如 `--js "document.querySelector('[data-tab=map]').click()"`。工具会打印 console errors / page errors 和画布尺寸；有错误退出码为 1。
