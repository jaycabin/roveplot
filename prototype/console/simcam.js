/* 巡野 ROVEPLOT · 云端控制台 · 模拟前视画面（由演示点云合成的 2D 透视视角）
 * 不是摄像头画面，也不代表真实视频链路。用于控制台检查器里的“模拟视频输入”。
 */
(function () {
  'use strict';

  function clamp(v, a, b) { return Math.min(b, Math.max(a, v)); }
  function hexToRgb(hex) {
    var h = String(hex || '').replace('#', '').trim();
    if (h.length === 3) h = h[0] + h[0] + h[1] + h[1] + h[2] + h[2];
    if (h.length !== 6) return [0, 0, 0];
    return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)];
  }
  function mixRgb(a, b, t) {
    return [Math.round(a[0] + (b[0] - a[0]) * t), Math.round(a[1] + (b[1] - a[1]) * t), Math.round(a[2] + (b[2] - a[2]) * t)];
  }
  function rgbStr(rgb) { return 'rgb(' + rgb[0] + ',' + rgb[1] + ',' + rgb[2] + ')'; }
  function cssVar(name, fallback) {
    var v = getComputedStyle(document.documentElement).getPropertyValue(name);
    return (v && v.trim()) || fallback;
  }
  function linearToSrgb(c) { return c <= 0.0031308 ? c * 12.92 : 1.055 * Math.pow(c, 1 / 2.4) - 0.055; }
  function getSite() { return window.ROVE_SITE; }

  function makePalette(loHex, hiHex, steps) {
    var lo = hexToRgb(loHex), hi = hexToRgb(hiHex), out = [];
    for (var i = 0; i < steps; i++) out.push(mixRgb(lo, hi, i / (steps - 1)));
    return out;
  }
  function lum(rgb) { return 0.2126 * rgb[0] + 0.7152 * rgb[1] + 0.0722 * rgb[2]; }

  function sampleClouds(site) {
    var basePos = site.pointCloud.positions;
    var baseCol = site.pointCloud.colors;
    var base = [];
    var strideBase = 16;
    var toneStep = 8;
    var palette = makePalette(cssVar('--rp-point-lo', '#4d7767'), cssVar('--rp-point-hi', '#f2ecdc'), toneStep);
    var loHex = hexToRgb(cssVar('--rp-point-lo', '#4d7767')), hiHex = hexToRgb(cssVar('--rp-point-hi', '#f2ecdc'));
    var lumLo = lum(loHex), lumHi = lum(hiHex);
    for (var i = 0; i < site.pointCloud.count; i += strideBase) {
      var r = linearToSrgb(baseCol[i * 3]), g = linearToSrgb(baseCol[i * 3 + 1]), b = linearToSrgb(baseCol[i * 3 + 2]);
      var l = (0.2126 * r + 0.7152 * g + 0.0722 * b) * 255;
      var t = clamp((l - lumLo) / Math.max(1, lumHi - lumLo), 0, 1);
      base.push({ x: basePos[i * 3], y: basePos[i * 3 + 2], z: basePos[i * 3 + 1], tone: Math.round(t * (toneStep - 1)) });
    }
    var obsPos = site.pointCloud.obstacle.positions;
    var obsCol = site.pointCloud.obstacle.colors;
    var amber = [];
    var amberStep = 4;
    var amberPalette = makePalette(cssVar('--rp-map-amber', '#e7b45c'), '#f3d9a4', amberStep);
    var aLo = hexToRgb(cssVar('--rp-map-amber', '#e7b45c')), aHi = hexToRgb('#f3d9a4');
    var aLumLo = lum(aLo), aLumHi = lum(aHi);
    for (var j = 0; j < site.pointCloud.obstacle.count; j += 5) {
      var rr = linearToSrgb(obsCol[j * 3]), gg = linearToSrgb(obsCol[j * 3 + 1]), bb = linearToSrgb(obsCol[j * 3 + 2]);
      var ll = (0.2126 * rr + 0.7152 * gg + 0.0722 * bb) * 255;
      var tt = clamp((ll - aLumLo) / Math.max(1, aLumHi - aLumLo), 0, 1);
      amber.push({ x: obsPos[j * 3], y: obsPos[j * 3 + 2], z: obsPos[j * 3 + 1], tone: Math.round(tt * (amberStep - 1)) });
    }
    return {
      base: base, amber: amber,
      palette: palette.map(rgbStr), amberPalette: amberPalette.map(rgbStr)
    };
  }

  function create(canvas) {
    var api = {
      render: function () {},
      resize: function () {},
      getDebug: function () { return { ok: false }; }
    };
    if (!canvas || !canvas.getContext) return api;
    var ctx;
    try { ctx = canvas.getContext('2d'); } catch (e) { ctx = null; }
    var site = getSite();
    if (!ctx || !site) { api.error = 'canvas 2d 或场地数据不可用'; return api; }
    var clouds = sampleClouds(site);
    var W = 0, H = 0, DPR = 1;
    var odd = 0;
    var stats = { points: 0, route: 'none', obstacle: false };
    var FOV = 54 * Math.PI / 180;
    var PITCH = 6 * Math.PI / 180;
    var EYE = 1.02;

    function ensureSize() {
      var rect = canvas.getBoundingClientRect();
      var cw = Math.round(rect.width), ch = Math.round(rect.height);
      if (cw < 4 || ch < 4) return false;
      var dpr = Math.min(window.devicePixelRatio || 1, 2);
      var bw = Math.round(cw * dpr), bh = Math.round(ch * dpr);
      if (canvas.width !== bw || canvas.height !== bh) {
        canvas.width = bw;
        canvas.height = bh;
      }
      W = cw; H = ch; DPR = dpr;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      return true;
    }

    function render(state) {
      if (!ensureSize()) return;
      state = state || {};
      var pose = state.pose || { x: site.start.x, y: site.start.y, yaw: site.start.yaw || 0 };
      var yaw = pose.yaw || 0;
      var cosY = Math.cos(yaw), sinY = Math.sin(yaw);
      var cosP = Math.cos(PITCH), sinP = Math.sin(PITCH);
      var focal = (H / 2) / Math.tan(FOV / 2);
      var cx = W / 2, cy = H / 2;
      var px = pose.x, py = pose.y;
      var unit = Math.max(0.7, Math.min(1.1, W / 380));

      // 相机局部坐标：f 前方、r 右方、u 上方（含俯仰）。
      function cam(wx, wy, wz) {
        var dx = wx - px, dy = wy - py;
        var f0 = dx * cosY + dy * sinY;
        var r0 = dx * sinY - dy * cosY;
        var up = wz - EYE;
        return { f: f0 * cosP - up * sinP, r: r0, u: f0 * sinP + up * cosP };
      }
      function proj(c) {
        return { x: cx + (c.r / c.f) * focal, y: cy - (c.u / c.f) * focal };
      }

      // ---------- 背景 ----------
      var sky = ctx.createLinearGradient(0, 0, 0, H);
      sky.addColorStop(0, '#0a1210');
      sky.addColorStop(0.44, '#0b1411');
      sky.addColorStop(0.45, '#08100d');
      sky.addColorStop(1, '#050908');
      ctx.globalAlpha = 1;
      ctx.fillStyle = sky;
      ctx.fillRect(0, 0, W, H);

      var horizonY = cy - Math.tan(PITCH) * focal;
      var haze = ctx.createLinearGradient(0, horizonY - 28 * unit, 0, horizonY + 18 * unit);
      haze.addColorStop(0, 'rgba(152,227,190,0)');
      haze.addColorStop(0.5, 'rgba(152,227,190,0.055)');
      haze.addColorStop(1, 'rgba(152,227,190,0)');
      ctx.fillStyle = haze;
      ctx.fillRect(0, horizonY - 30 * unit, W, 52 * unit);

      // ---------- 折线绘制（按近平面裁剪） ----------
      function seg(a, b, path) {
        if (a.f <= 0.3 && b.f <= 0.3) return;
        var aa = a, bb = b;
        if (aa.f <= 0.3) {
          var t1 = (0.3 - aa.f) / (bb.f - aa.f);
          aa = { f: 0.3, r: aa.r + (bb.r - aa.r) * t1, u: aa.u + (bb.u - aa.u) * t1 };
        } else if (bb.f <= 0.3) {
          var t2 = (0.3 - bb.f) / (aa.f - bb.f);
          bb = { f: 0.3, r: bb.r + (aa.r - bb.r) * t2, u: bb.u + (aa.u - bb.u) * t2 };
        }
        var p1 = proj(aa), p2 = proj(bb);
        path.moveTo(p1.x, p1.y);
        path.lineTo(p2.x, p2.y);
      }
      function strokeWorldSegments(segs, style, alpha, width) {
        ctx.beginPath();
        for (var i = 0; i < segs.length; i++) {
          seg(cam(segs[i][0][0], segs[i][0][1], segs[i][0][2]), cam(segs[i][1][0], segs[i][1][1], segs[i][1][2]), ctx);
        }
        ctx.strokeStyle = style;
        ctx.globalAlpha = alpha;
        ctx.lineWidth = width;
        ctx.stroke();
        ctx.globalAlpha = 1;
      }
      function pushLine(list, x1, y1, z1, x2, y2, z2) { list.push([[x1, y1, z1], [x2, y2, z2]]); }
      function pushRect(list, x0, y0, x1, y1, z) {
        pushLine(list, x0, y0, z, x1, y0, z);
        pushLine(list, x1, y0, z, x1, y1, z);
        pushLine(list, x1, y1, z, x0, y1, z);
        pushLine(list, x0, y1, z, x0, y0, z);
      }
      function pushBox(list, x0, y0, x1, y1, z0, z1) {
        pushRect(list, x0, y0, x1, y1, z0);
        pushRect(list, x0, y0, x1, y1, z1);
        pushLine(list, x0, y0, z0, x0, y0, z1);
        pushLine(list, x1, y0, z0, x1, y0, z1);
        pushLine(list, x1, y1, z0, x1, y1, z1);
        pushLine(list, x0, y1, z0, x0, y1, z1);
      }

      // 地面网格
      var grid = [];
      var B = site.site.bounds;
      for (var gx = 0; gx <= B.maxX; gx += 2) {
        for (var gy = 0; gy < B.maxY; gy += 2) {
          if (Math.abs(gx - px) + Math.abs(gy - py) < 1) continue;
          pushLine(grid, gx, gy, 0.012, gx, gy + 2, 0.012);
        }
      }
      for (var gy2 = 0; gy2 <= B.maxY; gy2 += 2) {
        for (var gx2 = 0; gx2 < B.maxX; gx2 += 2) {
          if (Math.abs(gx2 - px) + Math.abs(gy2 - py) < 1) continue;
          pushLine(grid, gx2, gy2, 0.012, gx2 + 2, gy2, 0.012);
        }
      }
      strokeWorldSegments(grid, '#e9e2d0', 0.075, 1);

      // 场地边界（地面 + 顶边 + 角柱）与门洞提示
      var walls = [];
      pushRect(walls, 0, 0, B.maxX, B.maxY, 0.016);
      pushRect(walls, 0, 0, B.maxX, B.maxY, B.height);
      pushLine(walls, 0, 0, 0, 0, 0, B.height);
      pushLine(walls, B.maxX, 0, 0, B.maxX, 0, B.height);
      pushLine(walls, 0, B.maxY, 0, 0, B.maxY, B.height);
      pushLine(walls, B.maxX, B.maxY, 0, B.maxX, B.maxY, B.height);
      smdDoor(walls);
      function smdDoor(list) {
        pushLine(list, 11.15, B.maxY, 0.05, 11.15, B.maxY, 3.1);
        pushLine(list, 12.85, B.maxY, 0.05, 12.85, B.maxY, 3.1);
        pushLine(list, 11.15, B.maxY, 3.1, 12.85, B.maxY, 3.1);
      }
      strokeWorldSegments(walls, '#aebbb2', 0.16, 1);

      // 货架线框（两组货架 + 层板轮廓）
      var racks = [];
      var runs = [{ x0: 3.3, x1: 10.4 }, { x0: 13.5, x1: 18.7 }];
      runs.forEach(function (run) {
        pushBox(racks, run.x0, 8.75, run.x1, 10.65, 0.03, 2.75);
        [0.3, 1.12, 1.94].forEach(function (z) { pushRect(racks, run.x0 + 0.12, 8.86, run.x1 - 0.12, 10.54, z); });
        var bays = 4, bw = (run.x1 - run.x0) / bays;
        for (var b = 1; b < bays; b++) {
          var x = run.x0 + b * bw;
          pushLine(racks, x, 8.75, 0.05, x, 8.75, 2.75);
          pushLine(racks, x, 10.65, 0.05, x, 10.65, 2.75);
        }
      });
      strokeWorldSegments(racks, '#e9e2d0', 0.2, 1);

      // 立柱
      var posts = [];
      [[4.1, 6.35], [8.2, 6.35], [16.4, 6.2], [18.7, 2.85]].forEach(function (c) {
        pushLine(posts, c[0] - 0.26, c[1], 0, c[0] - 0.26, c[1], 3.3);
        pushLine(posts, c[0] + 0.26, c[1], 0, c[0] + 0.26, c[1], 3.3);
        pushLine(posts, c[0] - 0.26, c[1] + 0.26, 0, c[0] - 0.26, c[1] + 0.26, 3.3);
      });
      strokeWorldSegments(posts, '#e9e2d0', 0.12, 1);

      // ---------- 点云 ----------
      var bands = [[], [], []];
      var pointCount = 0;
      for (var n = 0; n < clouds.base.length; n++) {
        var pt = clouds.base[n];
        var cp = cam(pt.x, pt.y, pt.z);
        if (cp.f < 0.35 || cp.f > 23) continue;
        var sp = proj(cp);
        if (sp.x < -8 || sp.x > W + 8 || sp.y < -8 || sp.y > H + 8) continue;
        var band = cp.f < 5 ? 0 : cp.f < 11 ? 1 : 2;
        bands[band].push([sp.x, sp.y, pt.tone]);
        pointCount++;
      }
      var bandAlpha = [0.92, 0.64, 0.36], bandSize = [2.0, 1.5, 1.0];
      for (var bi = 0; bi < 3; bi++) {
        var arr = bands[bi];
        if (!arr.length) continue;
        var byTone = [[], [], [], [], [], [], [], []];
        for (var k = 0; k < arr.length; k++) byTone[arr[k][2]].push(arr[k]);
        ctx.globalAlpha = bandAlpha[bi];
        ctx.fillStyle = clouds.palette[0];
        var size = bandSize[bi] * unit;
        for (var ti = 0; ti < byTone.length; ti++) {
          var bucket = byTone[ti];
          if (!bucket.length) continue;
          ctx.fillStyle = clouds.palette[ti];
          for (var q = 0; q < bucket.length; q++) ctx.fillRect(bucket[q][0], bucket[q][1], size, size);
        }
      }
      ctx.globalAlpha = 1;

      // ---------- 路线（模拟前视：前方可通行路径） ----------
      var routeKind = state.route === 'reroute' ? 'reroute' : state.route === 'planned' ? 'planned' : null;
      function drawPath(points, color, alpha, width, dashed) {
        if (!points || points.length < 2) return;
        function strokePath() {
          ctx.beginPath();
          for (var i = 0; i < points.length - 1; i++) {
            var a = cam(points[i].x, points[i].y, 0.035);
            var b = cam(points[i + 1].x, points[i + 1].y, 0.035);
            if (a.f < 0.45 && b.f < 0.45) continue;
            seg(a, b, ctx);
          }
          ctx.stroke();
        }
        ctx.save();
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';
        ctx.setLineDash(dashed ? [5 * unit, 4 * unit] : []);
        // 深色垫底，保证在点云上清晰
        ctx.strokeStyle = 'rgba(5,9,8,0.78)';
        ctx.globalAlpha = Math.min(1, alpha + 0.25);
        ctx.lineWidth = width + 2.6 * unit;
        strokePath();
        ctx.strokeStyle = color;
        ctx.globalAlpha = alpha;
        ctx.lineWidth = width;
        strokePath();
        ctx.restore();
      }
      if (state.showGhostPlan && routeKind === 'reroute') {
        drawPath(site.plannedPath, cssVar('--rp-map-sky', '#8ab9d9'), 0.26, 1.3 * unit, true);
      }
      if (routeKind === 'planned') drawPath(site.plannedPath, cssVar('--rp-map-sky', '#8ab9d9'), 0.9, 2.2 * unit, true);
      else if (routeKind === 'reroute') drawPath(site.avoidance.reroutePath, cssVar('--rp-map-sky', '#8ab9d9'), 0.95, 2.4 * unit, false);

      // ---------- 航点编号 ----------
      site.waypoints.forEach(function (wp, i) {
        var c = cam(wp.x, wp.y, 0.03);
        if (c.f < 1 || c.f > 15) return;
        var p = proj(c);
        if (p.x < 6 || p.x > W - 6 || p.y < 6 || p.y > H - 6) return;
        ctx.globalAlpha = 0.92;
        ctx.fillStyle = 'rgba(7,12,10,0.78)';
        ctx.strokeStyle = 'rgba(138,185,217,0.6)';
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.arc(p.x, p.y, 8 * unit, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
        ctx.fillStyle = '#e9e2d0';
        ctx.font = '600 ' + (9.5 * unit).toFixed(1) + 'px "IBM Plex Mono", "Noto Sans SC", monospace';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(String(i + 1), p.x, p.y + 0.4);
        ctx.globalAlpha = 1;
      });

      // ---------- 障碍 ----------
      var obstacleOn = !!state.obstacleVisible;
      if (obstacleOn) {
        var obAmber = [];
        var obBands = [[], []];
        for (var oi = 0; oi < clouds.amber.length; oi++) {
          var op = clouds.amber[oi];
          var oc = cam(op.x, op.y, op.z);
          if (oc.f < 0.3 || oc.f > 18) continue;
          var osp = proj(oc);
          if (osp.x < -6 || osp.x > W + 6 || osp.y < -6 || osp.y > H + 6) continue;
          obBands[oc.f < 4 ? 0 : 1].push([osp.x, osp.y, op.tone]);
        }
        for (var ob2 = 0; ob2 < 2; ob2++) {
          var obarr = obBands[ob2];
          if (!obarr.length) continue;
          ctx.globalAlpha = ob2 === 0 ? 0.98 : 0.66;
          var obToneBuckets = [[], [], [], []];
          for (var ok = 0; ok < obarr.length; ok++) obToneBuckets[obarr[ok][2]].push(obarr[ok]);
          for (var ot = 0; ot < 4; ot++) {
            if (!obToneBuckets[ot].length) continue;
            ctx.fillStyle = clouds.amberPalette[ot];
            var osz = (ob2 === 0 ? 2.4 : 1.6) * unit;
            for (var oq = 0; oq < obToneBuckets[ot].length; oq++) ctx.fillRect(obToneBuckets[ot][oq][0], obToneBuckets[ot][oq][1], osz, osz);
          }
        }
        ctx.globalAlpha = 1;
        // 箱体轮廓
        var ob = site.avoidance.obstacle;
        var obSegs = [];
        pushBox(obSegs, ob.x - ob.halfX, ob.y - ob.halfY, ob.x + ob.halfX, ob.y + ob.halfY, 0.03, ob.height);
        ctx.beginPath();
        obSegs.forEach(function (s) { seg(cam(s[0][0], s[0][1], s[0][2]), cam(s[1][0], s[1][1], s[1][2]), ctx); });
        ctx.strokeStyle = 'rgba(231,180,92,0.72)';
        ctx.lineWidth = 1.2 * unit;
        ctx.stroke();

        // 障碍标签
        var labelC = cam(ob.x, ob.y, ob.height + 0.22);
        if (labelC.f > 0.8 && labelC.f < 14) {
          var lp = proj(labelC);
          lp.x = clamp(lp.x, 46, W - 46);
          lp.y = clamp(lp.y, 34, H - 32);
          var txt = state.obstacleLabel || '周转箱';
          ctx.font = '600 ' + (10.5 * unit).toFixed(1) + 'px "Instrument Sans", "Noto Sans SC", sans-serif';
          var tw = ctx.measureText(txt).width + 20 * unit;
          var th = 20 * unit;
          ctx.fillStyle = 'rgba(18,13,5,0.88)';
          ctx.strokeStyle = 'rgba(231,180,92,0.55)';
          ctx.lineWidth = 1;
          roundRect(ctx, lp.x - tw / 2, lp.y - th, tw, th, 3 * unit);
          ctx.fill();
          ctx.stroke();
          ctx.fillStyle = '#f0c676';
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.fillText(txt, lp.x, lp.y - th / 2 + 0.5);
        }
      }

      // 底部轻微暗角，让 HUD 文字清楚
      var vignette = ctx.createLinearGradient(0, H * 0.72, 0, H);
      vignette.addColorStop(0, 'rgba(4,7,6,0)');
      vignette.addColorStop(1, 'rgba(4,7,6,0.52)');
      ctx.fillStyle = vignette;
      ctx.fillRect(0, H * 0.72, W, H * 0.28);

      stats = {
        points: pointCount,
        route: routeKind || 'none',
        obstacle: obstacleOn,
        size: [W, H],
        dpr: DPR
      };
      odd++;
      api.last = state;
      api.debug = stats;
    }

    function roundRect(c, x, y, w, h, r) {
      r = Math.min(r, w / 2, h / 2);
      c.beginPath();
      c.moveTo(x + r, y);
      c.arcTo(x + w, y, x + w, y + h, r);
      c.arcTo(x + w, y + h, x, y + h, r);
      c.arcTo(x, y + h, x, y, r);
      c.arcTo(x, y, x + w, y, r);
      c.closePath();
    }

    api.render = render;
    api.resize = function () { ensureSize(); };
    api.getDebug = function () {
      return {
        ok: true,
        width: W, height: H, dpr: DPR,
        pixelWidth: canvas.width, pixelHeight: canvas.height,
        samples: clouds.base.length + clouds.amber.length,
        last: stats
      };
    };
    return api;
  }

  window.ROVE_SIMCAM = { create: create };
})();
