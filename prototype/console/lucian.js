/* 巡野 ROVEPLOT · 云端控制台 · Lucian 元素的交互移植
 * 每个小模块对应一个 Lucian UX/UI Prompt 元素；结构、关键动效与状态保留，
 * 文案、数据、尺寸与配色按控制台设计令牌适配。详见 NOTES.md。
 *
 * Lucian UX/UI Prompt #039 · MIT License (c) 2026 Seokwoooo · https://lucianlabs.dev/uxui-prompt/#039
 * Lucian UX/UI Prompt #074 · MIT License (c) 2026 Seokwoooo · https://lucianlabs.dev/uxui-prompt/#074
 * Lucian UX/UI Prompt #195 · MIT License (c) 2026 Seokwoooo · https://lucianlabs.dev/uxui-prompt/#195
 * Lucian UX/UI Prompt #238 · MIT License (c) 2026 Seokwoooo · https://lucianlabs.dev/uxui-prompt/#238
 * Lucian UX/UI Prompt #355 · MIT License (c) 2026 Seokwoooo · https://lucianlabs.dev/uxui-prompt/#355
 * Lucian UX/UI Prompt #447 · MIT License (c) 2026 Seokwoooo · https://lucianlabs.dev/uxui-prompt/#447
 */
(function () {
  'use strict';

  function reduced() {
    try {
      return window.matchMedia('(prefers-reduced-motion: reduce)').matches ||
        document.documentElement.classList.contains('rp-reduce-motion');
    } catch (e) { return false; }
  }
  function el(html) {
    var t = document.createElement('template');
    t.innerHTML = html.trim();
    return t.content.firstElementChild;
  }
  var uid = 0;
  function nextId(prefix) { uid += 1; return prefix + '-' + uid; }

  // ---------------------------------------------------------------- #039 Sliding pill tabs
  function createTabs(root, options) {
    options = options || {};
    root = typeof root === 'string' ? document.querySelector(root) : root;
    var tabs = Array.prototype.slice.call(root.querySelectorAll('.u039-tab'));
    var pill = root.querySelector('.u039-pill');
    var current = tabs.findIndex(function (t) { return t.getAttribute('aria-selected') === 'true'; });
    if (current < 0) current = 0;
    var onChange = options.onChange || function () {};

    function movePill(animate) {
      var t = tabs[current];
      if (!t) return;
      if (!animate) pill.style.transition = 'none';
      pill.style.setProperty('--x', t.offsetLeft + 'px');
      pill.style.setProperty('--w', t.offsetWidth + 'px');
      if (!animate) {
        void pill.offsetWidth;
        pill.style.transition = '';
      }
    }
    function select(i, silent, focus) {
      i = (i + tabs.length) % tabs.length;
      if (i !== current) {
        current = i;
        tabs.forEach(function (t, k) {
          t.setAttribute('aria-selected', String(k === current));
          t.tabIndex = k === current ? 0 : -1;
        });
        movePill(true);
      } else {
        tabs.forEach(function (t, k) {
          t.setAttribute('aria-selected', String(k === current));
          t.tabIndex = k === current ? 0 : -1;
        });
      }
      if (focus) tabs[current].focus();
      if (!silent) onChange(tabs[current].getAttribute('data-mode') || String(current));
    }
    tabs.forEach(function (t, i) {
      t.addEventListener('click', function () { select(i, false, false); });
      t.addEventListener('keydown', function (e) {
        var d = 0;
        if (e.key === 'ArrowRight' || e.key === 'ArrowDown') d = 1;
        else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') d = -1;
        else if (e.key === 'Home') { select(0, false, true); e.preventDefault(); return; }
        else if (e.key === 'End') { select(tabs.length - 1, false, true); e.preventDefault(); return; }
        if (d) {
          e.preventDefault();
          select(current + d, false, true);
        }
      });
    });
    var ro = null;
    if ('ResizeObserver' in window) {
      ro = new ResizeObserver(function () { movePill(false); });
      ro.observe(root);
    }
    window.addEventListener('resize', function () { movePill(false); });
    select(current, true, false);
    return {
      select: function (i, silent) { select(i, true, false); if (!silent) void 0; },
      selectMode: function (mode, silent) {
        var i = tabs.findIndex(function (t) { return t.getAttribute('data-mode') === mode; });
        if (i >= 0) select(i, true, false);
      },
      current: function () { return tabs[current].getAttribute('data-mode'); }
    };
  }

  // ---------------------------------------------------------------- #074 Notification bell dropdown
  function createBell(root, options) {
    options = options || {};
    root = typeof root === 'string' ? document.querySelector(root) : root;
    var bell = root.querySelector('.u074-bell');
    var badge = root.querySelector('.u074-badge');
    var panel = root.querySelector('.u074-pan');
    var list = root.querySelector('.u074-list');
    var allBtn = root.querySelector('.u074-all');
    var emptyEl = root.querySelector('.bell-empty');
    var tabs = Array.prototype.slice.call(root.querySelectorAll('.u074-tab'));
    var onSelect = options.onSelect || function () {};
    var onChange = options.onChange || function () {};
    var currentFilter = 'all';
    var items = [];
    var open = false;

    function visible(item) { return currentFilter === 'all' || item.category === currentFilter; }
    function unreadCount() { return items.filter(function (it) { return it.unread; }).length; }
    function updateCounts() {
      var n = unreadCount();
      badge.textContent = String(n);
      badge.classList.toggle('zero', n === 0);
      allBtn.disabled = n === 0;
      bell.setAttribute('aria-label', '事件与通知' + (n ? '，' + n + ' 条未读' : ''));
      onChange(n);
    }
    function renderEmpty() {
      if (!emptyEl) return;
      var vis = items.filter(visible).length;
      emptyEl.hidden = vis > 0;
    }
    function rowFor(item) {
      var li = el('<li class="u074-it"><div><button class="u074-row" type="button">' +
        '<span class="u074-av tone-' + (item.tone || 'sky') + '" aria-hidden="true">' + (item.icon || '') + '</span>' +
        '<span class="u074-tx"><b></b><span class="u074-body"></span><small></small></span>' +
        '<span class="u074-dot" aria-hidden="true"></span></button></div></li>');
      li.dataset.cat = item.category || 'robot';
      var row = li.querySelector('.u074-row');
      li.querySelector('b').textContent = item.title || '';
      li.querySelector('.u074-body').textContent = item.body || '';
      li.querySelector('.u074-tx small').textContent = (item.time ? item.time + ' · ' : '') + (item.source || '');
      row.classList.toggle('read', !item.unread);
      row.setAttribute('aria-label', (item.title || '') + '。' + (item.body || '') + (item.time ? '。' + item.time : '') + (item.unread ? '。未读' : ''));
      row.addEventListener('click', function () {
        if (item.unread) {
          item.unread = false;
          row.classList.add('read');
          updateCounts();
        }
        onSelect(item);
      });
      return li;
    }
    function applyFilter() {
      Array.prototype.forEach.call(list.children, function (li) {
        li.classList.toggle('hide', !(currentFilter === 'all' || li.dataset.cat === currentFilter));
      });
      tabs.forEach(function (t) {
        t.setAttribute('aria-selected', String(t.getAttribute('data-filter') === currentFilter));
      });
      renderEmpty();
    }
    function add(item, opts) {
      opts = opts || {};
      item.unread = item.unread !== false;
      items.unshift(item);
      var li = rowFor(item);
      list.insertBefore(li, list.firstChild);
      var show = visible(item);
      li.classList.toggle('hide', !show);
      if (opts.animate !== false && show) {
        li.classList.add('new');
        void li.offsetWidth;
        li.classList.remove('new');
      }
      renderEmpty();
      updateCounts();
      if (opts.animate !== false && !reduced()) {
        bell.classList.remove('ring');
        void bell.offsetWidth;
        bell.classList.add('ring');
        try {
          badge.animate([{ transform: 'scale(1)' }, { transform: 'scale(1.4)' }, { transform: 'scale(1)' }], { duration: 420, easing: 'cubic-bezier(.34,1.5,.64,1)' });
        } catch (e) {}
      }
    }
    bell.addEventListener('animationend', function () { bell.classList.remove('ring'); });
    bell.addEventListener('click', function () { setOpen(!open); });
    allBtn.addEventListener('click', function () {
      var unread = list.querySelectorAll('.u074-row:not(.read)');
      var instant = reduced();
      Array.prototype.forEach.call(unread, function (row, i) {
        var delay = instant ? 0 : i * 90;
        setTimeout(function () {
          if (!root.isConnected) return;
          row.classList.add('read');
          var li = row.closest('.u074-it');
          var idx = Array.prototype.indexOf.call(list.children, li);
          var item = items.filter(function (it) { return it._li === li; })[0];
          if (item) item.unread = false;
          updateCounts();
        }, delay);
      });
    });
    tabs.forEach(function (t) {
      t.addEventListener('click', function () {
        currentFilter = t.getAttribute('data-filter') || 'all';
        applyFilter();
      });
      t.addEventListener('keydown', function (e) {
        if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
          e.preventDefault();
          var i = tabs.indexOf(t);
          var n = tabs[(i + (e.key === 'ArrowRight' ? 1 : -1) + tabs.length) % tabs.length];
          n.click();
          n.focus();
        }
      });
    });
    function setOpen(v) {
      open = !!v;
      root.classList.toggle('is-closed', !open);
      bell.setAttribute('aria-expanded', String(open));
      if (panel) {
        if (open) panel.removeAttribute('inert'); else panel.setAttribute('inert', '');
      }
      if (open) {
        var r = bell.getBoundingClientRect();
        var pr = panel.getBoundingClientRect();
        if (pr.width) {
          var arrow = Math.max(18, Math.min(pr.width - 22, Math.round(r.left + r.width / 2 - pr.left - 7)));
          panel.style.setProperty('--arrow-right', arrow + 'px');
        }
      }
    }
    root.addEventListener('keydown', function (e) {
      if (e.key === 'Escape' && open) {
        e.stopPropagation();
        setOpen(false);
        bell.focus();
      }
    });
    // 把每条 item 关联到它的 DOM 行，供“全部已读”使用。
    var origAdd = add;
    add = function (item, opts) {
      origAdd(item, opts);
      item._li = list.firstChild;
    };
    setOpen(false);
    // 更稳的关联：渲染后重建一一映射。
    var origAdd2 = add;
    add = function (item, opts) {
      origAdd2(item, opts);
      var li = list.firstElementChild;
      item._li = li;
      if (li) {
        var row = li.querySelector('.u074-row');
        row.addEventListener('click', function () { item.unread = false; updateCounts(); });
      }
    };
    return {
      add: function (item, opts) { add(item, opts || {}); },
      setOpen: setOpen,
      isOpen: function () { return open; },
      unread: unreadCount,
      getItems: function () { return items.slice(); }
    };
  }

  // ---------------------------------------------------------------- #355 Cloud autosync indicator
  function createCloudSync(root, options) {
    options = options || {};
    root = typeof root === 'string' ? document.querySelector(root) : root;
    var textEl = root.querySelector('.sync-text');
    var state = root.getAttribute('data-s') || 'saved';
    var savedAt = Date.now();
    var timer = null;
    var baseText = '';
    var relative = false;

    function relativeLabel() {
      var s = Math.floor((Date.now() - savedAt) / 1000);
      if (s < 10) return baseText + ' · 刚刚';
      if (s < 60) return baseText + ' · ' + s + ' 秒前';
      return baseText + ' · ' + Math.floor(s / 60) + ' 分钟前';
    }
    function tick() {
      if (state === 'saved' && relative) textEl.textContent = relativeLabel();
    }
    function set(nextState, text, opts) {
      opts = opts || {};
      state = nextState;
      root.setAttribute('data-s', state);
      baseText = opts.base || '';
      relative = !!opts.relative;
      if (relative) savedAt = opts.ts || Date.now();
      textEl.textContent = text || baseText || '';
      var disabled = state !== 'saved';
      root.setAttribute('aria-disabled', String(disabled));
      root.setAttribute('aria-label', (opts.ariaLabel || '轨迹入库状态：' + (opts.ariaText || text || state)));
      if (state === 'saved' && relative) tick();
    }
    root.addEventListener('click', function () {
      if (state !== 'saved') return;
      if (typeof options.onVerify === 'function') options.onVerify();
    });
    timer = setInterval(function () { if (!root.isConnected) { clearInterval(timer); return; } tick(); }, 1000);
    return { set: set, getState: function () { return state; } };
  }

  // ---------------------------------------------------------------- #447 Day/night switch
  function createThemeSwitch(root, options) {
    options = options || {};
    root = typeof root === 'string' ? document.querySelector(root) : root;
    var btn = root.querySelector('.u447-b');
    var label = root.querySelector('.theme-label');
    var onChange = options.onChange || function () {};
    function apply(night, silent) {
      btn.setAttribute('aria-checked', String(night));
      if (label) label.textContent = night ? '夜间' : '日光';
      btn.setAttribute('aria-label', night ? '夜间外观：已开启' : '夜间外观：已关闭，使用日光外观');
      if (!silent) onChange(!!night);
    }
    btn.addEventListener('click', function () {
      apply(btn.getAttribute('aria-checked') !== 'true', false);
    });
    apply(btn.getAttribute('aria-checked') === 'true', true);
    return { set: function (night) { apply(!!night, true); }, get: function () { return btn.getAttribute('aria-checked') === 'true'; } };
  }

  // ---------------------------------------------------------------- #195 Video chapter rail
  function createChapters(root, options) {
    options = options || {};
    root = typeof root === 'string' ? document.querySelector(root) : root;
    var chapters = [];
    var active = -1;
    var onPick = options.onPick || function () {};
    function setChapters(list) {
      chapters = list || [];
      root.innerHTML = chapters.map(function (ch, i) {
        return '<button type="button" aria-pressed="false" data-i="' + i + '"><span>' + ch.label + '</span><span class="ch-time">' + ch.time + '</span></button>';
      }).join('');
      Array.prototype.forEach.call(root.querySelectorAll('button'), function (b) {
        b.addEventListener('click', function () {
          var i = Number(b.getAttribute('data-i'));
          onPick(i);
        });
        b.addEventListener('keydown', function (e) {
          if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
            e.preventDefault();
            var i = Number(b.getAttribute('data-i'));
            var next = (i + (e.key === 'ArrowRight' ? 1 : -1) + chapters.length) % chapters.length;
            root.querySelectorAll('button')[next].focus();
            onPick(next);
          }
        });
      });
      active = -1;
    }
    function setActive(i) {
      if (i === active) return;
      active = i;
      Array.prototype.forEach.call(root.querySelectorAll('button'), function (b, k) {
        var on = k === i;
        b.setAttribute('aria-pressed', String(on));
        b.tabIndex = on || (i < 0 && k === 0) ? 0 : -1;
      });
    }
    return { setChapters: setChapters, setActive: setActive, getChapters: function () { return chapters; } };
  }

  // ---------------------------------------------------------------- #238 Status page with uptime bars
  function createHealth(root, options) {
    options = options || {};
    root = typeof root === 'string' ? document.querySelector(root) : root;
    var list = root.querySelector('.u238-ls');
    var summaryEl = root.querySelector('#healthSummary') || document.querySelector('#healthSummary');
    var checkedEl = root.querySelector('#healthChecked') || document.querySelector('#healthChecked');
    var refreshBtn = root.querySelector('#healthRefresh') || document.querySelector('#healthRefresh');
    var tooltip = el('<div class="u238-tt" role="tooltip"></div>');
    root.appendChild(tooltip);
    var services = [];
    var rows = [];
    var current = { hoverRow: null, hoverDay: null };
    var tooltipTimer = null;
    var onRefresh = options.onRefresh || null;

    function dayLabel(daysAgo) {
      if (daysAgo === 0) return '今天';
      return daysAgo + ' 天前';
    }
    function incidentFor(service, daysAgo) {
      var list = service.incidents || [];
      for (var i = 0; i < list.length; i++) if (list[i].daysAgo === daysAgo) return list[i];
      return null;
    }
    function showTooltip(row, dayIdx, dayValue) {
      current.hoverRow = row;
      current.hoverDay = dayIdx;
      var daysAgo = 29 - dayValue;
      var inc = incidentFor(row.service, daysAgo);
      var line1 = document.createElement('b');
      line1.textContent = dayLabel(daysAgo);
      var line2 = document.createElement('span');
      line2.textContent = inc ? (inc.label + ' · ' + inc.durationMin + ' 分钟 · 已恢复') : ('可用率 ' + row.service.uptime + ' · 无故障');
      tooltip.textContent = '';
      tooltip.appendChild(line1);
      tooltip.appendChild(line2);
      var rootRect = root.getBoundingClientRect();
      var barsRect = row.bar.getBoundingClientRect();
      var barW = barsRect.width;
      var gap = 2;
      var cell = (barW - gap * 29) / 30;
      var centerX = barsRect.left - rootRect.left + (dayValue * (cell + gap)) + cell / 2;
      centerX = Math.max(66, Math.min(rootRect.width - 66, centerX));
      tooltip.style.left = centerX + 'px';
      tooltip.style.top = (barsRect.top - rootRect.top - 8) + 'px';
      tooltip.classList.add('is-on');
      row.bars.forEach(function (b, i) { b.classList.toggle('is-hl', i !== dayValue); });
    }
    function hideTooltip(row) {
      tooltip.classList.remove('is-on');
      if (row) row.bars.forEach(function (b) { b.classList.remove('is-hl'); });
      current.hoverRow = null;
      current.hoverDay = null;
    }
    function bindRow(row, service) {
      var bars = row.container;
      bars.addEventListener('pointermove', function (e) {
        var r = bars.getBoundingClientRect();
        var idx = Math.max(0, Math.min(29, Math.floor((e.clientX - r.left) / r.width * 30)));
        showTooltip(row, idx, idx);
      });
      bars.addEventListener('pointerover', function (e) {
        var r = bars.getBoundingClientRect();
        var idx = Math.max(0, Math.min(29, Math.floor((e.clientX - r.left) / r.width * 30)));
        showTooltip(row, idx, idx);
      });
      bars.addEventListener('pointerleave', function () { hideTooltip(row); });
      bars.addEventListener('focus', function () {
        if (current.hoverRow !== row) showTooltip(row, 29, 29);
      });
      bars.addEventListener('blur', function () { hideTooltip(row); });
      bars.addEventListener('keydown', function (e) {
        var day = current.hoverDay == null ? 29 : current.hoverDay;
        var next = day;
        if (e.key === 'ArrowLeft') next = Math.max(0, day - 1);
        else if (e.key === 'ArrowRight') next = Math.min(29, day + 1);
        else if (e.key === 'Home') next = 0;
        else if (e.key === 'End') next = 29;
        else return;
        e.preventDefault();
        showTooltip(row, next, next);
      });
    }
    function build() {
      list.innerHTML = '';
      rows = [];
      tooltip.classList.remove('is-on');
      services.forEach(function (s, si) {
        var inc = s.incidents || [];
        var hn = nextId('u238h');
        var item = el('<div class="u238-it" data-state="' + (s.status || 'ok') + '">' +
          '<div class="u238-tp">' +
          '<button type="button" class="u238-nm" aria-expanded="false" aria-controls="' + hn + '">' +
          '<svg viewBox="0 0 9 9" aria-hidden="true"><path d="M3 1.5l3 3-3 3" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>' +
          '<span>' + s.name + '</span></button>' +
          '<span class="u238-desc">' + (s.desc || '') + '</span>' +
          '<span class="u238-state"><i aria-hidden="true"></i>' + (s.stateLabel || '正常') + '</span>' +
          '<em>' + s.uptime + '</em></div>' +
          '<div class="u238-bar" tabindex="0" role="group" aria-label="' + s.name + '最近 30 天可用率，左右方向键查看每日状态"></div>' +
          '<div class="u238-ax"><span>30 天前</span><span class="u238-checked">最近检查 ' + (s.lastCheck || '—') + '</span><span>今天</span></div>' +
          '<div class="u238-hx" id="' + hn + '"><div></div></div>' +
          '</div>');
        list.appendChild(item);
        var barCont = item.querySelector('.u238-bar');
        var row = {
          service: s, container: item, bar: barCont, bars: [], nameBtn: null,
          barEls: [], expanded: false
        };
        for (var d = 0; d < 30; d++) {
          var b = document.createElement('i');
          var daysAgo = 29 - d;
          var hit = incidentFor(s, daysAgo);
          if (hit) b.className = (hit.severity === 'error' || (hit.durationMin || 0) > 30) ? 'e' : 'w';
          b.style.transitionDelay = (reduced() ? 0 : (d * 0.018 + si * 0.06)) + 's';
          b.title = '';
          barCont.appendChild(b);
          row.bars.push(b);
        }
        bindRow(row, s);
        var nameBtn = item.querySelector('.u238-nm');
        row.nameBtn = nameBtn;
        var hx = item.querySelector('.u238-hx > div');
        if (!inc.length) {
          var p0 = document.createElement('p');
          p0.className = 'ok';
          var i0 = document.createElement('i');
          var s0 = document.createElement('span');
          s0.textContent = '近 30 天无故障记录';
          p0.appendChild(i0);
          p0.appendChild(s0);
          hx.appendChild(p0);
        } else {
          inc.slice().sort(function (a, b2) { return b2.daysAgo - a.daysAgo; }).forEach(function (x) {
            var p = document.createElement('p');
            p.className = x.severity === 'error' ? 'error' : 'warn';
            var i = document.createElement('i');
            var span = document.createElement('span');
            span.textContent = dayLabel(x.daysAgo) + ' · ' + x.label + '（' + x.durationMin + ' 分钟）';
            var small = document.createElement('small');
            small.textContent = x.resolved === false ? '处理中' : '已恢复';
            p.appendChild(i); p.appendChild(span); p.appendChild(small);
            hx.appendChild(p);
          });
        }
        nameBtn.addEventListener('click', function () {
          row.expanded = !row.expanded;
          item.classList.toggle('is-open', row.expanded);
          nameBtn.setAttribute('aria-expanded', String(row.expanded));
        });
        rows.push(row);
      });
    }
    function setState(data) {
      if (!data) return;
      services = data.services || [];
      if (summaryEl) summaryEl.textContent = data.summary || '';
      if (checkedEl) checkedEl.textContent = data.headerNote || '';
      build();
    }
    function staggerBars() {
      root.classList.remove('is-in');
      void root.offsetWidth;
      if (reduced()) {
        Array.prototype.forEach.call(root.querySelectorAll('.u238-bar i'), function (b) { b.style.transitionDelay = '0s'; });
      }
      // 等待一帧让移除生效，再展开条形成长
      requestAnimationFrame(function () { root.classList.add('is-in'); });
    }
    function openService(id) {
      var row = rows.filter(function (r) { return r.service.id === id; })[0];
      if (!row) return;
      if (!row.expanded) {
        row.expanded = true;
        row.container.classList.add('is-open');
        row.nameBtn.setAttribute('aria-expanded', 'true');
      }
      try { row.container.scrollIntoView({ block: 'nearest', behavior: reduced() ? 'auto' : 'smooth' }); } catch (e) {}
    }
    if (refreshBtn) {
      refreshBtn.addEventListener('click', function () {
        if (!onRefresh || refreshBtn.disabled) return;
        refreshBtn.disabled = true;
        var oldText = refreshBtn.textContent;
        refreshBtn.textContent = '检查中…';
        Promise.resolve()
          .then(function () { return onRefresh(); })
          .then(function (data) {
            if (data) setState(data);
            staggerBars();
          })
          .catch(function () {})
          .then(function () {
            refreshBtn.disabled = false;
            refreshBtn.textContent = oldText;
          });
      });
    }
    return {
      setState: setState,
      staggerBars: staggerBars,
      openService: openService,
      getServices: function () { return services; }
    };
  }

  window.ROVE_LUCIAN = {
    createTabs: createTabs,
    createBell: createBell,
    createCloudSync: createCloudSync,
    createThemeSwitch: createThemeSwitch,
    createChapters: createChapters,
    createHealth: createHealth
  };
})();
