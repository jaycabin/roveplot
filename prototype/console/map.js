/* 巡野 ROVEPLOT · 云端控制台 · 3D 场地（Three.js r180 + OrbitControls）
 * 场地、点云、路线与障碍来自 shared/site.js；这里只负责实时/回放渲染、标注与相机。
 * 数据为原型演示，不代表实机扫描或真实规划输出。
 */
(function () {
  'use strict';

  var ORANGE, SKY, AMBER, MINT, BONE, INK3, BG, FLOOR;

  function reduced() {
    try {
      return window.matchMedia('(prefers-reduced-motion: reduce)').matches ||
        document.documentElement.classList.contains('rp-reduce-motion');
    } catch (e) { return false; }
  }
  function clamp(v, a, b) { return Math.min(b, Math.max(a, v)); }
  function easeOutCubic(t) { return 1 - Math.pow(1 - t, 3); }
  function cssVar(name, fallback) {
    var v = getComputedStyle(document.documentElement).getPropertyValue(name);
    return (v && v.trim()) || fallback;
  }

  // 生成沿地图折线的扁平带状几何体（每段 2 个三角形，共 6 个非索引顶点）。
  // 使用世界宽度而非 1px Line，避免 WebGL 线宽限制；path 点为地图坐标 {x, y}。
  function ribbonGeometry(THREE, points, width, height) {
    var pos = [];
    var h = height == null ? 0.03 : height;
    var hw = width / 2;
    function pushQuad(a, b) {
      var dx = b.x - a.x, dy = b.y - a.y;
      var len = Math.hypot(dx, dy);
      if (len < 1e-6) return;
      var nx = -dy / len, ny = dx / len;
      var ax = a.x + nx * hw, az = a.y + ny * hw;
      var bx = b.x + nx * hw, bz = b.y + ny * hw;
      var cx = b.x - nx * hw, cz = b.y - ny * hw;
      var dx2 = a.x - nx * hw, dz2 = a.y - ny * hw;
      pos.push(ax, h, az, bx, h, bz, cx, h, cz);
      pos.push(ax, h, az, cx, h, cz, dx2, h, dz2);
    }
    for (var i = 0; i < points.length - 1; i++) pushQuad(points[i], points[i + 1]);
    var g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    return g;
  }

  // 虚线带：按里程切出每一段虚线，再沿折线取段（避免浮点相位卡住）。
  function dashedRibbonGeometry(THREE, points, width, height, dash, gap) {
    var pos = [];
    var h = height == null ? 0.03 : height;
    var hw = width / 2;
    function pushQuad(a, b) {
      var dx = b.x - a.x, dy = b.y - a.y;
      var len = Math.hypot(dx, dy);
      if (len < 1e-6) return;
      var nx = -dy / len, ny = dx / len;
      var ax = a.x + nx * hw, az = a.y + ny * hw;
      var bx = b.x + nx * hw, bz = b.y + ny * hw;
      var cx = b.x - nx * hw, cz = b.y - ny * hw;
      var dx2 = a.x - nx * hw, dz2 = a.y - ny * hw;
      pos.push(ax, h, az, bx, h, bz, cx, h, cz);
      pos.push(ax, h, az, cx, h, cz, dx2, h, dz2);
    }
    var cum = [0];
    for (var i = 1; i < points.length; i++) {
      cum.push(cum[i - 1] + Math.hypot(points[i].x - points[i - 1].x, points[i].y - points[i - 1].y));
    }
    var total = cum[cum.length - 1] || 0;
    function pointAt(d) {
      if (d <= 0) return { x: points[0].x, y: points[0].y };
      if (d >= total) return { x: points[points.length - 1].x, y: points[points.length - 1].y };
      for (var j = 1; j < points.length; j++) {
        if (d <= cum[j]) {
          var seg = cum[j] - cum[j - 1] || 1e-9;
          var t = (d - cum[j - 1]) / seg;
          return { x: points[j - 1].x + (points[j].x - points[j - 1].x) * t, y: points[j - 1].y + (points[j].y - points[j - 1].y) * t };
        }
      }
      return { x: points[points.length - 1].x, y: points[points.length - 1].y };
    }
    var cycle = dash + gap;
    for (var ds = 0; ds < total - 1e-4; ds += cycle) {
      var de = Math.min(ds + dash, total);
      if (de - ds < 0.01) continue;
      var pts = [pointAt(ds)];
      for (var k = 0; k < points.length; k++) {
        if (cum[k] > ds + 1e-4 && cum[k] < de - 1e-4) pts.push(points[k]);
      }
      pts.push(pointAt(de));
      for (var q = 0; q < pts.length - 1; q++) pushQuad(pts[q], pts[q + 1]);
    }
    var g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    return g;
  }

  // 轨迹距离 → 已展示的顶点数（每段 6 个顶点）。按段正向取整，播放头最多领先 0.12 m。
  function trailVertexCount(points, dist, includeFraction) {
    var acc = 0;
    var segs = 0;
    for (var i = 0; i < points.length - 1; i++) {
      var L = Math.hypot(points[i + 1].x - points[i].x, points[i + 1].y - points[i].y);
      if (dist > acc + L * (includeFraction == null ? 0.2 : includeFraction)) segs = i + 1;
      acc += L;
    }
    return segs * 6;
  }

  function create(options) {
    var canvas = options.canvas;
    var labelsEl = options.labelsEl;
    var fallbackEl = options.fallbackEl;
    var compassEl = options.compassEl;
    var site = window.ROVE_SITE;
    var THREE = window.THREE;
    var OrbitCtor = window.OrbitControls || (THREE && THREE.OrbitControls);
    var api = {
      render: function () {},
      setView: function () {},
      resetView: function () {},
      getDebug: function () { return { webgl: false, error: 'map not initialised' }; },
      onViewChange: null
    };
    function fail(message) {
      if (fallbackEl) fallbackEl.hidden = false;
      api.error = message;
      if (message) { try { console.warn('[ROVE map] ' + message); } catch (e) {} }
    }
    if (!THREE || !site || !canvas || !labelsEl || !OrbitCtor) {
      fail('缺少 Three.js、共享场地，或 OrbitControls 未加载。');
      return api;
    }

    try {
      BG = cssVar('--rp-map-bg', '#070c0a');
      FLOOR = cssVar('--rp-map-floor', '#0d1512');
      ORANGE = cssVar('--rp-map-orange', '#ff6b3d');
      SKY = cssVar('--rp-map-sky', '#8ab9d9');
      AMBER = cssVar('--rp-map-amber', '#e7b45c');
      MINT = cssVar('--rp-map-mint', '#98e3be');
      BONE = cssVar('--rp-map-bone', '#e9e2d0');
      INK3 = cssVar('--rp-map-ink-3', '#7e8c83');

      var BOUNDS = site.site.bounds;
      var scene = new THREE.Scene();
      scene.background = new THREE.Color(BG);

      var renderer = new THREE.WebGLRenderer({
        canvas: canvas,
        antialias: true,
        alpha: false,
        powerPreference: 'high-performance'
      });
      renderer.setClearColor(BG, 1);
      renderer.outputColorSpace = THREE.SRGBColorSpace;
      renderer.toneMapping = THREE.NoToneMapping;

      var camera = new THREE.PerspectiveCamera(38, 1, 0.15, 160);
      camera.up.set(0, 1, 0);

      var W = 1, H = 1;
      var mapStage = canvas.parentElement;
      var controls = new OrbitCtor(camera, canvas);
      controls.enableDamping = !reduced();
      controls.dampingFactor = 0.08;
      controls.rotateSpeed = 0.55;
      controls.panSpeed = 0.7;
      controls.zoomSpeed = 0.7;
      controls.minDistance = 7;
      controls.maxDistance = 70;
      controls.minPolarAngle = 0.055;
      controls.maxPolarAngle = 1.45;
      controls.target.set(10, 0.45, 6);

      // ---------- 基础几何：地面、网格、场地边界 ----------
      var floorMat = new THREE.MeshBasicMaterial({ color: FLOOR });
      var floorGeo = new THREE.PlaneGeometry(BOUNDS.maxX - BOUNDS.minX, BOUNDS.maxY - BOUNDS.minY);
      var floor = new THREE.Mesh(floorGeo, floorMat);
      floor.rotation.x = -Math.PI / 2;
      floor.position.set((BOUNDS.minX + BOUNDS.maxX) / 2, -0.025, (BOUNDS.minY + BOUNDS.maxY) / 2);
      scene.add(floor);

      var gridPos = [];
      for (var gx = 0; gx <= BOUNDS.maxX + 0.001; gx += 2) {
        gridPos.push(gx, 0.002, BOUNDS.minY, gx, 0.002, BOUNDS.maxY);
      }
      for (var gy = 0; gy <= BOUNDS.maxY + 0.001; gy += 2) {
        gridPos.push(BOUNDS.minX, 0.002, gy, BOUNDS.maxX, 0.002, gy);
      }
      var gridGeo = new THREE.BufferGeometry();
      gridGeo.setAttribute('position', new THREE.Float32BufferAttribute(gridPos, 3));
      var grid = new THREE.LineSegments(
        gridGeo,
        new THREE.LineBasicMaterial({ color: BONE, transparent: true, opacity: 0.11, depthWrite: false })
      );
      grid.renderOrder = 1;
      scene.add(grid);

      var boundaryPos = [
        BOUNDS.minX, 0.01, BOUNDS.minY, BOUNDS.maxX, 0.01, BOUNDS.minY,
        BOUNDS.maxX, 0.01, BOUNDS.minY, BOUNDS.maxX, 0.01, BOUNDS.maxY,
        BOUNDS.maxX, 0.01, BOUNDS.maxY, BOUNDS.minX, 0.01, BOUNDS.maxY,
        BOUNDS.minX, 0.01, BOUNDS.maxY, BOUNDS.minX, 0.01, BOUNDS.minY
      ];
      var boundaryGeo = new THREE.BufferGeometry();
      boundaryGeo.setAttribute('position', new THREE.Float32BufferAttribute(boundaryPos, 3));
      var boundary = new THREE.LineSegments(
        boundaryGeo,
        new THREE.LineBasicMaterial({ color: BONE, transparent: true, opacity: 0.22, depthWrite: false })
      );
      boundary.renderOrder = 1;
      scene.add(boundary);

      // ---------- 共享点云 ----------
      var cloudGeo = new THREE.BufferGeometry();
      cloudGeo.setAttribute('position', new THREE.BufferAttribute(site.pointCloud.positions, 3));
      cloudGeo.setAttribute('color', new THREE.BufferAttribute(site.pointCloud.colors, 3));
      var cloudMat = new THREE.PointsMaterial({
        size: 0.062,
        sizeAttenuation: true,
        vertexColors: true,
        transparent: true,
        opacity: 0.98,
        depthWrite: false
      });
      var cloud = new THREE.Points(cloudGeo, cloudMat);
      cloud.renderOrder = 2;
      scene.add(cloud);
      var cloudCount = site.pointCloud.count;
      var revealStart = performance.now();

      // ---------- 障碍点云 / 线框 / 静态环 ----------
      var obstacleGroup = new THREE.Group();
      obstacleGroup.visible = false;
      scene.add(obstacleGroup);

      var obstacleGeo = new THREE.BufferGeometry();
      obstacleGeo.setAttribute('position', new THREE.BufferAttribute(site.pointCloud.obstacle.positions, 3));
      obstacleGeo.setAttribute('color', new THREE.BufferAttribute(site.pointCloud.obstacle.colors, 3));
      var obstacleMat = new THREE.PointsMaterial({
        size: 0.058,
        sizeAttenuation: true,
        vertexColors: true,
        transparent: true,
        opacity: 0,
        depthWrite: false
      });
      var obstaclePoints = new THREE.Points(obstacleGeo, obstacleMat);
      obstaclePoints.renderOrder = 10;
      obstacleGroup.add(obstaclePoints);

      var obs = site.avoidance.obstacle;
      var obBoxGeo = new THREE.BoxGeometry(obs.halfX * 2, obs.height, obs.halfY * 2);
      var obEdges = new THREE.EdgesGeometry(obBoxGeo);
      var obBoxMat = new THREE.LineBasicMaterial({ color: AMBER, transparent: true, opacity: 0, depthWrite: false, depthTest: false });
      var obBox = new THREE.LineSegments(obEdges, obBoxMat);
      obBox.position.set(obs.x, obs.height / 2 + 0.02, obs.y);
      obBox.renderOrder = 11;
      obstacleGroup.add(obBox);

      var obRingGeo = new THREE.RingGeometry(0.7, 0.76, 40);
      var obRingMat = new THREE.MeshBasicMaterial({ color: AMBER, transparent: true, opacity: 0, depthWrite: false, depthTest: false, side: THREE.DoubleSide });
      var obRing = new THREE.Mesh(obRingGeo, obRingMat);
      obRing.rotation.x = -Math.PI / 2;
      obRing.position.set(obs.x, 0.04, obs.y);
      obRing.renderOrder = 10;
      obstacleGroup.add(obRing);

      var pulseRingGeo = new THREE.RingGeometry(0.7, 0.78, 48);
      var pulseRingMat = new THREE.MeshBasicMaterial({ color: AMBER, transparent: true, opacity: 0, depthWrite: false, depthTest: false, side: THREE.DoubleSide });
      var pulseRing = new THREE.Mesh(pulseRingGeo, pulseRingMat);
      pulseRing.rotation.x = -Math.PI / 2;
      pulseRing.position.set(obs.x, 0.05, obs.y);
      pulseRing.visible = false;
      pulseRing.renderOrder = 9;
      scene.add(pulseRing);

      // ---------- 路线带 ----------
      function ribbonMesh(geometry, color, opacity, order) {
        var mat = new THREE.MeshBasicMaterial({
          color: color,
          transparent: true,
          opacity: opacity,
          depthWrite: false,
          depthTest: false,
          side: THREE.DoubleSide,
          toneMapped: false
        });
        var mesh = new THREE.Mesh(geometry, mat);
        mesh.renderOrder = order || 6;
        mesh.frustumCulled = false;
        return mesh;
      }

      // 计划路线（蓝色虚线）—— live 中绘制、replay 中作为幽灵线
      var plannedRibbonGeo = dashedRibbonGeometry(THREE, site.plannedPath, 0.115, 0.022, 0.34, 0.2);
      var plannedMesh = ribbonMesh(plannedRibbonGeo, SKY, 0, 6);
      scene.add(plannedMesh);
      var plannedOpacity = 0;
      var plannedRevealStart = performance.now() + 220;
      var plannedCount = plannedRibbonGeo.attributes.position.count;

      // live 绕行线（蓝色实线）
      var liveRerouteGeo = ribbonGeometry(THREE, site.avoidance.reroutePath, 0.12, 0.026);
      var liveRerouteMesh = ribbonMesh(liveRerouteGeo, SKY, 0, 7);
      liveRerouteMesh.visible = false;
      scene.add(liveRerouteMesh);
      var liveRerouteOpacity = 0;
      var liveRerouteStart = 0;
      var liveRerouteRevealed = false;
      var liveRerouteCount = liveRerouteGeo.attributes.position.count;

      // live 已走轨迹（骨白实线）
      var liveTrailMesh = ribbonMesh(ribbonGeometry(THREE, site.plannedPath.slice(0, 1), 0.16, 0.032), BONE, 0.96, 8);
      liveTrailMesh.visible = false;
      scene.add(liveTrailMesh);
      var liveTrailLen = -1;

      // replay：绕行段半透明蓝带 + 完整轨迹（骨白 30%）+ 播放段（橙）
      var replayHaloMesh = ribbonMesh(ribbonGeometry(THREE, site.avoidance.reroutePath, 0.27, 0.016), SKY, 0, 4);
      replayHaloMesh.visible = false;
      scene.add(replayHaloMesh);
      var replayBaseMesh = ribbonMesh(ribbonGeometry(THREE, site.plannedPath, 0.085, 0.028), BONE, 0.27, 7);
      replayBaseMesh.visible = false;
      scene.add(replayBaseMesh);
      var replayPlayedMesh = ribbonMesh(ribbonGeometry(THREE, site.plannedPath, 0.125, 0.034), ORANGE, 0.96, 8);
      replayPlayedMesh.visible = false;
      scene.add(replayPlayedMesh);
      var replayRecordId = null;

      // 起点、航点地面小环
      var markerMat = new THREE.MeshBasicMaterial({ color: SKY, transparent: true, opacity: 0.55, depthWrite: false, depthTest: false, side: THREE.DoubleSide });
      var startRingGeo = new THREE.RingGeometry(0.2, 0.26, 32);
      var startRing = new THREE.Mesh(startRingGeo, markerMat);
      startRing.rotation.x = -Math.PI / 2;
      startRing.position.set(site.start.x, 0.04, site.start.y);
      startRing.renderOrder = 5;
      scene.add(startRing);
      var wpRingMat = new THREE.MeshBasicMaterial({ color: BONE, transparent: true, opacity: 0.34, depthWrite: false, depthTest: false, side: THREE.DoubleSide });
      site.waypoints.forEach(function (wp) {
        var ring = new THREE.Mesh(new THREE.RingGeometry(0.16, 0.2, 24), wpRingMat);
        ring.rotation.x = -Math.PI / 2;
        ring.position.set(wp.x, 0.04, wp.y);
        ring.renderOrder = 5;
        scene.add(ring);
      });

      // ---------- 机器人标记 ----------
      var robotMarkers = {};
      function makeRobotMarker(id) {
        var arrowGroup = new THREE.Group();
        var arrowMat = new THREE.MeshBasicMaterial({ color: ORANGE, transparent: true, opacity: 0.96, depthWrite: false, depthTest: false, toneMapped: false });
        var ringMatA = new THREE.MeshBasicMaterial({ color: ORANGE, transparent: true, opacity: 0.6, depthWrite: false, depthTest: false, side: THREE.DoubleSide, toneMapped: false });
        var ring = new THREE.Mesh(new THREE.RingGeometry(0.36, 0.44, 40), ringMatA);
        ring.rotation.x = -Math.PI / 2;
        ring.position.y = 0.03;
        ring.renderOrder = 20;
        arrowGroup.add(ring);
        var cone = new THREE.Mesh(new THREE.ConeGeometry(0.16, 0.52, 4), arrowMat);
        cone.rotation.x = Math.PI / 2;
        cone.position.y = 0.3;
        cone.renderOrder = 21;
        arrowGroup.add(cone);
        arrowGroup.visible = false;
        scene.add(arrowGroup);

        var dotGroup = new THREE.Group();
        var dotMat = new THREE.MeshBasicMaterial({ color: MINT, transparent: true, opacity: 0.9, depthWrite: false, depthTest: false, toneMapped: false });
        var dotRingMat = new THREE.MeshBasicMaterial({ color: MINT, transparent: true, opacity: 0.38, depthWrite: false, depthTest: false, side: THREE.DoubleSide, toneMapped: false });
        var dot = new THREE.Mesh(new THREE.SphereGeometry(0.11, 14, 10), dotMat);
        dot.position.y = 0.18;
        dot.renderOrder = 20;
        dotGroup.add(dot);
        var dotRing = new THREE.Mesh(new THREE.RingGeometry(0.22, 0.27, 28), dotRingMat);
        dotRing.rotation.x = -Math.PI / 2;
        dotRing.position.y = 0.03;
        dotRing.renderOrder = 20;
        dotGroup.add(dotRing);
        dotGroup.visible = false;
        scene.add(dotGroup);

        robotMarkers[id] = {
          arrow: arrowGroup, arrowConeMat: arrowMat, arrowRingMat: ringMatA,
          dot: dotGroup, dotMat: dotMat, dotRingMat: dotRingMat
        };
      }
      ['rover-01', 'rover-02', 'rover-03'].forEach(makeRobotMarker);

      // ---------- DOM 标注 ----------
      var labels = [];
      function addLabel(kind, html, opts) {
        var el = document.createElement('span');
        el.className = 'map-label' + (opts && opts.cls ? ' ' + opts.cls : '');
        if (opts && opts.attrs) {
          Object.keys(opts.attrs).forEach(function (k) { el.setAttribute(k, opts.attrs[k]); });
        }
        el.innerHTML = html;
        labelsEl.appendChild(el);
        var entry = {
          el: el, kind: kind, x: opts && opts.x != null ? opts.x : 0,
          y: opts && opts.y != null ? opts.y : 0, h: opts && opts.h != null ? opts.h : 0.3,
          id: opts && opts.id ? opts.id : '',
          priority: opts && opts.priority != null ? opts.priority : 40,
          lift: opts && opts.lift != null ? opts.lift : 0,
          w: 0, hh: 0
        };
        labels.push(entry);
        return entry;
      }
      (site.pois || []).forEach(function (poi) {
        addLabel('poi', poi.label, { x: poi.x, y: poi.y, h: 0.28, attrs: { 'data-poi': poi.id }, priority: 50 });
      });
      site.waypoints.forEach(function (wp, i) {
        addLabel('wp', '<span class="wp-dot">' + (i + 1) + '</span>', { x: wp.x, y: wp.y, h: 0.14, id: wp.id, cls: 'map-wp', priority: 100, lift: 6 });
      });
      addLabel('start', '<span class="lab-dot"></span>起点', { x: site.start.x, y: site.start.y, h: 0.18, cls: 'is-start', priority: 78 });
      addLabel('reroute', '<span class="lab-dot"></span>绕行段 +' + site.avoidance.addedMeters.toFixed(1) + ' m', { x: 9.35, y: 1.86, h: 0.34, cls: 'is-reroute', priority: 76 });
      addLabel('obstacle', '<span class="lab-dot"></span>周转箱', { x: site.avoidance.obstacle.x, y: site.avoidance.obstacle.y, h: 1.2, cls: 'is-obstacle', priority: 96 });
      ['rover-01', 'rover-02', 'rover-03'].forEach(function (id) {
        addLabel('agent', '', { h: 0.78, id: id, cls: 'is-agent', priority: 60 });
      });

      if (document.fonts && document.fonts.ready) {
        document.fonts.ready.then(function () {
          labels.forEach(function (l) { l.w = 0; l.hh = 0; });
        });
      }

      // ---------- 相机视角 ----------
      var center = new THREE.Vector3((BOUNDS.minX + BOUNDS.maxX) / 2, 0.45, (BOUNDS.minY + BOUNDS.maxY) / 2);
      var fitCorners = [];
      [BOUNDS.minX, BOUNDS.maxX].forEach(function (x) {
        [BOUNDS.minY, BOUNDS.maxY].forEach(function (z) {
          [0, 2.45].forEach(function (y) { fitCorners.push(new THREE.Vector3(x, y, z)); });
        });
      });
      var currentPreset = 'persp';
      var camTween = null;
      var introActive = false;
      var introFrom = null;
      var introTo = null;
      var introStart = performance.now();
      var introDuration = 980;
      var viewDirs = {
        persp: new THREE.Vector3(-0.48, 0.76, -0.62).normalize(),
        top: new THREE.Vector3(0, 1, -0.16).normalize()
      };

      var tmpV = new THREE.Vector3();
      var tmpP = new THREE.Vector3();

      function fitDistance(dir) {
        var lo = 8, hi = 110;
        camera.aspect = W / H;
        camera.updateProjectionMatrix();
        for (var i = 0; i < 26; i++) {
          var mid = (lo + hi) / 2;
          camera.position.copy(center).addScaledVector(dir, mid);
          camera.up.set(0, 1, 0);
          camera.lookAt(center);
          camera.updateMatrixWorld(true);
          var ok = true;
          for (var c = 0; c < fitCorners.length; c++) {
            tmpP.copy(fitCorners[c]).project(camera);
            if (tmpP.z < -1 || tmpP.z > 1 || Math.abs(tmpP.x) > 0.94 || Math.abs(tmpP.y) > 0.84) { ok = false; break; }
          }
          if (ok) hi = mid; else lo = mid;
        }
        return hi * 1.008;
      }

      function presetPosition(preset) {
        var dir = viewDirs[preset] || viewDirs.persp;
        var dist = fitDistance(dir);
        return { dir: dir, pos: center.clone().addScaledVector(dir, dist), target: center.clone() };
      }

      function notifyView() {
        if (typeof api.onViewChange === 'function') {
          try { api.onViewChange(currentPreset); } catch (e) {}
        }
      }

      function finishTweenEarly() {
        if (!camTween) return;
        camera.position.copy(camTween.toPos);
        controls.target.copy(camTween.toTarget);
        camTween = null;
        controls.enabled = true;
        controls.update();
      }

      function applyPreset(preset, animate) {
        var info = presetPosition(preset);
        currentPreset = preset;
        camTween = null;
        introActive = false;
        if (!animate || reduced()) {
          camera.position.copy(info.pos);
          controls.target.copy(info.target);
          controls.enabled = true;
          controls.update();
          notifyView();
          return;
        }
        camTween = {
          fromPos: camera.position.clone(),
          fromTarget: controls.target.clone(),
          toPos: info.pos.clone(),
          toTarget: info.target.clone(),
          start: performance.now(),
          dur: 620
        };
        controls.enabled = false;
        notifyView();
      }

      api.setView = function (view) {
        if (view !== 'persp' && view !== 'top') return;
        applyPreset(view, true);
      };
      api.resetView = function () {
        applyPreset('persp', true);
      };

      controls.addEventListener('start', function () {
        if (!controls.enabled) return;
        camTween = null;
        introActive = false;
        if (currentPreset !== 'custom') {
          currentPreset = 'custom';
          notifyView();
        }
      });

      // 定位到初始机位；先略微拉远，再轻微推近（一次稳定，不做持续自转）。
      function beginIntro() {
        var info = presetPosition('persp');
        canvas.__home = info;
        currentPreset = 'persp';
        if (reduced()) {
          camera.position.copy(info.pos);
          controls.target.copy(info.target);
          controls.enabled = true;
          controls.update();
          introActive = false;
          return;
        }
        introFrom = center.clone().addScaledVector(info.dir, info.pos.distanceTo(center) * 1.045);
        introTo = info.pos.clone();
        camera.position.copy(introFrom);
        controls.target.copy(info.target);
        camera.lookAt(center);
        controls.enabled = false;
        introActive = true;
        introStart = performance.now();
        notifyView();
      }

      // ---------- 视角/状态变量 ----------
      var state = null;
      var flags = {
        mode: 'live', planTarget: 0, rerouteTarget: 0, obstacleShown: false, rerouteShown: false,
        obstaclePulseKey: '', passed: 0, nextValid: false, sim: null, replay: null
      };
      var pointsRevealT = 0;
      var obstacleOpacity = 0;
      var liveTrailRebuildFrames = 0;
      var pulseStart = -1;
      var pulseKeysDone = {};
      var livePulseDone = false;
      var lastObstacleFlag = false;
      var liveRerouteStartSet = false;
      var lastLabelRobots = {};

      // ---------- 尺寸 / DPR ----------
      var lastDpr = 0;
      function resize() {
        var w = mapStage ? mapStage.clientWidth : 0;
        var h = mapStage ? mapStage.clientHeight : 0;
        if (!w || !h) return;
        var dpr = Math.min(window.devicePixelRatio || 1, 2);
        if (w === W && h === H && dpr === lastDpr) return;
        lastDpr = dpr;
        W = w; H = h;
        renderer.setPixelRatio(dpr);
        renderer.setSize(W, H, false);
        camera.aspect = W / H;
        camera.updateProjectionMatrix();
        if (currentPreset === 'persp' || currentPreset === 'top') {
          var info = presetPosition(currentPreset);
          introActive = false;
          camTween = null;
          camera.position.copy(info.pos);
          controls.target.copy(info.target);
          camera.lookAt(center);
          controls.enabled = true;
          controls.update();
        } else {
          controls.update();
        }
      }

      var resizeObs = null;
      if ('ResizeObserver' in window) {
        resizeObs = new ResizeObserver(function () { resize(); });
        resizeObs.observe(mapStage || canvas);
      }
      window.addEventListener('resize', function () { resize(); });

      // ---------- 标注更新 ----------
      function setLabelVisibility(entry, visible) {
        if (entry.visible === visible) return;
        entry.visible = visible;
        entry.el.classList.toggle('is-visible', visible);
      }

      function updateLabels(now) {
        var robotsById = {};
        var robots = (state && state.robots) || [];
        robots.forEach(function (r) { robotsById[r.id] = r; });
        var passed = flags.passed;
        var nextValid = flags.nextValid;
        var candidates = [];

        labels.forEach(function (entry) {
          var visible = true;
          var x = entry.x, y = entry.y, h = entry.h;
          if (entry.kind === 'agent') {
            var robot = robotsById[entry.id];
            if (!robot) {
              setLabelVisibility(entry, false);
              return;
            }
            x = robot.x; y = robot.y;
            var selectedNow = !!robot.selected;
            var online = robot.state !== 'offline';
            entry.el.classList.toggle('is-selected', selectedNow);
            entry.el.classList.toggle('is-other', !selectedNow);
            entry.el.classList.toggle('is-offline', !online);
            entry.el.setAttribute('data-state', robot.state || 'idle');
            entry.el.style.setProperty('--agent-color', online ? (selectedNow || robot.state === 'active' ? 'var(--rp-map-orange)' : 'var(--rp-map-mint)') : 'transparent');
            entry.el.style.setProperty('--agent-border', online ? '0' : '1px solid var(--rp-map-ink-3)');
            entry.priority = selectedNow ? 94 : 30;
            var labelText = selectedNow ? (robot.name || '巡野 ' + entry.id.slice(-2)) : entry.id.slice(-2);
            if (entry._text !== labelText || entry._sel !== selectedNow) {
              entry._text = labelText;
              entry._sel = selectedNow;
              entry.el.innerHTML = '<span class="lab-dot"></span>' + labelText;
              entry.w = 0; entry.hh = 0;
            }
          } else if (entry.kind === 'obstacle') {
            visible = !!flags.obstacleShown;
          } else if (entry.kind === 'reroute') {
            visible = !!flags.rerouteShown;
          } else if (entry.kind === 'wp') {
            var idx = parseInt(entry.id.replace(/\D/g, ''), 10) - 1;
            entry.el.classList.toggle('is-passed', idx < passed);
            entry.el.classList.toggle('is-next', nextValid && idx === passed);
          }
          if (!visible) {
            setLabelVisibility(entry, false);
            return;
          }
          tmpV.set(x, h, y);
          tmpV.applyMatrix4(camera.matrixWorldInverse);
          if (tmpV.z > -0.25) { setLabelVisibility(entry, false); return; }
          tmpP.set(x, h, y).project(camera);
          if (tmpP.z < -1 || tmpP.z > 1) { setLabelVisibility(entry, false); return; }
          var sx = (tmpP.x * 0.5 + 0.5) * W;
          var sy = (-tmpP.y * 0.5 + 0.5) * H;
          if (sx < -40 || sx > W + 40 || sy < -40 || sy > H + 60) { setLabelVisibility(entry, false); return; }
          sx = Math.round(sx * 2) / 2;
          sy = Math.round(sy * 2) / 2;
          if (!entry.w || !entry.hh) {
            entry.w = entry.el.offsetWidth || 34;
            entry.hh = entry.el.offsetHeight || 19;
          }
          candidates.push({ entry: entry, sx: sx, sy: sy, w: entry.w, hh: entry.hh });
        });

        // 优先保留航点、障碍与当前选中机器人；重叠的低优先级标注暂时隐藏。
        candidates.sort(function (p, q) { return q.entry.priority - p.entry.priority; });
        var accepted = [];
        candidates.forEach(function (c) {
          var e = c.entry;
          var bottom = c.sy - (e.lift || 0);
          var top = bottom - c.hh;
          var left = c.sx - c.w / 2;
          var right = c.sx + c.w / 2;
          var collides = false;
          for (var i = 0; i < accepted.length; i++) {
            var a = accepted[i];
            if (left < a.right - 2 && right > a.left + 2 && top < a.bottom - 2 && bottom > a.top + 2) { collides = true; break; }
          }
          if (collides) {
            setLabelVisibility(e, false);
            return;
          }
          accepted.push({ left: left, right: right, top: top, bottom: bottom });
          if (e._sx !== c.sx || e._sy !== c.sy) {
            e._sx = c.sx; e._sy = c.sy;
            e.el.style.transform = 'translate3d(' + c.sx + 'px,' + c.sy + 'px,0) translate(-50%,-100%)';
          }
          setLabelVisibility(e, true);
        });
      }

      function updateCompass() {
        if (!compassEl) return;
        var a = new THREE.Vector3(center.x, 0.2, center.z);
        var b = new THREE.Vector3(center.x, 0.2, center.z + 1.4);
        a.project(camera); b.project(camera);
        var dx = (b.x - a.x) * W;
        var dy = -(b.y - a.y) * H;
        var deg = Math.atan2(dx, -dy) * 180 / Math.PI;
        if (!isFinite(deg)) deg = 0;
        compassEl.style.transform = 'rotate(' + deg.toFixed(1) + 'deg)';
      }

      // ---------- 机器人 ----------
      function updateRobots(robots) {
        var seen = {};
        robots.forEach(function (r) {
          seen[r.id] = true;
          var m = robotMarkers[r.id];
          if (!m) return;
          var selected = !!r.selected;
          var online = r.state !== 'offline';
          var color = online ? (selected || r.state === 'active' ? ORANGE : MINT) : INK3;
          m.arrow.visible = selected;
          m.dot.visible = !selected;
          if (selected) {
            m.arrow.position.set(r.x, 0.03, r.y);
            m.arrow.rotation.y = Math.PI / 2 - (r.yaw || 0);
            m.arrowConeMat.color.set(color);
            m.arrowRingMat.color.set(color);
            m.arrowConeMat.opacity = online ? 0.97 : 0.55;
            m.arrowRingMat.opacity = online ? 0.62 : 0.34;
          } else {
            m.dot.position.set(r.x, 0.02, r.y);
            m.dotMat.color.set(color);
            m.dotRingMat.color.set(color);
            m.dotMat.opacity = online ? 0.9 : 0.42;
            m.dotRingMat.opacity = online ? 0.38 : 0.25;
          }
        });
        Object.keys(robotMarkers).forEach(function (id) {
          if (!seen[id]) {
            robotMarkers[id].arrow.visible = false;
            robotMarkers[id].dot.visible = false;
          }
        });
      }

      // ---------- 状态处理 ----------
      function rebuildLiveTrail(traj) {
        var old = liveTrailMesh.geometry;
        var g = ribbonGeometry(THREE, traj, 0.16, 0.032);
        liveTrailMesh.geometry = g;
        liveTrailMesh.material.opacity = 0.96;
        if (old && old.dispose) old.dispose();
        liveTrailLen = traj.length;
      }

      function ensureReplayGeometry(record) {
        if (!record) {
          replayRecordId = null;
          replayBaseMesh.visible = false;
          replayPlayedMesh.visible = false;
          replayHaloMesh.visible = false;
          return;
        }
        if (replayRecordId === record.id) return;
        replayRecordId = record.id;
        var traj = record.trajectory || [];
        if (traj.length < 2) {
          replayBaseMesh.visible = false;
          replayPlayedMesh.visible = false;
          return;
        }
        var baseG = ribbonGeometry(THREE, traj, 0.085, 0.028);
        var playG = ribbonGeometry(THREE, traj, 0.125, 0.034);
        if (replayBaseMesh.geometry && replayBaseMesh.geometry.dispose) replayBaseMesh.geometry.dispose();
        if (replayPlayedMesh.geometry && replayPlayedMesh.geometry.dispose) replayPlayedMesh.geometry.dispose();
        replayBaseMesh.geometry = baseG;
        replayPlayedMesh.geometry = playG;
        replayPlayedMesh.geometry.setDrawRange(0, 0);
        var haloG = ribbonGeometry(THREE, site.avoidance.reroutePath, 0.27, 0.016);
        if (replayHaloMesh.geometry && replayHaloMesh.geometry.dispose) replayHaloMesh.geometry.dispose();
        replayHaloMesh.geometry = haloG;
        replayBaseMesh.visible = true;
        replayPlayedMesh.visible = true;
      }

      function triggerPulse(key, now) {
        if (pulseKeysDone[key] || reduced()) { pulseKeysDone[key] = true; pulseStart = -1; pulseRing.visible = false; return; }
        pulseKeysDone[key] = true;
        pulseStart = now;
        pulseRing.visible = true;
      }

      function updateState(now) {
        var mode = state.mode === 'replay' ? 'replay' : 'live';
        flags.mode = mode;
        flags.obstacleShown = false;
        flags.rerouteShown = false;
        flags.sim = null;
        flags.replay = null;
        flags.planTarget = 0;
        flags.rerouteTarget = 0;
        flags.passed = 0;
        flags.nextValid = false;
        flags.obstaclePulseKey = '';
        var sim = state.live && state.live.sim ? state.live.sim : null;
        var rep = state.replay || null;

        if (mode === 'live') {
          replayBaseMesh.visible = false;
          replayPlayedMesh.visible = false;
          replayHaloMesh.visible = false;
          liveRerouteMesh.visible = false;
          liveTrailMesh.visible = false;
          if (sim) {
            flags.sim = sim;
            liveRerouteMesh.visible = sim.track === 'reroute';
            if (sim.trajectory && sim.trajectory.length >= 2) {
              if (liveTrailLen !== sim.trajectory.length) rebuildLiveTrail(sim.trajectory);
              liveTrailMesh.visible = true;
              liveTrailMesh.material.opacity = 0.96;
            }
            flags.obstacleShown = !!sim.obstacleVisible;
            flags.rerouteShown = sim.track === 'reroute';
            flags.passed = sim.nextWaypointIndex || 0;
            flags.nextValid = flags.passed < site.waypoints.length && sim.phase !== 'arrived';
            flags.planTarget = sim.track === 'reroute' ? 0.16 : sim.obstacleVisible ? 0.26 : 0.9;
            flags.rerouteTarget = sim.track === 'reroute' ? (sim.phase === 'arrived' ? 0.55 : 0.94) : 0;
            flags.obstaclePulseKey = 'live';
            if (sim.track === 'reroute' && !liveRerouteStartSet) {
              liveRerouteStart = now;
              liveRerouteStartSet = true;
            }
          } else {
            liveTrailLen = -1;
            // 选择其他机器人时不展示 01 的路线；保留已有几何，待切回时继续。
            flags.planTarget = 0;
            flags.rerouteTarget = 0;
          }
          plannedRevealAt = flags.planTarget;
          // live 绕行线
          if (sim && sim.track === 'reroute') {
            var rt = reduced() ? 1 : clamp((now - liveRerouteStart) / 900, 0, 1);
            var vc = Math.floor((easeOutCubic(rt) * liveRerouteCount) / 3) * 3;
            liveRerouteGeo.setDrawRange(0, vc);
          } else if (!liveRerouteStartSet) {
            liveRerouteGeo.setDrawRange(0, 0);
          }
          // 计划线 drawRange：live 入场绘制
          var pT = reduced() ? 1 : clamp((now - plannedRevealStart) / 950, 0, 1);
          plannedGeoCount = Math.floor((easeOutCubic(pT) * plannedCount) / 3) * 3;
          plannedRibbonGeo.setDrawRange(0, plannedGeoCount);
        } else {
          // replay
          liveRerouteMesh.visible = false;
          liveTrailMesh.visible = false;
          if (rep && rep.record) {
            flags.replay = rep;
            ensureReplayGeometry(rep.record);
            var record = rep.record;
            var hasAvoid = (record.avoidCount || 0) > 0;
            flags.obstacleShown = !!rep.obstacleVisible && hasAvoid;
            flags.rerouteShown = !!rep.rerouteVisible && hasAvoid;
            flags.passed = rep.waypointPassed || 0;
            flags.nextValid = flags.passed < site.waypoints.length && rep.time < (record.durationSec || 0) - 0.02;
            flags.planTarget = 0.2;
            flags.obstaclePulseKey = 'replay:' + record.id;
            replayBaseMesh.visible = true;
            replayPlayedMesh.visible = true;
            var traj = record.trajectory || [];
            var playedVerts = trailVertexCount(traj, rep.distance == null ? 0 : rep.distance, 0.2);
            replayPlayedMesh.geometry.setDrawRange(0, playedVerts);
            replayHaloMesh.visible = flags.rerouteShown;
            flags.rerouteTarget = 0;
            plannedGeoCount = plannedCount;
            plannedRibbonGeo.setDrawRange(0, plannedCount);
          } else {
            ensureReplayGeometry(null);
            flags.planTarget = 0;
            replayBaseMesh.visible = false;
            replayPlayedMesh.visible = false;
            replayHaloMesh.visible = false;
            plannedGeoCount = plannedCount;
            plannedRibbonGeo.setDrawRange(0, plannedCount);
          }
        }

        // 障碍显隐与一次性脉冲
        if (flags.obstacleShown && !lastObstacleFlag) {
          triggerPulse(flags.obstaclePulseKey, now);
          obstacleOpacity = reduced() ? 1 : Math.max(obstacleOpacity, 0.001);
        }
        lastObstacleFlag = flags.obstacleShown;

        // 障碍透明度平滑
        var targetOb = flags.obstacleShown ? 0.96 : 0;
        if (reduced()) obstacleOpacity = targetOb;
        else obstacleOpacity += (targetOb - obstacleOpacity) * 0.18;
        if (flags.obstacleShown && obstacleOpacity < 0.02) obstacleOpacity = 0.02;
        if (!flags.obstacleShown && obstacleOpacity < 0.02) obstacleOpacity = 0;
        obstacleGroup.visible = obstacleOpacity > 0.01;
        obstacleMat.opacity = obstacleOpacity;
        obBoxMat.opacity = obstacleOpacity * 0.62;
        obRingMat.opacity = obstacleOpacity * 0.5;
      }

      var plannedRevealAt = 0;
      var plannedGeoCount = 0;

      function updateOverlays(now) {
        var isReduced = reduced();
        // 计划线透明度
        var planTarget = flags.planTarget;
        if (isReduced) plannedOpacity = planTarget;
        else plannedOpacity += (planTarget - plannedOpacity) * 0.16;
        if (Math.abs(plannedOpacity - planTarget) < 0.002) plannedOpacity = planTarget;
        plannedMesh.visible = plannedOpacity > 0.008;
        plannedMesh.material.opacity = plannedOpacity;

        // live 绕行线透明度
        if (flags.mode === 'live' && flags.sim) {
          var rt = flags.rerouteTarget;
          if (isReduced) liveRerouteOpacity = rt;
          else liveRerouteOpacity += (rt - liveRerouteOpacity) * 0.16;
          if (Math.abs(liveRerouteOpacity - rt) < 0.002) liveRerouteOpacity = rt;
          liveRerouteMesh.visible = liveRerouteOpacity > 0.008 && flags.sim.track === 'reroute';
          liveRerouteMesh.material.opacity = liveRerouteOpacity;
        }

        // replay 绕行带
        if (flags.mode === 'replay' && flags.replay) {
          replayHaloMesh.material.opacity = flags.rerouteShown ? 0.2 : 0;
        }

        // 障碍脉冲
        if (pulseStart >= 0) {
          if (isReduced) {
            pulseStart = -1;
            pulseRing.visible = false;
          } else {
            var t = clamp((now - pulseStart) / 950, 0, 1);
            var s = 1 + 1.7 * easeOutCubic(t);
            pulseRing.scale.set(s, s, 1);
            pulseRingMat.opacity = 0.62 * (1 - t) * (1 - t);
            pulseRing.visible = t < 1;
            if (t >= 1) {
              pulseStart = -1;
              pulseRing.visible = false;
            }
          }
        }
      }

      // ---------- 渲染入口 ----------
      function render(nextState, now) {
        now = now || performance.now();
        state = nextState || state || { mode: 'live', robots: [] };
        if (!state.robots) state.robots = [];
        updateRobots(state.robots);
        updateState(now);
        updateOverlays(now);

        if (introActive) {
          if (reduced()) {
            finishIntro();
          } else {
            var it = clamp((now - introStart) / introDuration, 0, 1);
            var ie = easeOutCubic(it);
            camera.position.lerpVectors(introFrom, introTo, ie);
            controls.target.copy(center);
            camera.lookAt(center);
            if (it >= 1) finishIntro();
          }
        } else if (camTween) {
          if (reduced()) {
            finishTweenEarly();
          } else {
            var tt = clamp((now - camTween.start) / camTween.dur, 0, 1);
            var te = easeOutCubic(tt);
            camera.position.lerpVectors(camTween.fromPos, camTween.toPos, te);
            controls.target.lerpVectors(camTween.fromTarget, camTween.toTarget, te);
            camera.lookAt(controls.target);
            if (tt >= 1) {
              camera.position.copy(camTween.toPos);
              controls.target.copy(camTween.toTarget);
              camTween = null;
              controls.enabled = true;
              controls.update();
            }
          }
        } else {
          var wantDamp = !reduced();
          if (controls.enableDamping !== wantDamp) controls.enableDamping = wantDamp;
          controls.update();
        }

        // 点云显现
        if (reduced()) pointsRevealT = 1;
        else pointsRevealT = clamp((now - revealStart) / 950, 0, 1);
        var pc = Math.max(0, Math.floor(cloudCount * easeOutCubic(pointsRevealT)));
        cloudGeo.setDrawRange(0, pc);
        cloud.visible = pc > 0;

        camera.updateMatrixWorld(true);
        camera.matrixWorldInverse.copy(camera.matrixWorld).invert();

        renderer.render(scene, camera);
        updateCompass();
        updateLabels(now);
      }

      function finishIntro() {
        introActive = false;
        if (introTo) camera.position.copy(introTo);
        controls.target.copy(center);
        controls.enabled = true;
        controls.update();
      }

      api.render = render;
      api.getDebug = function () {
        var canvasRect = canvas.getBoundingClientRect();
        var visibleLabels = labels.filter(function (l) { return l.visible; }).length;
        return {
          webgl: true,
          three: THREE.REVISION,
          orbit: !!OrbitCtor,
          canvas: { width: canvas.width, height: canvas.height, cssW: Math.round(canvasRect.width), cssH: Math.round(canvasRect.height) },
          pointCount: cloudCount,
          cloudDrawCount: cloudGeo.drawRange ? cloudGeo.drawRange.count : null,
          revealT: pointsRevealT,
          preset: currentPreset,
          labels: { total: labels.length, visible: visibleLabels },
          obstacleVisible: obstacleGroup.visible,
          obstacleOpacity: obstacleOpacity,
          replayRecord: replayRecordId,
          trailPoints: flags.sim ? flags.sim.trajectory.length : null,
          rerouteShown: flags.rerouteShown,
          renderCalls: renderer.info.render.calls,
          triangles: renderer.info.render.triangles,
          pointsRendered: renderer.info.render.points,
          planned: { count: plannedCount, draw: plannedGeoCount, opacity: plannedOpacity, visible: plannedMesh.visible, target: flags.planTarget, color: plannedMesh.material.color.getHexString(), depthTest: plannedMesh.material.depthTest, order: plannedMesh.renderOrder, inScene: !!plannedMesh.parent, bounds: (function(){ var b = new THREE.Box3().setFromBufferAttribute(plannedRibbonGeo.attributes.position); return { min: [b.min.x, b.min.y, b.min.z], max: [b.max.x, b.max.y, b.max.z] }; })() },
          trail: { visible: liveTrailMesh.visible, verts: liveTrailMesh.geometry.attributes.position.count, length: liveTrailLen },
          reroute: { visible: liveRerouteMesh.visible, opacity: liveRerouteOpacity, draw: liveRerouteGeo.drawRange ? liveRerouteGeo.drawRange.count : null, target: flags.rerouteTarget },
          replayRibbons: { base: replayBaseMesh.visible, playedVertices: replayPlayedMesh.visible ? replayPlayedMesh.geometry.drawRange.count : null }
        };
      };
      api.getPointScreen = function (kind, id) {
        // 调试辅助：返回某类标注当前屏幕坐标（相对画布）。
        for (var i = 0; i < labels.length; i++) {
          var e = labels[i];
          if (e.kind === kind && (!id || e.id === id) && e._sx != null) return { x: e._sx, y: e._sy, visible: !!e.visible };
        }
        return null;
      };

      resize();
      beginIntro();
      return api;
    } catch (err) {
      fail('3D 地图初始化失败：' + (err && err.message ? err.message : err));
      return api;
    }
  }

  window.ROVE_MAP = { create: create };
})();
