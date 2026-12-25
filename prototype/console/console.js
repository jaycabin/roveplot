/* 巡野 ROVEPLOT · 云端控制台 · 应用逻辑
 * 原型 · 模拟数据：所有机队、事件、服务健康与视频均为演示内容。
 * 场地、点云、路线、任务与历史轨迹来自 shared/site.js；实时任务由 RoveSim 驱动。
 * Lucian 元素的移植在 lucian.js / lucian.css；地图在 map.js；模拟前视在 simcam.js。
 */
(function () {
  'use strict';

  const SITE = window.ROVE_SITE;
  const L = window.ROVE_LUCIAN;

  function bail(message) {
    const fb = document.getElementById('mapFallback');
    if (fb) {
      fb.hidden = false;
      fb.innerHTML = '';
      const b = document.createElement('strong');
      b.textContent = '控制台未能启动';
      const s = document.createElement('span');
      s.textContent = message;
      fb.appendChild(b); fb.appendChild(s);
    }
    try { console.warn('[ROVE console] ' + message); } catch (e) {}
  }
  if (!SITE || !L) { bail('缺少 shared/site.js 或 lucian.js。'); return; }

  // ------------------------------------------------------------------ 工具
  const $ = (sel, root) => (root || document).querySelector(sel);
  const $$ = (sel, root) => Array.from((root || document).querySelectorAll(sel));
  const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
  const pad2 = (n) => String(n).padStart(2, '0');
  const reduced = () => {
    try {
      return window.matchMedia('(prefers-reduced-motion: reduce)').matches ||
        document.documentElement.classList.contains('rp-reduce-motion');
    } catch (e) { return false; }
  };
  const setText = (el, str) => { if (el && el.textContent !== String(str)) el.textContent = String(str); };
  const escapeHtml = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const copy = (obj) => JSON.parse(JSON.stringify(obj));

  function mmss(sec) {
    const t = Math.max(0, Math.floor(Number(sec) + 1e-6));
    return pad2(Math.floor(t / 60)) + ':' + pad2(t % 60);
  }
  function mmss1(sec) {
    const t = Math.max(0, Number(sec) || 0);
    const m = Math.floor(t / 60);
    let s = t - m * 60;
    if (s >= 59.95) s = 59.95;
    return pad2(m) + ':' + s.toFixed(1).padStart(4, '0');
  }
  function heading(yaw) {
    let deg = (90 - (Number(yaw) || 0) * 180 / Math.PI) % 360;
    if (deg < 0) deg += 360;
    return pad2(Math.round(deg) % 360) + '°';
  }
  function hhmm(sec) {
    const t = ((Math.floor(sec) % 86400) + 86400) % 86400;
    return pad2(Math.floor(t / 3600)) + ':' + pad2(Math.floor((t % 3600) / 60));
  }
  function hhmmss(sec) {
    const t = ((Math.floor(sec) % 86400) + 86400) % 86400;
    return pad2(Math.floor(t / 3600)) + ':' + pad2(Math.floor((t % 3600) / 60)) + ':' + pad2(t % 60);
  }
  function icon(name) {
    return '<svg viewBox="0 0 24 24" aria-hidden="true"><use href="#i-' + name + '"></use></svg>';
  }
  function iconNameForKind(kind) {
    switch (kind) {
      case 'mission_started': return 'play';
      case 'obstacle_detected': return 'alert';
      case 'replan_ready':
      case 'reroute_started': return 'route';
      case 'avoided': return 'check';
      case 'arrived': return 'flag';
      case 'waypoint_reached': return 'ring';
      case 'paused': return 'pause';
      case 'resumed': return 'play';
      case 'offline': return 'wifi-off';
      case 'heartbeat': return 'relay';
      case 'docked': return 'check';
      case 'low_battery': return 'alert';
      default: return 'dot';
    }
  }
  const KEY_EVENT_KINDS = ['mission_started', 'obstacle_detected', 'replan_ready', 'reroute_started', 'avoided', 'arrived'];

  // 演示时钟：与共享数据的夜间时段一致，仅用于界面时间戳。
  const DUTY_BASE = 18 * 3600 + 47 * 60 + 52;
  const DUTY_START = performance.now();
  const dutySec = () => Math.floor(DUTY_BASE + (performance.now() - DUTY_START) / 1000);

  // ------------------------------------------------------------------ 数据
  const ADDED = SITE.avoidance.addedMeters;
  const ADDED1 = ADDED.toFixed(1);
  const AVOID_LABEL = '绕行 +' + ADDED1 + ' m';
  const AVOIDED_LABEL = '已避让 +' + ADDED1 + ' m';

  const ROBOTS = [
    {
      id: 'rover-01', name: '巡野 01', model: 'X1',
      battery: SITE.robot.batteryPct, locError: SITE.robot.localizationM, rtt: 86,
      state: 'active', pose: null
    },
    {
      id: 'rover-02', name: '巡野 02', model: 'X1',
      battery: 64, locError: 0.08, rtt: 94,
      state: 'idle', pose: { x: 2.76, y: 1.44, yaw: 0.06 }
    },
    {
      id: 'rover-03', name: '巡野 03', model: 'X1',
      battery: 41, locError: 0.11, rtt: null,
      state: 'offline', pose: { x: 2.18, y: 1.58, yaw: 0.15 }, lastSeen: '18:12'
    }
  ];
  const robotById = (id) => ROBOTS.find((r) => r.id === id) || ROBOTS[0];

  const LOCAL_EVENTS = {
    'rover-02': [
      { time: '17:50', kind: 'docked', label: '已回到充电位', detail: '充电位 · 电量 64%' },
      { time: '18:46', kind: 'heartbeat', label: '链路检测正常', detail: '云端中继 · RTT 94 ms' }
    ],
    'rover-03': [
      { time: '18:10', kind: 'heartbeat', label: '定时心跳', detail: '云端中继 · 延迟 102 ms' },
      { time: '18:12', kind: 'offline', label: '设备已离线', detail: '最后上报 · 充电位 · 电量 41%' }
    ]
  };

  function dateLabelFromISO(iso) {
    const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/.exec(iso || '');
    if (!m) return '—';
    return Number(m[2]) + ' 月 ' + Number(m[3]) + ' 日 · ' + m[4] + ':' + m[5];
  }

  // 把共享历史或本次实时运行整理成回放记录。
  // 回放位置由记录时长、障碍停顿区间与轨迹总长推导；轨迹始终来自共享/模拟器数据。
  function prepareRecord(raw) {
    const events = (raw.events || []).map((e) => ({ kind: e.kind, label: e.label, detail: e.detail || '', at: Number(e.at) || 0 }));
    const trajectory = (raw.trajectory || []).map((p) => ({ x: Number(p.x), y: Number(p.y) }));
    const obsEv = events.find((e) => e.kind === 'obstacle_detected');
    const repEv = events.find((e) => e.kind === 'replan_ready');
    const pauseStart = obsEv ? obsEv.at : 0;
    const pauseEnd = repEv ? repEv.at : pauseStart;
    const pauseLen = Math.max(0, pauseEnd - pauseStart);
    const duration = Math.max(0.1, Number(raw.durationSec) || 1);
    const distance = Number(raw.distanceM) || 0;
    const cum = SITE.util.cumulative(trajectory);
    const trajTotal = cum.length ? cum[cum.length - 1] : 0;
    const travelTime = Math.max(0.05, duration - pauseLen);
    const speed = trajTotal > 0 ? trajTotal / travelTime : (distance / travelTime);
    const avoidCount = Number(raw.avoidCount) || 0;
    const chapters = [];
    chapters.push({ label: '出发', at: 0 });
    if (avoidCount > 0 && obsEv && repEv) {
      chapters.push({ label: '发现障碍', at: obsEv.at });
      chapters.push({ label: '绕行', at: repEv.at });
    } else {
      chapters.push({ label: '中途', at: duration * 0.5 });
    }
    chapters.push({ label: '到达', at: duration });
    // 去掉时间上过近的章节，避免同一时刻出现两个激活项。
    const cleanChapters = [];
    chapters.forEach((c) => {
      const prev = cleanChapters[cleanChapters.length - 1];
      if (!prev || c.at - prev.at > 0.05) cleanChapters.push(c);
    });
    return {
      id: raw.id || ('rec-' + Math.random().toString(36).slice(2, 8)),
      source: raw.source || 'shared',
      title: raw.title || 'A 区巡检',
      target: raw.target || SITE.mission.target,
      dateLabel: raw.dateLabel || '—',
      durationSec: duration,
      distanceM: distance,
      avoidCount: avoidCount,
      waypointsPassed: Number(raw.waypointsPassed) || 0,
      trajectory: trajectory,
      trajectoryCum: cum,
      trajTotal: trajTotal,
      events: events,
      pauseStart: pauseStart,
      pauseEnd: pauseEnd,
      pauseLen: pauseLen,
      speed: speed,
      chapters: cleanChapters,
      raw: raw
    };
  }

  const sharedRecords = SITE.history.map((h) => prepareRecord({
    id: h.id, source: 'shared', title: h.title, target: h.target,
    dateLabel: dateLabelFromISO(h.startedAt),
    durationSec: h.durationSec, distanceM: h.distanceM, avoidCount: h.avoidCount,
    waypointsPassed: h.waypointsPassed, trajectory: h.trajectory, events: h.events
  }));

  // ------------------------------------------------------------------ 状态
  const state = {
    mode: 'live',
    selectedRobot: 'rover-01',
    selectedRecord: sharedRecords[0] ? sharedRecords[0].id : null,
    replayTime: 0,
    replayPlaying: false,
    replaySpeed: 1,
    replayLoadedId: null,
    replayInfo: null,
    replayActiveEvent: null,
    records: sharedRecords.slice(),
    liveRecording: null,
    liveSync: 'saving',
    syncBusy: false,
    sim: new window.RoveSim(SITE, { speed: SITE.robot.cruiseSpeed, timeScale: 1.6 }),
    liveEventCount: 0,
    theme: 'night',
    missions: {}
  };
  state.sim.start();
  state.liveEventCount = state.sim.events.length; // mission_started 只入列表，不发通知

  // ------------------------------------------------------------------ DOM 引用
  const dom = {
    app: $('#app'), stage: $('#stage'), workspace: $('#workspace'),
    tabLive: $('#tabLive'), tabReplay: $('#tabReplay'),
    clock: $('#dutyClock'),
    fleetPane: $('#fleetPane'), historyPane: $('#historyPane'),
    fleetList: $('#fleetList'), fleetMeta: $('#fleetMeta'),
    historyList: $('#historyList'), historyMeta: $('#historyMeta'),
    sumOnline: $('#sumOnline'), sumTasks: $('#sumTasks'), sumUnread: $('#sumUnread'),
    mapCanvas: $('#mapCanvas'), mapStage: $('#mapStage'), mapLabels: $('#mapLabels'),
    mapFallback: $('#mapFallback'), mapMetaCount: $('#mapMetaCount'), mapMetaUpdated: $('#mapMetaUpdated'),
    mapStatus: $('#mapStatus'), mapStatusText: $('#mapStatusText'),
    compassArrow: $('#compassArrow'),
    viewPersp: $('#viewPersp'), viewTop: $('#viewTop'), viewReset: $('#viewReset'),
    liveStrip: $('#liveStrip'), replayStrip: $('#replayStrip'),
    liveFootDot: $('#liveFootDot'), liveFootTitle: $('#liveFootTitle'), liveFootSub: $('#liveFootSub'),
    liveFootSpeed: $('#liveFootSpeed'), liveRail: $('#liveRail'), liveRailFill: $('#liveRailFill'),
    liveRailObstacle: $('#liveRailObstacle'), liveFootDistance: $('#liveFootDistance'),
    liveFootNext: $('#liveFootNext'), replayLiveBtn: $('#replayLiveBtn'),
    inspLive: $('#inspLive'), inspReplay: $('#inspReplay'),
    liveName: $('#liveName'), liveModel: $('#liveModel'), liveStateChip: $('#liveStateChip'), liveSub: $('#liveSub'),
    liveVideoFrame: $('#liveCam') ? $('#liveCam').closest('.video-frame') : null,
    liveCam: $('#liveCam'), liveVideoTime: $('#liveVideoTime'), liveVideoHud: $('#liveVideoHud'),
    liveVideoOffline: $('#liveVideoOffline'), offlineLast: $('#offlineLast'),
    linkRelay: $('#linkRelay'), linkSfu: $('#linkSfu'), linkRtt: $('#linkRtt'),
    liveMissionPhase: $('#liveMissionPhase'), liveMissionBody: $('#liveMissionBody'),
    liveEventsTitle: $('#liveEventsTitle'), liveEventCount: $('#liveEventCount'), liveEvents: $('#liveEvents'),
    replayName: $('#replayName'), replayChip: $('#replayChip'), replaySub: $('#replaySub'),
    replayCam: $('#replayCam'), replayVideoTime: $('#replayVideoTime'), replayVideoHud: $('#replayVideoHud'),
    chapters: $('#chapters'), replaySummary: $('#replaySummary'),
    replayEvents: $('#replayEvents'), replayEventCount: $('#replayEventCount'),
    playBtn: $('#playBtn'), playIcon: $('#playIcon'), timeCur: $('#timeCur'), timeTotal: $('#timeTotal'),
    tlSlider: $('#tlSlider'), tlFill: $('#tlFill'), tlThumb: $('#tlThumb'), tlMarks: $('#tlMarks'), speedBtn: $('#speedBtn'),
    replayPhase: $('#replayPhase'), replaySubRow: $('.replay-sub .foot-keys'),
    sync: $('#sync'), syncText: $('#syncText'),
    healthTrigger: $('#healthTrigger'), healthDrawer: $('#healthDrawer'), healthClose: $('#healthClose'),
    healthCard: $('#healthCard'), healthList: $('#healthList'),
    bell: $('#bell'), bellBtn: $('#bellBtn'), bellPanel: $('#bellPanel'), bellList: $('#bellList'),
    themeBtn: $('#themeBtn'),
    telem: [1, 2, 3, 4].map((i) => ({
      lbl: $('#telemLbl' + i), val: $('#telemVal' + i), unit: $('#telemUnit' + i)
    }))
  };

  // ------------------------------------------------------------------ 端口
  const tabsPort = L.createTabs('#modeSwitch', { onChange: (mode) => setMode(mode) });
  const themePort = L.createThemeSwitch('#themeWrap', { onChange: (night) => setTheme(night, false) });
  const chaptersPort = L.createChapters('#chapters', { onPick: (i) => {
    const rec = currentRecord();
    if (!rec || !rec.chapters[i]) return;
    if (state.mode !== 'replay') return;
    seekReplay(rec.chapters[i].at, { pause: true });
  } });
  const syncPort = L.createCloudSync('#sync', { onVerify: () => verifySync() });
  const bellPort = L.createBell('#bell', {
    onSelect: (item) => onNotificationSelect(item),
    onChange: (n) => { setText(dom.sumUnread, String(n)); }
  });
  const liveCamPort = window.ROVE_SIMCAM ? window.ROVE_SIMCAM.create(dom.liveCam) : { render() {}, resize() {}, getDebug() { return { ok: false }; } };
  const replayCamPort = window.ROVE_SIMCAM ? window.ROVE_SIMCAM.create(dom.replayCam) : { render() {}, resize() {}, getDebug() { return { ok: false }; } };
  const healthPort = L.createHealth('#healthCard', { onRefresh: refreshHealth });
  const map = window.ROVE_MAP ? window.ROVE_MAP.create({
    canvas: dom.mapCanvas,
    labelsEl: dom.mapLabels,
    fallbackEl: dom.mapFallback,
    compassEl: dom.compassArrow
  }) : null;
  if (map) {
    map.onViewChange = (view) => setViewButtons(view);
    setViewButtons('persp');
  }

  // ------------------------------------------------------------------ 服务健康数据
  const HEALTH_DEFS = [
    { id: 'relay', name: '云端中继', desc: '2 条设备链路', uptime: '99.98%', offset: 8, incidents: [{ daysAgo: 9, label: '重连抖动', durationMin: 6, severity: 'warn', resolved: true }] },
    { id: 'sfu', name: 'SFU 媒体', desc: '1 路模拟视频', uptime: '99.99%', offset: 6, incidents: [{ daysAgo: 20, label: '视频码率降级', durationMin: 14, severity: 'warn', resolved: true }] },
    { id: 'tasks', name: '任务存储', desc: '任务与轨迹索引', uptime: '100.00%', offset: 5, incidents: [] },
    { id: 'storage', name: '对象存储', desc: '轨迹与录像', uptime: '99.95%', offset: 3, incidents: [{ daysAgo: 26, label: '入库延迟升高', durationMin: 11, severity: 'warn', resolved: true }] }
  ];
  function buildHealthData(nowSec, refreshed) {
    const services = HEALTH_DEFS.map((d) => ({
      id: d.id, name: d.name, desc: d.desc, status: 'ok', stateLabel: '正常', uptime: d.uptime,
      incidents: d.incidents,
      lastCheck: hhmmss(nowSec - (refreshed ? Math.max(1, d.offset - 2) : d.offset))
    }));
    return {
      services: services,
      summary: '全部服务运行正常',
      headerNote: '模拟监测 · 最近检查 ' + hhmmss(nowSec - (refreshed ? 1 : 3))
    };
  }
  function refreshHealth() {
    return delay(650).then(() => buildHealthData(dutySec(), true));
  }
  healthPort.setState(buildHealthData(dutySec(), false));

  // ------------------------------------------------------------------ 初始化：页眉/场地元信息
  setText(dom.mapMetaCount, SITE.pointCloud.count.toLocaleString('en-US') + ' 点');
  setText(dom.mapMetaUpdated, '建图更新 ' + SITE.site.mapUpdatedSec + ' s 前');
  setText(dom.fleetMeta, '3 台 · 2 在线');
  setText(dom.sumOnline, '2 / 3');
  setText(dom.mapStatusText, '实时 · 准备开始');
  setText(dom.clock, hhmm(dutySec()));
  dom.mapCanvas.setAttribute('aria-label', '北仓 A 区演示点云地图（模拟数据）');

  // ------------------------------------------------------------------ 机队列表
  function fleetRowTemplate(robot) {
    return '<button class="fleet-row" type="button" role="option" data-robot="' + robot.id + '" aria-selected="false" tabindex="-1">' +
      '<span class="fleet-row-top">' +
        '<span class="status-dot" aria-hidden="true"></span>' +
        '<span class="fleet-name">' + escapeHtml(robot.name) + '</span>' +
        '<span class="fleet-model">' + escapeHtml(robot.model) + '</span>' +
        '<span class="fleet-state">—</span>' +
      '</span>' +
      '<span class="fleet-task">—</span>' +
      '<span class="fleet-meta">' +
        '<span class="battery"><i class="battery-icon" aria-hidden="true"><i></i></i><span data-battery>—</span></span>' +
        '<span class="sep" aria-hidden="true">·</span><span data-rtt>—</span>' +
      '</span>' +
      '<span class="fleet-progress" aria-hidden="true"><i></i></span>' +
    '</button>';
  }
  dom.fleetList.innerHTML = ROBOTS.map((r, i) => fleetRowTemplate(r).replace('tabindex="-1"', 'tabindex="-1" style="--i:' + i + '"')).join('');
  const fleetRows = {};
  $$('.fleet-row', dom.fleetList).forEach((row, i) => {
    const id = row.getAttribute('data-robot');
    fleetRows[id] = {
      el: row,
      dot: $('.status-dot', row),
      state: $('.fleet-state', row),
      task: $('.fleet-task', row),
      batteryFill: $('.battery-icon i', row),
      batteryText: $('[data-battery]', row),
      rtt: $('[data-rtt]', row),
      progress: $('.fleet-progress', row),
      progressFill: $('.fleet-progress i', row)
    };
    row.addEventListener('click', () => selectRobot(id));
  });
  dom.fleetList.addEventListener('keydown', (e) => {
    const rows = $$('.fleet-row', dom.fleetList);
    const active = document.activeElement;
    let idx = rows.indexOf(active);
    if (idx < 0) idx = rows.findIndex((r) => r.getAttribute('aria-selected') === 'true');
    let next = idx;
    if (e.key === 'ArrowDown') next = Math.min(rows.length - 1, idx + 1);
    else if (e.key === 'ArrowUp') next = Math.max(0, idx - 1);
    else if (e.key === 'Home') next = 0;
    else if (e.key === 'End') next = rows.length - 1;
    else return;
    e.preventDefault();
    const id = rows[next].getAttribute('data-robot');
    selectRobot(id, { focus: true });
  });

  function selectRobot(id, opts) {
    opts = opts || {};
    if (!robotById(id)) return;
    state.selectedRobot = id;
    $$('.fleet-row', dom.fleetList).forEach((row) => {
      const on = row.getAttribute('data-robot') === id;
      row.setAttribute('aria-selected', String(on));
      row.tabIndex = on ? 0 : -1;
    });
    if (opts.focus) {
      const row = fleetRows[id];
      if (row) {
        try { row.el.focus({ preventScroll: true }); } catch (e) { row.el.focus(); }
      }
    }
    liveMissionRobot = null;
    liveEventsSig = '';
    updateLiveUI(true);
  }

  function updateFleetUI() {
    const sim = state.sim;
    const arrived = sim.phase === 'arrived';
    const robots = {
      'rover-01': {
        dataState: arrived ? 'arrived' : 'active',
        dot: arrived ? 'is-done' : 'is-live',
        stateLabel: arrived ? '已到达' : '任务中',
        task: arrived
          ? 'A 区夜班巡检 · 已到达冷却泵房'
          : sim.phase === 'replanning'
            ? 'A 区夜班巡检 · 发现障碍，正在重规划'
            : sim.track === 'reroute'
              ? (sim.avoided ? 'A 区夜班巡检 · 已避让，恢复循迹' : 'A 区夜班巡检 · 绕行中')
              : 'A 区夜班巡检 · 下一站 ' + (SITE.waypoints[sim.nextWaypointIndex] ? SITE.waypoints[sim.nextWaypointIndex].label : '终点'),
        battery: SITE.robot.batteryPct, rtt: 86
      },
      'rover-02': {
        dataState: 'idle', dot: 'is-idle', stateLabel: '待命',
        task: '在充电位 · 等待任务下发', battery: 64, rtt: 94
      },
      'rover-03': {
        dataState: 'offline', dot: 'is-offline', stateLabel: '离线',
        task: '最后上报 18:12 · 充电位', battery: 41, rtt: null
      }
    };
    Object.keys(fleetRows).forEach((id) => {
      const def = robots[id];
      const row = fleetRows[id];
      if (!def || !row) return;
      const selected = state.selectedRobot === id;
      row.el.setAttribute('aria-selected', String(selected));
      row.el.tabIndex = selected ? 0 : -1;
      row.el.dataset.state = def.dataState;
      row.dot.className = 'status-dot ' + def.dot;
      setText(row.state, def.stateLabel);
      setText(row.task, def.task);
      setText(row.batteryText, def.battery + '%');
      if (row.batteryFill) row.batteryFill.style.width = clamp(def.battery, 0, 100) + '%';
      setText(row.rtt, def.rtt == null ? 'RTT —' : 'RTT ' + def.rtt + ' ms');
      if (id === 'rover-01') {
        row.el.classList.add('has-progress');
        if (row.progressFill) row.progressFill.style.width = (clamp(sim.progress, 0, 1) * 100).toFixed(1) + '%';
      } else {
        row.el.classList.remove('has-progress');
      }
    });
    setText(dom.sumTasks, sim.phase === 'arrived' ? '0' : '1');
  }

  // ------------------------------------------------------------------ 回放记录列表
  function chipClassForRecord(rec) {
    if (rec.source === 'live') return 'chip-orange';
    return rec.avoidCount > 0 ? 'chip-amber' : 'chip-muted';
  }
  function chipTextForRecord(rec) {
    if (rec.source === 'live') return '本次录制';
    return rec.avoidCount > 0 ? '含避让' : '无避让';
  }
  function renderHistoryList() {
    dom.historyList.innerHTML = state.records.map((rec, i) => (
      '<button class="history-row" type="button" role="option" data-record="' + escapeHtml(rec.id) + '" aria-selected="false" tabindex="-1" style="--i:' + i + '">' +
        '<span class="history-row-top">' +
          '<span class="history-date">' + escapeHtml(rec.dateLabel) + '</span>' +
          '<span class="state-chip ' + chipClassForRecord(rec) + '">' + chipTextForRecord(rec) + '</span>' +
        '</span>' +
        '<span class="history-title">' + escapeHtml(rec.title) + '</span>' +
        '<span class="history-meta">' + rec.distanceM.toFixed(1) + ' m · ' + rec.durationSec.toFixed(1) + ' s · ' + rec.waypointsPassed + ' / ' + SITE.waypoints.length + ' 航点</span>' +
        '<span class="history-progress" aria-hidden="true"><i></i></span>' +
      '</button>'
    )).join('');
    setText(dom.historyMeta, state.records.length + ' 条');
    updateHistorySelection();
  }
  function updateHistorySelection() {
    $$('.history-row', dom.historyList).forEach((row) => {
      const on = row.getAttribute('data-record') === state.selectedRecord;
      row.setAttribute('aria-selected', String(on));
      row.tabIndex = on ? 0 : -1;
    });
  }
  dom.historyList.addEventListener('click', (e) => {
    const row = e.target.closest('.history-row');
    if (!row) return;
    const id = row.getAttribute('data-record');
    if (id) selectRecord(id);
  });
  dom.historyList.addEventListener('keydown', (e) => {
    const rows = $$('.history-row', dom.historyList);
    const active = document.activeElement;
    let idx = rows.indexOf(active);
    if (idx < 0) idx = rows.findIndex((r) => r.getAttribute('aria-selected') === 'true');
    let next = idx;
    if (e.key === 'ArrowDown') next = Math.min(rows.length - 1, idx + 1);
    else if (e.key === 'ArrowUp') next = Math.max(0, idx - 1);
    else if (e.key === 'Home') next = 0;
    else if (e.key === 'End') next = rows.length - 1;
    else return;
    e.preventDefault();
    const row = rows[next];
    if (!row) return;
    selectRecord(row.getAttribute('data-record'));
    try { row.focus({ preventScroll: true }); } catch (err) { row.focus(); }
  });
  function selectRecord(id) {
    if (!state.records.some((r) => r.id === id)) return;
    if (state.selectedRecord === id && state.replayLoadedId === id) {
      updateHistorySelection();
      return;
    }
    state.selectedRecord = id;
    state.replayTime = 0;
    state.replayPlaying = false;
    state.replaySpeed = 1;
    updatePlayButton();
    updateSpeedButton();
    loadReplayRecord();
  }

  // ------------------------------------------------------------------ 回放计算
  function currentRecord() {
    return state.records.find((r) => r.id === state.selectedRecord) || null;
  }
  function computeReplay(rec, tRaw) {
    const t = clamp(Number(tRaw) || 0, 0, rec.durationSec);
    let travelT = t;
    let paused = false;
    if (rec.pauseLen > 0 && t >= rec.pauseStart) {
      if (t <= rec.pauseEnd) {
        travelT = rec.pauseStart;
        paused = true;
      } else {
        travelT = t - rec.pauseLen;
      }
    }
    let dist = rec.speed * travelT;
    const maxDist = rec.trajTotal || dist;
    dist = clamp(dist, 0, maxDist);
    const pose = rec.trajectory.length
      ? SITE.util.pointAtDistance(rec.trajectory, dist, rec.trajectoryCum)
      : { x: SITE.start.x, y: SITE.start.y, yaw: SITE.start.yaw || 0 };
    const hasAvoid = rec.avoidCount > 0;
    const obsEv = rec.events.find((e) => e.kind === 'obstacle_detected');
    const repEv = rec.events.find((e) => e.kind === 'replan_ready');
    const avoidedEv = rec.events.find((e) => e.kind === 'avoided');
    const obstacleVisible = !!(hasAvoid && obsEv && t >= obsEv.at - 0.015);
    const rerouteVisible = !!(hasAvoid && repEv && t >= repEv.at - 0.015);
    const waypointPassed = rec.events.filter((e) => e.kind === 'waypoint_reached' && e.at <= t + 0.02).length;
    const nearEnd = t >= rec.durationSec - 0.03;
    let phase;
    if (nearEnd) {
      phase = { label: '已到达 · 冷却泵房', tag: '已到达', tone: 'mint' };
    } else if (hasAvoid && obsEv && t >= obsEv.at - 0.015) {
      if (repEv && t >= repEv.at - 0.015) {
        if (avoidedEv && t >= avoidedEv.at - 0.015) phase = { label: AVOIDED_LABEL + ' · 恢复循迹', tag: '恢复循迹', tone: 'mint' };
        else phase = { label: '绕行中 · ' + AVOID_LABEL, tag: '绕行中', tone: 'sky' };
      } else {
        phase = { label: '发现障碍 · 已停车重规划', tag: '重规划中', tone: 'amber' };
      }
    } else {
      const nextWp = SITE.waypoints[waypointPassed] ? SITE.waypoints[waypointPassed].label : '终点';
      phase = { label: '循迹中 · 前往 ' + nextWp, tag: '循迹中', tone: 'orange' };
    }
    let speedNow = rec.speed;
    if (paused || nearEnd) speedNow = 0;
    return {
      t: t, travelT: travelT, paused: paused, distance: dist, pose: pose,
      hasAvoid: hasAvoid, obstacleVisible: obstacleVisible, rerouteVisible: rerouteVisible,
      waypointPassed: waypointPassed, nearEnd: nearEnd, phase: phase, speedNow: speedNow
    };
  }

  function routeForReplay(info) {
    if (!info.hasAvoid) return 'planned';
    return info.rerouteVisible ? 'reroute' : 'planned';
  }
  function replayPoseRobot(info) {
    return [{
      id: 'rover-01', name: '巡野 01',
      x: info.pose.x, y: info.pose.y, yaw: info.pose.yaw || 0,
      state: 'active', selected: true
    }];
  }

  // ------------------------------------------------------------------ 回放 Inspector / 时间轴渲染
  function setChip(el, text, cls) {
    if (!el) return;
    el.className = 'state-chip ' + (cls || '');
    setText(el, text);
  }
  function setLink(el, text, online) {
    if (!el) return;
    const span = el.querySelector('span');
    if (span) setText(span, text); else setText(el, text);
    el.classList.toggle('is-offline', !online);
  }
  function eventRowHtml(e, opts) {
    opts = opts || {};
    const key = KEY_EVENT_KINDS.indexOf(e.kind) >= 0 || opts.local;
    const minor = !key;
    const time = opts.local ? (e.time || '') : mmss(e.at);
    const ico = '<span class="event-ico" aria-hidden="true"><svg viewBox="0 0 24 24"><use href="#i-' + iconNameForKind(e.kind) + '"></use></svg></span>';
    const body = '<span class="event-body"><strong>' + escapeHtml(e.label) + '</strong>' + (e.detail ? '<small>' + escapeHtml(e.detail) + '</small>' : '') + '</span>';
    const cls = 'event' + (minor ? ' is-minor' : '') + (opts.current ? ' is-current' : '');
    const inner = '<span class="event-time">' + escapeHtml(time) + '</span>' + ico + body;
    if (opts.button) {
      return '<li><button type="button" class="' + cls + '" data-kind="' + escapeHtml(e.kind) + '" data-at="' + (Number(e.at) || 0) + '" data-index="' + (opts.index != null ? opts.index : '') + '" aria-label="跳转到 ' + escapeHtml(mmss(e.at)) + '：' + escapeHtml(e.label) + '">' + inner + '</button></li>';
    }
    return '<li><div class="' + cls + '" data-kind="' + escapeHtml(e.kind) + '">' + inner + '</div></li>';
  }

  function renderReplayEvents(rec) {
    if (!rec.events.length) {
      dom.replayEvents.innerHTML = '<li class="event-empty">该记录没有任务事件。</li>';
      dom.replayEventCount.textContent = '0 条';
      return;
    }
    dom.replayEvents.innerHTML = rec.events.map((e, i) => eventRowHtml(e, { button: true, index: i, current: false })).join('');
    dom.replayEventCount.textContent = rec.events.length + ' 条';
    state.replayActiveEvent = null;
  }
  dom.replayEvents.addEventListener('click', (e) => {
    const btn = e.target.closest('button.event');
    if (!btn) return;
    const idx = Number(btn.getAttribute('data-index'));
    const rec = currentRecord();
    if (!rec || !rec.events[idx]) return;
    seekReplay(rec.events[idx].at, { pause: true });
  });

  function renderReplaySummary(rec) {
    const avg = rec.durationSec > 0 ? rec.distanceM / rec.durationSec : 0;
    const avoidSub = rec.avoidCount > 0 ? ('绕行 +' + ADDED1 + ' m') : '未触发绕行';
    dom.replaySummary.innerHTML =
      '<div class="summary-cell"><span class="summary-lbl">距离</span><span class="summary-val">' + rec.distanceM.toFixed(1) + '<span class="unit">m</span></span></div>' +
      '<div class="summary-cell"><span class="summary-lbl">用时</span><span class="summary-val">' + rec.durationSec.toFixed(1) + '<span class="unit">s</span></span></div>' +
      '<div class="summary-cell"><span class="summary-lbl">平均速度</span><span class="summary-val">' + avg.toFixed(2) + '<span class="unit">m/s</span></span></div>' +
      '<div class="summary-cell"><span class="summary-lbl">避让</span><span class="summary-val">' + rec.avoidCount + '<span class="unit">次</span></span><span class="summary-sub' + (rec.avoidCount ? ' is-amber' : '') + '">' + avoidSub + '</span></div>' +
      '<div class="summary-cell"><span class="summary-lbl">航点</span><span class="summary-val">' + rec.waypointsPassed + ' / ' + SITE.waypoints.length + '</span><span class="summary-sub">' + (rec.waypointsPassed >= SITE.waypoints.length ? '全部通过' : '未全部通过') + '</span></div>' +
      '<div class="summary-cell"><span class="summary-lbl">轨迹点</span><span class="summary-val">' + rec.trajectory.length + '<span class="unit">点</span></span><span class="summary-sub">间隔约 0.12 m</span></div>';
  }

  function timestampTitle(e) {
    return mmss(e.at) + ' · ' + e.label + (e.detail ? ' · ' + e.detail : '');
  }
  function renderReplayMarkers(rec) {
    const hasObstacle = rec.events.some((e) => e.kind === 'obstacle_detected');
    const marks = rec.events.filter((e) => {
      if (e.kind === 'mission_started' || e.kind === 'arrived') return true;
      if (hasObstacle) return ['obstacle_detected', 'replan_ready', 'avoided'].indexOf(e.kind) >= 0;
      return e.kind === 'waypoint_reached';
    });
    dom.tlMarks.innerHTML = marks.map((e) => {
      const pct = clamp((e.at / rec.durationSec) * 100, 0, 100);
      const edge = pct > 98.5 ? ' is-end' : pct < 1.5 ? ' is-start' : '';
      return '<button class="tl-mark' + edge + '" type="button" data-at="' + e.at + '" data-kind="' + escapeHtml(e.kind) + '" style="left:' + pct.toFixed(2) + '%" aria-label="' + escapeHtml(timestampTitle(e)) + '" title="' + escapeHtml(timestampTitle(e)) + '"><i aria-hidden="true"></i></button>';
    }).join('');
  }
  dom.tlMarks.addEventListener('click', (e) => {
    const btn = e.target.closest('.tl-mark');
    if (!btn) return;
    const at = Number(btn.getAttribute('data-at'));
    seekReplay(at, { pause: true });
  });

  function setViewButtons(view) {
    if (dom.viewPersp) {
      const on = view === 'persp';
      dom.viewPersp.setAttribute('aria-pressed', String(on));
      dom.viewPersp.classList.toggle('is-on', on);
    }
    if (dom.viewTop) {
      const on = view === 'top';
      dom.viewTop.setAttribute('aria-pressed', String(on));
      dom.viewTop.classList.toggle('is-on', on);
    }
  }
  dom.viewPersp.addEventListener('click', () => { if (map) map.setView('persp'); });
  dom.viewTop.addEventListener('click', () => { if (map) map.setView('top'); });
  dom.viewReset.addEventListener('click', () => { if (map) map.resetView(); });

  // ------------------------------------------------------------------ 回放加载与逐帧刷新
  function loadReplayRecord() {
    const rec = currentRecord();
    if (!rec) return;
    state.replayLoadedId = rec.id;
    setText(dom.replayName, rec.title);
    setChip(dom.replayChip, chipTextForRecord(rec), chipClassForRecord(rec));
    setText(dom.replaySub, rec.dateLabel + ' · 巡野 01');
    renderReplaySummary(rec);
    chaptersPort.setChapters(rec.chapters.map((c) => ({ label: c.label, at: c.at, time: mmss(c.at) })));
    renderReplayEvents(rec);
    renderReplayMarkers(rec);
    state.replayActiveEvent = null;
    dom.tlSlider.setAttribute('aria-valuemax', String(rec.durationSec));
    setText(dom.timeTotal, mmss1(rec.durationSec));
    updateHistorySelection();
    refreshReplayView();
  }

  function refreshReplayView() {
    const rec = currentRecord();
    if (!rec) return;
    const t = clamp(state.replayTime, 0, rec.durationSec);
    const info = computeReplay(rec, t);
    state.replayInfo = info;
    // 时间轴与读数
    setText(dom.timeCur, mmss1(t));
    const pct = rec.durationSec > 0 ? (t / rec.durationSec) * 100 : 0;
    if (dom.tlFill) dom.tlFill.style.width = pct.toFixed(2) + '%';
    if (dom.tlThumb) dom.tlThumb.style.left = pct.toFixed(2) + '%';
    dom.tlSlider.setAttribute('aria-valuenow', t.toFixed(2));
    dom.tlSlider.setAttribute('aria-valuetext', mmss(t) + '，' + info.phase.label);
    // 当前阶段
    setText(dom.replayPhase, '当前阶段 · ' + info.phase.label);
    applyMapStatus('回放 · ' + info.phase.label, info.phase.tone);
    setText(dom.replayVideoTime, 'SIM ' + mmss(t));
    setText(dom.replayVideoHud, '航向 ' + heading(info.pose.yaw) + ' · ' + info.speedNow.toFixed(2) + ' m/s');
    // 章节
    let chIdx = 0;
    rec.chapters.forEach((c, i) => { if (t + 0.001 >= c.at) chIdx = i; });
    chaptersPort.setActive(chIdx);
    // 活动事件
    let active = 0;
    rec.events.forEach((e, i) => { if (e.at <= t + 0.015) active = i; });
    if (state.replayActiveEvent !== active) {
      state.replayActiveEvent = active;
      const buttons = $$('button.event', dom.replayEvents);
      buttons.forEach((b, i) => b.classList.toggle('is-current', i === active));
      const row = buttons[active];
      if (row) {
        try { row.scrollIntoView({ block: 'nearest' }); } catch (e) {}
      }
    }
    // 视频画面
    replayCamPort.render({
      pose: info.pose,
      route: routeForReplay(info),
      showGhostPlan: info.obstacleVisible || info.rerouteVisible,
      obstacleVisible: info.obstacleVisible,
      obstacleLabel: '周转箱'
    });
    updateMapAria();
  }

  function seekReplay(t, opts) {
    opts = opts || {};
    const rec = currentRecord();
    if (!rec) return;
    state.replayTime = clamp(Number(t) || 0, 0, rec.durationSec);
    if (opts.pause) {
      state.replayPlaying = false;
      updatePlayButton();
    }
    refreshReplayView();
  }
  function setReplayPlaying(playing) {
    if (state.mode !== 'replay') return;
    const rec = currentRecord();
    if (!rec) return;
    if (playing && state.replayTime >= rec.durationSec - 0.001) state.replayTime = 0;
    state.replayPlaying = !!playing;
    updatePlayButton();
  }
  function togglePlayback() {
    if (state.mode !== 'replay') return;
    setReplayPlaying(!state.replayPlaying);
  }
  function updatePlayButton() {
    const playing = state.replayPlaying && state.mode === 'replay';
    if (dom.playIcon) dom.playIcon.setAttribute('href', playing ? '#i-pause' : '#i-play');
    if (dom.playBtn) {
      dom.playBtn.setAttribute('aria-label', playing ? '暂停回放' : '播放回放');
      dom.playBtn.setAttribute('title', playing ? '暂停回放（空格）' : '播放回放（空格）');
      dom.playBtn.classList.toggle('is-playing', playing);
    }
  }
  dom.playBtn.addEventListener('click', () => togglePlayback());
  const SPEEDS = [0.5, 1, 2];
  function updateSpeedButton() {
    if (!dom.speedBtn) return;
    const label = (state.replaySpeed === 0.5 ? '0.5' : String(state.replaySpeed)) + '×';
    dom.speedBtn.textContent = label;
    dom.speedBtn.setAttribute('aria-label', '回放速度 ' + state.replaySpeed + ' 倍');
  }
  dom.speedBtn.addEventListener('click', () => {
    const i = SPEEDS.indexOf(state.replaySpeed);
    state.replaySpeed = SPEEDS[(i + 1) % SPEEDS.length];
    updateSpeedButton();
  });

  // 时间轴：指针拖动 / 键盘
  function timeFromPointer(clientX) {
    const rec = currentRecord();
    if (!rec) return 0;
    const rect = dom.tlSlider.getBoundingClientRect();
    if (!rect.width) return 0;
    return clamp((clientX - rect.left) / rect.width, 0, 1) * rec.durationSec;
  }
  let dragging = false;
  dom.tlSlider.addEventListener('pointerdown', (e) => {
    if (state.mode !== 'replay') return;
    if (e.button != null && e.button !== 0) return;
    e.preventDefault();
    dragging = true;
    try { dom.tlSlider.setPointerCapture(e.pointerId); } catch (err) {}
    try { dom.tlSlider.focus({ preventScroll: true }); } catch (err) { dom.tlSlider.focus(); }
    state.replayPlaying = false;
    updatePlayButton();
    seekReplay(timeFromPointer(e.clientX), { pause: true });
  });
  dom.tlSlider.addEventListener('pointermove', (e) => {
    if (!dragging) return;
    seekReplay(timeFromPointer(e.clientX), { pause: true });
  });
  function endDrag(e) {
    if (!dragging) return;
    dragging = false;
    try { dom.tlSlider.releasePointerCapture(e.pointerId); } catch (err) {}
  }
  dom.tlSlider.addEventListener('pointerup', endDrag);
  dom.tlSlider.addEventListener('pointercancel', endDrag);
  dom.tlSlider.addEventListener('keydown', (e) => {
    if (state.mode !== 'replay') return;
    const rec = currentRecord();
    if (!rec) return;
    let delta = 0;
    if (e.key === 'ArrowLeft') delta = -1;
    else if (e.key === 'ArrowRight') delta = 1;
    else if (e.key === 'Home') { e.preventDefault(); seekReplay(0, { pause: true }); return; }
    else if (e.key === 'End') { e.preventDefault(); seekReplay(rec.durationSec, { pause: true }); return; }
    else if (e.key === 'PageUp') delta = 5;
    else if (e.key === 'PageDown') delta = -5;
    if (!delta) return;
    e.preventDefault();
    if (e.shiftKey) delta *= 5;
    seekReplay(state.replayTime + delta, { pause: true });
  });

  // ------------------------------------------------------------------ 地图状态
  function liveRobots() {
    const sim = state.sim;
    return [
      {
        id: 'rover-01', name: '巡野 01',
        x: sim.pose.x, y: sim.pose.y, yaw: sim.pose.yaw,
        state: sim.phase === 'arrived' ? 'arrived' : 'active',
        selected: state.selectedRobot === 'rover-01'
      },
      {
        id: 'rover-02', name: '巡野 02',
        x: ROBOTS[1].pose.x, y: ROBOTS[1].pose.y, yaw: ROBOTS[1].pose.yaw,
        state: 'idle', selected: state.selectedRobot === 'rover-02'
      },
      {
        id: 'rover-03', name: '巡野 03',
        x: ROBOTS[2].pose.x, y: ROBOTS[2].pose.y, yaw: ROBOTS[2].pose.yaw,
        state: 'offline', selected: state.selectedRobot === 'rover-03'
      }
    ];
  }
  function buildMapState() {
    if (state.mode === 'replay') {
      const rec = currentRecord();
      const info = state.replayInfo || (rec ? computeReplay(rec, state.replayTime) : null);
      if (!rec || !info) return { mode: 'replay', robots: [], replay: null };
      return {
        mode: 'replay',
        robots: replayPoseRobot(info),
        replay: {
          record: rec,
          time: info.t,
          distance: info.distance,
          obstacleVisible: info.obstacleVisible,
          rerouteVisible: info.rerouteVisible,
          waypointPassed: info.waypointPassed
        }
      };
    }
    return {
      mode: 'live',
      robots: liveRobots(),
      live: { sim: state.selectedRobot === 'rover-01' ? state.sim : null, robotId: state.selectedRobot }
    };
  }

  // ------------------------------------------------------------------ 地图状态条 / 无障碍描述
  let lastMapStatus = '';
  function applyMapStatus(text, tone) {
    const sig = tone + '|' + text;
    if (sig === lastMapStatus) return;
    lastMapStatus = sig;
    setText(dom.mapStatusText, text);
    dom.mapStatus.dataset.tone = tone || 'muted';
  }
  function livePhaseInfo() {
    const sim = state.sim;
    const nextWp = SITE.waypoints[sim.nextWaypointIndex] ? SITE.waypoints[sim.nextWaypointIndex].label : '终点';
    if (sim.phase === 'arrived') return { label: '已到达 · 冷却泵房', tag: '已到达', tone: 'mint' };
    if (sim.phase === 'replanning') return { label: '发现障碍 · 已停车重规划', tag: '重规划中', tone: 'amber' };
    if (sim.track === 'reroute') {
      if (sim.avoided) return { label: AVOIDED_LABEL + ' · 恢复循迹', tag: '恢复循迹', tone: 'mint' };
      return { label: '绕行中 · ' + AVOID_LABEL, tag: '绕行中', tone: 'sky' };
    }
    if (sim.obstacleVisible) return { label: '发现障碍 · 已停车重规划', tag: '重规划中', tone: 'amber' };
    return { label: '循迹中 · 前往 ' + nextWp, tag: '循迹中', tone: 'orange' };
  }
  let lastAria = '';
  function updateMapAria() {
    let label;
    if (state.mode === 'replay') {
      const rec = currentRecord();
      const info = state.replayInfo;
      label = '北仓 A 区演示点云地图。回放 ' + (rec ? rec.title : '') + '，' + mmss(state.replayTime) + '，' + (info ? info.phase.label : '') + '。';
    } else if (state.selectedRobot === 'rover-01') {
      label = '北仓 A 区演示点云地图。实时：巡野 01，' + livePhaseInfo().label + '，已行驶 ' + state.sim.distance.toFixed(1) + ' 米。';
    } else if (state.selectedRobot === 'rover-02') {
      label = '北仓 A 区演示点云地图。实时：巡野 02，待命，在充电位。';
    } else {
      label = '北仓 A 区演示点云地图。实时：巡野 03，离线，最后上报 18:12。';
    }
    if (label !== lastAria) {
      lastAria = label;
      dom.mapCanvas.setAttribute('aria-label', label);
    }
  }

  // ------------------------------------------------------------------ 实时 Inspector / 底部条
  let liveMissionRobot = null;
  let liveEventsSig = '';
  let lastLiveDom = 0;

  function setChipTone(el, text, cls) {
    if (!el) return;
    if (el.textContent !== text) el.textContent = text;
    const target = 'state-chip ' + (cls || '');
    if (el.className !== target) el.className = target;
  }

  function renderLiveMission(robotId) {
    if (liveMissionRobot === robotId) return;
    liveMissionRobot = robotId;
    const robot = robotById(robotId);
    if (robotId === 'rover-01') {
      dom.liveMissionBody.innerHTML =
        '<div class="mission-title">' + escapeHtml(SITE.mission.title) + '<span>目标 · ' + escapeHtml(SITE.mission.target) + '</span></div>' +
        '<div class="mission-progress"><div class="mission-bar" id="missionBar"><i id="missionFill"></i></div><span class="mission-percent" id="missionPercent">0%</span></div>' +
        '<p class="mission-meta" id="missionMeta">—</p>';
    } else if (robotId === 'rover-02') {
      dom.liveMissionBody.innerHTML = '<p class="mission-empty">没有进行中的任务<small>设备在充电位待命，等待下发任务。最近一次回到充电位 17:50。</small></p>';
    } else {
      dom.liveMissionBody.innerHTML = '<p class="mission-empty">设备离线，无法读取当前任务<small>最后上报 18:12 · 充电位 · 电量 41%。离线期间不展示实时遥测。</small></p>';
    }
  }

  function renderLiveEvents(robotId, force) {
    const sim = state.sim;
    let events = [];
    let local = false;
    if (robotId === 'rover-01') {
      events = sim.events;
      const sig = '01|' + events.length;
      if (!force && sig === liveEventsSig) return;
      liveEventsSig = sig;
    } else {
      events = LOCAL_EVENTS[robotId] || [];
      local = true;
      const sig = robotId + '|' + events.length;
      if (!force && sig === liveEventsSig) return;
      liveEventsSig = sig;
    }
    if (!events.length) {
      dom.liveEvents.innerHTML = '<li class="event-empty">等待任务事件…</li>';
      dom.liveEventCount.textContent = '0 条';
      return;
    }
    dom.liveEvents.innerHTML = events.map((e, i) => eventRowHtml(e, {
      local: local,
      current: !local && i === events.length - 1
    })).join('');
    dom.liveEventCount.textContent = events.length + ' 条';
    if (!local) {
      // 实时事件保持最新事件在视野内
      requestAnimationFrame(() => {
        if (dom.liveEvents) dom.liveEvents.scrollTop = dom.liveEvents.scrollHeight;
      });
    }
  }

  function updateLiveUI(force) {
    if (state.mode !== 'live') return;
    const robotId = state.selectedRobot;
    const robot = robotById(robotId);
    const sim = state.sim;
    const arrived = sim.phase === 'arrived';
    const phase = livePhaseInfo();

    setText(dom.liveName, robot.name);
    setText(dom.liveModel, robot.model);
    if (robotId === 'rover-01') {
      setChipTone(dom.liveStateChip, arrived ? '已到达' : '任务中', arrived ? 'chip-mint' : 'chip-orange');
      setText(dom.liveSub, SITE.mission.title + ' · 目标 ' + SITE.mission.target);
    } else if (robotId === 'rover-02') {
      setChipTone(dom.liveStateChip, '待命', 'chip-mint');
      setText(dom.liveSub, '在充电位 · 无进行中任务');
    } else {
      setChipTone(dom.liveStateChip, '离线', 'chip-muted');
      setText(dom.liveSub, '最后上报 18:12 · 充电位');
    }

    // 视频区域
    const offline = robotId === 'rover-03';
    if (dom.liveVideoFrame) dom.liveVideoFrame.classList.toggle('is-offline', offline);
    if (dom.liveVideoOffline) dom.liveVideoOffline.hidden = !offline;
    setText(dom.offlineLast, '18:12');

    // 链路
    if (robotId === 'rover-03') {
      setLink(dom.linkRelay, '已断开', false);
      setLink(dom.linkSfu, '无视频', false);
      setText(dom.linkRtt, '—');
    } else {
      setLink(dom.linkRelay, '在线', true);
      setLink(dom.linkSfu, '在线', true);
      setText(dom.linkRtt, (robot.rtt || 86) + ' ms');
    }

    // 遥测
    let speed = 0;
    if (robotId === 'rover-01') {
      speed = (sim.phase === 'running' && !sim.paused) ? SITE.robot.cruiseSpeed : 0;
    }
    if (robotId === 'rover-03') {
      setText(dom.telem[0].lbl, '速度'); setText(dom.telem[0].val, '—'); setText(dom.telem[0].unit, '');
      setText(dom.telem[1].lbl, '电量'); setText(dom.telem[1].val, '41'); setText(dom.telem[1].unit, '%');
      setText(dom.telem[2].lbl, '定位误差'); setText(dom.telem[2].val, '0.11'); setText(dom.telem[2].unit, 'm');
      setText(dom.telem[3].lbl, '最后上报'); setText(dom.telem[3].val, '18:12'); setText(dom.telem[3].unit, '');
    } else {
      setText(dom.telem[0].lbl, '速度'); setText(dom.telem[0].val, speed.toFixed(2)); setText(dom.telem[0].unit, 'm/s');
      setText(dom.telem[1].lbl, '已行驶'); setText(dom.telem[1].val, (robotId === 'rover-01' ? sim.distance : 0).toFixed(1)); setText(dom.telem[1].unit, 'm');
      setText(dom.telem[2].lbl, '电量'); setText(dom.telem[2].val, String(robot.battery)); setText(dom.telem[2].unit, '%');
      setText(dom.telem[3].lbl, '定位误差'); setText(dom.telem[3].val, robot.locError.toFixed(2)); setText(dom.telem[3].unit, 'm');
    }

    // 任务
    renderLiveMission(robotId);
    if (robotId === 'rover-01') {
      if (dom.liveMissionPhase) {
        dom.liveMissionPhase.textContent = phase.tag;
        dom.liveMissionPhase.dataset.tone = phase.tone;
      }
      const fill = $('#missionFill');
      const bar = $('#missionBar');
      const percent = $('#missionPercent');
      const meta = $('#missionMeta');
      if (fill) fill.style.width = (clamp(sim.progress, 0, 1) * 100).toFixed(1) + '%';
      if (bar) bar.classList.toggle('is-done', arrived);
      if (percent) setText(percent, Math.round(clamp(sim.progress, 0, 1) * 100) + '%');
      if (meta) {
        let text;
        if (arrived) {
          text = '全程 ' + sim.totalDistance.toFixed(1) + ' m · 用时 ' + sim.elapsedSim.toFixed(1) + ' s（演示时间）';
          if (sim.obstacleVisible) text += ' · ' + AVOIDED_LABEL;
        } else {
          const nextWp = SITE.waypoints[sim.nextWaypointIndex] ? SITE.waypoints[sim.nextWaypointIndex].label : '终点';
          text = '下一航点 ' + nextWp + ' · 已行驶 ' + sim.distance.toFixed(1) + ' m / ' + sim.totalDistance.toFixed(1) + ' m';
          if (sim.track === 'reroute') text += ' · ' + (sim.avoided ? AVOIDED_LABEL : AVOID_LABEL);
          else if (sim.obstacleVisible) text += ' · 已停车重规划';
        }
        setText(meta, text);
      }
      setText(dom.liveVideoTime, 'SIM ' + mmss(sim.elapsedSim));
      setText(dom.liveVideoHud, '航向 ' + heading(sim.pose.yaw) + ' · ' + speed.toFixed(2) + ' m/s');
    } else if (robotId === 'rover-02') {
      if (dom.liveMissionPhase) {
        dom.liveMissionPhase.textContent = '待命';
        dom.liveMissionPhase.dataset.tone = 'mint';
      }
      setText(dom.liveVideoTime, 'SIM · 待命');
      setText(dom.liveVideoHud, '航向 ' + heading(robot.pose.yaw) + ' · 0.00 m/s');
    } else {
      if (dom.liveMissionPhase) {
        dom.liveMissionPhase.textContent = '离线';
        dom.liveMissionPhase.dataset.tone = '';
      }
    }

    // 事件列表（数据变化才重建）
    setText(dom.liveEventsTitle, robotId === 'rover-01' ? '任务事件' : '设备事件');
    renderLiveEvents(robotId, !!force);

    // 地图状态 / 描述
    if (robotId === 'rover-01') applyMapStatus('实时 · ' + phase.label, phase.tone === 'orange' ? 'orange' : phase.tone);
    else if (robotId === 'rover-02') applyMapStatus('实时 · 待命 · 在充电位', 'mint');
    else applyMapStatus('实时 · 离线 · 最后上报 18:12', 'muted');
    updateMapAria();
    updateLiveFooter();
    updateFleetUI();
  }

  function updateLiveFooter() {
    const robotId = state.selectedRobot;
    const sim = state.sim;
    const phase = livePhaseInfo();
    const arrived = sim.phase === 'arrived';
    if (robotId === 'rover-01') {
      setText(dom.liveFootTitle, arrived ? '已到达' : '任务进行中');
      dom.liveFootDot.dataset.state = arrived ? 'arrived' : 'active';
      setText(dom.liveFootSub, '巡野 01 · ' + SITE.mission.title);
      dom.liveFootSpeed.hidden = false;
      dom.liveFootSpeed.textContent = '演示加速 ' + (sim.options.timeScale || 1.6) + '×';
      dom.liveRail.classList.remove('is-idle', 'is-offline');
      dom.liveRailFill.style.width = (clamp(sim.progress, 0, 1) * 100).toFixed(1) + '%';
      dom.liveRail.setAttribute('aria-valuenow', String(Math.round(clamp(sim.progress, 0, 1) * 100)));
      dom.liveRail.setAttribute('aria-valuetext', '已行驶 ' + sim.distance.toFixed(1) + ' 米，共 ' + sim.totalDistance.toFixed(1) + ' 米');
      if (sim.obstacleVisible) {
        dom.liveRailObstacle.hidden = false;
        const p = clamp(SITE.avoidance.triggerDistance / Math.max(0.01, sim.totalDistance), 0, 1) * 100;
        dom.liveRailObstacle.style.left = p.toFixed(1) + '%';
      } else {
        dom.liveRailObstacle.hidden = true;
      }
      setText(dom.liveFootDistance, '已行驶 ' + sim.distance.toFixed(1) + ' m / ' + sim.totalDistance.toFixed(1) + ' m · 剩余 ' + sim.remaining.toFixed(1) + ' m');
      if (arrived) {
        setText(dom.liveFootNext, '已用 ' + mmss(sim.elapsedSim));
      } else {
        const nextWp = SITE.waypoints[sim.nextWaypointIndex] ? SITE.waypoints[sim.nextWaypointIndex].label : '终点';
        setText(dom.liveFootNext, '下一航点 ' + nextWp + ' · 已用 ' + mmss(sim.elapsedSim));
      }
      const showReplay = arrived && !!state.liveRecording;
      if (dom.replayLiveBtn.hidden === showReplay) dom.replayLiveBtn.hidden = !showReplay;
    } else if (robotId === 'rover-02') {
      setText(dom.liveFootTitle, '待命');
      dom.liveFootDot.dataset.state = 'idle';
      setText(dom.liveFootSub, '巡野 02 · 充电位');
      dom.liveFootSpeed.hidden = true;
      dom.liveRail.classList.add('is-idle');
      dom.liveRail.classList.remove('is-offline');
      dom.liveRailFill.style.width = '0%';
      dom.liveRail.setAttribute('aria-valuenow', '0');
      dom.liveRail.setAttribute('aria-valuetext', '无进行中任务');
      dom.liveRailObstacle.hidden = true;
      setText(dom.liveFootDistance, '无进行中任务 · 在充电位');
      setText(dom.liveFootNext, '链路正常 · RTT 94 ms');
      dom.replayLiveBtn.hidden = true;
    } else {
      setText(dom.liveFootTitle, '离线');
      dom.liveFootDot.dataset.state = 'offline';
      setText(dom.liveFootSub, '巡野 03 · 最后上报 18:12');
      dom.liveFootSpeed.hidden = true;
      dom.liveRail.classList.add('is-offline');
      dom.liveRail.classList.remove('is-idle');
      dom.liveRailFill.style.width = '0%';
      dom.liveRail.setAttribute('aria-valuenow', '0');
      dom.liveRail.setAttribute('aria-valuetext', '设备离线，无实时任务进度');
      dom.liveRailObstacle.hidden = true;
      setText(dom.liveFootDistance, '无实时数据 · 最后上报 18:12');
      setText(dom.liveFootNext, '设备离线，无法读取任务进度');
      dom.replayLiveBtn.hidden = true;
    }
    dom.liveRailFill.style.background = robotId === 'rover-01' && arrived ? 'var(--rp-map-mint)' : '';
  }

  // 实时视频每帧渲染（2D 合成）
  function renderLiveVideo() {
    if (state.mode !== 'live') return;
    const robotId = state.selectedRobot;
    if (robotId === 'rover-03') return;
    if (robotId === 'rover-01') {
      const sim = state.sim;
      liveCamPort.render({
        pose: sim.pose,
        route: sim.track,
        showGhostPlan: !!sim.obstacleVisible,
        obstacleVisible: !!sim.obstacleVisible,
        obstacleLabel: '周转箱'
      });
    } else {
      const robot = robotById('rover-02');
      liveCamPort.render({
        pose: robot.pose,
        route: null,
        showGhostPlan: false,
        obstacleVisible: false
      });
    }
  }

  // ------------------------------------------------------------------ 回放 Inspector 切换
  function applyReplayMode() {
    dom.liveStrip.hidden = true;
    dom.replayStrip.hidden = false;
    dom.inspLive.hidden = true;
    dom.inspReplay.hidden = false;
    dom.fleetPane.hidden = true;
    dom.historyPane.hidden = false;
    dom.workspace.setAttribute('aria-labelledby', 'tabReplay');
    chaptersPort.setActive(-1);
    loadReplayRecord();
  }
  function applyLiveMode() {
    dom.liveStrip.hidden = false;
    dom.replayStrip.hidden = true;
    dom.inspLive.hidden = false;
    dom.inspReplay.hidden = true;
    dom.fleetPane.hidden = false;
    dom.historyPane.hidden = true;
    dom.workspace.setAttribute('aria-labelledby', 'tabLive');
    liveMissionRobot = null;
    liveEventsSig = '';
    updateLiveUI(true);
    updateFleetUI();
  }

  function setMode(mode, opts) {
    mode = mode === 'replay' ? 'replay' : 'live';
    if (state.mode === mode) return;
    state.mode = mode;
    state.replayPlaying = false;
    updatePlayButton();
    updateModeDom();
    if (mode === 'replay') {
      if (!currentRecord()) {
        state.selectedRecord = state.records[0] ? state.records[0].id : null;
        state.replayTime = 0;
      }
      if (state.replayLoadedId !== state.selectedRecord) {
        state.replayTime = 0;
      }
      applySyncChip();
      applyReplayMode();
      playPaneEnter(dom.historyPane, 'right');
    } else {
      applySyncChip();
      applyLiveMode();
      playPaneEnter(dom.fleetPane, 'left');
      updateLiveFooter();
    }
    if (!opts || !opts.silent) tabsPort.selectMode(mode, true);
  }
  function updateModeDom() {
    dom.app.dataset.mode = state.mode;
    dom.stage.dataset.mode = state.mode;
    tabsPort.selectMode(state.mode, true);
  }
  function playPaneEnter(pane, dir) {
    if (!pane || reduced()) return;
    pane.classList.remove('is-entering');
    pane.style.setProperty('--row-from', dir === 'right' ? '22px' : '-22px');
    void pane.offsetWidth;
    pane.classList.add('is-entering');
    setTimeout(() => pane.classList.remove('is-entering'), 780);
  }

  // ------------------------------------------------------------------ 通知与事件
  function addNotification(item) {
    bellPort.add(item, { animate: true });
  }
  function notificationIcon(kind) {
    return icon(kind);
  }
  function handleSimEvent(ev) {
    const sim = state.sim;
    if (ev.kind === 'obstacle_detected') {
      addNotification({
        id: 'live-obstacle-' + ev.at, category: 'robot', title: '巡野 01 · 前方发现障碍',
        body: (ev.detail || '周转箱') + '，开始重规划', time: '刚刚', source: '巡野 01',
        tone: 'amber', icon: notificationIcon('alert'), unread: true, robotId: 'rover-01', eventKind: 'obstacle_detected'
      });
    } else if (ev.kind === 'replan_ready') {
      addNotification({
        id: 'live-replan-' + ev.at, category: 'robot', title: '巡野 01 · 绕行路线已生成',
        body: ev.detail || AVOID_LABEL, time: '刚刚', source: '巡野 01',
        tone: 'sky', icon: notificationIcon('route'), unread: true, robotId: 'rover-01', eventKind: 'replan_ready'
      });
    } else if (ev.kind === 'arrived') {
      addNotification({
        id: 'live-arrived-' + ev.at, category: 'robot', title: '巡野 01 · 已到达冷却泵房',
        body: 'A 区夜班巡检完成 · 用时 ' + sim.elapsedSim.toFixed(1) + ' s', time: '刚刚', source: '巡野 01',
        tone: 'mint', icon: notificationIcon('flag'), unread: true, robotId: 'rover-01', eventKind: 'arrived'
      });
      finalizeLiveRecording();
    }
  }
  function processSimEvents() {
    const events = state.sim.events;
    if (events.length <= state.liveEventCount) return;
    const from = state.liveEventCount;
    state.liveEventCount = events.length;
    for (let i = from; i < events.length; i++) handleSimEvent(events[i]);
    updateLiveUI(true);
    updateFleetUI();
  }

  function finalizeLiveRecording() {
    if (state.liveRecording) {
      applySyncChip();
      return;
    }
    const sim = state.sim;
    const raw = {
      id: 'live-recording',
      source: 'live',
      title: SITE.mission.title,
      target: SITE.mission.target,
      dateLabel: '本次值班 · 刚刚',
      durationSec: Number(sim.elapsedSim.toFixed(2)),
      distanceM: Number(sim.distance.toFixed(2)),
      avoidCount: sim.obstacleVisible ? 1 : 0,
      waypointsPassed: sim.nextWaypointIndex,
      trajectory: copy(sim.trajectory),
      events: copy(sim.events)
    };
    const rec = prepareRecord(raw);
    state.liveRecording = rec;
    state.liveSync = 'saved';
    state.records.unshift(rec);
    // 如果用户此刻未选择记录，默认选中最新一条（下次进入回放时生效）
    if (!state.selectedRecord) state.selectedRecord = rec.id;
    renderHistoryList();
    applySyncChip();
  }

  function verifySync() {
    if (state.syncBusy) return;
    state.syncBusy = true;
    syncPort.set('sync', '校验中', { ariaText: '校验中' });
    setTimeout(() => {
      state.syncBusy = false;
      applySyncChip();
    }, 900);
  }
  function applySyncChip() {
    if (state.syncBusy) return;
    if (state.mode === 'replay') {
      syncPort.set('saved', '记录已入库', { relative: false, ariaText: '所选回放记录已入库，点击重新校验' });
    } else if (state.liveSync === 'saved') {
      syncPort.set('saved', '已入库 · 刚刚', { relative: true, base: '已入库', ariaText: '轨迹已入库，点击重新校验' });
    } else {
      syncPort.set('saving', '轨迹写入中', { relative: false, ariaText: '轨迹写入中' });
    }
  }
  dom.sync.addEventListener('focus', () => {
    if (syncPort.getState() === 'saved') dom.sync.setAttribute('aria-label', '轨迹入库状态：已入库，点击重新校验');
  });

  function closeBell() {
    if (bellPort && bellPort.isOpen()) bellPort.setOpen(false);
  }
  function closeBellAndFocus() {
    if (!bellPort || !bellPort.isOpen()) return;
    bellPort.setOpen(false);
    try { dom.bellBtn.focus({ preventScroll: true }); } catch (e) { dom.bellBtn.focus(); }
  }

  function onNotificationSelect(item) {
    closeBell();
    if (item.category === 'system') {
      openHealth(item.serviceId || null);
      return;
    }
    if (item.robotId) {
      if (state.mode !== 'live') setMode('live');
      selectRobot(item.robotId);
      if (item.eventKind) {
        updateLiveUI(true);
        flashEvent(item.eventKind);
      }
    }
  }
  function flashEvent(kind) {
    updateLiveUI(true);
    const row = dom.liveEvents.querySelector('[data-kind="' + kind + '"]');
    if (!row) return;
    row.classList.remove('is-flash');
    void row.offsetWidth;
    row.classList.add('is-flash');
    setTimeout(() => row.classList.remove('is-flash'), 1400);
    try { row.scrollIntoView({ block: 'nearest', behavior: reduced() ? 'auto' : 'smooth' }); } catch (e) {}
  }

  // 初始通知（从旧到新添加，最新显示在顶部）
  (function seedNotifications() {
    const now = dutySec();
    const items = [
      {
        id: 'seed-relay', category: 'system', title: '云端中继运行正常', body: '2 条设备链路 · 平均 RTT 86 ms',
        time: hhmm(now - 420), source: '服务健康', tone: 'mint', icon: notificationIcon('relay'), unread: false, serviceId: 'relay'
      },
      {
        id: 'seed-02', category: 'robot', title: '巡野 02 已回到充电位', body: '充电位 · 电量 64%',
        time: hhmm(now - 180), source: '巡野 02', tone: 'mint', icon: notificationIcon('rover'), unread: false, robotId: 'rover-02'
      },
      {
        id: 'seed-storage', category: 'system', title: '对象存储可用率 99.95%', body: '近 30 天 1 次入库延迟，已恢复',
        time: hhmm(now - 70), source: '服务健康', tone: 'sky', icon: notificationIcon('storage'), unread: true, serviceId: 'storage'
      },
      {
        id: 'seed-offline', category: 'robot', title: '巡野 03 已离线', body: '最后上报 18:12 · 充电位 · 电量 41%',
        time: '18:12', source: '巡野 03', tone: 'amber', icon: notificationIcon('wifi-off'), unread: true, robotId: 'rover-03'
      }
    ];
    items.forEach((it) => bellPort.add(it, { animate: false }));
  })();

  // ------------------------------------------------------------------ 健康抽屉
  let healthOpen = false;
  let healthCloseTimer = null;
  let healthAnimated = false;
  let healthReturnFocus = null;
  function openHealth(serviceId) {
    closeBell();
    if (healthCloseTimer) { clearTimeout(healthCloseTimer); healthCloseTimer = null; }
    healthReturnFocus = dom.healthTrigger;
    dom.healthDrawer.hidden = false;
    healthOpen = true;
    dom.healthTrigger.setAttribute('aria-expanded', 'true');
    requestAnimationFrame(() => {
      dom.healthDrawer.classList.add('is-open');
    });
    if (!healthAnimated) {
      healthAnimated = true;
      healthPort.staggerBars();
    }
    try { dom.healthClose.focus({ preventScroll: true }); } catch (e) { dom.healthClose.focus(); }
    if (serviceId) {
      setTimeout(() => healthPort.openService(serviceId), 80);
    }
  }
  function closeHealth(opts) {
    opts = opts || {};
    if (!healthOpen) return;
    healthOpen = false;
    dom.healthDrawer.classList.remove('is-open');
    dom.healthTrigger.setAttribute('aria-expanded', 'false');
    if (healthCloseTimer) clearTimeout(healthCloseTimer);
    healthCloseTimer = setTimeout(() => {
      dom.healthDrawer.hidden = true;
      healthCloseTimer = null;
    }, reduced() ? 0 : 320);
    if (opts.focus) {
      const target = (healthReturnFocus && document.contains(healthReturnFocus)) ? healthReturnFocus : dom.healthTrigger;
      try { target.focus({ preventScroll: true }); } catch (e) { target.focus(); }
    }
    healthReturnFocus = null;
  }
  dom.healthTrigger.addEventListener('click', () => {
    if (healthOpen) closeHealth({ focus: false });
    else openHealth(null);
  });
  dom.healthClose.addEventListener('click', () => closeHealth({ focus: true }));
  dom.bellBtn.addEventListener('click', () => {
    if (bellPort.isOpen()) {
      if (healthOpen) closeHealth({ focus: false });
    } else {
      closeHealth({ focus: false });
    }
  });

  // 通知面板打开时：若健康抽屉开着则关闭
  // 点击面板外部关闭浮层
  document.addEventListener('pointerdown', (e) => {
    const t = e.target;
    if (healthOpen && !dom.healthDrawer.contains(t) && !dom.healthTrigger.contains(t)) {
      closeHealth({ focus: false });
    }
    if (bellPort.isOpen() && !dom.bell.contains(t)) {
      bellPort.setOpen(false);
    }
  }, true);

  // Escape / 空格
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      if (bellPort.isOpen()) { closeBellAndFocus(); return; }
      if (healthOpen) { closeHealth({ focus: true }); return; }
    }
    if (e.key === ' ' || e.code === 'Space') {
      if (e.altKey || e.ctrlKey || e.metaKey) return;
      const t = e.target;
      const interactive = t && t.closest && t.closest('button, a, input, select, textarea, [role="button"], [contenteditable="true"], summary');
      if (interactive) return;
      if (healthOpen || (bellPort && bellPort.isOpen())) return;
      if (state.mode === 'replay') {
        e.preventDefault();
        togglePlayback();
      }
    }
  });

  // ------------------------------------------------------------------ 主题
  function setTheme(night, silent) {
    state.theme = night ? 'night' : 'light';
    document.documentElement.setAttribute('data-theme', night ? 'night' : 'light');
    if (!silent) themePort.set(!!night);
  }
  setTheme(true, true);
  // 通过代码改变主题时（例如测试）也同步开关外观
  window.addEventListener('rove:theme', (e) => {
    if (e && e.detail && e.detail.night != null) setTheme(!!e.detail.night, false);
  });

  // ------------------------------------------------------------------ 交互：回放本次 / 回放入口
  dom.replayLiveBtn.addEventListener('click', () => {
    if (!state.liveRecording) return;
    openReplayRecord(state.liveRecording.id, { play: true });
  });
  function openReplayRecord(id, opts) {
    opts = opts || {};
    if (!state.records.some((r) => r.id === id)) return;
    const changed = state.selectedRecord !== id;
    if (changed) {
      state.selectedRecord = id;
      state.replayTime = 0;
      state.replayPlaying = false;
      state.replayLoadedId = null;
    }
    if (state.mode !== 'replay') {
      setMode('replay');
      if (opts.play) {
        state.replayTime = 0;
        refreshReplayView();
        setReplayPlaying(true);
      }
    } else {
      if (changed || state.replayLoadedId !== id) loadReplayRecord();
      else refreshReplayView();
      if (opts.play) {
        state.replayTime = 0;
        refreshReplayView();
        setReplayPlaying(true);
      }
    }
  }

  // ------------------------------------------------------------------ 初始渲染
  renderHistoryList();
  updateHistorySelection();
  updateFleetUI();
  updateSpeedButton();
  updatePlayButton();
  applySyncChip();
  updateModeDom();
  applyLiveMode();
  updateLiveUI(true);
  updateMapAria();
  updateMapStatusForMode();
  dom.healthDrawer.hidden = true;
  dom.healthTrigger.setAttribute('aria-expanded', 'false');

  function updateMapStatusForMode() {
    if (state.mode === 'replay') {
      if (state.replayInfo) applyMapStatus('回放 · ' + state.replayInfo.phase.label, state.replayInfo.phase.tone);
    } else {
      const phase = livePhaseInfo();
      if (state.selectedRobot === 'rover-01') applyMapStatus('实时 · ' + phase.label, phase.tone);
      else if (state.selectedRobot === 'rover-02') applyMapStatus('实时 · 待命 · 在充电位', 'mint');
      else applyMapStatus('实时 · 离线 · 最后上报 18:12', 'muted');
    }
  }

  // ------------------------------------------------------------------ 主循环
  let lastTs = 0;
  let lastUi = 0;
  let lastClock = 0;
  function frame(ts) {
    requestAnimationFrame(frame);
    if (document.hidden) { lastTs = ts; return; }
    if (!lastTs) lastTs = ts;
    const dt = Math.min(0.05, Math.max(0.001, (ts - lastTs) / 1000));
    lastTs = ts;

    if (ts - lastClock > 500) {
      lastClock = ts;
      setText(dom.clock, hhmm(dutySec()));
    }

    if (state.mode === 'live') {
      state.sim.update(dt);
      processSimEvents();
      if (ts - lastUi > 110) {
        lastUi = ts;
        updateLiveUI(false);
        updateFleetUI();
      }
      renderLiveVideo();
    } else {
      if (state.replayPlaying) {
        const rec = currentRecord();
        if (rec) {
          let t = state.replayTime + dt * state.replaySpeed;
          if (t >= rec.durationSec) {
            t = rec.durationSec;
            state.replayPlaying = false;
            updatePlayButton();
          }
          state.replayTime = t;
          refreshReplayView();
        }
      } else {
        // 保持画布尺寸变化后的重绘
        const rec = currentRecord();
        if (rec) {
          const info = state.replayInfo || computeReplay(rec, state.replayTime);
          replayCamPort.render({
            pose: info.pose,
            route: routeForReplay(info),
            showGhostPlan: info.obstacleVisible || info.rerouteVisible,
            obstacleVisible: info.obstacleVisible,
            obstacleLabel: '周转箱'
          });
        }
      }
    }

    if (map) map.render(buildMapState(), ts);
  }

  // ------------------------------------------------------------------ 调试接口（供原型自检，不作为产品功能）
  window.ROVE_APP = {
    get mode() { return state.mode; },
    get theme() { return state.theme; },
    get selectedRobot() { return state.selectedRobot; },
    get selectedRecord() { return state.selectedRecord; },
    get replayTime() { return state.replayTime; },
    get replayPlaying() { return state.replayPlaying; },
    get sim() { return state.sim; },
    getState() {
      const rec = currentRecord();
      return {
        mode: state.mode,
        theme: state.theme,
        selectedRobot: state.selectedRobot,
        selectedRecord: state.selectedRecord,
        replayTime: state.replayTime,
        replayPlaying: state.replayPlaying,
        replaySpeed: state.replaySpeed,
        records: state.records.map((r) => ({ id: r.id, source: r.source, title: r.title, avoidCount: r.avoidCount, durationSec: r.durationSec, distanceM: r.distanceM, events: r.events.length, trajectory: r.trajectory.length })),
        repo: null,
        sim: {
          phase: state.sim.phase,
          routePhase: state.sim.routePhase,
          track: state.sim.track,
          elapsed: state.sim.elapsedSim,
          distance: state.sim.distance,
          total: state.sim.totalDistance,
          progress: state.sim.progress,
          obstacleVisible: state.sim.obstacleVisible,
          avoided: state.sim.avoided,
          events: state.sim.events.map((e) => ({ kind: e.kind, label: e.label, detail: e.detail, at: e.at })),
          trajectoryPoints: state.sim.trajectory.length
        },
        replayInfo: state.replayInfo ? {
          t: state.replayInfo.t, distance: state.replayInfo.distance,
          obstacleVisible: state.replayInfo.obstacleVisible, rerouteVisible: state.replayInfo.rerouteVisible,
          phase: state.replayInfo.phase, pose: state.replayInfo.pose
        } : null,
        liveRecordingId: state.liveRecording ? state.liveRecording.id : null,
        map: map ? map.getDebug() : null,
        liveCam: liveCamPort.getDebug(),
        replayCam: replayCamPort.getDebug(),
        unread: bellPort.unread(),
        healthOpen: healthOpen,
        bellOpen: bellPort.isOpen()
      };
    },
    // 仅用于视觉自检：直接推进实时模拟器，不改动任务语义。
    advanceLive(seconds) {
      if (state.mode !== 'live') return false;
      let remaining = Number(seconds) || 0;
      let guard = 0;
      while (remaining > 0 && guard++ < 2000 && state.sim.phase !== 'arrived') {
        const step = Math.min(0.05, remaining);
        state.sim.update(step);
        remaining -= step;
      }
      processSimEvents();
      lastUi = 0;
      updateLiveUI(true);
      updateFleetUI();
      return true;
    },
    seek(t) { seekReplay(t, { pause: true }); },
    map: map
  };
  window.addEventListener('rove:theme', () => {});

  requestAnimationFrame(frame);
})();
