/* 巡野 ROVEPLOT · 移动端高保真原型交互逻辑
 *
 * 所有场地、点云、遥测、链路与行程数据均为模拟演示数据，不是实机数据或生产实现。
 * 交互结构移植 / 适配自 Lucian UX/UI Prompt（MIT License (c) 2026 Seokwoooo）：
 *   #039 Sliding pill tabs        https://lucianlabs.dev/uxui-prompt/#039
 *   #003 Hold to delete           https://lucianlabs.dev/uxui-prompt/#003
 *   #462 Slide to confirm         https://lucianlabs.dev/uxui-prompt/#462
 *   #470 Undo button              https://lucianlabs.dev/uxui-prompt/#470
 *   #435 Toast notifications      https://lucianlabs.dev/uxui-prompt/#435
 *   #017 Tilting value bubble     https://lucianlabs.dev/uxui-prompt/#017
 *   #336 Bottom sheet 3 detents   https://lucianlabs.dev/uxui-prompt/#336
 * 具体移植说明与元素 ID 见 ../NOTES.md。
 */
(function () {
  'use strict';

  const ROOT = document.documentElement;
  const SITE = window.ROVE_SITE;
  const U = SITE.util;
  const RoveSim = window.RoveSim;
  const CRUISE = SITE.mission.cruiseSpeed;       // 0.6 m/s
  const TIME_SCALE = 1.6;                        // 演示加速
  const LEASE_MS = 30000;
  const HOLD_MS = 600;
  const MAX_CUSTOM = 5;
  const ADDED_M = SITE.avoidance.addedMeters;    // ≈ 1.35 m → +1.4 m

  const $ = (id) => document.getElementById(id);
  const $$ = (sel, r) => Array.from((r || document).querySelectorAll(sel));
  const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
  const wrapAngle = (a) => {
    a = a % (Math.PI * 2);
    if (a > Math.PI) a -= Math.PI * 2;
    if (a < -Math.PI) a += Math.PI * 2;
    return a;
  };
  const n1 = (v) => (Math.round(v * 10) / 10).toFixed(1);
  const n2 = (v) => (Math.round(v * 100) / 100).toFixed(2);
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  function reducedMotion() {
    try {
      return window.matchMedia('(prefers-reduced-motion: reduce)').matches ||
        ROOT.classList.contains('rp-reduce-motion');
    } catch (e) { return false; }
  }

  function formatSimTime(sec) {
    sec = Math.max(0, Number(sec) || 0);
    const m = Math.floor(sec / 60);
    const s = sec - m * 60;
    return String(m).padStart(2, '0') + ':' + s.toFixed(1).padStart(4, '0');
  }
  function formatClock(sec) {
    sec = Math.max(0, Number(sec) || 0);
    const m = Math.floor(sec / 60);
    const s = Math.floor(sec % 60);
    return String(m).padStart(2, '0') + ':' + String(s).padStart(2, '0');
  }
  function formatReplayTime(sec) {
    sec = Math.max(0, Number(sec) || 0);
    const m = Math.floor(sec / 60);
    const s = sec - m * 60;
    return String(m).padStart(2, '0') + ':' + s.toFixed(1).padStart(4, '0');
  }
  function dateLabelFromISO(iso) {
    const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/.exec(String(iso || ''));
    if (!m) return '演示时间';
    return Number(m[2]) + ' 月 ' + Number(m[3]) + ' 日 ' + m[4] + ':' + m[5];
  }

  /* ============================================================
     状态
     ============================================================ */
  const state = {
    tab: 'map',
    mapSeen: false,
    theme: 'dark',
    link: { rtt: 86, lastCheck: '刚刚', testing: false, seq: 0 },
    speedLimit: 0.5,
    strategy: 'detour',
    customWaypoints: [],
    selectMode: false,
    viewMode: '3d',
    sheetDetent: 'collapsed',
    sheetHeight: 0,
    sheetDrag: null,
    estopActive: false,
    control: {
      active: false,
      leaseEnd: 0,
      joyVX: 0, joyVY: 0, joySource: null, joyKeys: new Set(), joyPointer: null,
      jogDir: 0,
      targetSpeed: 0,
      steer: 0,
      currentSpeed: 0,
      blocked: false,
      lastRenew: 0
    },
    pose: { x: SITE.start.x, y: SITE.start.y, yaw: SITE.start.yaw || 0 },
    poseSource: 'manual',
    manualPose: { x: SITE.start.x, y: SITE.start.y, yaw: SITE.start.yaw || 0 },
    sim: null,
    mission: {
      active: false,
      interrupted: false,
      reason: null,
      waitHold: false,
      strategySnapshot: 'detour',
      lastEventCount: 0,
      replanToasted: false,
      startedAt: 0,
      site: null,
      customSnapshot: [],
      arrivalTripId: null,
      eventsSig: ''
    },
    trips: [],
    replay: {
      open: false,
      tripId: null,
      trip: null,
      time: 0,
      playing: false,
      scene: null,
      timeMap: null,
      ticks: [],
      pauseRange: null
    },
    tripsDirty: true,
    lastReplayDom: 0
  };

  /* ============================================================
     静态路线与碰撞模型
     ============================================================ */
  const BASE_WPS = SITE.waypoints;
  const OBSTACLE = SITE.avoidance.obstacle;

  // 选点校验（更保守：留足安全间距）
  const STATIC_ZONES = [
    { code: 'rack-a', x0: 3.3 - 0.45, x1: 10.4 + 0.45, y0: 8.75 - 0.45, y1: 10.65 + 0.45, reason: '落在 A 区货架的安全间距内，请另选可通行点' },
    { code: 'rack-b', x0: 13.5 - 0.45, x1: 18.7 + 0.45, y0: 8.75 - 0.45, y1: 10.65 + 0.45, reason: '落在 B 区货架的安全间距内，请另选可通行点' },
    { code: 'inspect', x0: 14.2 - 0.35, x1: 17.8 + 0.35, y0: 0.5 - 0.35, y1: 1.35 + 0.35, reason: '落在待检区货物内，请另选可通行点' },
    { code: 'pallet', x0: 0.45 - 0.35, x1: 1.1 + 0.35, y0: 3.8 - 0.35, y1: 4.8 + 0.35, reason: '落在西侧托盘区，请另选可通行点' }
  ];
  const COLUMNS = [
    { x: 4.1, y: 6.35 }, { x: 8.2, y: 6.35 }, { x: 16.4, y: 6.2 }, { x: 18.7, y: 2.85 }
  ];
  const BOUNDS_SAFE = { x0: 0.6, x1: 19.4, y0: 0.6, y1: 11.4 };
  const DRIVE_ZONES = [
    { x0: 3.3 - 0.25, x1: 10.4 + 0.25, y0: 8.75 - 0.25, y1: 10.65 + 0.25 },
    { x0: 13.5 - 0.25, x1: 18.7 + 0.25, y0: 8.75 - 0.25, y1: 10.65 + 0.25 },
    { x0: 14.2 - 0.2, x1: 17.8 + 0.2, y0: 0.5 - 0.2, y1: 1.35 + 0.2 },
    { x0: 0.45 - 0.2, x1: 1.1 + 0.2, y0: 3.8 - 0.2, y1: 4.8 + 0.2 }
  ];
  const DRIVE_BOUNDS = { x0: 0.35, x1: 19.65, y0: 0.35, y1: 11.65 };

  function inRect(x, y, r) { return x >= r.x0 && x <= r.x1 && y >= r.y0 && y <= r.y1; }

  function validationCollisionAt(x, y) {
    if (!isFinite(x) || !isFinite(y)) return { code: 'nan', reason: '无法在该位置放置航点' };
    if (x < BOUNDS_SAFE.x0 || x > BOUNDS_SAFE.x1 || y < BOUNDS_SAFE.y0 || y > BOUNDS_SAFE.y1) {
      return { code: 'bounds', reason: '超出场地可通行范围（保留 0.6 m 墙距）' };
    }
    for (let i = 0; i < STATIC_ZONES.length; i++) {
      if (inRect(x, y, STATIC_ZONES[i])) return { code: STATIC_ZONES[i].code, reason: STATIC_ZONES[i].reason };
    }
    for (let i = 0; i < COLUMNS.length; i++) {
      if (Math.hypot(x - COLUMNS[i].x, y - COLUMNS[i].y) < 0.69) {
        return { code: 'column', reason: '太靠近立柱，请留出约 0.7 m 间距' };
      }
    }
    if (Math.hypot(x - OBSTACLE.x, y - OBSTACLE.y) < OBSTACLE.radius + 0.5) {
      return { code: 'carton', reason: '此处靠近周转箱，请另选可通行点' };
    }
    return null;
  }

  function driveCollisionAt(x, y) {
    if (x < DRIVE_BOUNDS.x0 || x > DRIVE_BOUNDS.x1 || y < DRIVE_BOUNDS.y0 || y > DRIVE_BOUNDS.y1) return true;
    for (let i = 0; i < DRIVE_ZONES.length; i++) if (inRect(x, y, DRIVE_ZONES[i])) return true;
    for (let i = 0; i < COLUMNS.length; i++) if (Math.hypot(x - COLUMNS[i].x, y - COLUMNS[i].y) < 0.59) return true;
    if (Math.hypot(x - OBSTACLE.x, y - OBSTACLE.y) < OBSTACLE.radius + 0.16) return true;
    return false;
  }

  function samplePolyline(points, step) {
    if (!points || points.length < 2) return [];
    const cum = U.cumulative(points);
    const total = cum[cum.length - 1];
    const n = Math.max(2, Math.ceil(total / (step || 0.08)) + 1);
    const out = [];
    for (let i = 0; i < n; i++) out.push(U.pointAtDistance(points, total * (i / (n - 1)), cum));
    return out;
  }

  /* ============================================================
     路线辅助
     ============================================================ */
  function waypointList() {
    const out = BASE_WPS.map((w, i) => ({ id: w.id, num: i + 1, label: `${i + 1} 号点`, x: w.x, y: w.y, custom: false }));
    state.customWaypoints.forEach((w, i) => {
      const num = 5 + i;
      out.push({ id: 'custom-' + num, num: num, label: `${num} 号点`, x: w.x, y: w.y, custom: true });
    });
    return out;
  }
  function baseWaypointLabels() {
    return BASE_WPS.map((w, i) => ({ id: w.id, num: i + 1, label: `${i + 1} 号点`, x: w.x, y: w.y, custom: false }));
  }
  function previewPlannedPath() {
    if (!state.customWaypoints.length) return SITE.plannedPath;
    const ext = U.catmullRom([BASE_WPS[3]].concat(state.customWaypoints.map((w) => ({ x: w.x, y: w.y }))), 16).slice(1);
    return SITE.plannedPath.concat(ext);
  }
  function buildMissionSite(custom) {
    if (!custom || !custom.length) return SITE;
    const ext = U.catmullRom([BASE_WPS[3]].concat(custom.map((w) => ({ x: w.x, y: w.y }))), 16).slice(1);
    const plannedPath = SITE.plannedPath.concat(ext);
    const reroutePath = SITE.avoidance.reroutePath.concat(ext);
    const waypoints = BASE_WPS.concat(custom.map((w, i) => ({
      id: 'custom-' + (5 + i), label: `${5 + i} 号点`, x: w.x, y: w.y
    })));
    return Object.assign({}, SITE, {
      plannedPath: plannedPath,
      waypoints: waypoints,
      avoidance: Object.assign({}, SITE.avoidance, { reroutePath: reroutePath })
    });
  }
  function routeStats(custom) {
    const site = buildMissionSite(custom);
    const dist = U.pathLength(site.plannedPath);
    return { dist: dist, eta: Math.round(dist / CRUISE), count: 4 + (custom ? custom.length : 0) };
  }
  function strategyLabel(v) {
    return (v || state.strategy) === 'wait' ? '停车等待' : '绕行';
  }

  /* ============================================================
     DOM 引用
     ============================================================ */
  const el = {
    app: $('app'),
    topbar: document.querySelector('.topbar'),
    protoStrip: document.querySelector('.proto-strip'),
    nav: $('bottomNav'),
    linkChip: $('linkChip'),
    linkDrawer: $('linkDrawer'),
    linkDrawerClose: $('linkDrawerClose'),
    modalRoot: $('modalRoot'),
    modalTitle: $('modalTitle'),
    modalBody: $('modalBody'),
    modalCancel: $('modalCancel'),
    modalConfirm: $('modalConfirm'),
    modalMark: $('modalMark'),
    toastHost: $('toastHost'),
    liveRegion: $('liveRegion'),
    // field
    fieldMissionStrip: $('fieldMissionStrip'),
    fieldMissionTitle: $('fieldMissionTitle'),
    fieldMissionMeta: $('fieldMissionMeta'),
    frontView: $('frontView'),
    frontCanvas: $('frontCanvas'),
    takeoverBtn: $('takeoverBtn'),
    takeoverDone: $('takeoverDone'),
    takeoverLabel: $('takeoverLabel'),
    releaseCtrlBtn: $('releaseCtrlBtn'),
    leaseRemaining: $('leaseRemaining'),
    controlState: $('controlState'),
    controlHint: $('controlHint'),
    readoutTarget: $('readoutTarget'),
    readoutSteer: $('readoutSteer'),
    readoutLimit: $('readoutLimit'),
    readoutState: $('readoutState'),
    joyPad: $('joyPad'),
    joyThumb: $('joyThumb'),
    jogFwd: $('jogFwd'),
    jogBack: $('jogBack'),
    estopBtn: $('estopBtn'),
    estopNormal: $('estopNormal'),
    estopActive: $('estopActive'),
    estopReleaseBtn: $('estopReleaseBtn'),
    estopNote: $('estopNote'),
    // map
    mapStage: $('mapStage'),
    mapCanvas: $('mapCanvas'),
    mapLabels: $('mapLabels'),
    mapWrap: $('mapWrap'),
    mapModeTabs: $('mapModeTabs'),
    modeBrowse: $('modeBrowse'),
    modeSelect: $('modeSelect'),
    modeTabs: $$('.map-mode-tabs .u039-tab'),
    viewBtns: $$('.view-btn'),
    mapHint: $('mapHint'),
    mapValidation: $('mapValidation'),
    mapValidationText: $('mapValidationText'),
    mapCompass: $('mapCompass'),
    scaleBar: $('scaleBar'),
    scaleLabel: $('scaleLabel'),
    mapPointCount: $('mapPointCount'),
    eventStrip: $('eventStrip'),
    undoPill: $('undoPill'),
    undoNum: $('undoNum'),
    undoText: $('undoText'),
    undoBtn: $('undoBtn'),
    routeSheet: $('routeSheet'),
    sheetGrip: $('sheetGrip'),
    sheetHead: $('sheetHead'),
    sheetKicker: $('sheetKicker'),
    sheetTitle: $('sheetTitle'),
    sheetMeta: $('sheetMeta'),
    sheetState: $('sheetState'),
    mapEstopBtn: $('mapEstopBtn'),
    sheetBody: $('sheetBody'),
    sheetFoot: $('sheetFoot'),
    sheetViews: $$('[data-sheet-view]'),
    footGroups: $$('[data-foot]'),
    slideConfirm: $('slideConfirm'),
    slideTrack: $('slideTrack'),
    slideThumb: $('slideThumb'),
    slideLive: $('slideLive'),
    sumWp: $('sumWp'), sumDist: $('sumDist'), sumEta: $('sumEta'),
    sumStrategy: $('sumStrategy'), sumCustom: $('sumCustom'),
    previewNote: $('previewNote'),
    wpList: $('wpList'), wpModeNote: $('wpModeNote'),
    missionPct: $('missionPct'),
    missionProgress: $('missionProgress'),
    missionProgressBar: $('missionProgressBar'),
    missionNext: $('missionNext'),
    missionRemain: $('missionRemain'),
    missionDist: $('missionDist'),
    missionElapsed: $('missionElapsed'),
    missionNote: $('missionNote'),
    eventLog: $('eventLog'), eventCount: $('eventCount'),
    arrivedEvents: $('arrivedEvents'), arriveEventCount: $('arriveEventCount'),
    arriveDist: $('arriveDist'), arriveTime: $('arriveTime'), arriveAvoid: $('arriveAvoid'), arriveAdded: $('arriveAdded'),
    arrivalTitle: $('arrivalTitle'), arrivalSub: $('arrivalSub'),
    btnPause: $('btnPause'), btnTakeoverMap: $('btnTakeoverMap'), btnEndMission: $('btnEndMission'),
    btnResume: $('btnResume'), btnTakeoverMapPaused: $('btnTakeoverMapPaused'), btnEndPaused: $('btnEndPaused'),
    btnGoDetour: $('btnGoDetour'), btnEndWaiting: $('btnEndWaiting'),
    btnRestart: $('btnRestart'), btnEndInterrupted: $('btnEndInterrupted'),
    btnReplayAvoid: $('btnReplayAvoid'), btnViewTrip: $('btnViewTrip'), btnNewRun: $('btnNewRun'),
    btnMapReleaseEstop: $('btnMapReleaseEstop'),
    // trips
    tripsListView: $('tripsListView'),
    tripList: $('tripList'),
    tripCount: $('tripCount'),
    replayView: $('replayView'),
    replayBack: $('replayBack'),
    replayTitle: $('replayTitle'),
    replaySub: $('replaySub'),
    replayAvoid: $('replayAvoid'),
    replayStage: $('replayStage'),
    replayWrap: $('replayWrap'),
    replayCanvas: $('replayCanvas'),
    replayLabels: $('replayLabels'),
    replayPlay: $('replayPlay'),
    replayTime: $('replayTime'),
    replayDur: $('replayDur'),
    replaySpeed: $('replaySpeed'),
    replayEvent: $('replayEvent'),
    replayProgress: $('replayProgress'),
    replayRange: $('replayRange'),
    tlFill: $('tlFill'), tlPause: $('tlPause'), tlTicks: $('tlTicks'), tlThumb: $('tlThumb'),
    timeline: $('timeline'),
    // device
    speedSlider: $('speedSlider'),
    speedTrack: $('speedTrack'),
    speedThumb: $('speedThumb'),
    speedBubble: $('speedBubble'),
    speedSliderCaption: $('speedSliderCaption'),
    speedOpts: $$('.speed-opt'),
    themeOpts: $$('.theme-opt'),
    strategyOpts: $$('.strategy-opt'),
    retestLink: $('retestLink'),
    linkLastCheck: $('linkLastCheck'),
    resetDemo: $('resetDemo'),
    speedSeg: document.querySelector('.seg-speed'),
    pageScroll: document.querySelector('.device-page')
  };

  let mapScene = null;
  let mapInited = false;
  let lastUiPhase = 'idle';
  let lastFoot = 'plan';
  let planSig = '';
  let mapBandTopPx = 122;
  let lastMapHud = 0;
  let lastRefresh = 0;
  let lastTick = 0;
  let sheetSuppressClickUntil = 0;
  let holdState = { holding: false, p: 0, last: 0, raf: 0, keyboard: false, confirmPending: false };
  let modalCb = null;
  let modalLastFocus = null;
  let drawerLastFocus = null;
  let validationTimer = 0;
  let retestTimer = 0;
  let slide = {
    x: 0, v: 0, target: 0, raf: 0, drag: null, done: false, max: 0, thumb: 48, pad: 4,
    idleTimer: 0, confirmTimer: 0
  };
  let front = {
    ctx: null, built: false, buckets: null, obstacleBuckets: null,
    palette: ['#6b8577', '#879784', '#a3a892', '#c0b99f', '#d6c9ac', '#e9dcc0', '#f4ecd9'],
    obstaclePalette: ['#9a7734', '#bd9344', '#d9ab5a', '#e7b45c', '#f3d9a4'],
    dpr: 1, lastDraw: 0, dirty: true, lastPose: null
  };

  /* ============================================================
     Toast / aria
     ============================================================ */
  const TOAST_ICONS = {
    info: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="8.6"/><path d="M12 11v5"/><circle cx="12" cy="7.7" r=".9" fill="currentColor" stroke="none"/></svg>',
    ok: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m5.5 12.5 4.2 4.2L18.5 7"/></svg>',
    warn: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3.2 21 19.5H3L12 3.2Z"/><path d="M12 9.3v4.7"/><circle cx="12" cy="16.8" r=".9" fill="currentColor" stroke="none"/></svg>',
    danger: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7.6 3h8.8L21 7.6v8.8L16.4 21H7.6L3 16.4V7.6L7.6 3Z"/><path d="M9 9l6 6M15 9l-6 6"/></svg>'
  };
  const toastTimes = {};

  function toast(message, opts) {
    opts = opts || {};
    const kind = opts.kind || 'info';
    const key = opts.key || message;
    const now = performance.now();
    if (toastTimes[key] && now - toastTimes[key] < 1400) return;
    toastTimes[key] = now;
    const host = el.toastHost;
    while (host.children.length >= 3) {
      const first = host.firstElementChild;
      if (first) dismissToast(first);
      else break;
    }
    const node = document.createElement('div');
    node.className = 'toast';
    node.dataset.kind = kind;
    const icon = document.createElement('span');
    icon.className = 'toast-icon';
    icon.innerHTML = TOAST_ICONS[kind] || TOAST_ICONS.info;
    const text = document.createElement('span');
    text.className = 'toast-text';
    const b = document.createElement('b');
    b.textContent = message;
    text.appendChild(b);
    if (opts.detail) {
      const sm = document.createElement('small');
      sm.textContent = opts.detail;
      text.appendChild(sm);
    }
    const x = document.createElement('button');
    x.type = 'button';
    x.className = 'toast-x';
    x.setAttribute('aria-label', '关闭提示');
    x.innerHTML = '<svg class="ic" viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18"/></svg>';
    node.appendChild(icon); node.appendChild(text); node.appendChild(x);
    host.appendChild(node);
    requestAnimationFrame(() => node.classList.add('is-in'));
    const dur = opts.duration || 3600;
    node._timer = setTimeout(() => dismissToast(node), dur);
    x.addEventListener('click', () => dismissToast(node));
  }
  function dismissToast(node) {
    if (!node || node._dismissed) return;
    node._dismissed = true;
    clearTimeout(node._timer);
    node.classList.add('is-out');
    node.classList.remove('is-in');
    setTimeout(() => { if (node.parentNode) node.parentNode.removeChild(node); }, reducedMotion() ? 0 : 260);
  }
  function announce(text) {
    if (!el.liveRegion) return;
    el.liveRegion.textContent = '';
    setTimeout(() => { el.liveRegion.textContent = text; }, 30);
  }

  /* ============================================================
     抽屉 / 确认框 / 焦点
     ============================================================ */
  function getFocusable(root) {
    return $$('button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])', root)
      .filter((n) => !n.hasAttribute('disabled') && n.getClientRects().length > 0);
  }
  function trapTab(e, root) {
    if (e.key !== 'Tab') return;
    const list = getFocusable(root);
    if (!list.length) return;
    const first = list[0], last = list[list.length - 1];
    if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
    else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
  }

  function openDrawer() {
    if (el.modalRoot.classList.contains('is-open')) return;
    drawerLastFocus = document.activeElement;
    el.linkDrawer.inert = false;
    el.linkDrawer.removeAttribute('aria-hidden');
    el.linkDrawer.classList.add('is-open');
    setTimeout(() => { try { el.linkDrawerClose.focus({ preventScroll: true }); } catch (e) {} }, 30);
  }
  function closeDrawer() {
    if (!el.linkDrawer.classList.contains('is-open')) return;
    el.linkDrawer.classList.remove('is-open');
    el.linkDrawer.setAttribute('aria-hidden', 'true');
    el.linkDrawer.inert = true;
    if (drawerLastFocus && typeof drawerLastFocus.focus === 'function' && document.contains(drawerLastFocus)) {
      try { drawerLastFocus.focus({ preventScroll: true }); } catch (e) {}
    }
    drawerLastFocus = null;
  }

  function openModal(opts) {
    opts = opts || {};
    modalCb = typeof opts.onConfirm === 'function' ? opts.onConfirm : null;
    modalLastFocus = document.activeElement;
    el.modalTitle.textContent = opts.title || '确认操作';
    el.modalBody.textContent = opts.body || '';
    el.modalConfirm.textContent = opts.confirmLabel || '确认';
    el.modalCancel.textContent = opts.cancelLabel || '取消';
    el.modalConfirm.classList.toggle('is-danger', !!opts.danger);
    el.modalRoot.inert = false;
    el.modalRoot.removeAttribute('aria-hidden');
    el.modalRoot.classList.add('is-open');
    setTimeout(() => {
      try { (opts.focusConfirm ? el.modalConfirm : el.modalCancel).focus({ preventScroll: true }); } catch (e) {}
    }, 30);
  }
  function closeModal(confirmed) {
    if (!el.modalRoot.classList.contains('is-open')) return;
    const cb = modalCb;
    modalCb = null;
    el.modalRoot.classList.remove('is-open');
    el.modalRoot.setAttribute('aria-hidden', 'true');
    el.modalRoot.inert = true;
    if (modalLastFocus && typeof modalLastFocus.focus === 'function' && document.contains(modalLastFocus) && modalLastFocus.getClientRects().length) {
      try { modalLastFocus.focus({ preventScroll: true }); } catch (e) {}
    }
    modalLastFocus = null;
    if (confirmed && cb) cb();
  }

  /* ============================================================
     主题 / 速度 / 策略 / 链路
     ============================================================ */
  function applyTheme(theme) {
    state.theme = theme === 'light' ? 'light' : 'dark';
    ROOT.dataset.theme = state.theme;
    const setVal = state.theme === 'light' ? 'day' : 'night';
    el.themeOpts.forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.themeSet === setVal)));
  }
  function updateSpeedUI() {
    const v = state.speedLimit;
    const p = (v - 0.2) / 0.3;
    if (el.speedSlider) {
      el.speedSlider.style.setProperty('--v', clamp(p, 0, 1).toFixed(4));
      el.speedBubble.textContent = v.toFixed(2) + ' m/s';
      el.speedSliderCaption.textContent = '当前 ' + v.toFixed(2) + ' m/s · 云端上限 0.50 m/s';
      el.speedThumb.setAttribute('aria-valuenow', v.toFixed(2));
      el.speedThumb.setAttribute('aria-valuetext', v.toFixed(2) + ' 米每秒');
      $$('.u017-ticks span', el.speedSlider).forEach((t, i) => t.classList.toggle('on', i / 3 <= p + 0.001));
    }
    el.speedOpts.forEach((b) => b.setAttribute('aria-pressed', String(Math.abs(parseFloat(b.dataset.speed) - v) < 0.001)));
    el.readoutLimit.textContent = v.toFixed(2) + ' m/s';
    el.readoutLimit.classList.remove('is-warn');
  }
  function setSpeedLimit(v, opts) {
    v = clamp(Math.round(v * 10) / 10, 0.2, 0.5);
    if (Math.abs(v - state.speedLimit) < 0.001) { updateSpeedUI(); return; }
    state.speedLimit = v;
    updateSpeedUI();
    if (state.control.active) renewLease();
    if (opts && opts.announce) announce('速度上限 ' + v.toFixed(2) + ' 米每秒');
    refreshUI(true);
  }
  function updateStrategyUI() {
    el.strategyOpts.forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.strategy === state.strategy)));
    el.sumStrategy && (el.sumStrategy.textContent = strategyLabel());
  }
  function setStrategy(v, opts) {
    state.strategy = v === 'wait' ? 'wait' : 'detour';
    updateStrategyUI();
    if (opts && opts.announce) announce('避障策略：' + strategyLabel());
    refreshUI(true);
  }
  function updateRttUI() {
    $$('.js-rtt').forEach((n) => { n.textContent = String(state.link.rtt); });
    if (el.linkLastCheck) el.linkLastCheck.textContent = state.link.lastCheck;
  }
  function retestLink() {
    if (state.link.testing) return;
    state.link.testing = true;
    el.retestLink.disabled = true;
    el.retestLink.setAttribute('aria-busy', 'true');
    el.retestLink.innerHTML = '<svg class="ic ic-sm" viewBox="0 0 24 24" aria-hidden="true"><path d="M20 11a8 8 0 0 0-14.7-3M4 13a8 8 0 0 0 14.7 3"/><path d="M4 5v5h5M20 19v-5h-5"/></svg>测量中…';
    clearTimeout(retestTimer);
    retestTimer = setTimeout(() => {
      const seq = [84, 89, 82, 86];
      state.link.rtt = seq[state.link.seq % seq.length];
      state.link.seq++;
      state.link.lastCheck = '刚刚';
      state.link.testing = false;
      el.retestLink.disabled = false;
      el.retestLink.removeAttribute('aria-busy');
      el.retestLink.innerHTML = '<svg class="ic ic-sm" viewBox="0 0 24 24" aria-hidden="true"><path d="M20 11a8 8 0 0 0-14.7-3M4 13a8 8 0 0 0 14.7 3"/><path d="M4 5v5h5M20 19v-5h-5"/></svg>重新测速';
      updateRttUI();
      toast('链路已重测 · RTT ' + state.link.rtt + ' ms', { kind: 'ok', detail: '模拟测量，非真实网络数据', key: 'link-retest' });
    }, 850);
  }

  /* ============================================================
     Tab 切换
     ============================================================ */
  const TABS = ['field', 'map', 'trips', 'device'];
  const TAB_LABELS = { field: '现场', map: '地图', trips: '行程', device: '设备' };

  function setTab(name, opts) {
    opts = opts || {};
    if (!TABS.includes(name)) return;
    if (name === state.tab) {
      if (name === 'trips' && state.replay.open) closeReplay();
      return;
    }
    const prev = state.tab;
    const hadControl = state.control.active;
    if (prev === 'field' && hadControl) {
      stopMotionInputs(true);
      releaseControl('leave', { silent: true });
    }
    if (prev === 'trips' && state.replay.open) {
      state.replay.playing = false;
      updateReplayPlayButton();
    }
    state.tab = name;
    el.app.dataset.tab = name;
    TABS.forEach((t) => {
      const btn = $('nav' + t.charAt(0).toUpperCase() + t.slice(1));
      if (btn) {
        const active = t === name;
        btn.classList.toggle('is-active', active);
        btn.setAttribute('aria-selected', String(active));
        btn.tabIndex = active ? 0 : -1;
      }
      const panel = $('panel-' + t);
      if (panel) {
        const active = t === name;
        panel.classList.toggle('is-active', active);
        panel.setAttribute('aria-hidden', String(!active));
        panel.inert = !active;
      }
    });
    // 3D 场景只在可见页签存活：离开即释放 WebGL，返回时按状态重建。
    // 这规避了离屏 WebGL 画布在部分环境下的崩溃/上下文丢失，也降低内存占用。
    if (prev === 'map' && name !== 'map') disposeMapScene();
    if (prev === 'trips' && name !== 'trips') disposeReplayScene();
    if (name === 'map') {
      ensureMap();
      if (mapScene) mapScene.resize();
      positionModePill();
      lastMapHud = 0;
    } else if (name === 'field') {
      front.dirty = true;
      updateLeaseUI(performance.now());
    } else if (name === 'trips') {
      if (state.replay.open && state.replay.trip) {
        setupReplayScene(state.replay.trip, state.replay.time);
      } else {
        el.tripsListView.hidden = false;
        el.replayView.hidden = true;
        state.tripsDirty = true;
      }
    }
    if (prev === 'field' && hadControl) {
      toast('控制已释放', { kind: 'info', detail: '已切离现场，车辆停稳', key: 'control-leave' });
    }
    if (opts.announce) announce('切换到' + TAB_LABELS[name]);
    refreshUI(true);
  }

  /* ============================================================
     地图场景初始化与 HUD
     ============================================================ */
  function replaceCanvasNode(oldCanvas) {
    if (!oldCanvas || !oldCanvas.parentNode) return oldCanvas;
    const fresh = oldCanvas.cloneNode(false);
    oldCanvas.parentNode.replaceChild(fresh, oldCanvas);
    return fresh;
  }

  function disposeMapScene() {
    if (mapScene) {
      try { mapScene.dispose(); } catch (e) {}
      mapScene = null;
    }
    mapInited = false;
    if (el.mapLabels) el.mapLabels.innerHTML = '';
    if (el.mapCanvas && el.mapCanvas.parentNode) el.mapCanvas = replaceCanvasNode(el.mapCanvas);
    state._trajLen = -1;
  }

  function obstacleLabelForState() {
    const sim = state.sim;
    if (!sim) return '';
    const evs = sim.events || [];
    if (evs.some((e) => e.kind === 'arrived' || e.kind === 'avoided')) return '周转箱 · 已避让';
    if (evs.some((e) => e.kind === 'reroute_started' || e.kind === 'replan_ready')) return '周转箱 · 绕行 +' + ADDED_M.toFixed(1) + ' m';
    if (state.mission.waitHold) return '周转箱 · 已停车等待';
    return '周转箱 · 已停车';
  }

  function restoreMapContent() {
    if (!mapScene) return;
    const sim = state.sim;
    const site = state.mission.site || SITE;
    mapScene.hideRejection();
    mapScene.setSelecting(state.selectMode);
    mapScene.resetMissionView();
    mapScene.setWaypoints(waypointList());
    mapScene.setRobot(state.pose);
    if (!sim) {
      mapScene.setPlanned(previewPlannedPath(), { opacity: 0.95 });
      state._trajLen = -1;
      return;
    }
    mapScene.setPlanned(site.plannedPath || SITE.plannedPath, { opacity: 0.95 });
    const evs = sim.events || [];
    const hasObs = !!sim.obstacleVisible || evs.some((e) => e.kind === 'obstacle_detected');
    if (hasObs) {
      mapScene.showObstacle({ label: obstacleLabelForState() || '周转箱' });
      mapScene.fadePlanned(0.18, 0);
      const replanned = evs.some((e) => e.kind === 'reroute_started' || e.kind === 'replan_ready');
      if (replanned || (!state.mission.waitHold && state.mission.strategySnapshot !== 'wait')) {
        mapScene.setReroute(site.avoidance ? site.avoidance.reroutePath : SITE.avoidance.reroutePath);
        mapScene._finishReroute();
      }
    }
    if (sim.trajectory && sim.trajectory.length > 1) {
      mapScene.setTrajectory(sim.trajectory);
      state._trajLen = sim.trajectory.length;
    } else {
      state._trajLen = -1;
    }
  }

  function ensureMap() {
    if (mapScene) return;
    if (!window.RP || !window.RP.Scene) return;
    mapScene = new window.RP.Scene(el.mapCanvas, el.mapLabels, {
      interactive: true,
      labelMode: 'map',
      onTap: handleMapTap,
      isReduced: reducedMotion
    });
    mapInited = true;
    mapScene.resize();
    updateMapFraming(false);
    mapScene.setView(state.viewMode, { animate: false });
    restoreMapContent();
    if (!state.mapSeen) {
      state.mapSeen = true;
      mapScene.startIntro();
    } else {
      mapScene.revealNow();
    }
    el.mapPointCount.textContent = SITE.pointCloud.count.toLocaleString('en-US');
    positionModePill();
    el.scaleLabel.title = '示意比例，随视角变化';
    el.scaleLabel.setAttribute('aria-label', '示意比例，随视角变化');
  }

  function mapBandTop() {
    const info = document.querySelector('.map-info');
    const orient = document.querySelector('.map-orient');
    const hint = document.querySelector('.map-hint');
    const controls = document.querySelector('.map-controls');
    if (!info || !orient || !hint || !controls) return 122;
    const left = info.offsetHeight + orient.offsetHeight + hint.offsetHeight + 10;
    const right = controls.offsetHeight;
    return Math.round(10 + Math.max(left, right) + 8);
  }

  function updateMapFraming(animate) {
    if (!mapScene) return;
    const stageH = el.mapStage.clientHeight;
    if (!stageH) return;
    if (state.sheetDetent === 'full') return;
    mapBandTopPx = mapBandTop();
    const bottom = stageH - state.sheetHeight - 22;
    if (bottom - mapBandTopPx < 110) return;
    mapScene.setBand(mapBandTopPx, bottom, { animate: !!animate });
  }

  function positionModePill() {
    if (!el.mapModeTabs) return;
    const tabs = $$('.u039-tab', el.mapModeTabs);
    if (!tabs.length) return;
    const sel = tabs.find((t) => t.getAttribute('aria-selected') === 'true') || tabs[0];
    const left = sel.offsetLeft;
    const width = sel.offsetWidth;
    if (!width) return;
    el.mapModeTabs.style.setProperty('--x', left + 'px');
    el.mapModeTabs.style.setProperty('--w', width + 'px');
  }

  function updateMapHud() {
    if (!mapScene || state.tab !== 'map') return;
    try {
      const p1 = mapScene.projectPoint(10, 6, 0.05);
      const p2 = mapScene.projectPoint(10, 7.0, 0.05);
      if (p1 && p2) {
        const dx = p2.x - p1.x, dy = p2.y - p1.y;
        if (Math.hypot(dx, dy) > 1) {
          const deg = Math.atan2(dx, -dy) * 180 / Math.PI;
          const svg = el.mapCompass.querySelector('svg');
          if (svg) svg.style.transform = 'rotate(' + deg.toFixed(1) + 'deg)';
        }
      }
      const e1 = mapScene.projectPoint(10, 6, 0.05);
      const e2 = mapScene.projectPoint(11, 6, 0.05);
      if (e1 && e2) {
        const ppm = Math.hypot(e2.x - e1.x, e2.y - e1.y);
        if (ppm > 0.01) {
          let meters = 1;
          [1, 2, 5, 10].forEach((m) => { if (m * ppm <= 78) meters = m; });
          let px = meters * ppm;
          if (px < 22) { meters = 1; px = ppm; }
          el.scaleBar.style.width = clamp(px, 18, 90).toFixed(0) + 'px';
          el.scaleLabel.textContent = '≈ ' + meters + ' m';
        }
      }
    } catch (e) { /* 首帧相机未就绪时忽略 */ }
  }

  function updateMapHint(phase) {
    let text;
    if (state.selectMode) text = '选点中 · 旋转已锁定 · 点击可通行地面';
    else if (state.viewMode === 'top') text = '俯视 · 双指缩放';
    else text = '拖动旋转 · 双指缩放';
    el.mapHint.textContent = text;
    el.mapHint.dataset.mode = state.selectMode ? 'select' : state.viewMode;
  }

  /* ============================================================
     选点 / 校验 / 撤销
     ============================================================ */
  function showValidation(text) {
    el.mapValidationText.textContent = text;
    el.mapValidation.hidden = false;
    clearTimeout(validationTimer);
    validationTimer = setTimeout(() => { el.mapValidation.hidden = true; }, 4600);
    announce('未能添加航点：' + text);
  }
  function hideValidation() {
    clearTimeout(validationTimer);
    el.mapValidation.hidden = true;
  }

  function validateCandidate(x, y) {
    const point = { x: x, y: y };
    const col = validationCollisionAt(x, y);
    if (col) return { ok: false, reason: col.reason, point: point };
    if (state.customWaypoints.length >= MAX_CUSTOM) {
      return { ok: false, reason: '最多添加 ' + MAX_CUSTOM + ' 个新航点，可先撤销再选', point: point };
    }
    const all = BASE_WPS.concat(state.customWaypoints);
    for (let i = 0; i < all.length; i++) {
      if (Math.hypot(x - all[i].x, y - all[i].y) < 0.6) {
        return { ok: false, reason: '离已有航点太近（小于 0.6 m），请换个位置', point: point };
      }
    }
    // 追加后的整段新路线必须避开货架 / 立柱 / 周转箱
    const next = state.customWaypoints.concat([{ x: x, y: y }]);
    const ext = U.catmullRom([BASE_WPS[3]].concat(next), 16).slice(1);
    const samples = samplePolyline(ext, 0.08);
    for (let i = 0; i < samples.length; i++) {
      const c = validationCollisionAt(samples[i].x, samples[i].y);
      if (c) return { ok: false, reason: '新路线会经过障碍或货架，请换一个可通行点', point: point };
    }
    return { ok: true, point: point };
  }

  function handleMapTap(hit) {
    if (!state.selectMode) return;
    if (getPhase() !== 'idle') return;
    if (state.estopActive) return;
    if (!hit) {
      showValidation('请点击地面或点云中的可通行区域');
      return;
    }
    if (!isFinite(hit.x) || !isFinite(hit.y)) {
      showValidation('无法读取该位置的坐标，请再点一次');
      return;
    }
    const check = validateCandidate(hit.x, hit.y);
    if (!check.ok) {
      showValidation(check.reason);
      if (mapScene) {
        if (hit.x > -3 && hit.x < 23 && hit.y > -3 && hit.y < 15) mapScene.showRejection(hit.x, hit.y);
      }
      return;
    }
    hideValidation();
    state.customWaypoints.push({ x: check.point.x, y: check.point.y });
    const num = 4 + state.customWaypoints.length;
    mapScene.setWaypoints(waypointList());
    mapScene.setPlanned(previewPlannedPath(), { opacity: 0.95 });
    refreshPlanUI(true);
    updateUndoPill(getPhase());
    refreshSheetHeader(getPhase());
    announce('已添加 ' + num + ' 号点，仅更新预览，尚未下发');
    refreshUI(true);
  }

  function undoLastWaypoint() {
    if (!state.customWaypoints.length) return;
    if (getPhase() !== 'idle' || state.estopActive) return;
    const removedNum = 4 + state.customWaypoints.length;
    state.customWaypoints.pop();
    const nextNum = 4 + state.customWaypoints.length;
    mapScene.setWaypoints(waypointList());
    mapScene.setPlanned(previewPlannedPath(), { opacity: 0.95 });
    refreshPlanUI(true);
    updateUndoPill(getPhase());
    refreshSheetHeader(getPhase());
    toast('已撤销 ' + removedNum + ' 号点', { kind: 'info', detail: '路线已回到 ' + (nextNum) + ' 个航点', key: 'undo-' + removedNum + '-' + Date.now() });
    announce('已撤销 ' + removedNum + ' 号点');
    refreshUI(true);
  }

  function updateUndoPill(phase) {
    const show = state.customWaypoints.length > 0 && phase === 'idle';
    el.undoPill.hidden = !show;
    if (show) {
      const n = 4 + state.customWaypoints.length;
      el.undoNum.textContent = String(n);
      el.undoText.textContent = '已加 ' + n + ' 号点';
    }
  }

  function setSelectMode(on) {
    const phase = getPhase();
    if (on && (phase !== 'idle' || state.estopActive)) {
      let detail = '先结束本次巡迹，再修改路线';
      if (phase === 'running' || phase === 'replanning') detail = '巡迹进行中，先在下方暂停或结束';
      else if (phase === 'paused' || phase === 'waiting' || phase === 'interrupted') detail = '先在下方结束本次巡迹';
      else if (state.estopActive) detail = '先解除急停';
      toast('当前无法选点', { kind: 'info', detail: detail, key: 'cannot-select' });
      return;
    }
    if (state.selectMode === !!on) {
      updateModeTabs(phase);
      return;
    }
    state.selectMode = !!on;
    if (mapScene) mapScene.setSelecting(state.selectMode);
    if (!on) { hideValidation(); if (mapScene) mapScene.hideRejection(); }
    else {
      if (state.sheetDetent !== 'collapsed') setSheetDetent('collapsed', { animate: true });
      announce('已进入选点模式，旋转已锁定，点击可通行地面添加航点');
    }
    updateModeTabs(phase);
    updateMapHint(phase);
    positionModePill();
    refreshUI(true);
  }

  function updateModeTabs(phase) {
    const editable = phase === 'idle';
    if (state.selectMode && !editable) {
      state.selectMode = false;
      if (mapScene) mapScene.setSelecting(false);
    }
    const sel = state.selectMode && editable;
    el.modeBrowse.setAttribute('aria-selected', String(!sel));
    el.modeSelect.setAttribute('aria-selected', String(sel));
    el.modeBrowse.tabIndex = sel ? -1 : 0;
    el.modeSelect.tabIndex = sel ? 0 : -1;
    el.modeSelect.setAttribute('aria-disabled', String(!editable));
    el.mapModeTabs.dataset.mode = sel ? 'select' : 'browse';
    el.mapStage.classList.toggle('is-selecting', sel);
    positionModePill();
  }

  /* ============================================================
     地图底部抽屉（#336 三段 detent 适配）
     ============================================================ */
  function computeSheetDetents() {
    const stageH = el.mapStage.clientHeight || 600;
    const gripH = el.sheetGrip.offsetHeight || 44;
    const headH = el.sheetHead.offsetHeight || 64;
    // 以较高的按钮栏（计划态带滑轨约 92px）为基准，避免任何阶段底部主操作被裁切
    let footH = Math.max(el.sheetFoot.offsetHeight || 78, 92);
    const base = gripH + headH + footH + 8;
    const collapsed = Math.min(Math.max(base, 196), Math.round(stageH * 0.36));
    const half = Math.min(Math.max(collapsed + 110, Math.round(stageH * 0.44)), stageH - 150);
    const full = Math.max(half + 80, stageH - 126);
    return { collapsed: Math.round(collapsed), half: Math.round(half), full: Math.round(full) };
  }

  function applySheetHeight(h) {
    state.sheetHeight = h;
    el.mapStage.style.setProperty('--sheet-h', h + 'px');
    el.app.style.setProperty('--sheet-h', h + 'px');
  }

  function refreshSheetMetrics(animate) {
    const dets = computeSheetDetents();
    state.sheetDetents = dets;
    const target = dets[state.sheetDetent] != null ? dets[state.sheetDetent] : dets.collapsed;
    const prev = state.sheetHeight;
    applySheetHeight(target);
    if (Math.abs(prev - target) > 1.5 && state.sheetDetent !== 'full') {
      updateMapFraming(!!animate);
    }
  }

  function setSheetDetent(name, opts) {
    opts = opts || {};
    if (!['collapsed', 'half', 'full'].includes(name)) name = 'collapsed';
    state.sheetDetent = name;
    el.mapStage.dataset.detent = name;
    el.mapStage.classList.remove('is-dragging');
    el.routeSheet.classList.remove('is-dragging');
    const dets = computeSheetDetents();
    state.sheetDetents = dets;
    const target = dets[name];
    applySheetHeight(target);
    el.sheetGrip.setAttribute('aria-expanded', String(name !== 'collapsed'));
    if (name !== 'full') {
      updateMapFraming(opts.animate !== false);
    }
  }

  function cycleSheet() {
    if (performance.now() < sheetSuppressClickUntil) return;
    const order = ['collapsed', 'half', 'full'];
    const i = order.indexOf(state.sheetDetent);
    setSheetDetent(order[(i + 1) % order.length], { animate: true });
  }

  function beginSheetDrag(e) {
    if (e.button != null && e.button !== 0) return;
    if (state.sheetDrag) return;
    const dets = computeSheetDetents();
    state.sheetDrag = {
      id: e.pointerId, startY: e.clientY, startH: state.sheetHeight || dets.collapsed,
      lastY: e.clientY, lastT: performance.now(), vel: 0, moved: false, dets: dets
    };
    el.mapStage.classList.add('is-dragging');
    el.routeSheet.classList.add('is-dragging');
  }

  function onSheetMove(e) {
    const d = state.sheetDrag;
    if (!d || e.pointerId !== d.id) return;
    const now = performance.now();
    const dy = e.clientY - d.startY;
    if (Math.abs(dy) > 4) d.moved = true;
    const dt = Math.max(1, now - d.lastT);
    d.vel = d.vel * 0.65 + ((e.clientY - d.lastY) / dt) * 0.35;
    d.lastY = e.clientY; d.lastT = now;
    const dets = computeSheetDetents();
    let h = d.startH - dy;
    if (h > dets.full) h = dets.full + (h - dets.full) * 0.18;
    if (h < dets.collapsed) h = dets.collapsed - (dets.collapsed - h) * 0.18;
    h = clamp(h, dets.collapsed - 26, dets.full + 26);
    applySheetHeight(h);
    if (d.moved) {
      // 拖动期间不让页面滚动/选中文本
      if (e.cancelable) e.preventDefault();
    }
  }
  function endSheetDrag(e) {
    const d = state.sheetDrag;
    if (!d) return;
    if (e && e.pointerId != null && e.pointerId !== d.id) return;
    state.sheetDrag = null;
    el.mapStage.classList.remove('is-dragging');
    el.routeSheet.classList.remove('is-dragging');
    if (!d.moved) {
      return; // 交给 click 处理（grip / head）
    }
    sheetSuppressClickUntil = performance.now() + 380;
    const dets = computeSheetDetents();
    const proj = state.sheetHeight - d.vel * 0.16;
    let best = 'collapsed', bestD = Infinity;
    ['collapsed', 'half', 'full'].forEach((n) => {
      const dist = Math.abs(dets[n] - proj);
      if (dist < bestD) { bestD = dist; best = n; }
    });
    setSheetDetent(best, { animate: true });
  }

  /* ============================================================
     任务 / 模拟器
     ============================================================ */
  function missionActive() {
    return !!state.sim;
  }
  function getPhase() {
    if (state.estopActive) return 'estopped';
    const s = state.sim;
    if (!s || s.phase === 'idle') return 'idle';
    if (state.mission.interrupted) return 'interrupted';
    if (state.mission.waitHold) return 'waiting';
    if (s.phase === 'arrived') return 'arrived';
    if (s.phase === 'estopped') return 'estopped';
    if (s.paused) return 'paused';
    if (s.phase === 'replanning') return 'replanning';
    return 'running';
  }
  function nextWaypointLabel() {
    const s = state.sim;
    if (!s || !state.mission.site) return '终点';
    const list = state.mission.site.waypoints;
    const i = s.nextWaypointIndex || 0;
    return i < list.length ? list[i].label : '终点';
  }
  function simMetrics() {
    const s = state.sim;
    if (!s) return { dist: 0, total: 0, remain: 0, pct: 0, elapsed: 0, next: '终点' };
    return {
      dist: s.distance || 0,
      total: s.totalDistance || 0,
      remain: s.remaining == null ? 0 : s.remaining,
      pct: clamp(Math.round((s.progress || 0) * 100), 0, 100),
      elapsed: s.elapsedSim || 0,
      next: nextWaypointLabel()
    };
  }
  function countAvoided() {
    if (!state.sim || !state.sim.events) return 0;
    return state.sim.events.filter((e) => e.kind === 'avoided').length;
  }
  function hasObstacleEvent() {
    return !!(state.sim && state.sim.events && state.sim.events.some((e) => e.kind === 'obstacle_detected'));
  }
  function interruptionLabel() {
    if (state.mission.reason === 'estop') return '急停中断';
    if (state.mission.reason === 'takeover') return '接管中断';
    return '已中断';
  }

  function startMission(opts) {
    opts = opts || {};
    const phase0 = getPhase();
    if (state.estopActive || !['idle', 'arrived', 'interrupted'].includes(phase0)) {
      if (state.estopActive) toast('急停中 · 先解除急停', { kind: 'warn', key: 'need-estop-release' });
      return false;
    }
    if (state.control.active) releaseControl('start', { silent: true });
    if (phase0 !== 'idle') {
      // 从已到达 / 已中断直接开始新一次模拟（重播避障 / 重新开始）
      state.sim = null;
      state.poseSource = 'manual';
      state.pose = { x: SITE.start.x, y: SITE.start.y, yaw: SITE.start.yaw || 0 };
      state.manualPose = { x: SITE.start.x, y: SITE.start.y, yaw: SITE.start.yaw || 0 };
    }
    if (!mapScene) ensureMap();
    hideValidation();
    state._trajLen = -1;
    lastLogSig = '';
    const custom = state.customWaypoints.map((w) => ({ x: w.x, y: w.y }));
    const site = buildMissionSite(custom);
    let sim;
    try {
      sim = new RoveSim(site, { speed: CRUISE, timeScale: TIME_SCALE, avoidObstacle: true });
    } catch (err) {
      toast('无法开始演示', { kind: 'danger', detail: String(err && err.message || err) });
      return false;
    }
    sim.start();
    state.sim = sim;
    state.mission = {
      active: true,
      interrupted: false,
      reason: null,
      waitHold: false,
      strategySnapshot: state.strategy,
      lastEventCount: 0,
      replanToasted: false,
      startedAt: performance.now(),
      site: site,
      customSnapshot: custom,
      arrivalTripId: null,
      eventsSig: ''
    };
    state.poseSource = 'sim';
    state.pose = { x: SITE.start.x, y: SITE.start.y, yaw: SITE.start.yaw || 0 };
    state.manualPose = { x: SITE.start.x, y: SITE.start.y, yaw: SITE.start.yaw || 0 };
    state.estopActive = false;
    state.selectMode = false;
    if (mapScene) {
      mapScene.setSelecting(false);
      mapScene.setWaypoints(waypointList());
      mapScene.setPlanned(site.plannedPath, { opacity: 0.95 });
      mapScene.resetMissionView();
      mapScene.setWaypoints(waypointList());
      mapScene.setPlanned(site.plannedPath, { opacity: 0.95 });
      mapScene.setRobot(state.pose);
    }
    hideValidation();
    updateUndoPill('idle');
    resetSlide();
    processSimEvents();
    // 开始后收起抽屉，把画面让给地图
    setSheetDetent('collapsed', { animate: true });
    refreshUI(true);
    if (opts.focusPause) setTimeout(() => { try { el.btnPause.focus({ preventScroll: true }); } catch (e) {} }, 60);
    announce('已开始循迹，演示加速 1.6 倍');
    return true;
  }

  function processSimEvents() {
    const sim = state.sim;
    if (!sim) return;
    let changed = false;
    const evs = sim.events || [];
    while (state.mission.lastEventCount < evs.length) {
      const ev = evs[state.mission.lastEventCount++];
      handleSimEvent(ev);
      changed = true;
    }
    if (changed) {
      state.mission.eventsSig = evs.length + '|' + (evs.length ? evs[evs.length - 1].at : '');
      refreshUI(true);
    }
  }

  function handleSimEvent(ev) {
    const m = state.mission;
    switch (ev.kind) {
      case 'obstacle_detected': {
        if (mapScene) {
          mapScene.showObstacle({ label: m.strategySnapshot === 'wait' ? '周转箱 · 已停车等待' : '周转箱 · 已停车' });
          mapScene.fadePlanned(0.18, 300);
        }
        if (m.strategySnapshot === 'wait') {
          if (state.sim && !state.sim.paused) state.sim.pause();
          m.waitHold = true;
          toast('发现障碍 · 已停车等待', { kind: 'warn', detail: '策略：停车等待 · 回地图处理', key: 'obs-wait' });
          announce('发现障碍，已按停车等待策略停车');
        } else {
          m.waitHold = false;
          if (mapScene && state.sim) {
            mapScene.setReroute(state.sim.site.avoidance.reroutePath);
            mapScene.startReroute(650);
          }
          toast('发现障碍 · 已停车', { kind: 'warn', detail: '正在重新规划绕行路线', key: 'obs-detected' });
          announce('发现障碍，已停车并开始重新规划');
        }
        break;
      }
      case 'replan_ready': {
        if (mapScene) mapScene.setObstacleLabel('周转箱 · 绕行方案已生成');
        break;
      }
      case 'reroute_started': {
        if (!m.replanToasted) {
          m.replanToasted = true;
          toast('开始绕行 · 绕行 +' + ADDED_M.toFixed(1) + ' m', { kind: 'info', detail: '旧路线已淡出，沿新路线继续', key: 'reroute-start' });
        }
        if (mapScene) mapScene.setObstacleLabel('周转箱 · 绕行 +' + ADDED_M.toFixed(1) + ' m');
        break;
      }
      case 'avoided': {
        if (mapScene) mapScene.setObstacleLabel('周转箱 · 已避让');
        toast('已避让，恢复循迹', { kind: 'ok', key: 'avoided' });
        announce('已避让，恢复循迹');
        break;
      }
      case 'arrived': {
        handleArrival();
        break;
      }
      case 'estopped': {
        break;
      }
      case 'estop_released': {
        break;
      }
      default:
        break;
    }
  }

  function handleArrival() {
    const sim = state.sim;
    if (!sim) return;
    const avoided = countAvoided() || (hasObstacleEvent() ? 1 : 0);
    if (mapScene) {
      mapScene.setObstacleLabel(avoided ? '周转箱 · 已避让' : '周转箱');
    }
    saveDemoTrip();
    if (state.phase === 'arrived' || getPhase() === 'arrived') {
      // sheet 会由 refreshUI 中的阶段切换自动展开
    }
    const added = avoided ? ADDED_M.toFixed(1) : '0.0';
    toast('已到达 · ' + SITE.mission.target, { kind: 'ok', detail: avoided ? '避让 1 次 · 绕行 +' + added + ' m · 本次已存入行程' : '本次已存入行程', key: 'arrived' });
    announce('已到达' + SITE.mission.target);
    refreshUI(true);
  }

  function saveDemoTrip() {
    const sim = state.sim;
    if (!sim) return;
    const evs = sim.events || [];
    const avoided = evs.filter((e) => e.kind === 'avoided').length || (evs.some((e) => e.kind === 'obstacle_detected') ? 1 : 0);
    const trip = {
      id: 'demo-now',
      title: SITE.mission.title,
      target: SITE.mission.target,
      dateLabel: '本次演示 · 刚刚',
      durationSec: Number((sim.elapsedSim || 0).toFixed(1)),
      distanceM: Number((sim.distance || 0).toFixed(1)),
      avoidCount: avoided,
      trajectory: sim.trajectory.map((p) => ({ x: Number(p.x.toFixed(3)), y: Number(p.y.toFixed(3)) })),
      events: evs.map((e) => ({ kind: e.kind, label: e.label, detail: e.detail, at: Number((e.at || 0).toFixed(2)) })),
      plannedPath: state.mission.site ? state.mission.site.plannedPath : SITE.plannedPath,
      speed: CRUISE,
      avoidMeters: ADDED_M,
      source: 'demo',
      custom: state.mission.customSnapshot.length > 0
    };
    state.trips = [trip].concat(state.trips.filter((t) => t.id !== 'demo-now'));
    state.mission.arrivalTripId = 'demo-now';
    state.tripsDirty = true;
    renderTripList();
  }

  function pauseMission() {
    const s = state.sim;
    if (!s) return;
    const phase = getPhase();
    if (phase !== 'running' && phase !== 'replanning') return;
    if (!s.paused) s.pause();
    processSimEvents();
    refreshUI(true);
    announce('已暂停巡迹');
  }
  function resumeMission() {
    const s = state.sim;
    if (!s || !s.paused) return;
    const phase = getPhase();
    if (phase !== 'paused') return;
    s.resume();
    processSimEvents();
    refreshUI(true);
    announce('继续循迹');
  }
  function goDetourFromWait() {
    const s = state.sim;
    if (!s) return;
    state.strategy = 'detour';
    updateStrategyUI();
    if (state.mission.strategySnapshot === 'wait') state.mission.strategySnapshot = 'detour';
    state.mission.waitHold = false;
    if (mapScene) {
      mapScene.setReroute(s.site.avoidance.reroutePath);
      mapScene.startReroute(650);
    }
    s.resume();
    toast('已改为绕行 · 重新规划中', { kind: 'info', detail: '停车等待已结束，车辆将沿新路线继续', key: 'go-detour' });
    processSimEvents();
    refreshUI(true);
  }

  function finishMissionToIdle(opts) {
    opts = opts || {};
    if (state.sim) {
      // 结束本次：轨迹不自动写入行程
    }
    state.sim = null;
    state.mission = {
      active: false, interrupted: false, reason: null, waitHold: false,
      strategySnapshot: state.strategy, lastEventCount: 0, replanToasted: false,
      startedAt: 0, site: null, customSnapshot: [], arrivalTripId: null, eventsSig: ''
    };
    state.estopActive = false;
    state.poseSource = 'manual';
    state.pose = { x: SITE.start.x, y: SITE.start.y, yaw: SITE.start.yaw || 0 };
    state.manualPose = { x: SITE.start.x, y: SITE.start.y, yaw: SITE.start.yaw || 0 };
    if (mapScene) {
      mapScene.setSelecting(false);
      mapScene.resetMissionView();
      mapScene.setPlanned(previewPlannedPath(), { opacity: 0.95 });
      mapScene.setWaypoints(waypointList());
      mapScene.setRobot(state.pose);
    }
    state._trajLen = -1;
    resetSlide();
    setSheetDetent('half', { animate: true });
    refreshUI(true);
    if (!opts.silent) announce('已结束本次演示，回到计划路线');
  }

  function requestTakeoverConfirm() {
    if (state.estopActive || state.control.active) return;
    const phase = getPhase();
    const paused = phase === 'paused' || phase === 'waiting';
    openModal({
      title: paused ? '接管并中断暂停中的巡迹？' : '接管并中断当前巡迹？',
      body: paused
        ? '当前巡迹已暂停。接管后车辆由你手动控制，本次巡迹会被中断，不会自动继续；释放控制后需要回地图重新开始。'
        : '当前正在循迹。接管会让车辆先停下并中断本次巡迹，之后由你手动控制；释放控制后需要回地图重新开始。',
      confirmLabel: '中断巡迹并接管',
      cancelLabel: paused ? '保持暂停' : '继续循迹',
      onConfirm: function () {
        interruptMission('takeover');
        grantControl({ focus: true });
      }
    });
  }

  function interruptMission(reason) {
    const s = state.sim;
    if (!s) return;
    if (s.phase === 'running' || s.phase === 'replanning') {
      if (!s.paused) s.pause();
    }
    state.mission.interrupted = true;
    state.mission.reason = reason;
    state.mission.waitHold = false;
    processSimEvents();
    refreshUI(true);
  }

  function triggerEstop() {
    if (state.estopActive) return;
    const s = state.sim;
    const phase = getPhase();
    const missionOngoing = !!s && s.phase !== 'idle' && s.phase !== 'arrived';
    state.estopActive = true;
    cancelHold();
    if (state.control.active) {
      stopMotionInputs(true);
      releaseControl('estop', { silent: true });
    }
    if (missionOngoing) {
      state.mission.interrupted = true;
      state.mission.reason = 'estop';
      state.mission.waitHold = false;
      if (s && !s.estop) s.estopNow();
      processSimEvents();
    }
    stopMotionInputs(false);
    refreshUI(true);
    toast('已紧急停止', { kind: 'danger', detail: '车端与云端指令均已停止', key: 'estop' });
    announce('已紧急停止，车辆已停。解除急停后不会自动继续。');
    // 焦点交给“解除急停”，避免焦点随隐藏按钮丢失
    setTimeout(function () {
      try {
        if (el.estopActive && !el.estopActive.hidden) el.estopReleaseBtn.focus({ preventScroll: true });
        else if (state.tab === 'map') el.btnMapReleaseEstop.focus({ preventScroll: true });
      } catch (e) {}
    }, 30);
  }

  function releaseEstop() {
    if (!state.estopActive) return;
    state.estopActive = false;
    const s = state.sim;
    let wasInterrupted = state.mission.interrupted;
    if (s && s.estop) {
      s.releaseEstop();
      processSimEvents();
    }
    refreshUI(true);
    const phase = getPhase();
    if (phase === 'interrupted') {
      toast('急停已解除 · 未自动继续', { kind: 'info', detail: '巡迹保持中断，回地图重新开始', key: 'estop-release' });
      announce('急停已解除。巡迹保持中断，需回地图重新开始。');
    } else if (state.sim) {
      toast('急停已解除 · 未自动继续', { kind: 'info', detail: '车辆保持停止', key: 'estop-release' });
      announce('急停已解除。车辆保持停止，不会自动继续。');
    } else {
      toast('急停已解除 · 请重新接管', { kind: 'info', detail: '车辆保持停止，控制权已释放', key: 'estop-release' });
      announce('急停已解除。请重新按住接管控制。');
    }
    setTimeout(function () {
      try {
        if (state.tab === 'field' && !state.control.active) el.takeoverBtn.focus({ preventScroll: true });
      } catch (e) {}
    }, 30);
  }

  /* ============================================================
     现场：接管 / 摇杆 / 点动 / 限速
     ============================================================ */
  function renewLease() {
    if (!state.control.active) return;
    state.control.leaseEnd = performance.now() + LEASE_MS;
    state.control.lastRenew = performance.now();
  }
  function missionNeedsConfirm() {
    const p = getPhase();
    return p === 'running' || p === 'replanning' || p === 'paused' || p === 'waiting';
  }
  function requestControlFromHold(keyboard) {
    if (state.estopActive) {
      toast('急停中 · 先解除急停', { kind: 'warn', key: 'need-estop-release' });
      return;
    }
    if (state.control.active) return;
    if (missionNeedsConfirm()) {
      requestTakeoverConfirm();
      return;
    }
    grantControl({ focus: keyboard });
  }
  function grantControl(opts) {
    opts = opts || {};
    if (state.estopActive || state.control.active) return false;
    const p = getPhase();
    if (p === 'running' || p === 'replanning' || p === 'paused' || p === 'waiting') {
      requestTakeoverConfirm();
      return false;
    }
    // 从当前位姿接管手动控制
    const base = (state.poseSource === 'sim' && state.sim && state.sim.pose) ? state.sim.pose : state.pose;
    state.manualPose = { x: base.x, y: base.y, yaw: base.yaw || 0 };
    state.poseSource = 'manual';
    state.pose = { x: base.x, y: base.y, yaw: base.yaw || 0 };
    const c = state.control;
    c.active = true;
    c.leaseEnd = performance.now() + LEASE_MS;
    c.joyVX = 0; c.joyVY = 0; c.joyPointer = null; c.joyKeys.clear(); c.joySource = null;
    c.jogDir = 0; c.targetSpeed = 0; c.steer = 0; c.currentSpeed = 0; c.blocked = false;
    c.lastRenew = performance.now();
    cancelHold();
    resetJoyVisual();
    el.jogFwd.classList.remove('is-active');
    el.jogBack.classList.remove('is-active');
    refreshUI(true);
    toast('已接管控制', { kind: 'ok', detail: '松开即停 · 30 s 无操作自动释放', key: 'control-granted' });
    announce('已接管控制，松开即停');
    if (opts.focus) setTimeout(function () { try { el.releaseCtrlBtn.focus({ preventScroll: true }); } catch (e) {} }, 30);
    return true;
  }
  function releaseControl(reason, opts) {
    opts = opts || {};
    if (!state.control.active) return;
    const c = state.control;
    c.active = false;
    c.jogDir = 0; c.joyVX = 0; c.joyVY = 0; c.joyPointer = null; c.joyKeys.clear(); c.joySource = null;
    c.targetSpeed = 0; c.steer = 0; c.currentSpeed = 0; c.blocked = false;
    c.leaseEnd = 0;
    resetJoyVisual();
    el.jogFwd.classList.remove('is-active');
    el.jogBack.classList.remove('is-active');
    el.joyPad.classList.remove('is-active', 'is-dragging');
    refreshUI(true);
    if (!opts.silent) {
      if (reason === 'lease') {
        toast('控制租约到期 · 已释放', { kind: 'warn', detail: '30 s 无操作，车辆已停稳', key: 'lease-expired' });
        announce('控制租约到期，已释放控制，车辆已停稳');
      } else {
        toast('控制已释放', { kind: 'info', detail: '车辆已停稳', key: 'control-released' });
        announce('控制已释放，车辆已停稳');
      }
    }
  }
  function stopMotionInputs(clearHold) {
    const c = state.control;
    c.joyVX = 0; c.joyVY = 0; c.joyPointer = null; c.joyKeys.clear(); c.joySource = null;
    c.jogDir = 0; c.targetSpeed = 0; c.steer = 0; c.currentSpeed = 0; c.blocked = false;
    resetJoyVisual();
    el.jogFwd.classList.remove('is-active');
    el.jogBack.classList.remove('is-active');
    el.joyPad.classList.remove('is-active', 'is-dragging');
    if (clearHold) cancelHold();
  }
  function resetJoyVisual() {
    el.joyThumb.style.transform = 'translate(0px, 0px)';
    el.joyPad.classList.remove('is-active', 'is-dragging');
  }
  function canDrive() {
    if (state.estopActive) {
      toast('急停中 · 先解除急停', { kind: 'warn', key: 'need-estop-release' });
      return false;
    }
    if (!state.control.active) {
      toast('先接管控制', { kind: 'info', detail: '按住上方“接管控制”0.6 秒', key: 'need-takeover' });
      return false;
    }
    return true;
  }
  function joyRadius() {
    return Math.max(28, Math.min(el.joyPad.clientWidth, el.joyPad.clientHeight) / 2 - 30);
  }
  function setJoyFromPointer(e) {
    const r = el.joyPad.getBoundingClientRect();
    const cx = r.left + r.width / 2, cy = r.top + r.height / 2;
    let dx = e.clientX - cx, dy = e.clientY - cy;
    const R = joyRadius();
    const len = Math.hypot(dx, dy);
    if (len > R) { dx = dx / len * R; dy = dy / len * R; }
    const vx = dx / R, vy = dy / R;
    const c = state.control;
    c.joySource = 'pointer';
    c.joyVX = Math.abs(vx) < 0.08 ? 0 : vx;
    c.joyVY = Math.abs(vy) < 0.08 ? 0 : vy;
    el.joyThumb.style.transform = 'translate(' + dx.toFixed(1) + 'px, ' + dy.toFixed(1) + 'px)';
    el.joyPad.classList.add('is-active');
  }
  function setJoyFromKeys() {
    const c = state.control;
    if (c.joySource === 'pointer') return;
    const k = c.joyKeys;
    const vx = (k.has('ArrowRight') ? 1 : 0) - (k.has('ArrowLeft') ? 1 : 0);
    const vy = (k.has('ArrowDown') ? 1 : 0) - (k.has('ArrowUp') ? 1 : 0);
    c.joySource = (vx || vy) ? 'key' : null;
    c.joyVX = vx; c.joyVY = vy;
    const R = joyRadius();
    el.joyThumb.style.transform = 'translate(' + (vx * R).toFixed(1) + 'px, ' + (vy * R).toFixed(1) + 'px)';
    el.joyPad.classList.toggle('is-active', !!(vx || vy));
  }

  /* —— #003 按住接管 —— */
  function startHold(keyboard) {
    if (state.estopActive || state.control.active) {
      if (state.estopActive) toast('急停中 · 先解除急停', { kind: 'warn', key: 'need-estop-release' });
      return;
    }
    if (missionNeedsConfirm()) {
      holdState.confirmPending = true;
      return;
    }
    holdState.holding = true;
    holdState.decay = false;
    holdState.keyboard = !!keyboard;
    holdState.last = 0;
    el.takeoverBtn.classList.add('is-holding');
    if (!holdState.raf) holdState.raf = requestAnimationFrame(holdFrame);
  }
  function holdFrame(now) {
    if (!holdState.last) holdState.last = now;
    const dt = Math.min(0.05, Math.max(0, (now - holdState.last) / 1000));
    holdState.last = now;
    if (holdState.holding) holdState.p = Math.min(1, holdState.p + dt / (HOLD_MS / 1000));
    else holdState.p = Math.max(0, holdState.p - dt / 0.24);
    el.takeoverBtn.style.setProperty('--p', holdState.p.toFixed(4));
    if (holdState.holding && holdState.p >= 1) {
      holdState.holding = false;
      holdState.raf = 0;
      const kb = holdState.keyboard;
      holdState.p = 0;
      el.takeoverBtn.style.setProperty('--p', '0');
      el.takeoverBtn.classList.remove('is-holding');
      grantControl({ focus: kb });
      return;
    }
    if (!holdState.holding && holdState.p <= 0) {
      holdState.raf = 0;
      holdState.last = 0;
      el.takeoverBtn.style.setProperty('--p', '0');
      el.takeoverBtn.classList.remove('is-holding');
      return;
    }
    holdState.raf = requestAnimationFrame(holdFrame);
  }
  function cancelHold() {
    if (!holdState.holding && !holdState.raf) { holdState.confirmPending = false; return; }
    holdState.holding = false;
    holdState.confirmPending = false;
    // 让填充自然回落；若动画未启动则直接归零
    if (!holdState.raf) {
      holdState.p = 0;
      el.takeoverBtn.style.setProperty('--p', '0');
      el.takeoverBtn.classList.remove('is-holding');
    }
  }
  function endHold() {
    if (holdState.confirmPending) {
      holdState.confirmPending = false;
      holdState.holding = false;
      el.takeoverBtn.classList.remove('is-holding');
      requestTakeoverConfirm();
      return;
    }
    if (holdState.holding) {
      holdState.holding = false;
      if (!holdState.raf) {
        holdState.last = 0;
        holdState.raf = requestAnimationFrame(holdFrame);
      }
    }
  }

  /* —— 点动 —— */
  function startJog(dir, btn) {
    if (!canDrive()) return;
    state.control.jogDir = dir;
    state.control.joyVX = 0; state.control.joyVY = 0;
    state.control.joySource = null;
    state.control.joyKeys.clear();
    resetJoyVisual();
    btn.classList.add('is-active');
    renewLease();
  }
  function endJog(btn) {
    state.control.jogDir = 0;
    if (btn) btn.classList.remove('is-active');
  }

  /* ============================================================
     现场渲染：点云前视
     ============================================================ */
  function buildFrontData() {
    if (front.built) return;
    front.built = true;
    const pc = SITE.pointCloud;
    const pos = pc.positions, col = pc.colors;
    const floorLum = avg(U.hexToLinear('#4d7767'));
    const boneLum = avg(U.hexToLinear('#f2ecdc'));
    const buckets = [[], [], [], [], [], [], []];
    for (let i = 0; i < pc.count; i++) {
      const k = (i * 3);
      const lum = (col[k] + col[k + 1] + col[k + 2]) / 3;
      const t = clamp((lum - floorLum) / Math.max(0.0001, boneLum - floorLum), 0, 1);
      buckets[Math.round(t * 6)].push(i);
    }
    front.buckets = buckets;

    const oc = pc.obstacle;
    const amberLum = avg(U.hexToLinear('#e7b45c'));
    const amberLightLum = avg(U.hexToLinear('#f3d9a4'));
    const ob = [[], [], [], [], []];
    for (let i = 0; i < oc.count; i++) {
      const k = (i * 3);
      const lum = (oc.colors[k] + oc.colors[k + 1] + oc.colors[k + 2]) / 3;
      const t = clamp((lum - amberLum) / Math.max(0.0001, amberLightLum - amberLum), 0, 1);
      ob[Math.round(t * 4)].push(i);
    }
    front.obstacleBuckets = ob;
  }
  function avg(a) { return (a[0] + a[1] + a[2]) / 3; }

  function resizeFrontCanvas() {
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const rect = el.frontView.getBoundingClientRect();
    const w = Math.max(1, Math.round(rect.width)), h = Math.max(1, Math.round(rect.height));
    if (!w || !h) return false;
    const dw = Math.round(w * dpr), dh = Math.round(h * dpr);
    if (el.frontCanvas.width !== dw || el.frontCanvas.height !== dh) {
      el.frontCanvas.width = dw;
      el.frontCanvas.height = dh;
      front.dirty = true;
    }
    front.dpr = dpr;
    return true;
  }

  function drawFront(now) {
    if (!el.frontCanvas || !el.frontView) return;
    if (!resizeFrontCanvas()) return;
    if (!front.ctx) front.ctx = el.frontCanvas.getContext('2d');
    const ctx = front.ctx;
    if (!ctx) return;
    const dpr = front.dpr;
    const rect = el.frontView.getBoundingClientRect();
    const w = rect.width, h = rect.height;
    if (w < 4 || h < 4) return;
    buildFrontData();
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);

    // 背景：深色光学舱 + 地平线
    const bg = ctx.createLinearGradient(0, 0, 0, h);
    bg.addColorStop(0, '#0a120f');
    bg.addColorStop(0.42, '#0b1512');
    bg.addColorStop(0.62, '#070c0a');
    bg.addColorStop(1, '#050908');
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, w, h);

    const pose = state.pose;
    const yaw = pose.yaw || 0;
    const cos = Math.cos(yaw), sin = Math.sin(yaw);
    const cx = w / 2;
    const horizon = h * 0.435;
    const focal = w * 0.63;
    const camH = 0.55;
    const pc = SITE.pointCloud;
    const pos = pc.positions;

    // 地面距离弧线（用于空间感；非真实测距刻度）
    ctx.lineWidth = 1;
    ctx.strokeStyle = 'rgba(152, 227, 190, 0.095)';
    [2, 4, 7, 11].forEach((d) => {
      ctx.beginPath();
      let started = false;
      for (let a = -52; a <= 52; a += 4) {
        const rad = a * Math.PI / 180;
        const fwd = d * Math.cos(rad);
        const lat = d * Math.sin(rad);
        if (fwd < 0.2) continue;
        const sx = cx + (lat / fwd) * focal;
        const sy = horizon + (camH / fwd) * focal;
        if (!started) { ctx.moveTo(sx, sy); started = true; } else { ctx.lineTo(sx, sy); }
      }
      ctx.stroke();
    });
    // 地平线
    ctx.strokeStyle = 'rgba(233, 226, 208, 0.12)';
    ctx.beginPath();
    ctx.moveTo(0, horizon);
    ctx.lineTo(w, horizon);
    ctx.stroke();

    function drawPoints(buckets, palette, sourcePositions, maxDist) {
      for (let b = 0; b < buckets.length; b++) {
        const arr = buckets[b];
        if (!arr || !arr.length) continue;
        ctx.fillStyle = palette[b];
        for (let k = 0; k < arr.length; k++) {
          const i = arr[k] * 3;
          const wx = sourcePositions[i];
          const elev = sourcePositions[i + 1];
          const wy = sourcePositions[i + 2];
          const dx = wx - pose.x, dy = wy - pose.y;
          const fwd = dx * cos + dy * sin;
          if (fwd < 0.35 || fwd > maxDist) continue;
          const lat = -dx * sin + dy * cos;
          if (Math.abs(lat) > fwd * 1.42) continue;
          const sx = cx + (lat / fwd) * focal;
          if (sx < -5 || sx > w + 5) continue;
          const sy = horizon - ((elev - camH) / fwd) * focal;
          if (sy < -5 || sy > h + 5) continue;
          const size = clamp(2.25 - fwd * 0.075, 0.9, 2.3);
          ctx.fillRect(sx - size * 0.5, sy - size * 0.5, size, size);
        }
      }
    }
    drawPoints(front.buckets, front.palette, pos, 16);
    if (state.sim && state.sim.obstacleVisible) {
      drawPoints(front.obstacleBuckets, front.obstaclePalette, pc.obstacle.positions, 11);
    }

    // 准星与视场角标
    ctx.strokeStyle = 'rgba(233, 226, 208, 0.22)';
    ctx.lineWidth = 1;
    const rx = w / 2, ry = h * 0.54;
    ctx.beginPath();
    ctx.moveTo(rx - 10, ry); ctx.lineTo(rx - 4, ry);
    ctx.moveTo(rx + 4, ry); ctx.lineTo(rx + 10, ry);
    ctx.moveTo(rx, ry - 10); ctx.lineTo(rx, ry - 4);
    ctx.moveTo(rx, ry + 4); ctx.lineTo(rx, ry + 10);
    ctx.stroke();
    ctx.fillStyle = 'rgba(255, 107, 61, 0.85)';
    ctx.fillRect(rx - 1.5, ry - 1.5, 3, 3);

    // 左右边缘：视场边界短刻度
    ctx.strokeStyle = 'rgba(233, 226, 208, 0.18)';
    for (let i = 0; i < 6; i++) {
      const y = horizon + 8 + i * (h * 0.075);
      ctx.beginPath(); ctx.moveTo(14, y); ctx.lineTo(24, y); ctx.stroke();
      ctx.beginPath(); ctx.moveTo(w - 14, y); ctx.lineTo(w - 24, y); ctx.stroke();
    }

    front.lastPose = { x: pose.x, y: pose.y, yaw: pose.yaw };
    front.dirty = false;
    front.lastDraw = now;
  }

  /* ============================================================
     行程 / 回放
     ============================================================ */
  function buildTrips() {
    const list = [];
    const h0 = SITE.history[0];
    const h1 = SITE.history[1];
    list.push({
      id: h0.id, title: h0.title, target: h0.target,
      dateLabel: dateLabelFromISO(h0.startedAt), durationSec: h0.durationSec,
      distanceM: h0.distanceM, avoidCount: h0.avoidCount || 0,
      trajectory: h0.trajectory, events: h0.events, plannedPath: SITE.plannedPath,
      speed: CRUISE, avoidMeters: ADDED_M, source: 'shared'
    });
    list.push({
      id: h1.id, title: h1.title, target: h1.target,
      dateLabel: dateLabelFromISO(h1.startedAt), durationSec: h1.durationSec,
      distanceM: h1.distanceM, avoidCount: h1.avoidCount || 0,
      trajectory: h1.trajectory, events: h1.events, plannedPath: SITE.plannedPath,
      speed: 0.5, avoidMeters: 0, source: 'shared'
    });
    // 静态示例：由 shared.history[0] 复演而来（界面已标注「演示复演」）
    list.push({
      id: 'msn-20261222-01', title: 'A 区夜班巡检 · 演示复演', target: h0.target,
      dateLabel: '12 月 22 日 21:10', durationSec: h0.durationSec,
      distanceM: h0.distanceM, avoidCount: h0.avoidCount || 0,
      trajectory: h0.trajectory, events: h0.events, plannedPath: SITE.plannedPath,
      speed: CRUISE, avoidMeters: ADDED_M, source: 'static'
    });
    state.trips = list;
  }

  function tripGlyph(trip) {
    const traj = trip.trajectory || [];
    if (traj.length < 2) return '';
    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    traj.forEach((p) => { minX = Math.min(minX, p.x); maxX = Math.max(maxX, p.x); minY = Math.min(minY, p.y); maxY = Math.max(maxY, p.y); });
    const pad = 1.2;
    const w = Math.max(0.5, maxX - minX + pad * 2), h = Math.max(0.5, maxY - minY + pad * 2);
    const s = Math.min(32 / w, 32 / h);
    const cx = (minX + maxX) / 2, cy = (minY + maxY) / 2;
    const map = (p) => [23 + (p.x - cx) * s, 23 - (p.y - cy) * s];
    const step = Math.max(1, Math.floor(traj.length / 42));
    let d = '';
    for (let i = 0; i < traj.length; i += step) {
      const q = map(traj[i]);
      d += (i === 0 ? 'M' : 'L') + q[0].toFixed(1) + ' ' + q[1].toFixed(1);
    }
    const last = map(traj[traj.length - 1]);
    d += 'L' + last[0].toFixed(1) + ' ' + last[1].toFixed(1);
    const start = map(traj[0]);
    let ob = '';
    if (trip.avoidCount > 0) {
      const o = map({ x: OBSTACLE.x, y: OBSTACLE.y });
      if (o[0] > 3 && o[0] < 43 && o[1] > 3 && o[1] < 43) {
        ob = '<circle cx="' + o[0].toFixed(1) + '" cy="' + o[1].toFixed(1) + '" r="2" fill="#e7b45c"/>';
      }
    }
    return '<svg viewBox="0 0 46 46" aria-hidden="true">' +
      '<rect x="0" y="0" width="46" height="46" fill="#070c0a"/>' +
      '<path d="' + d + '" fill="none" stroke="rgba(233,226,208,.2)" stroke-width="3.4" stroke-linecap="round" stroke-linejoin="round"/>' +
      '<path d="' + d + '" fill="none" stroke="#e9e2d0" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/>' +
      ob +
      '<circle cx="' + start[0].toFixed(1) + '" cy="' + start[1].toFixed(1) + '" r="1.9" fill="#ff6b3d"/>' +
      '</svg>';
  }

  function renderTripList() {
    if (!el.tripList) return;
    const trips = state.trips;
    el.tripCount.textContent = String(trips.length);
    el.tripList.innerHTML = '';
    const frag = document.createDocumentFragment();
    trips.forEach((t) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'trip-row';
      btn.dataset.tripId = t.id;
      btn.setAttribute('aria-label', '回放 ' + t.title + '，' + t.dateLabel + '，' + t.distanceM.toFixed(1) + ' 米，' + t.durationSec.toFixed(1) + ' 秒');
      const stats = t.distanceM.toFixed(1) + ' m · ' + t.durationSec.toFixed(1) + ' s · ' + (t.avoidCount ? '避让 ' + t.avoidCount + ' 次' : '无避让');
      btn.innerHTML =
        '<span class="trip-glyph" aria-hidden="true">' + tripGlyph(t) + '</span>' +
        '<span class="trip-main">' +
          '<span class="trip-title-line"><span class="trip-title"></span>' +
            (t.id === 'demo-now' ? '<span class="trip-tag now">本次演示</span>' : '') +
          '</span>' +
          '<span class="trip-sub"></span>' +
          '<span class="trip-stats"></span>' +
        '</span>' +
        '<svg class="ic trip-chevron" viewBox="0 0 24 24" aria-hidden="true"><path d="m9 6 6 6-6 6"/></svg>';
      btn.querySelector('.trip-title').textContent = t.title;
      btn.querySelector('.trip-sub').textContent = t.dateLabel + ' · ' + t.target;
      btn.querySelector('.trip-stats').textContent = stats;
      frag.appendChild(btn);
    });
    el.tripList.appendChild(frag);
  }

  function findTrip(id) {
    return state.trips.find((t) => t.id === id) || null;
  }

  function ensureReplayScene() {
    if (state.replay.scene) return state.replay.scene;
    if (!window.RP || !window.RP.Scene) return null;
    const sc = new window.RP.Scene(el.replayCanvas, el.replayLabels, {
      interactive: true,
      labelMode: 'replay',
      isReduced: reducedMotion
    });
    state.replay.scene = sc;
    sc.resize();
    return sc;
  }

  function disposeReplayScene() {
    if (state.replay.scene) {
      try { state.replay.scene.dispose(); } catch (e) {}
      state.replay.scene = null;
    }
    if (el.replayLabels) el.replayLabels.innerHTML = '';
    if (el.replayCanvas && el.replayCanvas.parentNode) el.replayCanvas = replaceCanvasNode(el.replayCanvas);
  }

  function setupReplayScene(trip, time) {
    if (!trip) return;
    el.tripsListView.hidden = true;
    el.replayView.hidden = false;
    const sc = ensureReplayScene();
    if (!sc) return;
    sc.resize();
    const h = el.replayStage.clientHeight;
    if (h > 100) sc.setBand(46, h - 14, { animate: false });
    sc.setView('3d', { animate: false });
    sc.setWaypoints(baseWaypointLabels());
    sc.revealNow();
    sc.setReplay({
      trajectory: trip.trajectory,
      plannedPath: trip.plannedPath || SITE.plannedPath,
      planOpacity: 0.5,
      obstacle: trip.avoidCount > 0,
      obstacleLabel: trip.avoidCount > 0 ? '周转箱 · 绕行 +' + (trip.avoidMeters || ADDED_M).toFixed(1) + ' m' : '周转箱'
    });
    applyReplayTime(time || 0, true, true);
  }

  function buildTimeMap(trip) {
    const traj = trip.trajectory || [];
    const cum = U.cumulative(traj);
    const total = cum.length ? cum[cum.length - 1] : 0;
    const events = trip.events || [];
    const dur = Math.max(0.05, trip.durationSec || (events.length ? events[events.length - 1].at : 1));
    const obs = events.find((e) => e.kind === 'obstacle_detected');
    const rstart = events.find((e) => e.kind === 'reroute_started') || events.find((e) => e.kind === 'replan_ready');
    const pauses = [];
    if (obs && rstart && rstart.at > obs.at) {
      pauses.push({ from: Math.max(0, obs.at), to: Math.min(dur, rstart.at) });
    }
    let totalPause = 0;
    pauses.forEach((p) => { totalPause += Math.max(0, p.to - p.from); });
    const movingDur = Math.max(0.001, dur - totalPause);
    return { cum: cum, total: total, dur: dur, pauses: pauses, totalPause: totalPause, movingDur: movingDur, events: events };
  }
  function replayStateAt(t, map) {
    t = clamp(t, 0, map.dur);
    let paused = 0, inPause = false;
    for (let i = 0; i < map.pauses.length; i++) {
      const p = map.pauses[i];
      if (t > p.from) paused += Math.min(t, p.to) - p.from;
      if (t >= p.from && t <= p.to) inPause = true;
    }
    const moving = clamp(t - paused, 0, map.movingDur);
    const ratio = map.total > 0 ? moving / map.movingDur : 0;
    const dist = map.total * clamp(ratio, 0, 1);
    return { dist: dist, ratio: clamp(ratio, 0, 1), inPause: inPause };
  }

  function openReplay(tripId) {
    const trip = findTrip(tripId);
    if (!trip) return;
    disposeReplayScene();
    el.tripsListView.hidden = true;
    el.replayView.hidden = false;
    state.replay.open = true;
    state.replay.tripId = tripId;
    state.replay.trip = trip;
    state.replay.time = 0;
    state.replay.playing = false;
    state.replay.timeMap = buildTimeMap(trip);
    state.replay.ticks = [];
    state.lastReplayDom = 0;

    el.replayTitle.textContent = trip.title;
    el.replaySub.textContent = trip.dateLabel + ' · ' + trip.target;
    el.replayAvoid.textContent = trip.avoidCount > 0 ? '避让 ' + trip.avoidCount + ' 次' : '无避让';
    el.replayAvoid.dataset.avoid = String(trip.avoidCount > 0 ? 1 : 0);
    el.replayDur.textContent = '/ ' + formatReplayTime(trip.durationSec);
    el.replaySpeed.textContent = trip.speed.toFixed(2) + ' m/s';
    el.replayRange.min = '0';
    el.replayRange.max = String(Math.max(0.05, trip.durationSec));
    el.replayRange.step = '0.05';
    el.replayRange.value = '0';
    buildReplayTicks(trip);
    updateReplayPlayButton();
    setupReplayScene(trip, 0);
    state.tripsDirty = false;
    announce('打开回放：' + trip.title);
  }

  function buildReplayTicks(trip) {
    const evs = trip.events || [];
    const dur = Math.max(0.05, trip.durationSec || 1);
    el.tlTicks.innerHTML = '';
    el.tlPause.style.left = '0%';
    el.tlPause.style.width = '0%';
    const keyKinds = ['obstacle_detected', 'reroute_started', 'avoided', 'arrived'];
    const tickCls = { obstacle_detected: 'is-amber', reroute_started: 'is-sky', avoided: 'is-mint', arrived: 'is-orange' };
    evs.forEach((e) => {
      if (!keyKinds.includes(e.kind)) return;
      const t = clamp(e.at / dur, 0, 1) * 100;
      const sp = document.createElement('span');
      sp.className = 'tl-tick ' + (tickCls[e.kind] || '');
      sp.style.left = t.toFixed(2) + '%';
      sp.title = e.label;
      el.tlTicks.appendChild(sp);
    });
    // 避障停车的停顿区间（时间轴上用琥珀斜纹标出）
    const obs = evs.find((e) => e.kind === 'obstacle_detected');
    const rstart = evs.find((e) => e.kind === 'reroute_started') || evs.find((e) => e.kind === 'replan_ready');
    if (obs && rstart && rstart.at > obs.at) {
      el.tlPause.style.left = (clamp(obs.at / dur, 0, 1) * 100).toFixed(2) + '%';
      el.tlPause.style.width = (clamp((rstart.at - obs.at) / dur, 0, 1) * 100).toFixed(2) + '%';
    }
  }

  function updateReplayPlayButton() {
    const on = state.replay.playing;
    el.replayPlay.classList.toggle('is-playing', on);
    el.replayPlay.setAttribute('aria-label', on ? '暂停回放' : '播放回放');
  }

  function applyReplayTime(t, forceDom, forceAll) {
    const trip = state.replay.trip;
    const map = state.replay.timeMap;
    if (!trip || !map) return;
    t = clamp(t, 0, map.dur);
    state.replay.time = t;
    const st = replayStateAt(t, map);
    // 机器人沿轨迹移动
    let pose = { x: SITE.start.x, y: SITE.start.y, yaw: SITE.start.yaw || 0 };
    if (map.cum.length && map.total > 0) {
      const pt = U.pointAtDistance(trip.trajectory, st.dist, map.cum);
      pose = { x: pt.x, y: pt.y, yaw: pt.yaw || 0 };
    }
    const sc = state.replay.scene;
    if (sc) {
      sc.setReplayProgress(st.ratio);
      sc.setRobot(pose);
    }
    const now = performance.now();
    const domDue = forceDom || forceAll || (now - state.lastReplayDom > 90);
    if (domDue) {
      state.lastReplayDom = now;
      el.replayRange.value = String(t);
      const pct = map.dur > 0 ? clamp(t / map.dur, 0, 1) * 100 : 0;
      el.tlFill.style.width = pct.toFixed(2) + '%';
      el.tlThumb.style.left = pct.toFixed(2) + '%';
      el.replayTime.textContent = formatReplayTime(t);
      el.replayProgress.textContent = Math.round(st.ratio * 100) + '%';
      el.replaySpeed.textContent = st.inPause ? '0.00 m/s · 等待' : trip.speed.toFixed(2) + ' m/s';
      // 当前事件
      const list = map.events || [];
      let cur = null;
      for (let i = 0; i < list.length; i++) if (list[i].at <= t + 1e-6) cur = list[i]; else break;
      el.replayEvent.textContent = cur ? cur.label : '尚未开始';
      el.replayRange.setAttribute('aria-valuetext', formatReplayTime(t) + '，' + el.replayEvent.textContent);
    }
  }

  function setReplayPlaying(on) {
    const trip = state.replay.trip;
    const map = state.replay.timeMap;
    if (!trip || !map) return;
    if (on) {
      if (state.replay.time >= map.dur - 0.02) state.replay.time = 0;
      state.replay.playing = true;
    } else {
      state.replay.playing = false;
    }
    updateReplayPlayButton();
    if (on) applyReplayTime(state.replay.time, true, true);
  }

  function closeReplay() {
    if (!state.replay.open) return;
    state.replay.playing = false;
    state.replay.open = false;
    state.replay.tripId = null;
    state.replay.trip = null;
    updateReplayPlayButton();
    disposeReplayScene();
    el.replayView.hidden = true;
    el.tripsListView.hidden = false;
    state.tripsDirty = true;
    renderTripList();
    announce('返回行程列表');
  }

  function focusTripReplay() {
    const id = state.mission.arrivalTripId || (state.trips.some((t) => t.id === 'demo-now') ? 'demo-now' : null);
    setTab('trips');
    if (id && findTrip(id)) openReplay(id);
  }

  /* ============================================================
     地图 / 任务渲染
     ============================================================ */
  function refreshPlanUI(force) {
    const custom = state.customWaypoints;
    const sig = custom.map((w) => n2(w.x) + ',' + n2(w.y)).join('|') + '|' + state.strategy + '|' + custom.length;
    if (!force && sig === planSig) return false;
    planSig = sig;
    const stats = routeStats(custom);
    el.sumWp.textContent = String(stats.count);
    el.sumDist.textContent = stats.dist.toFixed(1) + ' m';
    el.sumEta.textContent = '约 ' + stats.eta + ' s';
    el.sumStrategy.textContent = strategyLabel();
    el.sumCustom.textContent = String(custom.length);
    el.wpModeNote.textContent = custom.length ? '新点追加在 4 号点之后 · 仅预览' : '新点追加在 4 号点之后';
    el.previewNote.textContent = custom.length
      ? '新增点只更新当前路线预览，尚未下发；滑动开始后才进入模拟。'
      : '路线为现场预览，尚未下发。滑动下方滑轨确认后开始模拟。';
    el.wpList.innerHTML = '';
    const frag = document.createDocumentFragment();
    waypointList().forEach((wp) => {
      const li = document.createElement('li');
      li.className = 'wp-item' + (wp.custom ? ' is-new' : '');
      const num = document.createElement('span');
      num.className = 'wp-num';
      num.textContent = String(wp.num);
      const name = document.createElement('span');
      name.className = 'wp-name';
      name.textContent = wp.label;
      const tag = document.createElement('span');
      tag.className = 'wp-tag';
      tag.textContent = '仅预览';
      if (!wp.custom) tag.hidden = true;
      const coord = document.createElement('span');
      coord.className = 'wp-coord';
      coord.textContent = wp.x.toFixed(2) + ', ' + wp.y.toFixed(2);
      li.appendChild(num); li.appendChild(name); li.appendChild(tag); li.appendChild(coord);
      frag.appendChild(li);
    });
    el.wpList.appendChild(frag);
    return true;
  }

  function refreshSheetHeader(phase) {
    let kicker = '路线预览', title = '计划路线', meta = '', stateText = '未下发', kind = 'neutral';
    const custom = state.customWaypoints;
    if (phase === 'idle') {
      const stats = routeStats(custom);
      title = '计划路线';
      meta = stats.count + ' 个航点 · ' + stats.dist.toFixed(1) + ' m · 约 ' + stats.eta + ' s';
      stateText = custom.length ? '仅预览' : '未下发';
      kind = custom.length ? 'amber' : 'neutral';
    } else if (phase === 'running' || phase === 'replanning') {
      const m = simMetrics();
      kicker = '自动循迹';
      if (phase === 'replanning') {
        title = '发现障碍 · 重新规划';
        meta = '已停车 · 绕行约 +' + ADDED_M.toFixed(1) + ' m';
        stateText = '重规划中';
        kind = 'amber';
      } else {
        title = '循迹中 · 前往 ' + m.next;
        meta = '已行 ' + m.dist.toFixed(1) + ' m · 剩余 ' + m.remain.toFixed(1) + ' m';
        stateText = '行驶中';
        kind = 'mint';
      }
    } else if (phase === 'paused') {
      const m = simMetrics();
      kicker = '自动循迹';
      title = '已暂停';
      meta = '已行 ' + m.dist.toFixed(1) + ' m · 剩余 ' + m.remain.toFixed(1) + ' m';
      stateText = '已暂停';
      kind = 'sky';
    } else if (phase === 'waiting') {
      kicker = '自动循迹';
      title = '已停车等待';
      meta = '策略：停车等待 · 通道被占用';
      stateText = '等待中';
      kind = 'amber';
    } else if (phase === 'interrupted') {
      const m = simMetrics();
      kicker = '自动循迹';
      title = '巡迹已中断';
      meta = interruptionLabel() + ' · 已行 ' + m.dist.toFixed(1) + ' m';
      stateText = '已中断';
      kind = 'amber';
    } else if (phase === 'arrived') {
      const m = simMetrics();
      const avoided = countAvoided();
      kicker = '本次巡迹';
      title = '已到达';
      meta = '行驶 ' + m.dist.toFixed(1) + ' m · 用时 ' + m.elapsed.toFixed(1) + ' s · 避让 ' + avoided + ' 次';
      stateText = '已完成';
      kind = 'mint';
    } else if (phase === 'estopped') {
      kicker = '安全';
      title = '已紧急停止';
      meta = '车端与云端指令已停止 · 解除后不自动继续';
      stateText = '急停';
      kind = 'red';
    }
    el.sheetKicker.textContent = kicker;
    el.sheetTitle.textContent = title;
    el.sheetMeta.textContent = meta;
    el.sheetState.textContent = stateText;
    el.sheetState.dataset.kind = kind;
    el.routeSheet.dataset.phase = phase;
  }

  function refreshSheetBody(phase) {
    let view = 'plan';
    if (phase === 'arrived') view = 'arrived';
    else if (phase === 'estopped') view = state.sim ? 'mission' : 'plan';
    else if (phase !== 'idle') view = 'mission';
    el.sheetViews.forEach((v) => { v.hidden = v.dataset.sheetView !== view; });
    const m = simMetrics();
    const avoided = countAvoided();
    el.missionPct.textContent = String(m.pct);
    el.missionProgress.style.width = m.pct + '%';
    el.missionProgressBar.setAttribute('aria-valuenow', String(m.pct));
    el.missionNext.textContent = m.next;
    el.missionRemain.textContent = m.remain.toFixed(1) + ' m';
    el.missionDist.textContent = m.dist.toFixed(1) + ' m';
    el.missionElapsed.textContent = m.elapsed.toFixed(1) + ' s';
    let note = '演示加速 1.6×：约 17 s 真实时间走完；避障由共享 RoveSim 模拟，并非实测规划。';
    if (phase === 'waiting') note = '当前策略为「停车等待」：车辆停在障碍前，不自动绕行。改为绕行后重新规划；结束本次则回到计划路线。';
    else if (phase === 'interrupted') note = '接管或急停会中断本次巡迹；车辆不会自动继续，需要重新开始一次模拟。';
    else if (phase === 'estopped') note = '急停中：解除后车辆保持停止，不会自动继续。';
    else if (phase === 'arrived') note = '本次模拟行程已写入「行程」；可重播避障，或查看 3D 回放。';
    el.missionNote.textContent = note;
    if (phase === 'arrived') {
      el.arriveDist.textContent = m.dist.toFixed(1) + ' m';
      el.arriveTime.textContent = m.elapsed.toFixed(1) + ' s';
      el.arriveAvoid.textContent = String(avoided);
      el.arriveAdded.textContent = avoided ? '+' + ADDED_M.toFixed(1) + ' m' : '—';
      el.arrivalTitle.textContent = '已到达 · ' + SITE.mission.target;
      el.arrivalSub.textContent = '本次模拟行程已保存到「行程」';
    }
  }

  let lastLogSig = '';
  function updateEventLog() {
    const sim = state.sim;
    const evs = sim && sim.events ? sim.events : [];
    const sig = sim ? (evs.length + '|' + (evs.length ? evs[evs.length - 1].at : '')) : 'none';
    if (sig === lastLogSig) return;
    lastLogSig = sig;
    const kindCls = {
      mission_started: 'ev-info', waypoint_reached: '', obstacle_detected: 'ev-warn',
      replan_ready: 'ev-info', reroute_started: 'ev-info', avoided: 'ev-ok',
      arrived: 'ev-orange', paused: '', resumed: 'ev-info', estopped: 'ev-danger', estop_released: 'ev-info'
    };
    function fill(listEl, countEl) {
      if (!listEl) return;
      listEl.innerHTML = '';
      const frag = document.createDocumentFragment();
      evs.forEach((e) => {
        const li = document.createElement('li');
        if (kindCls[e.kind]) li.className = kindCls[e.kind];
        const time = document.createElement('span');
        time.className = 'ev-time';
        time.textContent = formatSimTime(e.at || 0);
        const dot = document.createElement('span');
        dot.className = 'ev-dot';
        dot.setAttribute('aria-hidden', 'true');
        const body = document.createElement('span');
        body.className = 'ev-body';
        const b = document.createElement('b');
        b.textContent = e.label;
        body.appendChild(b);
        if (e.detail) {
          const sm = document.createElement('small');
          sm.textContent = e.detail;
          body.appendChild(sm);
        }
        li.appendChild(time); li.appendChild(dot); li.appendChild(body);
        frag.appendChild(li);
      });
      listEl.appendChild(frag);
      if (countEl) countEl.textContent = evs.length + ' 条';
      if (listEl === el.eventLog) listEl.scrollTop = listEl.scrollHeight;
    }
    fill(el.eventLog, el.eventCount);
    fill(el.arrivedEvents, el.arriveEventCount);
  }

  function updateSheetFoot(phase) {
    let foot = 'plan';
    if (phase === 'running' || phase === 'replanning') foot = 'running';
    else if (phase === 'paused') foot = 'paused';
    else if (phase === 'waiting') foot = 'waiting';
    else if (phase === 'interrupted') foot = 'interrupted';
    else if (phase === 'arrived') foot = 'arrived';
    else if (phase === 'estopped') foot = 'estopped';
    el.footGroups.forEach((g) => { g.hidden = g.dataset.foot !== foot; });
    if (foot !== lastFoot) lastFoot = foot;
    return foot;
  }

  function updateEventStrip(phase) {
    const sim = state.sim;
    const show = !!sim && phase !== 'idle';
    el.eventStrip.hidden = !show;
    if (!show) return;
    const evs = sim.events || [];
    const has = (k) => evs.some((e) => e.kind === k);
    const obstacle = has('obstacle_detected');
    const replan = has('replan_ready') || has('reroute_started');
    const reroute = has('reroute_started');
    const avoided = has('avoided');
    const arrived = has('arrived');
    const simPhase = sim.phase;
    const replanActive = !!sim && simPhase === 'replanning' && !replan && !state.mission.waitHold;
    const obstacleActive = obstacle && !replan && !replanActive && (state.mission.waitHold || simPhase === 'replanning') && phase !== 'arrived';
    const rerouteActive = reroute && !avoided && !arrived && phase !== 'arrived';
    const steps = el.eventStrip.querySelectorAll('.event-step');
    const stateMap = {
      obstacle: { done: obstacle, active: obstacleActive },
      replan: { done: replan, active: replanActive },
      reroute: { done: reroute, active: rerouteActive },
      avoided: { done: avoided, active: false },
      arrived: { done: arrived, active: false }
    };
    steps.forEach((n) => {
      const st = stateMap[n.dataset.step] || { done: false, active: false };
      n.classList.toggle('is-done', !!st.done);
      n.classList.toggle('is-active', !!st.active);
      n.setAttribute('aria-label', (st.done ? '已完成：' : st.active ? '进行中：' : '未开始：') + n.textContent.trim());
    });
  }

  function updateFieldStrip(phase) {
    const sim = state.sim;
    if (!sim || phase === 'idle') { el.fieldMissionStrip.hidden = true; return; }
    let kind = 'running', title = '循迹中 · 去地图查看路线', meta = '';
    const m = simMetrics();
    if (phase === 'running' || phase === 'replanning') {
      kind = 'running';
      title = '循迹中 · 去地图查看路线';
      meta = '前往 ' + m.next + ' · 剩余 ' + m.remain.toFixed(1) + ' m';
    } else if (phase === 'paused') {
      kind = 'paused';
      title = '巡迹已暂停 · 去地图继续';
      meta = '已行 ' + m.dist.toFixed(1) + ' m · 剩余 ' + m.remain.toFixed(1) + ' m';
    } else if (phase === 'waiting') {
      kind = 'interrupted';
      title = '停车等待中 · 去地图处理';
      meta = '策略：停车等待 · 通道被占用';
    } else if (phase === 'interrupted') {
      kind = 'interrupted';
      title = '巡迹已中断 · 去地图重新开始';
      meta = interruptionLabel() + ' · 车辆保持停止';
    } else if (phase === 'arrived') {
      kind = 'arrived';
      title = '已到达 · 去地图查看结果';
      meta = '行驶 ' + m.dist.toFixed(1) + ' m · 避让 ' + countAvoided() + ' 次';
    } else if (phase === 'estopped') {
      kind = 'estopped';
      title = '已紧急停止 · 解除后重新开始';
      meta = '车端与云端指令已停止';
    }
    el.fieldMissionStrip.hidden = false;
    el.fieldMissionStrip.dataset.kind = kind;
    el.fieldMissionTitle.textContent = title;
    el.fieldMissionMeta.textContent = meta;
  }

  function updateControlState(phase, now) {
    const c = state.control;
    const phaseForField = state.estopActive ? 'estopped' : getPhase();
    // 接管按钮 / 已完成态
    el.takeoverBtn.hidden = c.active;
    el.takeoverDone.hidden = !c.active;
    el.takeoverBtn.setAttribute('aria-disabled', String(state.estopActive || c.active || holdState.holding));
    el.takeoverLabel.textContent = state.estopActive ? '急停中 · 先解除急停' : '按住接管控制';
    if (c.active) {
      const remain = Math.max(0, Math.ceil((c.leaseEnd - now) / 1000));
      el.leaseRemaining.textContent = String(remain);
    }
    // 芯片
    const chip = el.controlState;
    let chipState = 'idle', chipText = '未接管';
    if (state.estopActive) { chipState = 'estop'; chipText = '已急停'; }
    else if (c.active) { chipState = 'active'; chipText = '已接管 · ' + Math.max(0, Math.ceil((c.leaseEnd - now) / 1000)) + ' s'; }
    else if (phase === 'interrupted') { chipState = 'idle'; chipText = '未接管'; }
    chip.dataset.state = chipState;
    // 文本节点在 i 之后（不要把 i 当成文本节点覆盖）
    const chipTextNode = Array.from(chip.childNodes).find((n) => n.nodeType === 3);
    if (chipTextNode) chipTextNode.textContent = chipText;
    // 激活输入
    const canInput = c.active && !state.estopActive;
    el.joyPad.setAttribute('aria-disabled', String(!canInput));
    el.jogFwd.setAttribute('aria-disabled', String(!canInput));
    el.jogBack.setAttribute('aria-disabled', String(!canInput));
    if (!canInput) {
      el.joyPad.classList.remove('is-active', 'is-dragging');
      el.jogFwd.classList.remove('is-active');
      el.jogBack.classList.remove('is-active');
    }
    if (!c.active) resetJoyVisual();
    // 读数
    el.readoutTarget.textContent = (canInput ? (c.jogDir !== 0 ? c.jogDir * Math.min(state.speedLimit, 0.3) : -c.joyVY * state.speedLimit) : 0).toFixed(2) + ' m/s';
    let steerTxt = '0°';
    if (canInput && Math.abs(c.joyVX) > 0.08) {
      steerTxt = (c.joyVX > 0 ? '右 ' : '左 ') + Math.abs(Math.round(c.joyVX * 32)) + '°';
    }
    el.readoutSteer.textContent = steerTxt;
    el.readoutLimit.textContent = state.speedLimit.toFixed(2) + ' m/s';
    let rs = '未接管';
    if (state.estopActive) rs = '已急停';
    else if (c.active) rs = c.blocked ? '已接管 · 受阻' : '已接管';
    el.readoutState.textContent = rs;
    el.readoutState.classList.toggle('is-warn', !!(c.active && c.blocked));
    // 提示
    let hint = '未接管时摇杆与点动不可用。按住上方按钮 0.6 秒接管。';
    let warn = false;
    if (state.estopActive) {
      hint = '急停中 · 先解除急停才能接管。';
      warn = true;
    } else if (c.active) {
      if (c.blocked) { hint = '已接管 · 前方受阻，车辆已停。'; warn = true; }
      else hint = '已接管 · 松开即停；30 s 无操作自动释放。切离现场自动释放。';
    } else if (phase === 'running' || phase === 'replanning' || phase === 'paused' || phase === 'waiting') {
      hint = '接管会中断当前巡迹，需要确认；确认后车辆停下并由你控制。';
      warn = true;
    } else if (phase === 'interrupted') {
      hint = '巡迹已中断。可按住接管控制手动移车；重新开始巡迹需回地图。';
    }
    if (el.controlHint.textContent !== hint) el.controlHint.textContent = hint;
    el.controlHint.dataset.warn = String(warn);
    void phaseForField;
  }

  function updateEstopUI() {
    if (el.mapEstopBtn) {
      el.mapEstopBtn.textContent = state.estopActive ? '解除' : '急停';
      el.mapEstopBtn.setAttribute('aria-label', state.estopActive ? '解除急停' : '紧急停止');
      el.mapEstopBtn.classList.toggle('is-release', state.estopActive);
    }
    el.estopNormal.hidden = state.estopActive;
    el.estopActive.hidden = !state.estopActive;
    if (state.estopActive) {
      const s = state.sim;
      if (s && state.mission.interrupted) el.estopNote.textContent = '车端与云端指令已停止；解除后巡迹保持中断，需重新开始。';
      else if (s) el.estopNote.textContent = '车端与云端指令已停止；解除后车辆保持停止，不会自动继续。';
      else el.estopNote.textContent = '车端与云端指令已停止；解除后不会自动继续，请重新接管。';
    }
  }

  function updateSheetGrip() {
    el.sheetGrip.setAttribute('aria-expanded', String(state.sheetDetent !== 'collapsed'));
  }

  function refreshSheetForPhase(phase, phaseChanged) {
    refreshSheetHeader(phase);
    refreshSheetBody(phase);
    const foot = updateSheetFoot(phase);
    if (phase === 'arrived' || el.arrivedEvents) {
      // arrival events count update is handled in updateEventLog
    }
    if (phaseChanged) {
      if (phase === 'arrived') {
        setSheetDetent('half', { animate: true });
        return;
      }
      refreshSheetMetrics(true);
    } else if (foot !== lastFoot) {
      refreshSheetMetrics(true);
    }
    void foot;
  }

  function updatePlanUI() {
    refreshPlanUI(false);
  }

  function updateMapMode(phase) {
    updateModeTabs(phase);
    updateMapHint(phase);
    // 若当前已进入选点但阶段不允许，setSelectMode 内部会关闭
  }

  function refreshUI(force) {
    const now = performance.now();
    const phase = getPhase();
    const phaseChanged = phase !== lastUiPhase;
    if (phaseChanged) lastUiPhase = phase;
    refreshPlanUI(false);
    refreshSheetHeader(phase);
    refreshSheetBody(phase);
    const prevFoot = lastFoot;
    updateSheetFoot(phase);
    const footChanged = lastFoot !== prevFoot;
    if (phaseChanged) {
      if (phase === 'arrived') {
        setSheetDetent('half', { animate: true });
      } else {
        refreshSheetMetrics(true);
      }
    } else if (footChanged) {
      refreshSheetMetrics(true);
    }
    updateEventStrip(phase);
    updateEventLog();
    updateFieldStrip(phase);
    updateControlState(phase, now);
    updateEstopUI();
    updateMapMode(phase);
    updateUndoPill(phase);
    updateSheetGrip();
    if (state.tripsDirty) { renderTripList(); state.tripsDirty = false; }
    if (state.replay.open && state.replay.trip) {
      // 回放界面中，播放状态变化由 setReplayPlaying 控制；此处仅同步按钮
    }
    lastRefresh = now;
    void force;
  }

  function updateLeaseUI(now) {
    if (!state.control.active) return;
    const remain = Math.ceil((state.control.leaseEnd - now) / 1000);
    el.leaseRemaining.textContent = String(Math.max(0, remain));
    const chip = el.controlState;
    const chipTextNode = Array.from(chip.childNodes).find((n) => n.nodeType === 3);
    if (chipTextNode) chipTextNode.textContent = '已接管 · ' + Math.max(0, remain) + ' s';
  }

  /* ============================================================
     主循环 / 输入更新
     ============================================================ */
  function updateManualMotion(dt, now) {
    const c = state.control;
    if (!c.active || state.estopActive) {
      c.targetSpeed = 0; c.steer = 0; c.currentSpeed = 0; c.blocked = false;
      return;
    }
    let throttle = 0, steer = 0;
    if (c.jogDir !== 0) {
      throttle = c.jogDir * 0.25;
      steer = 0;
    } else {
      const dead = 0.08;
      const vx = Math.abs(c.joyVX) < dead ? 0 : c.joyVX;
      const vy = Math.abs(c.joyVY) < dead ? 0 : c.joyVY;
      throttle = -vy * state.speedLimit;
      steer = vx;
    }
    c.targetSpeed = throttle;
    c.steer = steer;
    // 松开即停：无输入立即归零
    const hasInput = c.jogDir !== 0 || Math.abs(c.joyVX) > 0.08 || Math.abs(c.joyVY) > 0.08;
    if (!hasInput) {
      c.currentSpeed = 0;
    } else {
      // 起步/换向用极短平滑；松手不保留残余速度
      c.currentSpeed += (throttle - c.currentSpeed) * Math.min(1, dt / 0.1);
      if (Math.abs(throttle) < 0.001) c.currentSpeed = 0;
    }
    // 转向：即使原地也可转向；速度越高转向弧越大
    const yawDelta = -steer * 1.75 * dt;
    const yaw = wrapAngle(state.manualPose.yaw + yawDelta);
    let nx = state.manualPose.x + Math.cos(state.manualPose.yaw) * c.currentSpeed * dt;
    let ny = state.manualPose.y + Math.sin(state.manualPose.yaw) * c.currentSpeed * dt;
    let blocked = false;
    if (Math.abs(c.currentSpeed) > 0.0005) {
      if (driveCollisionAt(nx, ny)) {
        blocked = true;
        c.currentSpeed = 0;
        nx = state.manualPose.x;
        ny = state.manualPose.y;
      }
    }
    state.manualPose.yaw = yaw;
    if (!blocked) {
      state.manualPose.x = clamp(nx, DRIVE_BOUNDS.x0, DRIVE_BOUNDS.x1);
      state.manualPose.y = clamp(ny, DRIVE_BOUNDS.y0, DRIVE_BOUNDS.y1);
    }
    c.blocked = blocked;
    // 操作中自动续期（每 0.5 s）
    if (hasInput && now - c.lastRenew > 500) {
      c.lastRenew = now;
      c.leaseEnd = now + LEASE_MS;
    }
  }

  function updatePose() {
    if (state.poseSource === 'sim' && state.sim && !state.control.active) {
      const p = state.sim.pose || { x: SITE.start.x, y: SITE.start.y, yaw: SITE.start.yaw || 0 };
      state.pose.x = p.x; state.pose.y = p.y; state.pose.yaw = p.yaw || 0;
    } else {
      state.pose.x = state.manualPose.x;
      state.pose.y = state.manualPose.y;
      state.pose.yaw = state.manualPose.yaw;
    }
  }

  function tick(now) {
    if (!lastTick) lastTick = now;
    const hidden = document.hidden;
    let dt = (now - lastTick) / 1000;
    lastTick = now;
    if (!isFinite(dt) || dt < 0) dt = 0;
    dt = Math.min(0.12, dt);
    if (hidden) {
      requestAnimationFrame(tick);
      return;
    }

    // 1) 任务模拟
    const sim = state.sim;
    if (sim && sim.phase !== 'idle' && sim.phase !== 'arrived' && !sim.paused && !sim.estop) {
      if (!state.control.active) {
        sim.update(dt);
        processSimEvents();
      }
    }

    // 2) 手动控制
    updateManualMotion(dt, now);
    // 3) 租约到期
    if (state.control.active && now >= state.control.leaseEnd) {
      stopMotionInputs(true);
      releaseControl('lease');
    }

    // 4) 位姿
    updatePose();

    // 5) 地图渲染 & HUD
    if (state.tab === 'map' && mapScene) {
      mapScene.setRobot(state.pose);
      if (sim) {
        // 仅当轨迹长度变化时重建（避免每帧几何体分配）
        const tp = sim.trajectory;
        if (tp && tp.length !== state._trajLen) {
          state._trajLen = tp.length;
          mapScene.setTrajectory(tp);
        }
      }
      mapScene.render(now);
      if (now - lastMapHud > 140) {
        lastMapHud = now;
        updateMapHud();
      }
    }

    // 6) 现场点云前视
    if (state.tab === 'field') {
      const changed = !front.lastPose || front.lastPose.x !== state.pose.x || front.lastPose.y !== state.pose.y || front.lastPose.yaw !== state.pose.yaw;
      const obVisible = !!(state.sim && state.sim.obstacleVisible);
      if (front.lastObstacle !== obVisible) { front.lastObstacle = obVisible; front.dirty = true; }
      if ((front.dirty || changed) && now - front.lastDraw > 60) {
        drawFront(now);
      }
    }

    // 7) 回放
    if (state.tab === 'trips' && state.replay.open && state.replay.trip) {
      if (state.replay.playing) {
        const map = state.replay.timeMap;
        state.replay.time += dt;
        if (map && state.replay.time >= map.dur) {
          state.replay.time = map.dur;
          state.replay.playing = false;
          updateReplayPlayButton();
          applyReplayTime(state.replay.time, true, true);
        } else {
          applyReplayTime(state.replay.time, false, false);
        }
      }
      const sc = state.replay.scene;
      if (sc) {
        if (state.replay.playing) {
          // applyReplayTime 已在上面设置位姿；Scene 渲染
        }
        sc.render(now);
      }
    }

    // 8) UI 刷新（节流）
    if (now - lastRefresh > 95) {
      refreshUI(false);
    }

    requestAnimationFrame(tick);
  }

  /* ============================================================
     地图模式按钮 / 视图按钮
     ============================================================ */
  function bindMapControls() {
    el.modeTabs.forEach((btn) => {
      btn.addEventListener('click', function () {
        const mode = btn.dataset.mapMode;
        if (mode === 'select') setSelectMode(true);
        else setSelectMode(false);
      });
      btn.addEventListener('keydown', function (e) {
        if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
        e.preventDefault();
        const next = btn === el.modeBrowse ? el.modeSelect : el.modeBrowse;
        next.focus();
        if (next.dataset.mapMode === 'select') setSelectMode(true); else setSelectMode(false);
      });
    });
    el.viewBtns.forEach((btn) => {
      btn.addEventListener('click', function () {
        const view = btn.dataset.view === 'top' ? 'top' : '3d';
        if (state.viewMode === view) return;
        state.viewMode = view;
        el.viewBtns.forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.view === view)));
        el.mapStage.dataset.view = view;
        if (mapScene) mapScene.setView(view, { animate: true });
        updateMapHint(getPhase());
        if (state.selectMode) {
          // 选点模式保持锁定旋转（Scene.setSelecting 仍为 true）
        }
        lastMapHud = 0;
        announce(view === 'top' ? '切换为俯视视角' : '切换为三维视角');
        refreshUI(true);
      });
    });
  }

  /* ============================================================
     地图底部抽屉交互
     ============================================================ */
  function bindSheet() {
    function gripClick(e) {
      if (performance.now() < sheetSuppressClickUntil) { e.preventDefault(); return; }
      cycleSheet();
    }
    el.sheetGrip.addEventListener('click', gripClick);
    el.sheetHead.addEventListener('click', gripClick);
    el.sheetGrip.addEventListener('keydown', function (e) {
      if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
        e.preventDefault();
        const order = ['collapsed', 'half', 'full'];
        let i = order.indexOf(state.sheetDetent);
        i = clamp(i + (e.key === 'ArrowUp' ? 1 : -1), 0, 2);
        setSheetDetent(order[i], { animate: true });
      }
    });
    const start = (e) => {
      if (e.target.closest('button') && e.currentTarget === el.sheetHead) return;
      beginSheetDrag(e);
    };
    el.sheetGrip.addEventListener('pointerdown', start);
    el.sheetHead.addEventListener('pointerdown', start);
    window.addEventListener('pointermove', onSheetMove, { passive: false });
    window.addEventListener('pointerup', endSheetDrag);
    window.addEventListener('pointercancel', endSheetDrag);
    el.undoBtn.addEventListener('click', undoLastWaypoint);
    el.mapValidation.addEventListener('click', hideValidation);
    // 防止拖动结束后的 click 误触发循环
    el.sheetGrip.addEventListener('pointerup', function () {
      if (state.sheetDrag === null && sheetSuppressClickUntil > performance.now()) { /* click suppressed in handler */ }
    });
  }

  /* ============================================================
     #462 滑动确认
     ============================================================ */
  function slideMeasure() {
    if (!el.slideTrack) return;
    const w = el.slideTrack.clientWidth;
    if (!w) return;
    slide.max = Math.max(20, w - 48 - 8);
    slide.thumb = 48;
    slide.pad = 4;
    slidePaint(slide.x);
  }
  function slidePaint(xr) {
    const max = slide.max || 200;
    const px = clamp(xr, 0, max);
    const q = clamp(-xr / 36, 0, 0.16);
    const p = px / max;
    el.slideConfirm.style.setProperty('--u462-x', px.toFixed(2) + 'px');
    el.slideConfirm.style.setProperty('--u462-p', p.toFixed(3));
    el.slideThumb.style.setProperty('--u462-qx', (1 - q).toFixed(3));
    el.slideThumb.style.setProperty('--u462-qy', (1 + q * 0.5).toFixed(3));
    el.slideThumb.setAttribute('aria-valuenow', String(Math.round(p * 100)));
    el.slideThumb.setAttribute('aria-valuetext', p < 0.05 ? '未确认' : p >= 0.95 ? '已到最右，松开确认' : '已滑动 ' + Math.round(p * 100) + '%');
  }
  function slideGo(t) {
    slide.target = clamp(t, 0, slide.max);
    if (reducedMotion()) {
      slide.x = slide.target; slide.v = 0;
      slidePaint(slide.x);
      if (slide.target >= slide.max && !slide.drag && !slide.done) slideFinish();
      return;
    }
    if (!slide.raf) {
      slide.lastFrame = performance.now();
      slide.raf = requestAnimationFrame(slideFrame);
    }
  }
  function slideFrame(now) {
    slide.raf = 0;
    const dt = Math.min(0.032, Math.max(0, (now - (slide.lastFrame || now)) / 1000));
    slide.lastFrame = now;
    for (let i = 0; i < 4; i++) {
      const a = 260 * (slide.target - slide.x) - 15 * slide.v;
      slide.v += a / 240;
      slide.x += slide.v / 240;
    }
    slidePaint(slide.x);
    if (slide.target >= slide.max && !slide.drag && !slide.done && slide.x >= slide.max - 0.6) {
      slideFinish();
      return;
    }
    if (Math.abs(slide.target - slide.x) < 0.05 && Math.abs(slide.v) < 0.05) {
      slide.x = slide.target; slide.v = 0; slidePaint(slide.x);
      if (slide.target <= 0.001 && !slide.done) {
        // 回到起点
        el.slideConfirm.classList.add('is-back');
        setTimeout(() => el.slideConfirm.classList.remove('is-back'), reducedMotion() ? 0 : 520);
      }
      return;
    }
    slide.raf = requestAnimationFrame(slideFrame);
  }
  function slideFinish() {
    if (slide.done) return;
    slide.done = true;
    if (slide.raf) { cancelAnimationFrame(slide.raf); slide.raf = 0; }
    el.slideConfirm.classList.remove('is-run');
    el.slideConfirm.classList.add('is-done');
    slide.x = Math.max(0, 176 - slide.thumb - slide.pad * 2);
    slidePaint(slide.x);
    el.slideThumb.setAttribute('aria-valuetext', '已确认');
    el.slideLive.textContent = '已确认，开始循迹';
    clearTimeout(slide.confirmTimer);
    slide.confirmTimer = setTimeout(async () => {
      if (getPhase() === 'idle' && !state.estopActive) {
        if (reducedMotion()) await sleep(0);
        startMission({ focusPause: true });
      }
      resetSlide();
    }, 320);
  }
  function resetSlide() {
    clearTimeout(slide.confirmTimer);
    if (slide.raf) { cancelAnimationFrame(slide.raf); slide.raf = 0; }
    slide.x = 0; slide.v = 0; slide.target = 0; slide.drag = null; slide.done = false;
    el.slideConfirm.classList.remove('is-done', 'is-run', 'is-back');
    slidePaint(0);
    el.slideLive.textContent = '';
    el.slideThumb.setAttribute('aria-valuetext', '未确认');
  }
  function bindSlide() {
    const th = el.slideThumb;
    let drag = null;
    th.addEventListener('pointerdown', function (e) {
      if (e.button != null && e.button !== 0) return;
      if (slide.done || getPhase() !== 'idle' || state.estopActive) return;
      slideMeasure();
      drag = { id: e.pointerId, x0: e.clientX, b: slide.x, lx: e.clientX, lt: performance.now(), vel: 0 };
      slide.drag = drag;
      if (slide.raf) { cancelAnimationFrame(slide.raf); slide.raf = 0; }
      slide.v = 0;
      el.slideConfirm.classList.add('is-run');
      clearTimeout(slide.idleTimer);
      try { th.setPointerCapture(e.pointerId); } catch (err) {}
      th.focus({ preventScroll: true });
    });
    th.addEventListener('pointermove', function (e) {
      if (!drag || e.pointerId !== drag.id) return;
      const now = performance.now();
      const dt = Math.max(1, now - drag.lt);
      drag.vel = drag.vel * 0.6 + ((e.clientX - drag.lx) / dt) * 0.4;
      drag.lx = e.clientX; drag.lt = now;
      const raw = drag.b + (e.clientX - drag.x0);
      let x = raw < 0 ? raw * 0.25 : raw > slide.max ? slide.max + (raw - slide.max) * 0.15 : raw;
      slide.x = x;
      slidePaint(x);
      if (raw >= slide.max) { drag = null; slide.drag = null; slide.target = slide.x; slideGo(slide.max); }
      if (e.cancelable) e.preventDefault();
    });
    const up = function (e) {
      if (!drag) return;
      if (e && e.pointerId != null && e.pointerId !== drag.id) return;
      const fling = drag.vel * 160;
      drag = null; slide.drag = null;
      el.slideConfirm.classList.remove('is-run');
      if (slide.x + fling >= slide.max * 0.9) slideGo(slide.max); else slideGo(0);
    };
    th.addEventListener('pointerup', up);
    th.addEventListener('pointercancel', up);
    th.addEventListener('lostpointercapture', up);
    th.addEventListener('keydown', function (e) {
      if (slide.done || getPhase() !== 'idle' || state.estopActive) return;
      slideMeasure();
      const k = e.key;
      if (k === 'Enter' || k === ' ' || k === 'End') { e.preventDefault(); slideGo(slide.max); return; }
      if (k === 'ArrowRight' || k === 'ArrowUp') { e.preventDefault(); slideGo(Math.min(slide.max, slide.target + slide.max / 4)); }
      else if (k === 'ArrowLeft' || k === 'ArrowDown' || k === 'Home') { e.preventDefault(); slideGo(k === 'Home' ? 0 : Math.max(0, slide.target - slide.max / 4)); }
      else return;
      clearTimeout(slide.idleTimer);
      slide.idleTimer = setTimeout(function () { if (!slide.done && slide.target < slide.max) slideGo(0); }, 1600);
    });
    window.addEventListener('resize', function () { slideMeasure(); });
  }

  /* ============================================================
     地图底部操作
     ============================================================ */
  function bindMissionFoot() {
    el.btnPause.addEventListener('click', pauseMission);
    el.btnResume.addEventListener('click', resumeMission);
    el.btnTakeoverMap.addEventListener('click', goTakeoverFromMap);
    el.btnTakeoverMapPaused.addEventListener('click', goTakeoverFromMap);
    el.btnEndMission.addEventListener('click', askEndMission);
    el.btnEndPaused.addEventListener('click', askEndMission);
    el.btnEndWaiting.addEventListener('click', askEndMission);
    el.btnEndInterrupted.addEventListener('click', askEndMission);
    el.btnGoDetour.addEventListener('click', goDetourFromWait);
    el.btnRestart.addEventListener('click', function () {
      if (getPhase() === 'interrupted') {
        startMission({ focusPause: true });
      }
    });
    el.btnReplayAvoid.addEventListener('click', function () {
      if (state.control.active) return;
      startMission({ focusPause: true });
    });
    el.btnViewTrip.addEventListener('click', focusTripReplay);
    el.btnNewRun.addEventListener('click', function () {
      finishMissionToIdle({ silent: true });
      announce('回到计划路线，可继续编辑航点');
    });
    el.btnMapReleaseEstop.addEventListener('click', releaseEstop);
    if (el.mapEstopBtn) {
      el.mapEstopBtn.addEventListener('click', function () {
        if (state.estopActive) releaseEstop(); else triggerEstop();
      });
    }
    el.slideConfirm.addEventListener('contextmenu', function (e) { e.preventDefault(); });
  }
  function goTakeoverFromMap() {
    if (state.estopActive || state.control.active) return;
    setTab('field');
    if (missionNeedsConfirm()) requestTakeoverConfirm();
    else {
      // 已中断/已到达/空闲：直接进入现场，由操作员按住接管
      announce('请按住接管控制');
    }
  }
  function askEndMission() {
    const phase = getPhase();
    if (phase === 'idle' || !state.sim) return;
    openModal({
      title: '结束本次巡迹？',
      body: '车辆会停在当前位置，当前演示的轨迹与事件不会保存为行程。结束后会回到计划路线，可重新编辑航点或再次开始。',
      confirmLabel: '结束巡迹',
      cancelLabel: '继续巡迹',
      onConfirm: function () {
        if (state.tab === 'field' && state.control.active) {
          stopMotionInputs(true);
          releaseControl('end', { silent: true });
        }
        finishMissionToIdle();
      }
    });
  }

  /* ============================================================
     现场：接管 / 摇杆 / 点动 / 紧急停止
     ============================================================ */
  function bindFieldControls() {
    const th = el.takeoverBtn;
    let holdPointer = null;
    th.addEventListener('pointerdown', function (e) {
      if (e.button != null && e.button !== 0) return;
      if (state.estopActive) { toast('急停中 · 先解除急停', { kind: 'warn', key: 'need-estop-release' }); return; }
      if (state.control.active) return;
      if (missionNeedsConfirm()) {
        holdState.confirmPending = true;
        holdState.keyboard = false;
        holdPointer = e.pointerId;
        try { th.setPointerCapture(e.pointerId); } catch (err) {}
        return;
      }
      holdPointer = e.pointerId;
      try { th.setPointerCapture(e.pointerId); } catch (err) {}
      startHold(false);
    });
    th.addEventListener('pointerup', function (e) {
      if (holdPointer !== null && e.pointerId !== holdPointer) return;
      holdPointer = null;
      endHold();
    });
    th.addEventListener('pointercancel', function () { holdPointer = null; cancelHold(); });
    th.addEventListener('lostpointercapture', function () { if (holdPointer !== null) { holdPointer = null; endHold(); } });
    th.addEventListener('click', function (e) { e.preventDefault(); });
    th.addEventListener('contextmenu', function (e) { e.preventDefault(); });
    th.addEventListener('keydown', function (e) {
      if (e.key !== ' ' && e.key !== 'Enter') return;
      e.preventDefault();
      if (e.repeat) return;
      if (state.estopActive) { toast('急停中 · 先解除急停', { kind: 'warn', key: 'need-estop-release' }); return; }
      if (missionNeedsConfirm()) { holdState.confirmPending = true; holdState.keyboard = true; return; }
      startHold(true);
    });
    th.addEventListener('keyup', function (e) {
      if (e.key !== ' ' && e.key !== 'Enter') return;
      e.preventDefault();
      endHold();
    });
    th.addEventListener('blur', function () { if (holdState.holding) { holdState.holding = false; cancelHold(); } });
    el.releaseCtrlBtn.addEventListener('click', function () {
      stopMotionInputs(true);
      releaseControl('manual');
      setTimeout(function () { try { el.takeoverBtn.focus({ preventScroll: true }); } catch (e) {} }, 30);
    });

    // 摇杆
    const pad = el.joyPad;
    pad.addEventListener('pointerdown', function (e) {
      if (e.button != null && e.button !== 0) return;
      if (!canDrive()) return;
      e.preventDefault();
      state.control.joyPointer = e.pointerId;
      state.control.joySource = 'pointer';
      try { pad.setPointerCapture(e.pointerId); } catch (err) {}
      pad.classList.add('is-dragging');
      setJoyFromPointer(e);
      renewLease();
      pad.focus({ preventScroll: true });
    });
    pad.addEventListener('pointermove', function (e) {
      if (state.control.joyPointer !== e.pointerId || state.control.joySource !== 'pointer') return;
      if (!state.control.active || state.estopActive) return;
      setJoyFromPointer(e);
      renewLease();
      if (e.cancelable) e.preventDefault();
    });
    function endJoy(e) {
      if (e && e.pointerId != null && state.control.joyPointer !== e.pointerId) return;
      state.control.joyPointer = null;
      state.control.joySource = null;
      state.control.joyVX = 0; state.control.joyVY = 0;
      pad.classList.remove('is-dragging', 'is-active');
      el.joyThumb.style.transform = 'translate(0px, 0px)';
    }
    pad.addEventListener('pointerup', endJoy);
    pad.addEventListener('pointercancel', endJoy);
    pad.addEventListener('lostpointercapture', endJoy);
    pad.addEventListener('keydown', function (e) {
      if (!['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(e.key)) return;
      e.preventDefault();
      if (!state.control.active || state.estopActive) { if (!state.control.active) canDrive(); return; }
      if (state.control.joySource === 'pointer') return;
      state.control.joyKeys.add(e.key);
      setJoyFromKeys();
      renewLease();
    });
    pad.addEventListener('keyup', function (e) {
      if (!['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(e.key)) return;
      e.preventDefault();
      state.control.joyKeys.delete(e.key);
      if (state.control.joySource !== 'pointer') setJoyFromKeys();
    });
    pad.addEventListener('blur', function () {
      if (state.control.joySource === 'key') {
        state.control.joyKeys.clear();
        setJoyFromKeys();
      }
    });

    // 点动：按住生效，松开即停
    function bindJog(btn, dir) {
      let pointer = null;
      const start = function (e) {
        if (e.button != null && e.button !== 0) return;
        if (!canDrive()) return;
        e.preventDefault();
        pointer = e.pointerId;
        try { btn.setPointerCapture(e.pointerId); } catch (err) {}
        startJog(dir, btn);
        btn.focus({ preventScroll: true });
      };
      const end = function (e) {
        if (pointer !== null && e && e.pointerId != null && e.pointerId !== pointer) return;
        pointer = null;
        endJog(btn);
      };
      btn.addEventListener('pointerdown', start);
      btn.addEventListener('pointerup', end);
      btn.addEventListener('pointercancel', end);
      btn.addEventListener('lostpointercapture', end);
      btn.addEventListener('contextmenu', function (e) { e.preventDefault(); });
      btn.addEventListener('keydown', function (e) {
        if (e.key !== ' ' && e.key !== 'Enter') return;
        e.preventDefault();
        if (e.repeat) return;
        if (!canDrive()) return;
        startJog(dir, btn);
      });
      btn.addEventListener('keyup', function (e) {
        if (e.key !== ' ' && e.key !== 'Enter') return;
        e.preventDefault();
        endJog(btn);
      });
      btn.addEventListener('blur', function () { if (state.control.jogDir === dir) endJog(btn); });
    }
    bindJog(el.jogFwd, 1);
    bindJog(el.jogBack, -1);

    // 速度上限（现场快捷）
    el.speedOpts.forEach((b) => {
      b.addEventListener('click', function () {
        setSpeedLimit(parseFloat(b.dataset.speed), {});
        announce('速度上限 ' + state.speedLimit.toFixed(2) + ' 米每秒');
      });
    });

    // 紧急停止：一键即时
    el.estopBtn.addEventListener('pointerdown', function (e) {
      if (e.button != null && e.button !== 0) return;
      e.preventDefault();
      triggerEstop();
    });
    el.estopBtn.addEventListener('click', function (e) {
      e.preventDefault();
      if (e.detail === 0) triggerEstop();
    });
    el.estopReleaseBtn.addEventListener('click', function () { releaseEstop(); });
  }

  /* ============================================================
     设备页
     ============================================================ */
  let speedDrag = null;
  function bindDevice() {
    // 主题
    el.themeOpts.forEach((b) => {
      b.addEventListener('click', function () {
        const t = b.dataset.themeSet === 'day' ? 'light' : 'dark';
        applyTheme(t);
        announce(t === 'light' ? '已切换到日光外业主题，地图保持深色' : '已切换到夜间外业主题');
      });
    });
    // 避障策略
    el.strategyOpts.forEach((b) => {
      b.addEventListener('click', function () {
        setStrategy(b.dataset.strategy, { announce: true });
        toast('避障策略：' + strategyLabel(state.strategy), { kind: 'info', detail: state.strategy === 'wait' ? '发现障碍后停车等待，不自动绕行' : '下一次循迹发现障碍后自动绕行', key: 'strategy' });
      });
    });
    // 速度滑块（#017 适配：拖动 + 倾斜气泡 + 键盘）
    const track = el.speedTrack;
    const thumb = el.speedThumb;
    function speedFromX(clientX) {
      const r = track.getBoundingClientRect();
      const p = clamp((clientX - r.left) / Math.max(1, r.width), 0, 1);
      const v = Math.round((0.2 + p * 0.3) * 10) / 10;
      return v;
    }
    let lastX = 0, lastT = 0, stillTimer = 0;
    function tilt(deg) {
      if (reducedMotion()) return;
      el.speedSlider.style.setProperty('--tilt', clamp(deg, -22, 22).toFixed(1) + 'deg');
      clearTimeout(stillTimer);
      stillTimer = setTimeout(function () { el.speedSlider.style.setProperty('--tilt', '0deg'); }, 90);
    }
    track.addEventListener('pointerdown', function (e) {
      if (e.button != null && e.button !== 0) return;
      e.preventDefault();
      speedDrag = { id: e.pointerId };
      try { track.setPointerCapture(e.pointerId); } catch (err) {}
      el.speedSlider.classList.add('is-drag');
      lastX = e.clientX; lastT = performance.now();
      setSpeedLimit(speedFromX(e.clientX));
      try { thumb.focus({ preventScroll: true }); } catch (err) {}
    });
    track.addEventListener('pointermove', function (e) {
      if (!speedDrag || speedDrag.id !== e.pointerId) return;
      if (!track.hasPointerCapture || !track.hasPointerCapture(e.pointerId)) return;
      const now = performance.now();
      const vel = (e.clientX - lastX) / Math.max(8, now - lastT);
      lastX = e.clientX; lastT = now;
      tilt(-vel * 14);
      setSpeedLimit(speedFromX(e.clientX));
      if (e.cancelable) e.preventDefault();
    });
    function endSpeedDrag(e) {
      if (!speedDrag) return;
      if (e && e.pointerId != null && e.pointerId !== speedDrag.id) return;
      speedDrag = null;
      el.speedSlider.classList.remove('is-drag');
      el.speedSlider.style.setProperty('--tilt', '0deg');
    }
    track.addEventListener('pointerup', endSpeedDrag);
    track.addEventListener('pointercancel', endSpeedDrag);
    track.addEventListener('lostpointercapture', endSpeedDrag);
    thumb.addEventListener('keydown', function (e) {
      const map = { ArrowRight: 1, ArrowUp: 1, ArrowLeft: -1, ArrowDown: -1 };
      let v = state.speedLimit;
      if (map[e.key]) { e.preventDefault(); v += map[e.key] * 0.1; }
      else if (e.key === 'PageUp') { e.preventDefault(); v = 0.5; }
      else if (e.key === 'PageDown') { e.preventDefault(); v = 0.2; }
      else if (e.key === 'Home') { e.preventDefault(); v = 0.2; }
      else if (e.key === 'End') { e.preventDefault(); v = 0.5; }
      else return;
      tilt(map[e.key] ? (map[e.key] > 0 ? -9 : 9) : 0);
      setSpeedLimit(v);
    });
    // 重新测速
    el.retestLink.addEventListener('click', retestLink);
    // 重置演示
    el.resetDemo.addEventListener('click', function () {
      openModal({
        title: '重置演示数据？',
        body: '会清空新增航点、当前巡迹与「本次演示」行程，并把主题、速度上限和避障策略恢复为默认。历史示例仍保留。',
        confirmLabel: '重置演示',
        cancelLabel: '取消',
        danger: true,
        onConfirm: resetAll
      });
    });
  }

  function resetAll() {
    clearTimeout(retestTimer);
    stopMotionInputs(true);
    if (state.control.active) releaseControl('reset', { silent: true });
    state.sim = null;
    state.estopActive = false;
    state.control.active = false;
    state.mission = {
      active: false, interrupted: false, reason: null, waitHold: false,
      strategySnapshot: 'detour', lastEventCount: 0, replanToasted: false,
      startedAt: 0, site: null, customSnapshot: [], arrivalTripId: null, eventsSig: ''
    };
    state.customWaypoints = [];
    state.selectMode = false;
    state.strategy = 'detour';
    state.speedLimit = 0.5;
    state.viewMode = '3d';
    state.sheetDetent = 'collapsed';
    state.poseSource = 'manual';
    state.pose = { x: SITE.start.x, y: SITE.start.y, yaw: SITE.start.yaw || 0 };
    state.manualPose = { x: SITE.start.x, y: SITE.start.y, yaw: SITE.start.yaw || 0 };
    state.link.rtt = 86; state.link.lastCheck = '刚刚'; state.link.testing = false; state.link.seq = 0;
    state.replay.playing = false;
    state.replay.open = false;
    state.replay.tripId = null;
    state.replay.trip = null;
    state.replay.time = 0;
    el.tripsListView.hidden = false;
    el.replayView.hidden = true;
    el.replayPlay.classList.remove('is-playing');
    el.replayPlay.setAttribute('aria-label', '播放回放');
    buildTrips();
    renderTripList();
    applyTheme('dark');
    updateSpeedUI();
    updateStrategyUI();
    updateRttUI();
    state._trajLen = -1;
    stopMotionInputs(true);
    resetJoyVisual();
    el.estopNormal.hidden = false;
    el.estopActive.hidden = true;
    resetSlide();
    mapBandTopPx = mapBandTop();
    if (mapScene) {
      mapScene.setSelecting(false);
      mapScene.resetMissionView();
      mapScene.setWaypoints(waypointList());
      mapScene.setPlanned(previewPlannedPath(), { opacity: 0.95 });
      mapScene.setRobot(state.pose);
      mapScene.setView('3d', { animate: false });
    }
    el.mapStage.dataset.view = '3d';
    el.viewBtns.forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.view === '3d')));
    setSheetDetent('collapsed', { animate: true });
    lastUiPhase = 'idle';
    setTab('map');
    refreshUI(true);
    toast('演示已重置', { kind: 'ok', detail: '主题、限速、策略与行程已恢复默认', key: 'reset-all' });
  }

  /* ============================================================
     行程 / 回放交互
     ============================================================ */
  function bindTrips() {
    el.tripList.addEventListener('click', function (e) {
      const row = e.target.closest('.trip-row');
      if (!row) return;
      openReplay(row.dataset.tripId);
    });
    el.replayBack.addEventListener('click', closeReplay);
    el.replayPlay.addEventListener('click', function () {
      setReplayPlaying(!state.replay.playing);
    });
    el.replayRange.addEventListener('input', function () {
      if (!state.replay.open) return;
      state.replay.playing = false;
      updateReplayPlayButton();
      applyReplayTime(parseFloat(el.replayRange.value) || 0, true, true);
    });
    el.replayRange.addEventListener('keydown', function (e) {
      if (e.key === ' ' || e.key === 'Enter') {
        e.preventDefault();
        setReplayPlaying(!state.replay.playing);
      }
    });
  }

  /* ============================================================
     通用事件绑定
     ============================================================ */
  function bindChrome() {
    // 底部导航
    TABS.forEach((t) => {
      const btn = $('nav' + t.charAt(0).toUpperCase() + t.slice(1));
      if (!btn) return;
      btn.addEventListener('click', function () { setTab(t); });
      btn.addEventListener('keydown', function (e) {
        if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)) return;
        e.preventDefault();
        let i = TABS.indexOf(t);
        if (e.key === 'ArrowLeft') i = (i - 1 + TABS.length) % TABS.length;
        else if (e.key === 'ArrowRight') i = (i + 1) % TABS.length;
        else if (e.key === 'Home') i = 0;
        else i = TABS.length - 1;
        const next = $('nav' + TABS[i].charAt(0).toUpperCase() + TABS[i].slice(1));
        if (next) { next.focus(); setTab(TABS[i]); }
      });
    });
    // 链路抽屉
    el.linkChip.addEventListener('click', openDrawer);
    el.linkDrawerClose.addEventListener('click', closeDrawer);
    $$('[data-close="linkDrawer"]').forEach((n) => n.addEventListener('click', closeDrawer));
    el.linkDrawer.addEventListener('keydown', function (e) {
      if (e.key === 'Escape') { e.preventDefault(); closeDrawer(); return; }
      trapTab(e, el.linkDrawer.querySelector('.sheet-drawer'));
    });
    // 确认框
    el.modalCancel.addEventListener('click', function () { closeModal(false); });
    el.modalConfirm.addEventListener('click', function () { closeModal(true); });
    $$('[data-close="modalRoot"]').forEach((n) => n.addEventListener('click', function () { closeModal(false); }));
    el.modalRoot.addEventListener('keydown', function (e) {
      if (e.key === 'Escape') { e.preventDefault(); closeModal(false); return; }
      trapTab(e, el.modalRoot.querySelector('.modal'));
    });
    el.modalRoot.addEventListener('click', function (e) {
      if (e.target === el.modalRoot) closeModal(false);
    });

    // 现场任务提示条 → 地图
    el.fieldMissionStrip.addEventListener('click', function () { setTab('map'); });

    // 视口尺寸变化
    window.addEventListener('resize', onWindowResize);
    if (typeof ResizeObserver !== 'undefined') {
      let raf = 0;
      const ro = new ResizeObserver(function () {
        if (raf) return;
        raf = requestAnimationFrame(function () { raf = 0; onWindowResize(); });
      });
      ro.observe(el.mapStage);
      ro.observe(el.frontView);
      ro.observe(el.replayStage);
    }
    // 字体加载完成后重新摆放模式 pill 与测量
    if (document.fonts && document.fonts.ready) {
      document.fonts.ready.then(function () {
        positionModePill();
        slideMeasure();
        updateChromeVars();
        if (state.tab === 'map') refreshSheetMetrics(false);
      }).catch(function () {});
    }
    // 让窗口失焦时停止运动输入（安全）
    window.addEventListener('blur', function () {
      if (holdState.holding) cancelHold();
      if (state.control.active) stopMotionInputs(false);
      if (state.control.jogDir !== 0) endJogAll();
    });
    // 页面隐藏：停住手动输入、暂停回放、暂停演示更新
    document.addEventListener('visibilitychange', function () {
      lastTick = 0;
      if (document.hidden) {
        if (state.control.active) {
          stopMotionInputs(true);
          releaseControl('hidden', { silent: true });
          state._hiddenReleased = true;
        }
        if (state.replay.playing) {
          state.replay.playing = false;
          updateReplayPlayButton();
        }
      } else {
        if (state._hiddenReleased) {
          state._hiddenReleased = false;
          toast('已释放控制', { kind: 'info', detail: '页面隐藏时自动停车，请重新接管', key: 'control-hidden' });
        }
        front.dirty = true;
        if (state.tab === 'map' && mapScene) { mapScene.resize(); mapScene.startReveal(); }
        if (state.tab === 'trips' && state.replay.open && state.replay.scene) state.replay.scene.resize();
      }
    });
  }

  function endJogAll() {
    state.control.jogDir = 0;
    el.jogFwd.classList.remove('is-active');
    el.jogBack.classList.remove('is-active');
  }

  function onWindowResize() {
    updateChromeVars();
    positionModePill();
    refreshSheetMetrics(false);
    if (mapScene) {
      mapScene.resize();
      if (state.sheetDetent !== 'full') updateMapFraming(false);
    }
    if (state.replay.open && state.replay.scene) {
      const s = state.replay.scene;
      s.resize();
      const h = el.replayStage.clientHeight;
      if (h > 100) s.setBand(46, h - 14, { animate: false });
    }
    slideMeasure();
    front.dirty = true;
  }

  function updateChromeVars() {
    try {
      const topH = Math.round((el.topbar ? el.topbar.getBoundingClientRect().height : 52) + (el.protoStrip ? el.protoStrip.getBoundingClientRect().height : 27));
      const navH = Math.round(el.nav ? el.nav.getBoundingClientRect().height : 62);
      el.app.style.setProperty('--top-h', topH + 'px');
      el.app.style.setProperty('--nav-h', navH + 'px');
    } catch (e) {}
  }

  function bindFocusHelpers() {
    // 屏幕阅读器：模式按钮在选点时的状态
    // 任何 modal 打开时点击滚动外不需要额外处理
  }

  /* ============================================================
     初始化
     ============================================================ */
  function initStaticSheet() {
    lastUiPhase = 'idle';
    lastFoot = 'plan';
    state.sheetDetent = 'collapsed';
    el.mapStage.dataset.detent = 'collapsed';
    el.footGroups.forEach((g) => { g.hidden = g.dataset.foot !== 'plan'; });
    el.sheetViews.forEach((v) => { v.hidden = v.dataset.sheetView !== 'plan'; });
    refreshPlanUI(true);
    refreshSheetHeader('idle');
    refreshSheetBody('idle');
    updateUndoPill('idle');
    refreshSheetMetrics(false);
    el.mapStage.dataset.view = '3d';
    el.viewBtns.forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.view === '3d')));
    updateModeTabs('idle');
    updateMapHint('idle');
    el.mapPointCount.textContent = SITE.pointCloud.count.toLocaleString('en-US');
    slideMeasure();
  }

  function boot() {
    buildTrips();
    renderTripList();
    buildFrontData();
    applyTheme('dark');
    updateSpeedUI();
    updateStrategyUI();
    updateRttUI();
    updateChromeVars();
    bindChrome();
    bindMapControls();
    bindSheet();
    bindSlide();
    bindMissionFoot();
    bindFieldControls();
    bindDevice();
    bindTrips();
    bindFocusHelpers();
    state._trajLen = -1;
    initStaticSheet();
    ensureMap();
    updateChromeVars();
    // 初始 UI 同步（不触发阶段变化）
    lastUiPhase = getPhase();
    lastFoot = 'plan';
    refreshUI(true);
    if (state.tab === 'map') {
      positionModePill();
      requestAnimationFrame(function () { positionModePill(); updateMapHud(); });
    }
    // 调试 / 自检只读钩子
    window.__ROVEPLOT__ = {
      version: 'mobile-prototype-0.1',
      getPhase: function () { return getPhase(); },
      getState: function () {
        return {
          tab: state.tab, theme: state.theme, phase: getPhase(),
          customWaypoints: state.customWaypoints.map((w) => ({ x: w.x, y: w.y })),
          selectMode: state.selectMode, viewMode: state.viewMode, sheetDetent: state.sheetDetent,
          speedLimit: state.speedLimit, strategy: state.strategy, estopActive: state.estopActive,
          controlActive: state.control.active,
          leaseRemaining: state.control.active ? Math.max(0, Math.ceil((state.control.leaseEnd - performance.now()) / 1000)) : 0,
          pose: { x: state.pose.x, y: state.pose.y, yaw: state.pose.yaw },
          sim: state.sim ? {
            phase: state.sim.phase, paused: state.sim.paused, estop: state.sim.estop,
            distance: state.sim.distance, total: state.sim.totalDistance, progress: state.sim.progress,
            obstacleVisible: state.sim.obstacleVisible, track: state.sim.track,
            nextWaypointIndex: state.sim.nextWaypointIndex,
            events: state.sim.events.map((e) => ({ kind: e.kind, label: e.label, at: e.at }))
          } : null,
          missionInterrupted: state.mission.interrupted, missionReason: state.mission.reason,
          tripCount: state.trips.length,
          replay: {
            open: state.replay.open, playing: state.replay.playing, tripId: state.replay.tripId,
            time: state.replay.time, duration: state.replay.trip ? state.replay.trip.durationSec : 0
          },
          addedMeters: ADDED_M,
          pointCount: SITE.pointCloud.count,
          pointCloudCount: SITE.pointCloud.count
        };
      },
      getRobotPose: function () { return { x: state.pose.x, y: state.pose.y, yaw: state.pose.yaw }; },
      getTrips: function () { return state.trips.map((t) => ({ id: t.id, title: t.title, dateLabel: t.dateLabel, avoidCount: t.avoidCount, distanceM: t.distanceM, durationSec: t.durationSec })); },
      getRtt: function () { return state.link.rtt; },
      mapPointToClient: function (x, y) {
        if (!mapScene) return null;
        const p = mapScene.projectPoint(x, y, 0.05);
        if (!p || !p.visible) return null;
        const r = el.mapCanvas.getBoundingClientRect();
        return { x: r.left + p.x, y: r.top + p.y };
      },
      getMapIndexOf: function (x, y) { return mapScene ? mapScene.raycastGround : null; },
      getSceneState: function () {
        return mapScene ? { ready: mapScene.ready, mode: mapScene.mode, selecting: mapScene.selecting, W: mapScene.W, H: mapScene.H, dpr: mapScene.dpr, fitDist: mapScene.fitDist } : null;
      }
    };
    lastTick = 0;
    requestAnimationFrame(tick);
    window.addEventListener('load', function () {
      updateChromeVars();
      positionModePill();
      slideMeasure();
      if (state.tab === 'map') refreshSheetMetrics(false);
    });
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
})();
