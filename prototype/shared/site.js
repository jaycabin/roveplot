/* 巡野 ROVEPLOT · 共享演示场地「北仓 A 区」
 *
 * 这是高保真原型用的固定演示数据，不是实机扫描结果，也不是生产协议实现。
 * 坐标约定：
 *   - 地图坐标 (x, y) 单位米，x 向东，y 向北；z 为离地高度。地图为右手系、z 向上（REP-105 风格）。
 *   - 点云 positions 已经转换为 Three.js 的 Y-up 场景坐标：scene(x, elevation, mapY)。
 *   - 所有路径点是地图坐标 {x, y}；上屏时用 ROVE_SITE.util.toScene(x, y, z) 转换。
 * 点云颜色为线性 RGB（可直接喂给 THREE.BufferAttribute + vertexColors）。
 */
(function (root) {
  'use strict';

  // ---------- 基础工具 ----------
  function clamp(v, a, b) { return Math.min(b, Math.max(a, v)); }
  function lerp(a, b, t) { return a + (b - a) * t; }
  function mulberry32(seed) {
    let a = seed >>> 0;
    return function () {
      a |= 0; a = (a + 0x6D2B79F5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }
  function hexToSrgb(hex) {
    const h = hex.replace('#', '');
    return [parseInt(h.slice(0, 2), 16) / 255, parseInt(h.slice(2, 4), 16) / 255, parseInt(h.slice(4, 6), 16) / 255];
  }
  function srgbToLinear(c) { return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4); }
  function hexToLinear(hex) { return hexToSrgb(hex).map(srgbToLinear); }
  function mixLinear(a, b, t) { return [lerp(a[0], b[0], t), lerp(a[1], b[1], t), lerp(a[2], b[2], t)]; }
  function toScene(x, y, z) { return [x, z == null ? 0 : z, y]; } // Y-up

  // ---------- 路径工具 ----------
  function cumulative(points) {
    const cum = [0];
    for (let i = 1; i < points.length; i++) {
      cum.push(cum[i - 1] + Math.hypot(points[i].x - points[i - 1].x, points[i].y - points[i - 1].y));
    }
    return cum;
  }
  function pathLength(points) { return cumulative(points).slice(-1)[0] || 0; }
  function pointAtDistance(points, dist, cum) {
    const c = cum || cumulative(points);
    const total = c[c.length - 1];
    const d = clamp(dist, 0, total);
    let lo = 0, hi = c.length - 1;
    while (lo < hi - 1) { const mid = (lo + hi) >> 1; if (c[mid] <= d) lo = mid; else hi = mid; }
    const seg = c[hi] - c[lo] || 1e-9;
    const t = (d - c[lo]) / seg;
    const a = points[lo], b = points[hi];
    const dx = b.x - a.x, dy = b.y - a.y;
    return { x: lerp(a.x, b.x, t), y: lerp(a.y, b.y, t), yaw: Math.atan2(dy, dx), index: lo };
  }
  // 均匀 Catmull-Rom：曲线经过每个控制点，段数随段长变化，便于上屏平滑。
  function catmullRom(points, density) {
    const d = density || 14;
    const out = [];
    const n = points.length;
    for (let i = 0; i < n - 1; i++) {
      const p0 = points[Math.max(0, i - 1)], p1 = points[i], p2 = points[i + 1], p3 = points[Math.min(n - 1, i + 2)];
      const segLen = Math.hypot(p2.x - p1.x, p2.y - p1.y);
      const steps = Math.max(4, Math.round(segLen * d));
      for (let j = 0; j < steps; j++) {
        const t = j / steps, t2 = t * t, t3 = t2 * t;
        const x = 0.5 * ((2 * p1.x) + (-p0.x + p2.x) * t + (2 * p0.x - 5 * p1.x + 4 * p2.x - p3.x) * t2 + (-p0.x + 3 * p1.x - 3 * p2.x + p3.x) * t3);
        const y = 0.5 * ((2 * p1.y) + (-p0.y + p2.y) * t + (2 * p0.y - 5 * p1.y + 4 * p2.y - p3.y) * t2 + (-p0.y + 3 * p1.y - 3 * p2.y + p3.y) * t3);
        out.push({ x, y });
      }
    }
    out.push({ x: n === 1 ? points[0].x : points[n - 1].x, y: n === 1 ? points[0].y : points[n - 1].y });
    return out;
  }
  function pathDistanceAtNearest(points, target) {
    const c = cumulative(points);
    let best = { d: Infinity, i: 0 };
    for (let i = 0; i < points.length; i++) {
      const dd = (points[i].x - target.x) ** 2 + (points[i].y - target.y) ** 2;
      if (dd < best.d) best = { d: dd, i };
    }
    return c[best.i];
  }

  // ---------- 场地与路线 ----------
  const site = {
    id: 'north-warehouse-a',
    name: '北仓 A 区',
    subtitle: '一层 · 东侧巡检通道',
    frame: 'map',
    mapUpdatedSec: 12,
    bounds: { minX: 0, maxX: 20, minY: 0, maxY: 12, height: 3.4 },
    footprint: { length: 0.46, width: 0.38, radius: 0.31 }
  };

  const robot = {
    id: 'rover-01',
    name: '巡野 01',
    model: 'X1',
    batteryPct: 78,
    localizationM: 0.06,
    cruiseSpeed: 0.6,
    maxSpeed: 0.8,
    remoteMaxSpeed: 0.5,
    status: 'online'
  };

  const start = { x: 2.3, y: 2.9, yaw: 0.06 };
  const waypoints = [
    { id: 'wp-1', label: '1 号点', x: 5.8, y: 3.12 },
    { id: 'wp-2', label: '2 号点', x: 10.8, y: 3.4 },
    { id: 'wp-3', label: '3 号点', x: 12.0, y: 6.55 },
    { id: 'wp-4', label: '4 号点', x: 12.0, y: 9.25 }
  ];

  const plannedControl = [start, waypoints[0], waypoints[1], waypoints[2], waypoints[3]];
  const plannedPath = catmullRom(plannedControl, 16);

  const obstacle = {
    id: 'obs-01',
    kind: 'carton',
    label: '周转箱',
    note: '新移入通道 · 0.9 × 0.7 m',
    x: 8.55,
    y: 3.3,
    halfX: 0.55,
    halfY: 0.42,
    height: 1.0,
    radius: 0.66
  };

  // 在障碍前 1.1 m 处切入绕行线；切入前的路径与规划线完全重合。
  const switchPoint = { x: 7.42, y: 3.27 };
  const switchDistance = pathDistanceAtNearest(plannedPath, switchPoint);
  const switchActual = pointAtDistance(plannedPath, switchDistance);
  const rerouteControl = [
    { x: switchActual.x, y: switchActual.y },
    { x: 7.58, y: 2.42 },
    { x: 8.35, y: 1.92 },
    { x: 9.35, y: 1.82 },
    { x: 10.2, y: 2.26 },
    { x: 10.52, y: 2.88 },
    waypoints[1], waypoints[2], waypoints[3]
  ];
  const reroutePath = catmullRom(rerouteControl, 16);
  const plannedTotal = pathLength(plannedPath);
  const avoidanceLengthDelta = pathLength(reroutePath) - (plannedTotal - switchDistance);

  const avoidance = {
    obstacle: obstacle,
    triggerDistance: switchDistance,
    switchDistance: switchDistance,
    switchPoint: { x: switchActual.x, y: switchActual.y },
    reroutePath: reroutePath,
    replanDelaySec: 1.1,
    addedMeters: Math.max(0.1, avoidanceLengthDelta),
    clearanceM: 0.72
  };

  const pois = [
    { id: 'dock', label: '充电位', x: 2.55, y: 1.42, kind: 'dock' },
    { id: 'rack-a', label: 'A 区货架', x: 6.8, y: 9.55, kind: 'zone' },
    { id: 'rack-b', label: 'B 区货架', x: 16.2, y: 9.6, kind: 'zone' },
    { id: 'pump', label: '冷却泵房', x: 12.0, y: 11.45, kind: 'door' },
    { id: 'inspect', label: '待检区', x: 16.0, y: 1.75, kind: 'zone' },
    { id: 'entry', label: '入口', x: 1.2, y: 5.2, kind: 'door' }
  ];
  site.pois = pois;

  // 参考速度与时长（生产目标，非实测）。
  const mission = {
    id: 'msn-20261225-01',
    title: 'A 区夜班巡检',
    target: '冷却泵房',
    plannedDistanceM: Number(pathLength(plannedPath).toFixed(1)),
    cruiseSpeed: robot.cruiseSpeed,
    etaSec: Math.round(pathLength(plannedPath) / robot.cruiseSpeed)
  };

  // ---------- 点云生成 ----------
  const BASE = {
    floor: hexToLinear('#4d7767'),
    bone: hexToLinear('#f2ecdc'),
    dim: hexToLinear('#2b3932'),
    amber: hexToLinear('#e7b45c'),
    amberLight: hexToLinear('#f3d9a4')
  };

  function buildClouds() {
    const rand = mulberry32(0x5eed2026);
    const pos = [], col = [];
    function add(x, y, z, k, jitter) {
      const j = jitter == null ? 0.06 : jitter;
      const kk = clamp(k + (rand() - 0.5) * j, 0, 1);
      const c = mixLinear(BASE.floor, BASE.bone, kk);
      pos.push(x, z, y); // Three.js Y-up
      col.push(c[0], c[1], c[2]);
    }
    function addBoxPoints(x0, y0, x1, y1, z0, z1, count, kBase, kRange) {
      const dx = x1 - x0, dy = y1 - y0, dz = z1 - z0;
      const areaTop = dx * dy, areaFront = dx * dz, areaSide = dy * dz;
      const total = areaTop + areaFront + areaSide * 2;
      for (let i = 0; i < count; i++) {
        const pick = rand() * 2; // 顶部与四个立面
        let x = x0 + rand() * dx, y = y0 + rand() * dy, z = z0 + rand() * dz;
        if (pick < 1) { // top + front/back + sides weights
          const r = rand() * total;
          if (r < areaTop) { z = z1; }
          else if (r < areaTop + areaFront) { y = y1; }
          else if (r < areaTop + areaFront + areaSide) { x = x0; }
          else { x = x1; }
        } else {
          z = z1;
        }
        // 让顶面和边缘更亮一点
        const edge = z > z1 - 0.02 ? 0.12 : 0;
        add(x, y, z, clamp(kBase + edge + (z - z0) / Math.max(0.2, dz) * (kRange || 0.18) * 0.35, 0, 1), 0.1);
      }
    }
    function addCylinder(x, y, r, z0, z1, count, kBase) {
      for (let i = 0; i < count; i++) {
        const a = rand() * Math.PI * 2;
        const z = z0 + rand() * (z1 - z0);
        add(x + Math.cos(a) * r, y + Math.sin(a) * r, z, kBase + z / z1 * 0.28, 0.12);
      }
    }
    function addWall(x0, y0, x1, y1, count, kBase) {
      const len = Math.hypot(x1 - x0, y1 - y0);
      const zMax = site.bounds.height;
      for (let i = 0; i < count; i++) {
        const t = rand();
        const z = rand() < 0.13 ? 0.04 : rand() * zMax;
        add(lerp(x0, x1, t) + (rand() - 0.5) * 0.025, lerp(y0, y1, t) + (rand() - 0.5) * 0.025, z,
          0.2 + 0.55 * (z / zMax) + (rand() - 0.5) * 0.14 + (len < 1 ? 0.05 : 0), 0.08);
      }
    }

    // 地面：稀疏低亮度，点云只提示可通行平面
    for (let i = 0; i < 4600; i++) {
      add(0.15 + rand() * 19.7, 0.15 + rand() * 11.7, 0.015 + rand() * 0.02, 0.02 + rand() * 0.15, 0.06);
    }

    // 外墙：北墙留出冷却泵房门洞
    addWall(0, 0, 20, 0, 2100, 0.3);
    addWall(0, 12, 0, 0, 1400, 0.3);
    addWall(20, 0, 20, 12, 1400, 0.3);
    addWall(0, 12, 11.15, 12, 1100, 0.3);
    addWall(12.85, 12, 20, 12, 900, 0.3);
    // 门框
    for (let i = 0; i < 160; i++) {
      const t = rand();
      if (i < 80) add(11.15 + (rand() - 0.5) * 0.05, 12 + (rand() - 0.5) * 0.04, 0.05 + t * 3.1, 0.45 + t * 0.35, 0.08);
      else add(12.85 + (rand() - 0.5) * 0.05, 12 + (rand() - 0.5) * 0.04, 0.05 + t * 3.1, 0.45 + t * 0.35, 0.08);
    }

    // 北侧两组货架 + 箱体
    const rackRuns = [{ x0: 3.3, x1: 10.4 }, { x0: 13.5, x1: 18.7 }];
    rackRuns.forEach(function (run) {
      const y0 = 8.75, y1 = 10.65, zTop = 2.75;
      const bays = 4;
      const bw = (run.x1 - run.x0) / bays;
      for (let b = 0; b <= bays; b++) {
        const x = run.x0 + b * bw;
        // 立柱与横梁
        for (let i = 0; i < 150; i++) add(x + (rand() - 0.5) * 0.05, y0 + (rand() - 0.5) * 0.05, rand() * zTop, 0.55 + rand() * 0.28, 0.08);
        for (let i = 0; i < 90; i++) add(x + (rand() - 0.5) * 0.05, y1 + (rand() - 0.5) * 0.05, rand() * zTop, 0.6 + rand() * 0.26, 0.08);
        if (b < bays) {
          const levels = [0.18, 1.02, 1.86, 2.68];
          levels.forEach(function (zL) {
            for (let i = 0; i < 110; i++) add(x + rand() * bw, y0 + rand() * (y1 - y0), zL + (rand() - 0.5) * 0.035, 0.6 + rand() * 0.3, 0.08);
          });
        }
      }
      // 每一层的箱体/托盘货物（随机留空）
      const shelves = [{ z: 0.22, h: 0.62 }, { z: 1.06, h: 0.62 }, { z: 1.9, h: 0.6 }];
      shelves.forEach(function (sh, li) {
        for (let b = 0; b < bays; b++) {
          if (rand() < 0.12) continue;
          const x0 = run.x0 + b * bw + 0.16 + rand() * 0.25;
          const x1 = Math.min(run.x0 + (b + 1) * bw - 0.14, x0 + 0.75 + rand() * 0.8);
          const y0b = y0 + 0.12 + rand() * 0.22;
          const y1b = Math.min(y1 - 0.08, y0b + 0.72 + rand() * 0.35);
          const h = sh.h * (0.62 + rand() * 0.38);
          const cnt = li === 0 ? 190 : 230;
          addBoxPoints(x0, y0b, x1, y1b, sh.z, sh.z + h, cnt, 0.53 + rand() * 0.18, 0.32);
        }
      });
    });

    // 南侧待检区：低矮箱体
    addBoxPoints(14.2, 0.55, 15.35, 1.35, 0.04, 0.68, 360, 0.34, 0.25);
    addBoxPoints(15.6, 0.5, 16.6, 1.3, 0.04, 0.88, 420, 0.36, 0.26);
    addBoxPoints(16.85, 0.62, 17.8, 1.25, 0.04, 0.54, 300, 0.32, 0.24);
    // 西侧靠墙托盘
    addBoxPoints(0.45, 3.8, 1.1, 4.8, 0.04, 0.48, 240, 0.3, 0.22);

    // 四根立柱
    addCylinder(4.1, 6.35, 0.27, 0.0, 3.4, 420, 0.38);
    addCylinder(8.2, 6.35, 0.27, 0.0, 3.4, 420, 0.38);
    addCylinder(16.4, 6.2, 0.27, 0.0, 3.4, 420, 0.38);
    addCylinder(18.7, 2.85, 0.27, 0.0, 3.4, 420, 0.38);

    // 充电位地台，低矮箱体和线缆轮廓
    addBoxPoints(1.9, 1.02, 3.05, 1.78, 0.03, 0.13, 280, 0.42, 0.22);
    for (let i = 0; i < 60; i++) add(1.95 + rand() * 1.1, 0.86 + rand() * 0.14, 0.03 + rand() * 0.03, 0.5, 0.08);

    // 顶部钢梁，稀疏给出空间高度
    const beams = [1.2, 3.6, 6.0, 8.4, 10.8];
    beams.forEach(function (y) {
      for (let i = 0; i < 190; i++) add(0.2 + rand() * 19.6, y + (rand() - 0.5) * 0.09, 3.34 + (rand() - 0.5) * 0.08, 0.7 + rand() * 0.28, 0.08);
    });

    // 动态障碍物单独成云，检测到后才显示为琥珀色
    const oPos = [], oCol = [];
    function addObs(x, y, z) {
      const k = clamp(0.04 + (z / obstacle.height) * 0.62 + (rand() - 0.5) * 0.24, 0, 1);
      const c = mixLinear(BASE.amber, BASE.amberLight, k);
      oPos.push(x, z, y); oCol.push(c[0], c[1], c[2]);
    }
    for (let i = 0; i < 1200; i++) {
      const x0 = obstacle.x - obstacle.halfX, x1 = obstacle.x + obstacle.halfX;
      const y0 = obstacle.y - obstacle.halfY, y1 = obstacle.y + obstacle.halfY;
      const face = rand();
      let x, y, z;
      if (face < 0.32) { // 顶面
        x = lerp(x0, x1, rand()); y = lerp(y0, y1, rand()); z = obstacle.height;
      } else if (face < 0.58) { // 南立面
        x = lerp(x0, x1, rand()); y = y0; z = rand() * obstacle.height;
      } else if (face < 0.84) { // 北立面
        x = lerp(x0, x1, rand()); y = y1; z = rand() * obstacle.height;
      } else if (face < 0.92) {
        x = x0; y = lerp(y0, y1, rand()); z = rand() * obstacle.height;
      } else {
        x = x1; y = lerp(y0, y1, rand()); z = rand() * obstacle.height;
      }
      addObs(x, y, z);
    }
    for (let i = 0; i < 28; i++) addObs(lerp(obstacle.x - 1.6, obstacle.x - 0.6, rand()), lerp(obstacle.y - 0.8, obstacle.y + 0.8, rand()), 0.02 + rand() * 0.05);

    return {
      positions: new Float32Array(pos),
      colors: new Float32Array(col),
      count: pos.length / 3,
      obstacle: {
        positions: new Float32Array(oPos),
        colors: new Float32Array(oCol),
        count: oPos.length / 3
      }
    };
  }

  const pointCloud = buildClouds();

  // ---------- 可选的模拟器：供移动端和云端原型共用 ----------
  class RoveSim {
    constructor(siteData, options) {
      this.site = siteData;
      this.options = Object.assign({ speed: 0.6, timeScale: 1.6, replanDelaySec: 1.1, avoidObstacle: true }, options || {});
      this._planned = null;
      this._reroute = null;
      this.reset();
    }
    reset() {
      this._plannedCum = cumulative(this.site.plannedPath);
      this._rerouteCum = cumulative(this.site.avoidance.reroutePath);
      this.phase = 'idle';
      this.paused = false;
      this.estop = false;
      this.elapsedSim = 0;
      this.distance = 0;
      this.trajectory = [{ x: this.site.start.x, y: this.site.start.y }];
      this.events = [];
      this.obstacleVisible = false;
      this.replanning = false;
      this.replanTimer = 0;
      this.avoided = false;
      this.pose = { x: this.site.start.x, y: this.site.start.y, yaw: this.site.start.yaw || 0 };
      this.track = 'planned';
      this.s = 0;
      this.nextWaypointIndex = 0;
      this._phaseBeforeEstop = null;
      this._lastTrail = { x: this.pose.x, y: this.pose.y };
      return this;
    }
    start() {
      if (this.phase === 'arrived') this.reset();
      if (this.phase === 'estopped') this.releaseEstop();
      this.phase = 'running';
      this.paused = false;
      this.estop = false;
      this._pushEvent('mission_started', '开始循迹', this.site.mission.title);
      return this;
    }
    pause() { if (!this.paused && this.phase !== 'arrived' && this.phase !== 'idle') { this.paused = true; this._pushEvent('paused', '已暂停', '车端保持当前位置'); } return this; }
    resume() { if (this.paused) { this.paused = false; this._pushEvent('resumed', '继续循迹', ''); } return this; }
    estopNow() {
      if (this.estop) return this;
      this._phaseBeforeEstop = this.phase;
      this.estop = true;
      this.phase = 'estopped';
      this._pushEvent('estopped', '已紧急停止', '车端与云端均停止运动指令');
      return this;
    }
    releaseEstop() {
      if (!this.estop) return this;
      this.estop = false;
      this.phase = this._phaseBeforeEstop || 'paused';
      this.paused = true;
      this._phaseBeforeEstop = null;
      this._pushEvent('estop_released', '急停已解除', '仍保持暂停，确认后继续');
      return this;
    }
    setSpeed(speed) { this.options.speed = speed; return this; }
    setTimeScale(x) { this.options.timeScale = x; return this; }
    _pushEvent(kind, label, detail) {
      this.events.push({ kind: kind, label: label, detail: detail || '', at: this.elapsedSim, distance: this.distance, obstacle: this.obstacleVisible });
    }
    _track() {
      return {
        points: this.track === 'planned' ? this.site.plannedPath : this.site.avoidance.reroutePath,
        cum: this.track === 'planned' ? this._plannedCum : this._rerouteCum
      };
    }
    get totalDistance() {
      if (this.obstacleVisible || this.track === 'reroute' || this.phase === 'replanning') {
        return this.site.avoidance.triggerDistance + pathLength(this.site.avoidance.reroutePath);
      }
      return pathLength(this.site.plannedPath);
    }
    get remaining() { return Math.max(0, this.totalDistance - this.distance); }
    get progress() { return this.totalDistance ? clamp(this.distance / this.totalDistance, 0, 1) : 0; }
    get routePhase() {
      if (this.phase === 'arrived') return 'arrived';
      if (this.phase === 'replanning') return 'replanning';
      if (this.track === 'reroute') return this.avoided ? 'rerouted' : 'rerouting';
      if (this.obstacleVisible) return 'avoiding';
      return 'following';
    }
    update(dt) {
      if (this.phase === 'idle' || this.phase === 'arrived' || this.paused || this.estop) return this;
      const simDt = Math.max(0, Math.min(0.1, dt)) * this.options.timeScale;
      this.elapsedSim += simDt;
      if (this.phase === 'replanning' || this.replanning) {
        this.replanTimer -= simDt;
        if (this.replanTimer <= 0) {
          this.replanning = false;
          this.phase = 'running';
          this.track = 'reroute';
          this.s = 0;
          this.avoided = false;
          this._pushEvent('replan_ready', '已生成绕行路线', '绕行 +' + this.site.avoidance.addedMeters.toFixed(1) + ' m');
          this._pushEvent('reroute_started', '开始绕行', '保持 0.6 m/s，注意动态障碍');
        }
        return this;
      }
      let budget = this.options.speed * simDt;
      let guard = 0;
      while (budget > 0 && this.phase === 'running' && guard++ < 60) {
        const tr = this._track();
        const total = tr.cum[tr.cum.length - 1];
        if (this.track === 'planned' && this.options.avoidObstacle && !this.obstacleVisible && this.s + budget >= this.site.avoidance.triggerDistance) {
          const stepToTrigger = Math.max(0, this.site.avoidance.triggerDistance - this.s);
          this.distance += stepToTrigger;
          this.s = this.site.avoidance.triggerDistance;
          budget -= stepToTrigger;
          const p = pointAtDistance(tr.points, this.s, tr.cum);
          this.pose = { x: p.x, y: p.y, yaw: p.yaw };
          this._commitTrajectory();
          this.obstacleVisible = true;
          this.replanning = true;
          this.replanTimer = this.options.replanDelaySec;
          this.phase = 'replanning';
          this._pushEvent('obstacle_detected', '前方发现障碍', this.site.avoidance.obstacle.label + ' · 已停车');
          break;
        }
        const left = total - this.s;
        if (budget < left) {
          this._advanceBy(budget, tr);
          budget = 0;
        } else {
          this._advanceBy(left, tr);
          budget -= left;
          if (this.track === 'planned' && this.options.avoidObstacle && !this.obstacleVisible) {
            // 极端情况：规划线太短或 triggerDistance 超尾，直接切换到绕行
            this.obstacleVisible = true;
            this.replanning = true;
            this.replanTimer = this.options.replanDelaySec;
            this.phase = 'replanning';
            break;
          }
          this.phase = 'arrived';
          this._commitTrajectory();
          this._pushEvent('arrived', '已到达', '终点 · 冷却泵房');
          break;
        }
      }
      return this;
    }
    _advanceBy(step, tr) {
      if (step <= 0) return;
      this.s = Math.min(tr.cum[tr.cum.length - 1], this.s + step);
      this.distance += step;
      const p = pointAtDistance(tr.points, this.s, tr.cum);
      this.pose = { x: p.x, y: p.y, yaw: p.yaw };
      // 航点到达：进入 0.55 m 半径即算经过
      while (this.nextWaypointIndex < this.site.waypoints.length && this.track !== 'planned') {
        const wp = this.site.waypoints[this.nextWaypointIndex];
        if (Math.hypot(this.pose.x - wp.x, this.pose.y - wp.y) <= 0.6) {
          this._pushEvent('waypoint_reached', wp.label + ' 已通过', '');
          this.nextWaypointIndex++;
        } else break;
      }
      if (this.track === 'planned') {
        while (this.nextWaypointIndex < this.site.waypoints.length) {
          const wp = this.site.waypoints[this.nextWaypointIndex];
          if (Math.hypot(this.pose.x - wp.x, this.pose.y - wp.y) <= 0.6) {
            this._pushEvent('waypoint_reached', wp.label + ' 已通过', '');
            this.nextWaypointIndex++;
          } else break;
        }
      }
      if (this.track === 'reroute' && !this.avoided) {
        const ob = this.site.avoidance.obstacle;
        if (Math.hypot(this.pose.x - ob.x, this.pose.y - ob.y) > ob.radius + 1.35) {
          this.avoided = true;
          this._pushEvent('avoided', '已避让，恢复循迹', '继续前往 ' + (this.site.waypoints[this.nextWaypointIndex] ? this.site.waypoints[this.nextWaypointIndex].label : '终点'));
        }
      }
      this._commitTrajectory();
    }
    _commitTrajectory() {
      if (Math.hypot(this.pose.x - this._lastTrail.x, this.pose.y - this._lastTrail.y) >= 0.12) {
        this.trajectory.push({ x: this.pose.x, y: this.pose.y });
        this._lastTrail = { x: this.pose.x, y: this.pose.y };
      }
    }
  }

  // 历史任务：离线跑两条路线，生成回放轨迹（不是实测录像）。
  function buildHistory() {
    const out = [];
    const simSite = { start: start, plannedPath: plannedPath, avoidance: avoidance, waypoints: waypoints, mission: mission };
    const a = new RoveSim(simSite, { timeScale: 1, speed: 0.6 });
    a.start();
    let guard = 0;
    while (a.phase !== 'arrived' && guard++ < 5000) a.update(0.05 / 1);
    out.push({
      id: 'msn-20261224-03', title: 'A 区夜班巡检', target: '冷却泵房',
      startedAt: '2026-12-24T16:20:00+08:00', durationSec: Number(a.elapsedSim.toFixed(1)),
      distanceM: Number(a.distance.toFixed(1)), avoidCount: 1, waypointsPassed: a.nextWaypointIndex,
      trajectory: a.trajectory.map(function (p) { return { x: Number(p.x.toFixed(3)), y: Number(p.y.toFixed(3)) }; }),
      events: a.events.map(function (e) { return { kind: e.kind, label: e.label, detail: e.detail, at: Number(e.at.toFixed(2)) }; })
    });
    const b = new RoveSim(simSite, { timeScale: 1, speed: 0.5, avoidObstacle: false });
    b.start();
    guard = 0;
    while (b.phase !== 'arrived' && guard++ < 5000) b.update(0.05 / 1);
    out.push({
      id: 'msn-20261223-01', title: 'A 区补检 · 低速', target: '冷却泵房',
      startedAt: '2026-12-23T09:42:00+08:00', durationSec: Number(b.elapsedSim.toFixed(1)),
      distanceM: Number(b.distance.toFixed(1)), avoidCount: 0, waypointsPassed: b.nextWaypointIndex,
      trajectory: b.trajectory.map(function (p) { return { x: Number(p.x.toFixed(3)), y: Number(p.y.toFixed(3)) }; }),
      events: b.events.map(function (e) { return { kind: e.kind, label: e.label, detail: e.detail, at: Number(e.at.toFixed(2)) }; })
    });
    return out;
  }
  const history = buildHistory();

  const SITE = {
    site: site,
    robot: robot,
    start: start,
    waypoints: waypoints,
    plannedPath: plannedPath,
    avoidance: avoidance,
    mission: mission,
    pois: pois,
    history: history,
    pointCloud: pointCloud,
    RoveSim: RoveSim,
    util: {
      clamp: clamp,
      lerp: lerp,
      pathLength: pathLength,
      cumulative: cumulative,
      pointAtDistance: pointAtDistance,
      catmullRom: catmullRom,
      toScene: toScene,
      hexToLinear: hexToLinear,
      colors: { pointHi: '#f2ecdc', pointLo: '#4d7767', orange: '#ff6b3d', sky: '#8ab9d9', mint: '#98e3be', amber: '#e7b45c', red: '#ff625b', bone: '#e9e2d0' }
    }
  };
  site.mission = mission;
  root.ROVE_SITE = SITE;
  root.RoveSim = RoveSim;
  if (typeof module !== 'undefined' && module.exports) module.exports = SITE;
})(typeof window !== 'undefined' ? window : globalThis);
