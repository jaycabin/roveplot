/* 巡野 ROVEPLOT · 3D 光学舱地图场景
 * 使用共享 ../shared/three.iife.js（THREE + OrbitControls）与 ../shared/site.js（ROVE_SITE）。
 * 仅负责点云/路径/机器人/标记的 Three.js 渲染与相机/指针拾取；任务逻辑在 app.js。
 * 设计约束：DPR 上限 2；路线用扁平带（Mesh）而非 1px WebGL Line；点云约 2.7 万点；
 * 选点模式禁用旋转；地图画布在两种主题下都保持深色；动效可被 reduced-motion 关闭。
 */
(function () {
  'use strict';

  const T = window.THREE;
  const SITE = window.ROVE_SITE;
  const U = SITE.util;
  const C = U.colors;

  const MAP_BG = 0x070c0a;
  const FOV = 36;
  const TARGET = { x: 10, y: 0.45, z: 6 };
  const DEFAULT_DIR = { x: -0.40, y: 0.80, z: -0.62 };
  const TOP_DIR = { x: 0, y: 1, z: -0.14 };

  function clamp(v, a, b) { return Math.min(b, Math.max(a, v)); }
  function easeOutCubic(t) { return 1 - Math.pow(1 - t, 3); }
  function nowMs() { return performance.now(); }

  function reduced() {
    try {
      return window.matchMedia('(prefers-reduced-motion: reduce)').matches ||
        document.documentElement.classList.contains('rp-reduce-motion');
    } catch (e) { return false; }
  }

  /* ---------- 点精灵纹素：圆点而不是方块 ---------- */
  let dotTexture = null;
  function getDotTexture() {
    if (dotTexture) return dotTexture;
    const c = document.createElement('canvas');
    c.width = c.height = 64;
    const g = c.getContext('2d');
    if (!g) return null;
    const grad = g.createRadialGradient(32, 32, 0, 32, 32, 32);
    grad.addColorStop(0, 'rgba(255,255,255,1)');
    grad.addColorStop(0.52, 'rgba(255,255,255,1)');
    grad.addColorStop(0.8, 'rgba(255,255,255,0.55)');
    grad.addColorStop(1, 'rgba(255,255,255,0)');
    g.fillStyle = grad;
    g.fillRect(0, 0, 64, 64);
    dotTexture = new T.CanvasTexture(c);
    dotTexture.minFilter = T.LinearFilter;
    dotTexture.magFilter = T.LinearFilter;
    dotTexture.generateMipmaps = false;
    dotTexture.needsUpdate = true;
    return dotTexture;
  }

  /* ---------- 路径采样 ---------- */
  function samplePath(points, step) {
    if (!points || points.length < 2) return [];
    const cum = U.cumulative(points);
    const total = cum[cum.length - 1];
    const n = Math.max(2, Math.ceil(total / (step || 0.1)) + 1);
    const out = [];
    for (let i = 0; i < n; i++) {
      const p = U.pointAtDistance(points, total * (i / (n - 1)), cum);
      out.push({ x: p.x, y: p.y });
    }
    return out;
  }

  function dashes(points, dashLen, gapLen) {
    if (!points || points.length < 2) return [];
    const cum = U.cumulative(points);
    const total = cum[cum.length - 1];
    const out = [];
    let d = 0;
    while (d < total - 0.02) {
      const d0 = d;
      const d1 = Math.min(total, d + dashLen);
      const seg = [];
      const segLen = d1 - d0;
      const n = Math.max(2, Math.ceil(segLen / 0.12) + 1);
      for (let i = 0; i < n; i++) {
        const p = U.pointAtDistance(points, d0 + segLen * (i / (n - 1)), cum);
        seg.push({ x: p.x, y: p.y });
      }
      if (seg.length >= 2) out.push(seg);
      d += dashLen + gapLen;
    }
    return out;
  }

  /* ---------- 扁平带（避免 1px Line，也是路线可读性的关键） ---------- */
  function ribbonGeometry(polylines, width, y) {
    const half = width * 0.5;
    const pos = [];
    for (let k = 0; k < polylines.length; k++) {
      const pts = polylines[k];
      if (!pts || pts.length < 2) continue;
      const n = pts.length;
      const norms = new Array(n);
      for (let i = 0; i < n; i++) {
        const a = pts[Math.max(0, i - 1)];
        const b = pts[Math.min(n - 1, i + 1)];
        let dx = b.x - a.x;
        let dy = b.y - a.y;
        const l = Math.hypot(dx, dy) || 1;
        dx /= l; dy /= l;
        norms[i] = { x: -dy, y: dx };
      }
      for (let i = 0; i < n - 1; i++) {
        const a = pts[i], b = pts[i + 1];
        const na = norms[i], nb = norms[i + 1];
        const aLx = a.x + na.x * half, aLz = a.y + na.y * half;
        const aRx = a.x - na.x * half, aRz = a.y - na.y * half;
        const bLx = b.x + nb.x * half, bLz = b.y + nb.y * half;
        const bRx = b.x - nb.x * half, bRz = b.y - nb.y * half;
        // aL, aR, bL / bR, aR, bL
        pos.push(aLx, y, aLz, aRx, y, aRz, bLx, y, bLz);
        pos.push(bRx, y, bRz, aRx, y, aRz, bLx, y, bLz);
      }
    }
    const g = new T.BufferGeometry();
    g.setAttribute('position', new T.Float32BufferAttribute(pos, 3));
    return g;
  }

  function flatRibbonMaterial(color, opacity, extra) {
    return new T.MeshBasicMaterial(Object.assign({
      color: new T.Color(color),
      transparent: true,
      opacity: opacity,
      depthWrite: false,
      side: T.DoubleSide,
      toneMapped: false
    }, extra || {}));
  }

  /* ---------- 场景 ---------- */
  class Scene {
    constructor(canvas, overlay, options) {
      if (!T || !SITE) throw new Error('Three.js 或共享场地数据未加载');
      this.canvas = canvas;
      this.overlay = overlay || null;
      this.opts = options || {};
      this.interactive = this.opts.interactive !== false;
      this.labelMode = this.opts.labelMode || 'map';
      this.onTap = typeof this.opts.onTap === 'function' ? this.opts.onTap : null;
      this.isReduced = typeof this.opts.isReduced === 'function' ? this.opts.isReduced : reduced;

      this.W = 0; this.H = 0; this.dpr = 1;
      this.mode = '3d';
      this.selecting = false;
      this.ready = false;
      this.band = { top: 0, bottom: 0 };
      this.bandSet = false;
      this.dir = new T.Vector3(DEFAULT_DIR.x, DEFAULT_DIR.y, DEFAULT_DIR.z).normalize();
      this.target = new T.Vector3(TARGET.x, TARGET.y, TARGET.z);
      this.fitDist = 40;
      this._camAnim = null;
      this.revealStart = 0;
      this.revealed = false;
      this._raf = 0;
      this._disposed = false;

      this._tmpV = new T.Vector3();
      this._tmpV2 = new T.Vector3();
      this._ray = new T.Raycaster();
      this._groundPlane = new T.Plane(new T.Vector3(0, 1, 0), 0);
      this._ray.params.Points = { threshold: 0.3 };
      this._activePointers = new Set();
      this._down = null;
      this._tapMoved = false;

      this._initRenderer();
      this._initScene();
      this._initCloud();
      this._initObstacle();
      this._initLines();
      this._initRobot();
      this._initRejection();
      this._initLabels();
      this._initInput();
      this._initResize();
      this.resize();
    }

    /* ===== 基础初始化 ===== */
    _initRenderer() {
      this.renderer = new T.WebGLRenderer({
        canvas: this.canvas,
        antialias: true,
        alpha: false,
        powerPreference: 'high-performance'
      });
      this.renderer.setClearColor(MAP_BG, 1);
      this.renderer.setPixelRatio(1);
    }

    _initScene() {
      this.scene = new T.Scene();
      this.scene.background = new T.Color(MAP_BG);
      this.camera = new T.PerspectiveCamera(FOV, 1, 0.08, 320);
      this.camera.position.set(-4, 28, -14);
      this.camera.up.set(0, 1, 0);
      this.camera.lookAt(this.target);

      if (this.interactive && typeof window.OrbitControls === 'function') {
        const controls = new window.OrbitControls(this.camera, this.canvas);
        controls.target.copy(this.target);
        controls.enableDamping = true;
        controls.dampingFactor = 0.085;
        controls.enablePan = false;
        controls.rotateSpeed = 0.55;
        controls.zoomSpeed = 0.75;
        controls.minDistance = 7;
        controls.maxDistance = 105;
        controls.minPolarAngle = 0.045;
        controls.maxPolarAngle = 1.42;
        if (T.TOUCH) {
          controls.touches = { ONE: T.TOUCH.ROTATE, TWO: T.TOUCH.DOLLY_PAN };
        }
        controls.addEventListener('start', () => { this._camAnim = null; });
        this.controls = controls;
      } else {
        this.controls = null;
      }
      this._applyInteraction();
    }

    _initCloud() {
      const pc = SITE.pointCloud;
      const dot = getDotTexture();
      const geo = new T.BufferGeometry();
      geo.setAttribute('position', new T.BufferAttribute(pc.positions, 3));
      geo.setAttribute('color', new T.BufferAttribute(pc.colors, 3));
      geo.boundingSphere = new T.Sphere(new T.Vector3(10, 1.7, 6), 28);
      const mat = new T.PointsMaterial({
        size: 0.068,
        sizeAttenuation: true,
        vertexColors: true,
        map: dot || null,
        alphaTest: dot ? 0.28 : 0,
        transparent: false,
        depthWrite: true,
        depthTest: true
      });
      const pts = new T.Points(geo, mat);
      pts.frustumCulled = false;
      pts.renderOrder = 1;
      this.cloud = pts;
      this.cloudGeo = geo;
      this.cloudMat = mat;
      this.cloudCount = pc.count;
      geo.setDrawRange(0, this.cloudCount);
      this.scene.add(pts);

      // 1m 细网格 + 5m 主网格 + 边界：给地图一个测绘仪的参考系
      const minor = [];
      const major = [];
      const B = SITE.site.bounds;
      for (let x = B.minX; x <= B.maxX; x += 1) {
        const arr = (x % 5 === 0) ? major : minor;
        arr.push(x, 0.004, B.minY, x, 0.004, B.maxY);
      }
      for (let y = B.minY; y <= B.maxY; y += 1) {
        const arr = (y % 5 === 0) ? major : minor;
        arr.push(B.minX, 0.004, y, B.maxX, 0.004, y);
      }
      const gMinor = new T.BufferGeometry();
      gMinor.setAttribute('position', new T.Float32BufferAttribute(minor, 3));
      const mMinor = new T.LineBasicMaterial({ color: 0xe9e2d0, transparent: true, opacity: 0.055, depthWrite: false });
      this.gridMinor = new T.LineSegments(gMinor, mMinor);
      this.gridMinor.renderOrder = 0;
      this.scene.add(this.gridMinor);

      const gMajor = new T.BufferGeometry();
      gMajor.setAttribute('position', new T.Float32BufferAttribute(major, 3));
      const mMajor = new T.LineBasicMaterial({ color: 0xe9e2d0, transparent: true, opacity: 0.13, depthWrite: false });
      this.gridMajor = new T.LineSegments(gMajor, mMajor);
      this.gridMajor.renderOrder = 0;
      this.scene.add(this.gridMajor);
    }

    _initObstacle() {
      const oc = SITE.pointCloud.obstacle;
      const dot = getDotTexture();
      const geo = new T.BufferGeometry();
      geo.setAttribute('position', new T.BufferAttribute(oc.positions, 3));
      geo.setAttribute('color', new T.BufferAttribute(oc.colors, 3));
      geo.boundingSphere = new T.Sphere(new T.Vector3(8.55, 0.5, 3.3), 2.2);
      const mat = new T.PointsMaterial({
        size: 0.075,
        sizeAttenuation: true,
        vertexColors: true,
        map: dot || null,
        alphaTest: dot ? 0.25 : 0,
        transparent: true,
        opacity: 0,
        depthWrite: false,
        depthTest: true
      });
      const pts = new T.Points(geo, mat);
      pts.frustumCulled = false;
      pts.renderOrder = 7;
      pts.visible = false;
      this.obstacleCloud = pts;
      this.obstacleMat = mat;
      this.scene.add(pts);

      const ob = SITE.avoidance.obstacle;
      this.obstaclePos = new T.Vector3(ob.x, 0, ob.y);
      const ringGeo = new T.RingGeometry(0.68, 0.75, 56);
      const ringMat = new T.MeshBasicMaterial({ color: new T.Color(C.amber), transparent: true, opacity: 0, depthWrite: false, side: T.DoubleSide, toneMapped: false });
      this.obstacleRing = new T.Mesh(ringGeo, ringMat);
      this.obstacleRing.rotation.x = -Math.PI / 2;
      this.obstacleRing.position.set(ob.x, 0.045, ob.y);
      this.obstacleRing.renderOrder = 2;
      this.obstacleRing.visible = false;
      this.scene.add(this.obstacleRing);

      const pulseMat = ringMat.clone();
      this.obstaclePulse = new T.Mesh(ringGeo.clone(), pulseMat);
      this.obstaclePulse.rotation.x = -Math.PI / 2;
      this.obstaclePulse.position.set(ob.x, 0.05, ob.y);
      this.obstaclePulse.renderOrder = 2;
      this.obstaclePulse.visible = false;
      this.scene.add(this.obstaclePulse);

      this.obstacleShowAt = 0;
      this.obstacleShown = false;
      this.pulseStart = 0;
      this.pulseActive = false;
    }

    _initLines() {
      // 计划路线（蓝图蓝虚线）
      this.plannedMat = flatRibbonMaterial(C.sky, 0.95);
      this.plannedMesh = new T.Mesh(new T.BufferGeometry(), this.plannedMat);
      this.plannedMesh.visible = false;
      this.plannedMesh.renderOrder = 3;
      this.scene.add(this.plannedMesh);
      this.plannedPath = null;
      this.plannedFade = null;
      this.plannedBaseOpacity = 0.95;

      // 绕行线（蓝图蓝实线，draw-in）
      this.rerouteMat = flatRibbonMaterial(C.sky, 0.98);
      this.rerouteMesh = new T.Mesh(new T.BufferGeometry(), this.rerouteMat);
      this.rerouteMesh.visible = false;
      this.rerouteMesh.renderOrder = 4;
      this.scene.add(this.rerouteMesh);
      this.reroutePath = null;
      this.rerouteVertexCount = 0;
      this.rerouteProgress = 0;
      this.rerouteAnim = null;

      // 索引标记：绕行线绘制头部
      this.rerouteHead = new T.Mesh(
        new T.SphereGeometry(0.085, 14, 10),
        new T.MeshBasicMaterial({ color: new T.Color(C.orange), transparent: true, opacity: 1, depthWrite: false, toneMapped: false })
      );
      this.rerouteHead.visible = false;
      this.rerouteHead.renderOrder = 6;
      this.scene.add(this.rerouteHead);

      // 已走轨迹：骨白实线（暗色衬底 + 亮带）
      this.trajUnderMat = flatRibbonMaterial(MAP_BG, 0.62);
      this.trajUnderMesh = new T.Mesh(new T.BufferGeometry(), this.trajUnderMat);
      this.trajUnderMesh.visible = false;
      this.trajUnderMesh.renderOrder = 5;
      this.scene.add(this.trajUnderMesh);
      this.trajMat = flatRibbonMaterial(C.bone, 1);
      this.trajMesh = new T.Mesh(new T.BufferGeometry(), this.trajMat);
      this.trajMesh.visible = false;
      this.trajMesh.renderOrder = 6;
      this.scene.add(this.trajMesh);
      this.trajPoints = null;

      // 回放：完整未播放轨迹 + 已播放轨迹（统一采样，drawRange 控制进度）
      this.replayFullMat = flatRibbonMaterial(C.bone, 0.26);
      this.replayFullMesh = new T.Mesh(new T.BufferGeometry(), this.replayFullMat);
      this.replayFullMesh.visible = false;
      this.replayFullMesh.renderOrder = 4;
      this.scene.add(this.replayFullMesh);
      this.replayFullMat2 = flatRibbonMaterial(MAP_BG, 0.42);
      this.replayFullUnder = new T.Mesh(new T.BufferGeometry(), this.replayFullMat2);
      this.replayFullUnder.visible = false;
      this.replayFullUnder.renderOrder = 4;
      this.scene.add(this.replayFullUnder);
      this.replayPlayedMat = flatRibbonMaterial(C.bone, 1);
      this.replayPlayedMesh = new T.Mesh(new T.BufferGeometry(), this.replayPlayedMat);
      this.replayPlayedMesh.visible = false;
      this.replayPlayedMesh.renderOrder = 6;
      this.scene.add(this.replayPlayedMesh);
      this.replayPlayedCount = 0;
      this.replayTotal = 0;
    }

    _initRobot() {
      const g = new T.Group();
      const orange = new T.Color(C.orange);
      const ring = new T.Mesh(
        new T.RingGeometry(0.44, 0.5, 40),
        new T.MeshBasicMaterial({ color: orange, transparent: true, opacity: 0.42, depthWrite: false, side: T.DoubleSide, toneMapped: false })
      );
      ring.rotation.x = -Math.PI / 2;
      ring.position.y = 0.07;
      ring.renderOrder = 8;
      g.add(ring);

      const dot = new T.Mesh(
        new T.CircleGeometry(0.31, 36),
        new T.MeshBasicMaterial({ color: orange, transparent: false, depthWrite: false, side: T.DoubleSide, toneMapped: false })
      );
      dot.rotation.x = -Math.PI / 2;
      dot.position.y = 0.09;
      dot.renderOrder = 9;
      g.add(dot);

      // 朝向箭头（+X 为车头）
      const shape = new T.Shape();
      shape.moveTo(0.86, 0);
      shape.lineTo(0.24, 0.3);
      shape.lineTo(0.34, 0);
      shape.lineTo(0.24, -0.3);
      shape.closePath();
      const arrow = new T.Mesh(
        new T.ShapeGeometry(shape),
        new T.MeshBasicMaterial({ color: orange, transparent: false, depthWrite: false, side: T.DoubleSide, toneMapped: false })
      );
      arrow.rotation.x = -Math.PI / 2;
      arrow.position.y = 0.1;
      arrow.renderOrder = 10;
      g.add(arrow);

      const core = new T.Mesh(
        new T.CircleGeometry(0.115, 24),
        new T.MeshBasicMaterial({ color: new T.Color('#1c0d07'), transparent: false, depthWrite: false, side: T.DoubleSide, toneMapped: false })
      );
      core.rotation.x = -Math.PI / 2;
      core.position.y = 0.11;
      core.renderOrder = 11;
      g.add(core);

      g.position.set(SITE.start.x, 0, SITE.start.y);
      g.rotation.y = -(SITE.start.yaw || 0);
      this.robot = g;
      this.robotPose = { x: SITE.start.x, y: SITE.start.y, yaw: SITE.start.yaw || 0 };
      this.scene.add(g);

      // 自定义航点的橙色地面环
      this.customGroup = new T.Group();
      this.scene.add(this.customGroup);
    }

    _initRejection() {
      const g = new T.Group();
      const ring = new T.Mesh(
        new T.RingGeometry(0.33, 0.4, 36),
        new T.MeshBasicMaterial({ color: new T.Color(C.amber), transparent: true, opacity: 0.9, depthWrite: false, side: T.DoubleSide, toneMapped: false })
      );
      ring.rotation.x = -Math.PI / 2;
      ring.position.y = 0.08;
      g.add(ring);
      const pts = [
        -0.22, 0.09, -0.22, 0.22, 0.09, 0.22,
        -0.22, 0.09, 0.22, 0.22, 0.09, -0.22
      ];
      const geo = new T.BufferGeometry();
      geo.setAttribute('position', new T.Float32BufferAttribute(pts, 3));
      const cross = new T.LineSegments(geo, new T.LineBasicMaterial({ color: new T.Color(C.amber), transparent: true, opacity: 0.95 }));
      g.add(cross);
      g.visible = false;
      g.renderOrder = 12;
      this.rejection = g;
      this.rejectUntil = 0;
      this.scene.add(g);
    }

    /* ===== 标签（HTML 投影层） ===== */
    _initLabels() {
      this.poiItems = [];
      this.wpItems = [];
      this.staticLabels = [];
      this.robotLabel = null;
      this.obstacleLabel = null;
      this.startLabel = null;
      this.labelsRoot = this.overlay;
      if (!this.overlay) return;

      const mk = (cls, text, anchor, priority) => {
        const el = document.createElement('div');
        el.className = 'mp-label ' + cls;
        el.textContent = text;
        if (priority != null) el.dataset.priority = String(priority);
        el.style.visibility = 'hidden';
        this.overlay.appendChild(el);
        return el;
      };

      const prio = { dock: 1, 'rack-a': 1, 'rack-b': 1, pump: 1, inspect: 2, entry: 2 };
      const elev = { dock: 0.32, 'rack-a': 2.98, 'rack-b': 2.98, pump: 1.85, inspect: 0.9, entry: 1.3 };
      SITE.pois.forEach((poi) => {
        if (this.labelMode === 'replay' && poi.id === 'entry') return;
        if (this.labelMode === 'replay' && poi.id === 'inspect') return;
        const el = mk('mp-poi', poi.label, 'above', prio[poi.id] || 2);
        this.poiItems.push({
          el: el,
          pos: new T.Vector3(poi.x, elev[poi.id] || 0.4, poi.y),
          anchor: 'above',
          offset: [0, -3]
        });
      });

      // 起点
      {
        const el = mk('mp-start', '起点', 'left');
        this.startLabel = {
          el: el,
          pos: new T.Vector3(SITE.start.x, 0.32, SITE.start.y),
          anchor: 'left',
          offset: [-10, 0]
        };
        this.staticLabels.push(this.startLabel);
      }

      // 机器人
      {
        const el = document.createElement('div');
        el.className = 'mp-label mp-robot';
        el.innerHTML = '<i></i>巡野 01<em>X1</em>';
        el.style.visibility = 'hidden';
        this.overlay.appendChild(el);
        this.robotLabel = {
          el: el,
          pos: new T.Vector3(SITE.start.x, 0.78, SITE.start.y),
          anchor: 'above',
          offset: [0, -6]
        };
      }

      // 障碍
      {
        const el = document.createElement('div');
        el.className = 'mp-label mp-obstacle';
        el.textContent = '周转箱 · 发现障碍';
        el.style.visibility = 'hidden';
        this.overlay.appendChild(el);
        const ob = SITE.avoidance.obstacle;
        this.obstacleLabel = {
          el: el,
          pos: new T.Vector3(ob.x, ob.height + 0.45, ob.y),
          anchor: 'above',
          offset: [0, -2]
        };
      }
    }

    _updateLabels() {
      if (!this.overlay) return;
      const W = this.W, H = this.H;
      if (!W || !H) return;
      const project = (pos, anchor, offset) => {
        const v = this._tmpV.copy(pos).project(this.camera);
        const visible = v.z > -1 && v.z < 1 && v.x > -1.15 && v.x < 1.15 && v.y > -1.15 && v.y < 1.15;
        return { x: (v.x * 0.5 + 0.5) * W, y: (-v.y * 0.5 + 0.5) * H, visible: visible };
      };
      const apply = (item) => {
        if (!item || !item.el) return;
        const p = project(item.pos, item.anchor, item.offset);
        if (!p.visible) {
          item.el.style.visibility = 'hidden';
          return;
        }
        const ox = item.offset ? item.offset[0] : 0;
        const oy = item.offset ? item.offset[1] : 0;
        let base = 'translate(' + (p.x + ox).toFixed(1) + 'px,' + (p.y + oy).toFixed(1) + 'px) ';
        if (item.anchor === 'center') base += 'translate(-50%,-50%)';
        else if (item.anchor === 'left') base += 'translate(-100%,-50%)';
        else if (item.anchor === 'right') base += 'translate(0,-50%)';
        else base += 'translate(-50%,-100%)';
        item.el.style.transform = base;
        item.el.style.visibility = 'visible';
      };
      this.poiItems.forEach(apply);
      this.staticLabels.forEach(apply);
      this.wpItems.forEach(apply);
      apply(this.robotLabel);
      if (this.obstacleLabel) {
        if (this.obstacleShown) apply(this.obstacleLabel);
        else this.obstacleLabel.el.style.visibility = 'hidden';
      }
    }

    /* ===== 尺寸 / 相机取景 ===== */
    _initResize() {
      this._onResize = () => {
        if (this._disposed) return;
        if (this.resize()) {
          if (this.ready) this._fitToBand({ animate: false, preserveDir: true });
        }
      };
      window.addEventListener('resize', this._onResize);
      if (typeof ResizeObserver !== 'undefined') {
        this._ro = new ResizeObserver(this._onResize);
        if (this.canvas.parentElement) this._ro.observe(this.canvas.parentElement);
      }
    }

    resize() {
      const host = this.canvas.parentElement || this.canvas;
      const rect = host.getBoundingClientRect();
      const w = Math.max(0, Math.round(rect.width));
      const h = Math.max(0, Math.round(rect.height));
      if (w < 4 || h < 4) return false;
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      if (w === this.W && h === this.H && dpr === this.dpr) return false;
      this.W = w; this.H = h; this.dpr = dpr;
      this.renderer.setPixelRatio(dpr);
      this.renderer.setSize(w, h, false);
      this.camera.aspect = w / h;
      this.camera.updateProjectionMatrix();
      if (!this.bandSet) this.band = { top: 0, bottom: h };
      return true;
    }

    _bandNow() {
      let top = this.bandSet ? this.band.top : 0;
      let bottom = this.bandSet ? this.band.bottom : this.H;
      top = clamp(top, 0, this.H);
      bottom = clamp(bottom, 0, this.H);
      if (bottom - top < 80) { top = 0; bottom = this.H; }
      return { top: top, bottom: bottom };
    }

    _computeFit(dir) {
      if (!this.W || !this.H) return null;
      const b = this._bandNow();
      const offY = this.H / 2 - (b.top + b.bottom) / 2;
      this.camera.setViewOffset(this.W, this.H, 0, offY, this.W, this.H);
      this.camera.aspect = this.W / this.H;
      this.camera.fov = FOV;
      this.camera.updateProjectionMatrix();

      const B = SITE.site.bounds;
      const corners = [];
      const xs = [B.minX - 0.4, B.maxX + 0.4];
      const zs = [B.minY - 0.4, B.maxY + 0.4];
      const ys = [0, B.height];
      xs.forEach((x) => zs.forEach((z) => ys.forEach((y) => corners.push(new T.Vector3(x, y, z)))));

      const padTop = 6, padBottom = 8, padX = 12;
      const yTop = 1 - 2 * ((b.top + padTop) / this.H);
      const yBot = 1 - 2 * ((b.bottom - padBottom) / this.H);
      const xLim = 1 - 2 * (padX / this.W);
      const cam = this.camera;

      const fits = (dist) => {
        cam.position.copy(this.target).addScaledVector(dir, dist);
        cam.lookAt(this.target);
        cam.updateMatrixWorld();
        for (let i = 0; i < corners.length; i++) {
          const v = this._tmpV.copy(corners[i]).project(cam);
          if (v.z < -1 || v.z > 1) return false;
          if (v.x < -xLim || v.x > xLim) return false;
          if (v.y > yTop || v.y < yBot) return false;
        }
        return true;
      };

      let lo = 5, hi = 120;
      if (!fits(hi)) return { dist: hi, band: b };
      if (fits(lo)) return { dist: lo, band: b };
      for (let i = 0; i < 26; i++) {
        const mid = (lo + hi) / 2;
        if (fits(mid)) hi = mid; else lo = mid;
      }
      return { dist: hi * 1.015, band: b };
    }

    _applyInteraction() {
      if (!this.controls) return;
      const enabled = this.interactive && !this._camAnim;
      this.controls.enabled = enabled;
      this.controls.enableRotate = enabled && !this.selecting && this.mode === '3d';
      this.controls.enableZoom = enabled;
      this.controls.enablePan = false;
    }

    _moveCameraTo(pos, dur) {
      if (!this.ready || dur <= 0 || this.isReduced()) {
        this.camera.position.copy(pos);
        this.camera.lookAt(this.target);
        this.camera.updateMatrixWorld();
        this._camAnim = null;
        this._applyInteraction();
        if (this.controls) { this.controls.target.copy(this.target); this.controls.update(); }
        return;
      }
      this._camAnim = {
        from: this.camera.position.clone(),
        to: pos.clone(),
        start: nowMs(),
        dur: dur
      };
      this._applyInteraction();
    }

    _fitToBand(opts) {
      opts = opts || {};
      if (!this.W || !this.H) return false;
      let dir;
      if (opts.dir) {
        dir = new T.Vector3(opts.dir.x, opts.dir.y, opts.dir.z).normalize();
      } else if (this.mode === 'top') {
        dir = new T.Vector3(TOP_DIR.x, TOP_DIR.y, TOP_DIR.z).normalize();
      } else if (opts.preserveDir !== false) {
        dir = this.camera.position.clone().sub(this.target).normalize();
        if (!isFinite(dir.x) || dir.lengthSq() < 0.01) dir = new T.Vector3(DEFAULT_DIR.x, DEFAULT_DIR.y, DEFAULT_DIR.z).normalize();
      } else {
        dir = new T.Vector3(DEFAULT_DIR.x, DEFAULT_DIR.y, DEFAULT_DIR.z).normalize();
      }
      const fit = this._computeFit(dir);
      if (!fit) return false;
      this.dir = dir.clone();
      this.fitDist = fit.dist;
      this.ready = true;
      const to = this.target.clone().addScaledVector(dir, fit.dist);
      const animate = opts.animate !== false;
      this._moveCameraTo(to, animate ? 480 : 0);
      return true;
    }

    setBand(top, bottom, opts) {
      opts = opts || {};
      const t = Math.round(top);
      const b = Math.round(bottom);
      if (b - t < 100) return;
      this.band = { top: t, bottom: b };
      this.bandSet = true;
      if (!this.W) this.resize();
      if (this.W) this._fitToBand({ animate: opts.animate !== false, preserveDir: true });
    }

    setView(mode, opts) {
      opts = opts || {};
      this.mode = mode === 'top' ? 'top' : '3d';
      this.dir = this.mode === 'top'
        ? new T.Vector3(TOP_DIR.x, TOP_DIR.y, TOP_DIR.z).normalize()
        : new T.Vector3(DEFAULT_DIR.x, DEFAULT_DIR.y, DEFAULT_DIR.z).normalize();
      this._applyInteraction();
      const fit = this._computeFit(this.dir);
      if (!fit) return;
      this.fitDist = fit.dist;
      this.ready = true;
      const to = this.target.clone().addScaledVector(this.dir, fit.dist);
      this._moveCameraTo(to, opts.animate === false ? 0 : 480);
    }

    setSelecting(on) {
      this.selecting = !!on;
      this._applyInteraction();
    }

    revealNow() {
      this._setCloudReveal(1);
      this.revealed = true;
    }

    startReveal() {
      if (this.revealed) return;
      if (this.isReduced()) {
        this._setCloudReveal(1);
        this.revealed = true;
        return;
      }
      this.revealStart = nowMs();
    }

    _setCloudReveal(p) {
      const n = Math.round(this.cloudCount * clamp(p, 0, 1));
      this.cloudGeo.setDrawRange(0, n);
    }

    startIntro() {
      if (this.isReduced() || !this.ready || !this.W) {
        this._setCloudReveal(1);
        this.revealed = true;
        return;
      }
      const far = this.target.clone().addScaledVector(this.dir, this.fitDist * 1.07);
      this.camera.position.copy(far);
      this.camera.lookAt(this.target);
      this.camera.updateMatrixWorld();
      this._camAnim = {
        from: far,
        to: this.target.clone().addScaledVector(this.dir, this.fitDist),
        start: nowMs(),
        dur: 950
      };
      this._applyInteraction();
      this.startReveal();
    }

    /* ===== 场景数据接口 ===== */
    setWaypoints(list) {
      this.wpList = list || [];
      if (this.overlay) {
        this.wpItems.forEach((it) => { if (it.el && it.el.parentNode) it.el.parentNode.removeChild(it.el); });
        this.wpItems = [];
        this.wpList.forEach((wp) => {
          const el = document.createElement('div');
          el.className = 'mp-label mp-wp' + (wp.custom ? ' is-new' : '');
          el.textContent = String(wp.num);
          el.style.visibility = 'hidden';
          this.overlay.appendChild(el);
          this.wpItems.push({
            el: el,
            pos: new T.Vector3(wp.x, 0.16, wp.y),
            anchor: 'center',
            offset: [0, 0]
          });
        });
      }
      // 自定义点地面环
      while (this.customGroup.children.length) {
        const c = this.customGroup.children.pop();
        if (c.geometry) c.geometry.dispose();
        if (c.material) c.material.dispose();
      }
      this.wpList.forEach((wp) => {
        if (!wp.custom) return;
        const ring = new T.Mesh(
          new T.RingGeometry(0.21, 0.27, 26),
          new T.MeshBasicMaterial({ color: new T.Color(C.orange), transparent: true, opacity: 0.85, depthWrite: false, side: T.DoubleSide, toneMapped: false })
        );
        ring.rotation.x = -Math.PI / 2;
        ring.position.set(wp.x, 0.055, wp.y);
        ring.renderOrder = 3;
        this.customGroup.add(ring);
      });
    }

    setPlanned(points, opts) {
      opts = opts || {};
      this.plannedPath = points || null;
      this.plannedFade = null;
      if (!points || points.length < 2) {
        this.plannedMesh.visible = false;
        return;
      }
      const geo = ribbonGeometry(dashes(points, 0.36, 0.26), 0.17, 0.06);
      if (this.plannedMesh.geometry) this.plannedMesh.geometry.dispose();
      this.plannedMesh.geometry = geo;
      this.plannedBaseOpacity = opts.opacity == null ? 0.95 : opts.opacity;
      this.plannedMat.opacity = this.plannedBaseOpacity;
      this.plannedMesh.visible = true;
    }

    fadePlanned(opacity, ms) {
      const from = this.plannedMat.opacity;
      const to = opacity;
      if (ms == null) ms = 320;
      if (ms <= 0 || this.isReduced()) {
        this.plannedMat.opacity = to;
        this.plannedFade = null;
        return;
      }
      this.plannedFade = { from: from, to: to, start: nowMs(), dur: ms };
    }

    setTrajectory(points) {
      this.trajPoints = points || null;
      if (!points || points.length < 2) {
        this.trajMesh.visible = false;
        this.trajUnderMesh.visible = false;
        return;
      }
      // 简化：相邻点过近时抽稀，重建几何
      const geo = ribbonGeometry([points], 0.29, 0.1);
      const under = ribbonGeometry([points], 0.39, 0.085);
      if (this.trajMesh.geometry) this.trajMesh.geometry.dispose();
      if (this.trajUnderMesh.geometry) this.trajUnderMesh.geometry.dispose();
      this.trajMesh.geometry = geo;
      this.trajUnderMesh.geometry = under;
      this.trajMesh.visible = true;
      this.trajUnderMesh.visible = true;
    }

    setReroute(points) {
      this.reroutePath = points || null;
      this.rerouteProgress = 0;
      this.rerouteAnim = null;
      this.rerouteHead.visible = false;
      if (!points || points.length < 2) {
        this.rerouteMesh.visible = false;
        return;
      }
      const geo = ribbonGeometry([points], 0.23, 0.075);
      if (this.rerouteMesh.geometry) this.rerouteMesh.geometry.dispose();
      this.rerouteMesh.geometry = geo;
      this.rerouteVertexCount = geo.getAttribute('position').count;
      geo.setDrawRange(0, 0);
      this.rerouteMesh.visible = true;
      this.rerouteCum = U.cumulative(points);
    }

    startReroute(duration) {
      if (!this.reroutePath) return;
      if (this.isReduced()) {
        this._finishReroute();
        return;
      }
      this.rerouteProgress = 0;
      this.rerouteAnim = { start: nowMs(), dur: duration || 650 };
      this.rerouteHead.visible = true;
    }

    _finishReroute() {
      this.rerouteAnim = null;
      this.rerouteProgress = 1;
      if (this.rerouteMesh.geometry) {
        this.rerouteMesh.geometry.setDrawRange(0, this.rerouteVertexCount);
      }
      this.rerouteHead.visible = false;
    }

    showObstacle(opts) {
      opts = opts || {};
      const since = nowMs();
      this.obstacleCloud.visible = true;
      this.obstacleRing.visible = true;
      this.obstacleShown = true;
      this.obstacleShowAt = since;
      this.obstacleMat.opacity = this.isReduced() ? 1 : 0;
      this.obstacleRing.material.opacity = this.isReduced() ? 0.46 : 0;
      if (this.isReduced()) {
        this.obstaclePulse.visible = false;
        this.pulseActive = false;
        if (this.obstacleLabel) {
          if (opts.label) this.obstacleLabel.el.textContent = opts.label;
          this.obstacleLabel.visible = true;
        }
        return;
      }
      this.obstaclePulse.visible = true;
      this.pulseActive = true;
      this.pulseStart = since;
      this.obstacleRing.material.opacity = 0.46;
      if (this.obstacleLabel) {
        if (opts.label) this.obstacleLabel.el.textContent = opts.label;
        this.obstacleLabel.visible = true;
      }
    }

    hideObstacle() {
      this.obstacleShown = false;
      this.obstacleCloud.visible = false;
      this.obstacleRing.visible = false;
      this.obstaclePulse.visible = false;
      this.obstacleMat.opacity = 0;
      this.obstacleRing.material.opacity = 0;
      this.pulseActive = false;
      this.obstacleLabel && (this.obstacleLabel.visible = false);
    }

    setObstacleLabel(text) {
      if (this.obstacleLabel) this.obstacleLabel.el.textContent = text;
    }

    setRobot(pose) {
      if (!pose) return;
      this.robotPose = { x: pose.x, y: pose.y, yaw: pose.yaw || 0 };
      this.robot.position.set(pose.x, 0, pose.y);
      this.robot.rotation.y = -(pose.yaw || 0);
      if (this.robotLabel) {
        this.robotLabel.pos.set(pose.x, 0.78, pose.y);
      }
    }

    showRejection(x, y) {
      if (!this.rejection) return;
      this.rejection.position.set(x, 0, y);
      this.rejection.visible = true;
      this.rejectUntil = nowMs() + 1700;
    }

    hideRejection() {
      if (this.rejection) this.rejection.visible = false;
      this.rejectUntil = 0;
    }

    clearReroute() {
      this.rerouteAnim = null;
      this.rerouteProgress = 0;
      this.reroutePath = null;
      this.rerouteMesh.visible = false;
      this.rerouteHead.visible = false;
    }

    resetMissionView() {
      this.hideObstacle();
      this.clearReroute();
      this.setTrajectory([]);
      this.hideRejection();
      this.fadePlanned(this.plannedBaseOpacity, 0);
    }

    /* ===== 回放专用 ===== */
    setReplay(data) {
      data = data || {};
      const plan = data.plannedPath || SITE.plannedPath;
      this.setPlanned(plan, { opacity: data.planOpacity == null ? 0.4 : data.planOpacity });
      this.hideObstacle();
      this.clearReroute();
      this.setTrajectory([]);

      let traj = data.trajectory || [];
      if (traj.length >= 2) {
        traj = samplePath(traj, 0.055);
        this.replayTraj = traj;
        this.replayCum = U.cumulative(traj);
        this.replayTotalDist = this.replayCum[this.replayCum.length - 1];
        const fullGeo = ribbonGeometry([traj], 0.27, 0.078);
        const fullUnder = ribbonGeometry([traj], 0.37, 0.068);
        const playedGeo = ribbonGeometry([traj], 0.3, 0.088);
        if (this.replayFullMesh.geometry) this.replayFullMesh.geometry.dispose();
        if (this.replayFullUnder.geometry) this.replayFullUnder.geometry.dispose();
        if (this.replayPlayedMesh.geometry) this.replayPlayedMesh.geometry.dispose();
        this.replayFullMesh.geometry = fullGeo;
        this.replayFullUnder.geometry = fullUnder;
        this.replayPlayedMesh.geometry = playedGeo;
        this.replayPlayedCount = playedGeo.getAttribute('position').count;
        this.replayFullMesh.visible = true;
        this.replayFullUnder.visible = true;
        this.replayPlayedMesh.visible = true;
        this.setReplayProgress(0);
      } else {
        this.replayFullMesh.visible = false;
        this.replayFullUnder.visible = false;
        this.replayPlayedMesh.visible = false;
        this.replayPlayedCount = 0;
      }

      if (data.obstacle) {
        this.showObstacle({ label: data.obstacleLabel || '周转箱' });
      } else {
        this.hideObstacle();
      }
    }

    setReplayProgress(fraction) {
      const f = clamp(fraction || 0, 0, 1);
      if (this.replayPlayedMesh.visible) {
        const n = Math.floor((this.replayPlayedCount * f) / 3) * 3;
        this.replayPlayedMesh.geometry.setDrawRange(0, n);
      }
    }

    /* ===== 投影辅助（罗盘 / 比例尺） ===== */
    projectPoint(x, mapY, elev) {
      if (!this.W || !this.H) return null;
      const v = new T.Vector3(x, elev == null ? 0 : elev, mapY).project(this.camera);
      return {
        x: (v.x * 0.5 + 0.5) * this.W,
        y: (-v.y * 0.5 + 0.5) * this.H,
        visible: v.z > -1 && v.z < 1
      };
    }

    raycastGround(clientX, clientY) {
      const rect = this.canvas.getBoundingClientRect();
      if (!rect.width || !rect.height) return null;
      const nx = ((clientX - rect.left) / rect.width) * 2 - 1;
      const ny = -((clientY - rect.top) / rect.height) * 2 + 1;
      this._ray.setFromCamera(new T.Vector2(nx, ny), this.camera);
      // 以地面 y=0 的投影为准：点云是可视参考，避免隔着货架选中远处高点造成误判。
      // 落点是否可通行由 app.js 的校验（边界、货架、立柱、周转箱、与既有航点距离）决定。
      const ground = new T.Vector3();
      const ok = this._ray.ray.intersectPlane(this._groundPlane, ground);
      if (ok && isFinite(ground.x) && isFinite(ground.z)) {
        return { x: ground.x, y: ground.z, source: 'ground' };
      }
      return null;
    }

    /* ===== 指针 ===== */
    _initInput() {
      if (!this.interactive) return;
      const c = this.canvas;
      const onDown = (e) => {
        if (e.button != null && e.button !== 0) return;
        this._activePointers.add(e.pointerId);
        if (this._activePointers.size > 1) { this._down = null; return; }
        this._down = { id: e.pointerId, x: e.clientX, y: e.clientY, t: nowMs() };
        this._tapMoved = false;
      };
      const onMove = (e) => {
        if (!this._down || e.pointerId !== this._down.id) return;
        if (Math.hypot(e.clientX - this._down.x, e.clientY - this._down.y) > 8) this._tapMoved = true;
      };
      const onUp = (e) => {
        this._activePointers.delete(e.pointerId);
        const d = this._down;
        if (!d || e.pointerId !== d.id) return;
        this._down = null;
        if (!this.selecting || this._tapMoved) return;
        if (nowMs() - d.t > 650) return;
        const hit = this.raycastGround(e.clientX, e.clientY);
        if (this.onTap) this.onTap(hit, { clientX: e.clientX, clientY: e.clientY });
      };
      const onCancel = (e) => {
        this._activePointers.delete(e.pointerId);
        if (this._down && e.pointerId === this._down.id) this._down = null;
      };
      c.addEventListener('pointerdown', onDown);
      c.addEventListener('pointermove', onMove);
      c.addEventListener('pointerup', onUp);
      c.addEventListener('pointercancel', onCancel);
      c.addEventListener('pointerleave', (e) => {
        // 不打断 OrbitControls；仅清理可能残留的按下状态（pointer capture 下通常不会触发）
        if (this._down && !this.selecting) this._down = null;
      });
    }

    /* ===== 每帧渲染 ===== */
    render(now) {
      if (this._disposed || !this.W || !this.H) return;
      const t = now || nowMs();
      const reduced = this.isReduced();

      // 相机过渡
      if (this._camAnim) {
        const a = this._camAnim;
        const p = clamp((t - a.start) / a.dur, 0, 1);
        const e = easeOutCubic(p);
        this._tmpV.copy(a.from).lerp(a.to, e);
        this.camera.position.copy(this._tmpV);
        this.camera.lookAt(this.target);
        this.camera.updateMatrixWorld();
        if (p >= 1) {
          this._camAnim = null;
          if (this.controls) { this.controls.target.copy(this.target); this.controls.update(); }
          this._applyInteraction();
        }
      } else if (this.controls) {
        if (this.interactive) this.controls.update();
      }

      // 点云显现
      if (!this.revealed) {
        if (this.revealStart) {
          if (reduced) {
            this._setCloudReveal(1);
            this.revealed = true;
          } else {
            const p = clamp((t - this.revealStart) / 880, 0, 1);
            this._setCloudReveal(easeOutCubic(p));
            if (p >= 1) this.revealed = true;
          }
        }
      } else if (reduced) {
        // 若在动画中切换了 reduced-motion，立即到终态
        this._setCloudReveal(1);
      }

      // 计划线淡出
      if (this.plannedFade) {
        if (reduced) {
          this.plannedMat.opacity = this.plannedFade.to;
          this.plannedFade = null;
        } else {
          const f = this.plannedFade;
          const p = clamp((t - f.start) / f.dur, 0, 1);
          this.plannedMat.opacity = f.from + (f.to - f.from) * easeOutCubic(p);
          if (p >= 1) this.plannedFade = null;
        }
      }

      // 绕行线 draw-in
      if (this.rerouteAnim) {
        if (reduced) {
          this._finishReroute();
        } else {
          const a = this.rerouteAnim;
          const p = clamp((t - a.start) / a.dur, 0, 1);
          this.rerouteProgress = easeOutCubic(p);
          const n = Math.floor((this.rerouteVertexCount * this.rerouteProgress) / 3) * 3;
          this.rerouteMesh.geometry.setDrawRange(0, n);
          if (this.reroutePath && this.rerouteCum) {
            const total = this.rerouteCum[this.rerouteCum.length - 1];
            const pt = U.pointAtDistance(this.reroutePath, total * this.rerouteProgress, this.rerouteCum);
            this.rerouteHead.position.set(pt.x, 0.2, pt.y);
          }
          if (p >= 1) this._finishReroute();
        }
      }

      // 障碍淡入 + 一次 amber ring 扩散
      if (this.obstacleShown) {
        if (reduced) {
          this.obstacleMat.opacity = 1;
          this.obstacleRing.material.opacity = 0.46;
          this.obstaclePulse.visible = false;
          this.pulseActive = false;
        } else {
          const p = clamp((t - this.obstacleShowAt) / 300, 0, 1);
          this.obstacleMat.opacity = easeOutCubic(p);
          this.obstacleRing.material.opacity = 0.46 * easeOutCubic(p);
          if (this.pulseActive) {
            const q = clamp((t - this.pulseStart) / 780, 0, 1);
            const s = 1 + q * 1.55;
            this.obstaclePulse.scale.set(s, s, 1);
            this.obstaclePulse.material.opacity = (1 - q) * 0.65;
            this.obstaclePulse.visible = q < 1;
            if (q >= 1) this.pulseActive = false;
          }
        }
      }

      // 选点拒绝标记自动消失
      if (this.rejection && this.rejection.visible && t > this.rejectUntil) {
        this.rejection.visible = false;
      }

      this._updateLabels();
      this.renderer.render(this.scene, this.camera);
    }

    dispose() {
      this._disposed = true;
      this._camAnim = null;
      if (this._ro) { try { this._ro.disconnect(); } catch (e) {} }
      if (this._onResize) window.removeEventListener('resize', this._onResize);
      if (this.controls && this.controls.dispose) { try { this.controls.dispose(); } catch (e) {} }
      try { this.renderer.dispose(); } catch (e) {}
      if (this.overlay) this.overlay.innerHTML = '';
    }
  }

  window.RP = window.RP || {};
  window.RP.Scene = Scene;
  window.RP.mapUtil = {
    buildMissionScene: null,
    samplePath: samplePath,
    dashes: dashes,
    ribbonGeometry: ribbonGeometry
  };
})();
