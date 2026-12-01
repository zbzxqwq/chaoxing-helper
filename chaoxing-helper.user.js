// ==UserScript==
// @name         学习通网课助手（倍速 / 自动播放 / 自动跳节 / PPT自动下滑 / 防离开）
// @namespace    yg.cx.helper
// @version      1.4.0
// @description  网页版学习通：深层 iframe 接管视频、自定义倍速并锁死防止被改回 1×、暂停后自动续播、播完自动跳下一节、PPT/文档自动下滑翻页、未完成提示自动确定、伪装页面常驻可见（可切标签页/最小化）
// @author       YG
// @match        *://*.chaoxing.com/*
// @match        *://*.chaoxing.cn/*
// @match        *://*.xueyinonline.com/*
// @match        *://*.edu.cn/*
// @grant        none
// @run-at       document-start
// ==/UserScript==

(function () {
  'use strict';

  /* ============================================================
   * 0. 基础环境
   * ============================================================ */
  var MSG = '__CX_HELPER__';
  var STORE_KEY = 'CX_HELPER_CFG_V1';
  var IS_TOP = (function () { try { return window.top === window.self; } catch (e) { return false; } })();

  var DEFAULT_CFG = {
    speed: 1.5,          // 默认倍速
    mute: false,         // 静音
    lockSpeed: true,     // 锁定倍速：播放器把 rate 改回去时自动纠正
    hardLock: true,      // 强力锁定：拦截播放器对 playbackRate 的写入（学习通播放器会强改回 1×）
    autoResume: true,    // 暂停后自动继续播放
    autoNext: true,      // 视频/PPT 结束后自动跳下一节
    pptAuto: true,       // PPT / 文档自动下滑 + 翻页
    pptInterval: 2500,   // 每次下滑间隔（毫秒）
    pptStep: 0.9,        // 每次下滑 = 可视高度 * 该倍数
    confirmPopups: true, // 「还有任务点未完成，是否继续」自动点确定
    antiLeave: true,     // 防离开检测：伪装成页面始终可见且聚焦（切标签页 / 最小化继续计时）
    keepAlive: true,     // 后台保活：Worker 心跳 + 媒体事件双路触发，防止后台计时器被降频
    debug: false         // 控制台调试日志
  };

  var cfg = Object.assign({}, DEFAULT_CFG);
  var ui = null;
  var jumping = false;

  try {
    var rawCfg = localStorage.getItem(STORE_KEY);
    if (rawCfg) Object.assign(cfg, JSON.parse(rawCfg) || {});
  } catch (e) { /* 某些 iframe 禁止 storage，忽略 */ }

  function saveCfg() {
    try { localStorage.setItem(STORE_KEY, JSON.stringify(cfg)); } catch (e) { /* ignore */ }
  }

  function log() {
    if (!cfg.debug) return;
    var args = [].slice.call(arguments);
    try {
      console.log.apply(console, ['%c[学习通助手]', 'color:#3a8dff;font-weight:600'].concat(args));
    } catch (e) { /* ignore */ }
  }

  function num(n) {
    var v = Number(n);
    return isFinite(v) ? String(Number(v.toFixed(2))) : '1';
  }

  function fmtTime(s) {
    s = Math.max(0, Math.floor(Number(s) || 0));
    var m = Math.floor(s / 60);
    var x = s % 60;
    return m + ':' + (x < 10 ? '0' : '') + x;
  }

  function isVisible(el) {
    if (!el || !el.getBoundingClientRect) return false;
    var r = el.getBoundingClientRect();
    if (r.width < 14 || r.height < 14) return false;
    var cs = null;
    try { cs = getComputedStyle(el); } catch (e) { return true; }
    if (!cs) return true;
    if (cs.display === 'none' || cs.visibility === 'hidden') return false;
    if (Number(cs.opacity) === 0) return false;
    return true;
  }

  /* ============================================================
   * 1. 跨 frame 消息（视频/PPT 在 iframe 里，配置和事件都靠它传）
   * ============================================================ */
  function makeMsg(payload) {
    return Object.assign({ __CX_HELPER__: true }, payload);
  }

  // 向上：给 parent / top
  function postUp(payload) {
    var d = makeMsg(payload);
    var targets = [];
    try { if (window.parent && window.parent !== window) targets.push(window.parent); } catch (e) { /* ignore */ }
    try {
      if (window.top && window.top !== window && window.top !== window.parent) targets.push(window.top);
    } catch (e) { /* ignore */ }
    for (var i = 0; i < targets.length; i++) {
      try { targets[i].postMessage(d, '*'); } catch (e) { /* ignore */ }
    }
  }

  // 向下：给所有子 iframe
  function postChildren(payload) {
    var d = makeMsg(payload);
    var frames;
    try { frames = [].slice.call(document.querySelectorAll('iframe, frame')); } catch (e) { return; }
    for (var i = 0; i < frames.length; i++) {
      try {
        if (frames[i].contentWindow) frames[i].contentWindow.postMessage(d, '*');
      } catch (e) { /* ignore */ }
    }
  }

  window.addEventListener('message', function (ev) {
    var d = ev && ev.data;
    if (!d || d.__CX_HELPER__ !== true) return;

    if (d.type === 'cfg') {
      // 顶层是唯一配置源：绝不接受任何子框架回传的配置，否则会把倍速覆盖回默认的 1×
      if (IS_TOP) {
        postChildren({ type: 'cfg', cfg: cfg });
        return;
      }
      var oldSpeed = cfg.speed;
      var oldMute = cfg.mute;
      Object.assign(cfg, d.cfg || {});
      // 逐层向下同步，保证嵌套 iframe 也拿到配置
      postChildren({ type: 'cfg', cfg: cfg });
      applySpeed(oldSpeed !== cfg.speed || oldMute !== cfg.mute);
      if (ui && ui.paint) ui.paint();

    } else if (d.type === 'getCfg') {
      // 只有顶层回答配置请求；中间层只继续向下转发，避免把默认值当成配置回传
      if (IS_TOP) postUp({ type: 'cfg', cfg: cfg });
      postChildren({ type: 'cfg', cfg: cfg });

    } else if (d.type === 'videoDone') {
      if (cfg.autoNext && IS_TOP) {
        if (pptBlocked()) { log('PPT 任务点未完成，忽略跳转请求'); return; }
        scheduleNext(500);
      }
    }
  }, false);

  /* ============================================================
   * 2. 视频：倍速 / 静音 / 播完检测
   * ============================================================ */
  var lastStatusText = '';

  function setStatus(t) {
    lastStatusText = t;
    if (ui && ui.status) ui.status(t);
  }

  // 收集所有 video：本层 + shadow DOM + 同源子框架（学习通是 #iframe → card 页 → 视频 iframe 三层嵌套）
  var lastDeepScan = 0;

  function allVideos() {
    var out = [];
    var seen = [];

    function add(root) {
      var list;
      try { list = root.querySelectorAll('video'); } catch (e) { return; }
      for (var i = 0; i < list.length; i++) {
        if (seen.indexOf(list[i]) < 0) { seen.push(list[i]); out.push(list[i]); }
      }
    }

    function walk(doc, depth) {
      if (!doc || depth > 6) return;
      add(doc);
      if (out.length) return;

      // shadow DOM（节流：3 秒最多扫一次，大 DOM 跳过）
      var now = Date.now();
      if (now - lastDeepScan > 3000) {
        lastDeepScan = now;
        var all;
        try { all = doc.querySelectorAll('*'); } catch (e) { all = []; }
        if (all.length <= 4000) {
          for (var i = 0; i < all.length; i++) {
            if (all[i].shadowRoot) {
              add(all[i].shadowRoot);
              if (out.length) return;
            }
          }
        }
      }

      // 递归进同源 iframe
      var frames;
      try { frames = doc.querySelectorAll('iframe, frame'); } catch (e) { return; }
      for (var j = 0; j < frames.length; j++) {
        var cd = null;
        try { cd = frames[j].contentDocument; } catch (e) { cd = null; }
        if (cd) {
          walk(cd, depth + 1);
          if (out.length) return;
        }
      }
    }

    walk(document, 0);
    return out;
  }

  var boundVideos = [];

  // 强力锁定：把 video.playbackRate 定义成「只认脚本目标值」的属性。
  // 实测学习通播放器会在 timeupdate 里把 rate 写回 1×，普通赋值无效，必须拦掉这类写入。
  function hardLockRate(v) {
    if (v.__cxHardLocked) return;
    var proto = null;
    try { proto = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, 'playbackRate'); } catch (e) { proto = null; }
    if (!proto || !proto.set) return;

    var real = v.playbackRate || 1;
    v.__cxTargetRate = cfg.speed;

    try {
      Object.defineProperty(v, 'playbackRate', {
        configurable: true,
        get: function () { return real; },
        set: function (x) {
          // 只接受与脚本目标一致的写入，播放器想改回 1× 的写入直接丢弃
          if (x === v.__cxTargetRate) {
            real = x;
            proto.set.call(v, x);
          }
        }
      });
      v.__cxHardLocked = true;
    } catch (e) {
      log('倍速锁定失败：' + (e && e.message));
    }
  }

  function setRate(v, r) {
    if (!v) return;
    v.__cxTargetRate = r;
    try { v.playbackRate = r; } catch (e) { /* ignore */ }
  }

  function ensurePlay(v) {
    if (!v || !v.paused || v.ended) return;
    try {
      var p = v.play();
      if (p && p.catch) {
        p.catch(function () {
          // 带声音的自动播放被浏览器策略拦下 → 静音后再试
          try {
            v.__cxForceMuted = true;
            v.muted = true;
            var q = v.play();
            if (q && q.catch) q.catch(function () { /* ignore */ });
          } catch (e) { /* ignore */ }
        });
      }
    } catch (e) { /* ignore */ }
  }

  function bindVideo(v) {
    if (!v || v.__cxBound) return;
    try { v.__cxBound = true; } catch (e) { return; }
    boundVideos.push(v);
    log('绑定视频', v.id || '(无 id)', v.currentSrc || v.src || '(src 未知)');

    if (cfg.hardLock) hardLockRate(v);
    setRate(v, cfg.speed);
    try { v.muted = !!cfg.mute; } catch (e) { /* ignore */ }
    ensurePlay(v);

    v.addEventListener('ended', function () {
      v.__cxEnded = true;
      onVideoEnd(v, 'ended');
    });

    // 暂停后自动续播
    v.addEventListener('pause', function () {
      if (!cfg.autoResume || v.ended) return;
      setTimeout(function () {
        if (!cfg.autoResume || v.ended) return;
        if (v.paused) ensurePlay(v);
      }, 600);
    });

    v.addEventListener('timeupdate', function () {
      if (cfg.lockSpeed && Math.abs(v.playbackRate - cfg.speed) > 0.001) setRate(v, cfg.speed);
      if (v.duration > 0 && v.duration - v.currentTime <= 1.2 && !v.paused) {
        onVideoEnd(v, 'near-end');
      }
    });

    v.addEventListener('ratechange', function () {
      if (!cfg.lockSpeed) return;
      var now = Date.now();
      if (now - (v.__cxRateAt || 0) < 250) return;  // 防止和播放器互相打架造成死循环
      v.__cxRateAt = now;
      if (Math.abs(v.playbackRate - cfg.speed) > 0.001) setRate(v, cfg.speed);
    });
  }

  function applySpeed(force) {
    var vs = allVideos();
    for (var i = 0; i < vs.length; i++) {
      var v = vs[i];
      bindVideo(v);
      if (force || cfg.lockSpeed) {
        if (Math.abs(v.playbackRate - cfg.speed) > 0.001) setRate(v, cfg.speed);
      }
      if (!v.__cxForceMuted && v.muted !== !!cfg.mute) {
        try { v.muted = !!cfg.mute; } catch (e) { /* ignore */ }
      }
    }
    return vs.length;
  }

  // 300ms 高频维护：播放器一旦重置倍速立刻按回去（比 1 秒的主循环快得多）
  setInterval(function () {
    if (!cfg.lockSpeed) return;
    for (var i = boundVideos.length - 1; i >= 0; i--) {
      var v = boundVideos[i];
      if (!v || !v.isConnected) { boundVideos.splice(i, 1); continue; }
      if (Math.abs(v.playbackRate - cfg.speed) > 0.001) {
        try { setRate(v, cfg.speed); } catch (e) { /* ignore */ }
      }
    }
  }, 300);

  function anyPlaying() {
    var vs = allVideos();
    for (var i = 0; i < vs.length; i++) {
      var v = vs[i];
      try {
        if (!v.paused && !v.ended && v.currentTime > 0.5 && (!v.duration || v.currentTime < v.duration - 1)) return true;
      } catch (e) { /* ignore */ }
    }
    return false;
  }

  function onVideoEnd(v, why) {
    if (!cfg.autoNext) return;
    if (v.__cxHandled) return;
    v.__cxHandled = true;
    log('视频结束(' + why + ')，等待播放器切换…');
    setStatus('视频已播完，准备跳转');

    // 等 4 秒：让「任务点已完成」弹窗出现、也让同章其它视频有机会自动接上
    setTimeout(function () {
      if (anyPlaying()) {
        log('还有视频在播放，取消本次跳转');
        v.__cxHandled = false;
        return;
      }
      // 页面已经切到同章的 PPT/文档任务点：交给 PPT 逻辑判断，这里不能跳走
      if (isPptPage() || (IS_TOP && isPptActive())) {
        log('已切到 PPT/文档任务点，取消视频触发的跳转');
        return;
      }
      requestNext(300);
    }, 4000);
  }

  var pptBlockAt = 0;

  // PPT/文档任务点没被标记完成之前，顶层不允许跳到下一节
  function pptBlocked() {
    if (!IS_TOP) return false;
    if (!isPptActive()) { pptBlockAt = 0; return false; }
    if (taskDoneMark()) { pptBlockAt = 0; return false; }
    if (!pptBlockAt) pptBlockAt = Date.now();
    // 最多等 3 分钟，超时后放行，避免真卡死
    if (Date.now() - pptBlockAt > 180000) { pptBlockAt = 0; return false; }
    return true;
  }

  function requestNext(delay) {
    if (!cfg.autoNext) return;
    if (IS_TOP) {
      if (pptBlocked()) {
        setStatus('PPT 任务点未完成，暂不跳转');
        log('PPT 任务点未完成，暂不跳转');
        return;
      }
      scheduleNext(delay || 500);
    } else {
      postUp({ type: 'videoDone' });
    }
  }

  /* ============================================================
   * 3. 章节跳转
   * ============================================================ */
  var CHAPTER_SELECTORS = [
    '#coursetree .posCatalog_select',
    '.posCatalog_select',
    '.posCatalog_level .posCatalog_select',
    '#mainid .posCatalog_select',
    '.catalog_points .posCatalog_select',
    '#chapterList .chapter_item',
    '#chapterList .item',
    '.chapter_item',
    '[onclick*="getTeacherAjax"]',
    '[onclick*="goChapter"]',
    '.catalog .catalog-item'
  ];

  // 章节容器（class 含 firstLayer，如「1 安全知识」）点了只会展开/收起，不会切换到具体小节
  function isNavigable(n) {
    if (!n) return false;
    var cls = String(n.className || '');
    if (/firstLayer/i.test(cls)) return false;
    return true;
  }

  function chapterNodes() {
    // 优先取真正的章节节点：学习通里是 id="cur<chapterId>"，点它才会切内容
    var content = [];
    try {
      content = [].slice.call(document.querySelectorAll('.posCatalog_select[id^="cur"], .chapter_item[id^="cur"]'));
    } catch (e) { content = []; }
    content = content.filter(function (n) { return n.getClientRects().length > 0; });
    if (content.length >= 2) return content;

    var best = [];
    for (var i = 0; i < CHAPTER_SELECTORS.length; i++) {
      var list = [];
      try { list = [].slice.call(document.querySelectorAll(CHAPTER_SELECTORS[i])); } catch (e) { continue; }
      if (list.length > best.length) best = list;
    }
    var uniq = [];
    for (var j = 0; j < best.length; j++) {
      if (uniq.indexOf(best[j]) < 0) uniq.push(best[j]);
    }
    var vis = uniq.filter(function (n) { return n.getClientRects().length > 0 && isNavigable(n); });
    return vis.length ? vis : uniq;
  }

  function hasCatalog() {
    try { return chapterNodes().length >= 2; } catch (e) { return false; }
  }

  function currentChapterId() {
    var cid = '';
    try {
      var q = new URLSearchParams(location.search);
      cid = q.get('chapterId') || q.get('chapterid') || q.get('chapterID') || '';
    } catch (e) { /* ignore */ }
    if (!cid && !IS_TOP) {
      try {
        var u = new URL(window.top.location.href);
        cid = u.searchParams.get('chapterId') || u.searchParams.get('chapterid') || '';
      } catch (e) { /* 跨域，取不到就算了 */ }
    }
    return cid;
  }

  function currentIndex(nodes) {
    var cid = currentChapterId();
    for (var i = 0; i < nodes.length; i++) {
      var n = nodes[i];
      var cls = ' ' + (n.className || '') + ' ';
      if (/ posCatalog_active | currents | active | current /i.test(cls)) return i;
      if (n.getAttribute && n.getAttribute('aria-current')) return i;
      if (n.querySelector) {
        try {
          if (n.querySelector('.posCatalog_active, .active, .currents')) return i;
        } catch (e) { /* ignore */ }
      }
      if (cid) {
        if (n.id === 'cur' + cid) return i;
        if (n.getAttribute && n.getAttribute('data-chapterid') === cid) return i;
        if (n.getAttribute && n.getAttribute('chapterid') === cid) return i;
      }
    }
    return -1;
  }

  function nextChapter() {
    if (jumping) return false;
    var nodes = chapterNodes();
    if (!nodes.length) { log('未找到章节列表'); return false; }

    var i = currentIndex(nodes);
    if (i < 0) {
      // 定位不到当前节：退而求其次找第一个「未完成」任务点；再找不到就停手，避免在目录里乱跳
      var found = -1;
      for (var k = 0; k < nodes.length; k++) {
        var txt = ((nodes[k].className || '') + ' ' + (nodes[k].getAttribute && nodes[k].getAttribute('title') || '') + ' ' + (nodes[k].textContent || '').slice(0, 60));
        if (/unfinish|notfinish|未完成/.test(txt)) { found = k; break; }
      }
      if (found < 0) {
        setStatus('未定位到当前章节，请手动点一次目录');
        log('未定位到当前章节，暂停自动跳转');
        return false;
      }
      i = found - 1;
    }

    var next = null;
    var nextIdx = -1;
    for (var j = i + 1; j < nodes.length; j++) {
      if (isNavigable(nodes[j])) { next = nodes[j]; nextIdx = j; break; }
    }
    if (!next) {
      setStatus('已经是最后一节');
      log('已经是最后一节');
      return false;
    }

    var clickTarget = null;
    try {
      clickTarget = next.querySelector('[onclick]') || next.querySelector('a') || next.querySelector('.posCatalog_name') || next;
    } catch (e) { clickTarget = next; }

    var label = (next.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 24);
    setStatus('跳转下一节：' + (label || '(未命名)'));
    log('跳转下一节', label, next.id);

    jumping = true;
    try { clickTarget.click(); } catch (e) {
      try { next.click(); } catch (e2) { /* ignore */ }
    }
    // 学习通切章是 ajax，耗时 1~3 秒，这里只做冷却，不做二次跳转（否则会连跳好几节）
    setTimeout(function () { jumping = false; }, 6000);
    return true;
  }

  function scheduleNext(delay) {
    setTimeout(function () {
      if (jumping || !cfg.autoNext) return;
      nextChapter();
    }, delay || 500);
  }

  /* ============================================================
   * 4. PPT / 文档：自动下滑 + 翻页
   * ============================================================ */
  var pptBottomCount = 0;
  var pptEndAt = 0;
  var pptWaitDone = false;
  var pptWaitAt = 0;

  // 学习通把「任务点已完成」的标记放在播放器/阅读器里，有时在顶层，这里两处都查
  function taskDoneMark() {
    function check(doc) {
      if (!doc) return false;
      var sels = ['.ans-jobfinishtip', '#jobfinishtip', '.icon_Blue', '.jobFinish', '.finishTip', '.ans-jobfinish', '.jobfinishtip'];
      for (var i = 0; i < sels.length; i++) {
        var el = null;
        try { el = doc.querySelector(sels[i]); } catch (e) { continue; }
        if (el && isVisible(el)) return true;
      }
      var t = '';
      try { t = doc.body ? doc.body.innerText : ''; } catch (e) { t = ''; }
      if (/任务点已完成|任务点已看完|视频已看完|阅读已完成/.test(t)) return true;
      return false;
    }
    if (check(document)) return true;
    try {
      if (window.top && window.top !== window && window.top.document && window.top.document !== document) {
        if (check(window.top.document)) return true;
      }
    } catch (e) { /* 跨域忽略 */ }
    return false;
  }

  // 顶层视角：课程主框架里当前放的是不是 PPT/文档任务点（有 video 就不算）
  function isPptActive() {
    var f = null;
    try { f = document.getElementById('iframe') || document.getElementById('ifram'); } catch (e) { return false; }
    if (!f) return false;
    var d = null;
    try { d = f.contentDocument; } catch (e) { return false; }
    if (!d) return false;
    try { if (d.querySelector('video')) return false; } catch (e) { /* ignore */ }

    var found = false;
    (function walk(doc, depth) {
      if (!doc || depth > 4 || found) return;
      try {
        var imgs = doc.querySelectorAll('img, canvas');
        for (var i = 0; i < imgs.length; i++) {
          var r = imgs[i].getBoundingClientRect();
          if (r.width > 400 && r.height > 300) { found = true; return; }
        }
      } catch (e) { /* ignore */ }
      var frames;
      try { frames = doc.querySelectorAll('iframe'); } catch (e) { return; }
      for (var j = 0; j < frames.length; j++) {
        var cd = null;
        try { cd = frames[j].contentDocument; } catch (e) { cd = null; }
        if (cd) walk(cd, depth + 1);
      }
    })(d, 1);
    return found;
  }

  function isPptPage() {
    if (document.querySelector('video')) return false;              // 有视频就是视频页
    var u = location.href;
    if (/\/(ppt|office|doc|document|pdf)\b/i.test(u)) return true;
    if (IS_TOP && hasCatalog()) return false;                       // 课程主页只负责跳章，不碰文档

    // 有大图 / canvas 基本就是文档预览页（学习通 ppt、office 模块都是图/画布渲染）
    try {
      var medias = document.querySelectorAll('img, canvas');
      for (var i = 0; i < medias.length; i++) {
        var r = medias[i].getBoundingClientRect();
        if (r.width > 300 && r.height > 200) return true;
      }
    } catch (e) { /* ignore */ }

    var c = ['#panView', '#imgWrap', '.pptplayer', '.ppt-player', '#viewerContainer', '.pdfViewer', '#pdf-container', '.ans-attach-online', '#docContent', '.docContent'];
    for (var j = 0; j < c.length; j++) {
      var el = null;
      try { el = document.querySelector(c[j]); } catch (e) { continue; }
      if (el && isVisible(el)) return true;
    }
    return false;
  }

  function findScroller() {
    var sels = [
      '#panView', '#imgWrap', '#content', '#reader', '.reader', '#mainContainer',
      '#viewerContainer', '.pdfViewer', '.pdf-container', '.scroll-container',
      '.layui-layer-content', '#pdfContainer', '.docContent', '#docContent',
      '.ans-attach-online'
    ];
    for (var i = 0; i < sels.length; i++) {
      var list = [];
      try { list = document.querySelectorAll(sels[i]); } catch (e) { continue; }
      for (var j = 0; j < list.length; j++) {
        var el = list[j];
        if (!isVisible(el)) continue;
        var oy = '';
        try { oy = getComputedStyle(el).overflowY; } catch (e) { /* ignore */ }
        if ((oy === 'auto' || oy === 'scroll' || oy === 'overlay') && el.scrollHeight - el.clientHeight > 40) return el;
      }
    }
    var de = document.scrollingElement || document.documentElement;
    if (de && de.scrollHeight - de.clientHeight > 80) return de;

    // 兜底：全页找最大的可滚动块（学习通文档预览器的容器 class 经常改版）
    var all;
    try { all = document.body ? document.body.querySelectorAll('div, section, main, article') : []; } catch (e) { all = []; }
    var best = null;
    var bestDelta = 120;
    for (var k = 0; k < all.length; k++) {
      var node = all[k];
      if (!isVisible(node)) continue;
      var delta = node.scrollHeight - node.clientHeight;
      if (delta <= bestDelta) continue;
      var cs = null;
      try { cs = getComputedStyle(node); } catch (e) { continue; }
      if (cs && /auto|scroll|overlay/.test(cs.overflowY)) { bestDelta = delta; best = node; }
    }
    return best;
  }

  function turnPage() {
    var btnSels = [
      '#next', '.next', '.nextPage', '#nextBtn', '.next-btn', '.nextpage',
      '[title="下一页"]', '[title="下一张"]', '[title="下页"]', '[aria-label="下一页"]'
    ];
    for (var i = 0; i < btnSels.length; i++) {
      var el = null;
      try { el = document.querySelector(btnSels[i]); } catch (e) { continue; }
      if (el && isVisible(el)) {
        try { el.click(); log('PPT 翻页（按钮 ' + btnSels[i] + '）'); return true; } catch (e) { /* ignore */ }
      }
    }

    // 文本按钮兜底
    var clickable = [];
    try { clickable = [].slice.call(document.querySelectorAll('a,button,div[onclick],span[onclick]')); } catch (e) { clickable = []; }
    for (var k = 0; k < clickable.length; k++) {
      var t = (clickable[k].textContent || '').replace(/\s+/g, '');
      if (/^(下一页|下页|下一张|Next)$/i.test(t) && isVisible(clickable[k])) {
        try { clickable[k].click(); log('PPT 翻页（文本）'); return true; } catch (e) { /* ignore */ }
      }
    }

    // class / id 里带 next、arrow-right 的纯图标按钮（阅读器最常见）
    var byAttr = [];
    try {
      byAttr = [].slice.call(document.querySelectorAll('[class*="next"],[id*="next"],[class*="Next"],[id*="Next"],[class*="arrow-right"],[class*="right-arrow"]'));
    } catch (e) { byAttr = []; }
    for (var q = 0; q < byAttr.length; q++) {
      var el2 = byAttr[q];
      if (!isVisible(el2)) continue;
      var tt = (el2.textContent || '').replace(/\s+/g, '');
      if (tt && !/下一页|下页|下一张|next/i.test(tt)) continue;
      try { el2.click(); log('PPT 翻页（next 元素）'); return true; } catch (e) { /* ignore */ }
    }

    // 点大图右下角：学习通文档预览器的翻页箭头是纯图标、没有语义类名
    var big = null;
    var area = 0;
    try {
      var ms = document.querySelectorAll('img, canvas');
      for (var z = 0; z < ms.length; z++) {
        var mr = ms[z].getBoundingClientRect();
        var a2 = mr.width * mr.height;
        if (a2 > area) { area = a2; big = ms[z]; }
      }
    } catch (e) { /* ignore */ }
    if (big && area > 50000) {
      var br = big.getBoundingClientRect();
      var px = Math.min(window.innerWidth - 10, br.right - 26);
      var py = Math.min(window.innerHeight - 10, br.bottom - 22);
      var hit = null;
      try { hit = document.elementFromPoint(px, py); } catch (e) { hit = null; }
      if (hit) {
        try { hit.click(); log('PPT 翻页（点右下角）'); return true; } catch (e) { /* ignore */ }
      }
    }

    // 键盘兜底：很多 H5 播放器监听方向键/空格
    var target = (document.activeElement && document.activeElement !== document.body) ? document.activeElement : document.body;
    if (target) {
      var tries = [
        { key: 'ArrowRight', code: 'ArrowRight', keyCode: 39 },
        { key: 'PageDown', code: 'PageDown', keyCode: 34 },
        { key: ' ', code: 'Space', keyCode: 32 }
      ];
      for (var m = 0; m < tries.length; m++) {
        try {
          var ev = new KeyboardEvent('keydown', {
            key: tries[m].key,
            code: tries[m].code,
            keyCode: tries[m].keyCode,
            which: tries[m].keyCode,
            bubbles: true,
            cancelable: true
          });
          target.dispatchEvent(ev);
        } catch (e) { /* ignore */ }
      }
      log('PPT 翻页（键盘兜底）');
    }
    // 键盘只是尝试，不算「翻页成功」，否则会被当成一直能翻而永远不结束
    return false;
  }

  function pptTick() {
    if (!cfg.pptAuto) return;
    if (!isPptPage()) return;

    var sc = findScroller();

    if (sc) {
      var maxTop = sc.scrollHeight - sc.clientHeight;
      var atBottom = sc.scrollTop >= maxTop - 12;
      if (maxTop > 40 && !atBottom) {
        pptBottomCount = 0;
        var delta = Math.max(80, Math.round(sc.clientHeight * cfg.pptStep));
        var before = sc.scrollTop;

        if (sc.__cxNoSmooth) {
          sc.scrollTop = Math.min(maxTop, before + delta);
        } else {
          try { sc.scrollBy({ top: delta, behavior: 'smooth' }); }
          catch (e) { sc.scrollTop = Math.min(maxTop, before + delta); }
          // 平滑滚动没生效（无渲染帧 / 被样式禁用）时，下次改用直接赋值
          setTimeout(function () {
            if (Math.abs(sc.scrollTop - before) < 2) sc.__cxNoSmooth = true;
          }, 700);
        }

        var pct = Math.round((sc.scrollTop + sc.clientHeight) / sc.scrollHeight * 100);
        setStatus('PPT 下滑中 ' + pct + '%');
        return;
      }
    }

    // 滚到底（或本身不能滚）→ 翻页
    pptBottomCount++;

    // 每次 tick 都试着翻一页；翻成功就清零重来
    var turned = turnPage();
    if (turned === true) {
      pptBottomCount = 0;
      pptWaitDone = false;
      setStatus('PPT 翻页');
      return;
    }

    // 连续翻不动时先多等几轮（页面可能正在加载下一页图），再确认是不是真到末尾
    if (pptBottomCount < 6) return;
    pptBottomCount = 0;

    // 真到末尾也不立刻跳：先等学习通把「任务点」标记为完成
    if (taskDoneMark()) {
      pptWaitDone = false;
      setStatus('任务点已完成，跳下一节');
      log('任务点已完成，跳下一节');
      if (cfg.autoNext) requestNext(600);
      return;
    }

    if (!pptWaitDone) {
      pptWaitDone = true;
      pptWaitAt = Date.now();
      setStatus('PPT 已到末尾，等任务点完成…');
      log('PPT 到末尾，等待任务点完成标记');
      return;
    }

    // 等够 3 分钟还没完成：停手，不跳，避免把没看完的章节跳过去
    if (Date.now() - pptWaitAt > 180000) {
      pptWaitDone = false;
      setStatus('任务点未完成，已停止自动跳转');
      log('等 3 分钟仍未见完成标记，停止跳转');
    }
  }

  /* ============================================================
   * 5. 弹窗自动确认
   * ============================================================ */
  function confirmPopups() {
    var btnSel = '.layui-layer-btn a, .layui-layer-btn0, .conform, .popbtn a, .dialog-btn, .ans-jobfinishtip a, .layui-layer-dialog a';
    var btns = [];
    try { btns = [].slice.call(document.querySelectorAll(btnSel)); } catch (e) { return; }

    for (var i = 0; i < btns.length; i++) {
      var b = btns[i];
      var t = (b.textContent || '').replace(/\s+/g, '');
      if (!/^(确定|继续|是|好的|知道了|我知道了|继续学习)/.test(t)) continue;
      if (!isVisible(b)) continue;
      var layer = null;
      try { layer = b.closest('.layui-layer, .dialog, .popup, .modal, .layui-layer-dialog'); } catch (e) { layer = null; }
      if (!layer) continue;
      var ctx = layer.textContent || '';
      if (!/未完成|继续|任务点|确认|提示/.test(ctx)) continue;
      try { b.click(); log('自动确认弹窗：' + t); } catch (e) { /* ignore */ }
      break;
    }
  }

  /* ============================================================
   * 5.5 防离开 / 最小化：让页面永远「可见且聚焦」
   *
   * 学习通（以及它套的那层播放器）判断「你离开了」基本只有三条路：
   *   A. 读 document.hidden / document.visibilityState / document.hasFocus()
   *   B. 监听 visibilitychange / blur / pagehide 事件
   *   C. 内联 onblur / onvisibilitychange 属性
   * 三条全部伪装掉，切标签页、最小化窗口、切到别的程序都不会被判离开，
   * 视频也不会被播放器自己暂停（万一被暂停，autoResume 会立刻接回来）。
   * 逐个同源 iframe realm 都打一遍补丁，播放器在自己的 document 里读也骗得过。
   * ============================================================ */
  var SHIELD_EVENTS = {
    visibilitychange: 1,
    webkitvisibilitychange: 1,
    mozvisibilitychange: 1,
    msvisibilitychange: 1,
    pagehide: 1,
    freeze: 1
  };
  var SHIELD_DOC_PROPS = [
    'hidden', 'webkitHidden', 'mozHidden',
    'visibilityState', 'webkitVisibilityState', 'mozVisibilityState'
  ];
  var SHIELD_HANDLER_PROPS = [
    'onvisibilitychange', 'onwebkitvisibilitychange', 'onmozvisibilitychange',
    'onblur', 'onfocusout', 'onpagehide', 'onfreeze'
  ];

  function stopLeaveEvent(e) {
    try { e.stopImmediatePropagation(); } catch (x) { /* ignore */ }
    try { e.stopPropagation(); } catch (x) { /* ignore */ }
  }

  function defFake(proto, name, value) {
    if (!proto) return;
    try {
      if (typeof value === 'function') {
        Object.defineProperty(proto, name, { configurable: true, get: value, set: function () {} });
      } else {
        Object.defineProperty(proto, name, { configurable: true, get: function () { return value; }, set: function () {} });
      }
    } catch (e) { /* 内建属性不可配置时放弃，事件层兜底 */ }
  }

  function shieldRealm(win, depth) {
    if (!win || depth > 6) return;
    var doc = null;
    try { doc = win.document; } catch (e) { return; }
    if (!doc) return;

    // 用 document 而不是 window 做「已打补丁」的标记：
    // iframe 同源重载时 window 代理不变、内层 global 会被换掉，按 window 记会漏打。
    var already = false;
    try { already = doc.__cxShielded === true; } catch (e) { already = false; }

    if (!already) {
      try { doc.__cxShielded = true; } catch (e) { /* ignore */ }
      patchRealm(win, doc);
    }

    // 子框架每轮都重新扫一遍：iframe 会陆续创建，也可能整页重载换掉 realm
    var frames = [];
    try { frames = [].slice.call(doc.querySelectorAll('iframe, frame')); } catch (e) { frames = []; }
    for (var f = 0; f < frames.length; f++) {
      var cw = null;
      try { cw = frames[f].contentWindow; } catch (e) { cw = null; }
      if (cw) shieldRealm(cw, depth + 1);
    }
  }

  function patchRealm(win, doc) {
    var docProto = null;
    var winProto = null;
    var etProto = null;
    try { docProto = win.Document && win.Document.prototype; } catch (e) { docProto = null; }
    try { winProto = win.Window && win.Window.prototype; } catch (e) { winProto = null; }
    try { etProto = win.EventTarget && win.EventTarget.prototype; } catch (e) { etProto = null; }

    // A) 属性层：hidden 恒 false、visibilityState 恒 visible、hasFocus() 恒 true
    for (var i = 0; i < SHIELD_DOC_PROPS.length; i++) {
      var p = SHIELD_DOC_PROPS[i];
      defFake(docProto, p, /State$/.test(p) ? 'visible' : false);
    }
    defFake(docProto, 'hasFocus', function () { return function () { return true; }; });

    // C) 内联事件属性：读取永远拿到 null，赋值被吞掉。
    //    注意 onblur / onvisibilitychange 在 Chrome 里是挂在 window / document **实例自身**的
    //    访问器（Window.prototype 上查不到），所以实例和原型都要打。
    var handlerHosts = [docProto, winProto, doc, win];
    for (var h = 0; h < SHIELD_HANDLER_PROPS.length; h++) {
      for (var hh = 0; hh < handlerHosts.length; hh++) defFake(handlerHosts[hh], SHIELD_HANDLER_PROPS[h], null);
    }

    // B) 事件层：先用自己的捕获监听掐掉已经挂上的，再把后续注册直接拒掉
    var origAdd = null;
    try { origAdd = etProto && etProto.addEventListener; } catch (e) { origAdd = null; }

    if (origAdd) {
      var captureStop = function (e) {
        // 只掐「窗口/文档整体失焦」，输入框自己的 blur 照常工作
        if (e && e.type === 'blur' && e.target !== win && e.target !== doc) return;
        stopLeaveEvent(e);
      };
      var docEvents = ['visibilitychange', 'webkitvisibilitychange', 'mozvisibilitychange', 'msvisibilitychange', 'pagehide', 'freeze'];
      // 关键：挂在 window 的捕获阶段。visibilitychange 的 target 是 document，
      // 事件路径是 window(捕获) → document(目标)，挂在 document 上只能和播放器
      // 的监听按注册顺序排队（播放器注册得更早，就会先跑到），挂在 window 才能稳抢先。
      var captureHosts = [win, doc];
      for (var h2 = 0; h2 < captureHosts.length; h2++) {
        var host = captureHosts[h2];
        try { origAdd.call(host, 'blur', captureStop, true); } catch (e) { /* ignore */ }
        for (var d = 0; d < docEvents.length; d++) {
          try { origAdd.call(host, docEvents[d], captureStop, true); } catch (e) { /* ignore */ }
        }
      }

      if (etProto && !etProto.__cxShielded) {
        try {
          etProto.addEventListener = function (type, fn, opt) {
            if (typeof type === 'string' && SHIELD_EVENTS[type.toLowerCase()] === 1) {
              log('拦截离开检测监听：' + type);
              return;
            }
            return origAdd.call(this, type, fn, opt);
          };
          etProto.__cxShielded = true;
        } catch (e) { log('事件拦截失败：' + (e && e.message)); }
      }
    }
  }

  function shieldAll() {
    shieldRealm(window, 0);
  }

  // 心跳线程：后台标签页里 Chrome 会把 setInterval 降到 1 次/分钟，
  // 单独开个 Worker 打点，主线程被降频时也能把倍速按回去。
  var heartbeat = null;
  function startHeartbeat() {
    if (heartbeat || !cfg.keepAlive) return;
    try {
      var src = 'var t=null;onmessage=function(){if(t)clearInterval(t);t=setInterval(function(){postMessage(1)},1000)};postMessage(1);';
      var url = URL.createObjectURL(new Blob([src], { type: 'text/javascript' }));
      heartbeat = new Worker(url);
      heartbeat.onmessage = function () { safe(backgroundTick); };
      log('后台心跳线程已启动');
    } catch (e) {
      heartbeat = null;
      log('后台心跳线程启动失败（页面 CSP 限制？）：' + (e && e.message));
    }
  }

  // 空闲检测兜底：长时间无操作时补一个 mousemove，避免被判「挂机不管」
  var pulseAt = 0;
  function activityPulse() {
    if (!cfg.antiLeave) return;
    var now = Date.now();
    if (now - pulseAt < 20000) return;
    pulseAt = now;
    if (!anyPlaying()) return;
    try {
      var ev = new MouseEvent('mousemove', { bubbles: true, cancelable: true, clientX: 12, clientY: 12, view: window });
      (document.body || document.documentElement).dispatchEvent(ev);
    } catch (e) { /* ignore */ }
  }

  function backgroundTick() {
    applySpeed(false);
    if (cfg.confirmPopups) confirmPopups();
    if (cfg.antiLeave) shieldAll();
  }

  /* ============================================================
   * 6. 界面面板（只在顶层窗口创建）
   * ============================================================ */
  var CSS_TEXT = [
    '#cx-helper{position:fixed;top:14px;right:14px;z-index:2147483646;font:13px/1.55 -apple-system,BlinkMacSystemFont,"Segoe UI","Microsoft YaHei",sans-serif;color:#e6e8ee;-webkit-user-select:none;user-select:none}',
    '#cx-helper *{box-sizing:border-box;margin:0;padding:0}',
    '#cx-helper .cx-ball{width:46px;height:46px;border-radius:50%;background:linear-gradient(140deg,#3a8dff,#0b5cd5);box-shadow:0 6px 18px rgba(0,0,0,.35);display:flex;align-items:center;justify-content:center;font-size:17px;font-weight:700;color:#fff;cursor:pointer;transition:transform .15s}',
    '#cx-helper .cx-ball:hover{transform:scale(1.06)}',
    '#cx-helper .cx-panel{display:none;width:298px;margin-top:10px;padding:12px 12px 10px;background:rgba(22,24,29,.97);border:1px solid rgba(255,255,255,.09);border-radius:12px;box-shadow:0 12px 34px rgba(0,0,0,.5)}',
    '#cx-helper.cx-open .cx-panel{display:block}',
    '#cx-helper .cx-head{display:flex;align-items:center;justify-content:space-between;margin-bottom:10px;font-size:14px;font-weight:600}',
    '#cx-helper .cx-head small{font-weight:400;color:#8a90a0;font-size:11px}',
    '#cx-helper .cx-row{display:flex;align-items:center;gap:8px;margin:8px 0}',
    '#cx-helper .cx-row>label{width:58px;color:#a9b0c0;font-size:12px;flex:none}',
    '#cx-helper input[type=range]{flex:1;height:4px;-webkit-appearance:none;appearance:none;background:#333845;border-radius:3px;outline:none}',
    '#cx-helper input[type=range]::-webkit-slider-thumb{-webkit-appearance:none;width:14px;height:14px;border-radius:50%;background:#3a8dff;cursor:pointer;border:2px solid #0e1015}',
    '#cx-helper .cx-val{width:48px;text-align:right;color:#4fc3f7;font-weight:600;flex:none}',
    '#cx-helper .cx-quick{display:grid;grid-template-columns:repeat(4,1fr);gap:5px;margin:6px 0 10px}',
    '#cx-helper .cx-quick button{padding:5px 0;font-size:12px;color:#c7cddb;background:#242832;border:1px solid #333a48;border-radius:6px;cursor:pointer}',
    '#cx-helper .cx-quick button:hover{background:#2f3542;color:#fff}',
    '#cx-helper .cx-check{display:flex;align-items:center;gap:7px;margin:7px 0;font-size:12.5px;color:#c2c8d6;cursor:pointer}',
    '#cx-helper .cx-check input{width:14px;height:14px;accent-color:#3a8dff;cursor:pointer;flex:none}',
    '#cx-helper .cx-status{margin-top:10px;padding-top:8px;border-top:1px solid rgba(255,255,255,.07);font-size:11.5px;color:#8b93a5;word-break:break-all;line-height:1.45}',
    '#cx-helper input[type=number]{width:76px;padding:3px 6px;background:#20242c;border:1px solid #333a48;border-radius:5px;color:#dfe4ee;font-size:12px}'
  ].join('\n');

  var PANEL_HTML = [
    '<style>' + '__CSS__' + '</style>',
    '<div class="cx-ball" title="学习通助手（点我展开）">速</div>',
    '<div class="cx-panel">',
    '  <div class="cx-head"><span>学习通助手</span><small>Alt+↑/↓ 调速</small></div>',
    '  <div class="cx-row"><label>倍速</label><input id="cx-speed" type="range" min="0.5" max="16" step="0.25"><span class="cx-val" id="cx-speed-val">1.5×</span></div>',
    '  <div class="cx-quick">',
    '    <button data-sp="1">1×</button><button data-sp="1.25">1.25×</button><button data-sp="1.5">1.5×</button><button data-sp="2">2×</button>',
    '    <button data-sp="3">3×</button><button data-sp="4">4×</button><button data-sp="8">8×</button><button data-sp="16">16×</button>',
    '  </div>',
    '  <label class="cx-check"><input type="checkbox" id="cx-mute">静音播放</label>',
    '  <label class="cx-check"><input type="checkbox" id="cx-lock">锁定倍速（被改回 1× 时自动纠正）</label>',
    '  <label class="cx-check"><input type="checkbox" id="cx-hard">强力倍速锁（拦截播放器改回 1×）</label>',
    '  <label class="cx-check"><input type="checkbox" id="cx-resume">自动播放（暂停后自动继续）</label>',
    '  <label class="cx-check"><input type="checkbox" id="cx-next">视频播完自动跳下一节</label>',
    '  <label class="cx-check"><input type="checkbox" id="cx-ppt">PPT / 文档自动下滑翻页</label>',
    '  <label class="cx-check"><input type="checkbox" id="cx-confirm">未完成提示自动点确定</label>',
    '  <label class="cx-check"><input type="checkbox" id="cx-anti">防离开 / 最小化检测（后台照常计时）</label>',
    '  <div class="cx-row"><label>下滑间隔</label><input id="cx-pptint" type="number" min="500" max="30000" step="500"><span style="color:#8b93a5;font-size:12px">毫秒</span></div>',
    '  <div class="cx-status" id="cx-status">就绪</div>',
    '</div>'
  ].join('\n');

  function mountUI() {
    if (!IS_TOP) return;
    if (document.getElementById('cx-helper')) return;

    var root = document.createElement('div');
    root.id = 'cx-helper';
    root.innerHTML = PANEL_HTML.replace('__CSS__', CSS_TEXT);
    (document.body || document.documentElement).appendChild(root);

    function $(s) { return root.querySelector(s); }

    var speedEl = $('#cx-speed');
    var speedVal = $('#cx-speed-val');
    var statusEl = $('#cx-status');

    function paint() {
      speedEl.value = String(cfg.speed);
      speedVal.textContent = num(cfg.speed) + '×';
      $('#cx-mute').checked = !!cfg.mute;
      $('#cx-lock').checked = !!cfg.lockSpeed;
      $('#cx-hard').checked = !!cfg.hardLock;
      $('#cx-resume').checked = !!cfg.autoResume;
      $('#cx-next').checked = !!cfg.autoNext;
      $('#cx-ppt').checked = !!cfg.pptAuto;
      $('#cx-confirm').checked = !!cfg.confirmPopups;
      $('#cx-anti').checked = !!cfg.antiLeave;
      $('#cx-pptint').value = String(cfg.pptInterval);
    }

    function commit() {
      saveCfg();
      postChildren({ type: 'cfg', cfg: cfg });
      // 已经绑定过的 video 也要跟着改（切换强力锁 / 改倍速）
      for (var i = 0; i < boundVideos.length; i++) {
        var v = boundVideos[i];
        if (!v || !v.isConnected) continue;
        if (cfg.hardLock) hardLockRate(v);
        try { setRate(v, cfg.speed); } catch (e) { /* ignore */ }
        if (v.paused && cfg.autoResume) ensurePlay(v);
      }
      applySpeed(true);
      // 刚打开「防离开」时立刻上伪装，不用等下一轮循环
      if (cfg.antiLeave) { safe(shieldAll); startHeartbeat(); }
    }

    root.querySelector('.cx-ball').addEventListener('click', function () {
      root.classList.toggle('cx-open');
      paint();
    });

    speedEl.addEventListener('input', function () {
      cfg.speed = Math.max(0.5, Math.min(16, Number(speedEl.value) || 1));
      speedVal.textContent = num(cfg.speed) + '×';
      commit();
    });

    var quickBtns = root.querySelectorAll('.cx-quick button');
    for (var i = 0; i < quickBtns.length; i++) {
      (function (b) {
        b.addEventListener('click', function () {
          cfg.speed = Number(b.getAttribute('data-sp')) || 1;
          paint();
          commit();
        });
      })(quickBtns[i]);
    }

    $('#cx-mute').addEventListener('change', function (e) { cfg.mute = e.target.checked; commit(); });
    $('#cx-lock').addEventListener('change', function (e) { cfg.lockSpeed = e.target.checked; commit(); });
    $('#cx-hard').addEventListener('change', function (e) { cfg.hardLock = e.target.checked; commit(); });
    $('#cx-resume').addEventListener('change', function (e) { cfg.autoResume = e.target.checked; commit(); });
    $('#cx-next').addEventListener('change', function (e) { cfg.autoNext = e.target.checked; commit(); });
    $('#cx-ppt').addEventListener('change', function (e) { cfg.pptAuto = e.target.checked; commit(); });
    $('#cx-confirm').addEventListener('change', function (e) { cfg.confirmPopups = e.target.checked; commit(); });
    $('#cx-anti').addEventListener('change', function (e) { cfg.antiLeave = e.target.checked; commit(); });

    $('#cx-pptint').addEventListener('change', function (e) {
      var v = Number(e.target.value);
      if (!isFinite(v) || v < 500) v = 500;
      if (v > 30000) v = 30000;
      cfg.pptInterval = v;
      paint();
      commit();
    });

    document.addEventListener('keydown', function (e) {
      if (!e.altKey) return;
      var tag = (e.target && e.target.tagName || '').toUpperCase();
      if (tag === 'INPUT' || tag === 'TEXTAREA') return;
      var s = cfg.speed;
      if (e.key === 'ArrowUp') s = Math.min(16, s + 0.25);
      else if (e.key === 'ArrowDown') s = Math.max(0.5, s - 0.25);
      else return;
      e.preventDefault();
      cfg.speed = Number(s.toFixed(2));
      paint();
      commit();
    }, true);

    ui = {
      paint: paint,
      status: function (t) { statusEl.textContent = t; }
    };

    paint();
    log('面板已挂载');
  }

  /* ============================================================
   * 7. 状态刷新 & 主循环
   * ============================================================ */
  function refreshStatus() {
    if (!ui || !ui.status) return;
    var vs = [];
    try { vs = allVideos(); } catch (e) { vs = []; }
    var v = vs[0];

    if (v && v.duration) {
      var real = v.playbackRate;
      var tag = v.__cxHardLocked ? '（已锁死）' : '';
      ui.status('视频 ' + fmtTime(v.currentTime) + ' / ' + fmtTime(v.duration) +
        ' · ' + (v.paused ? '已暂停' : '播放中') + ' · 实际 ' + num(real) + '×' + tag +
        (cfg.antiLeave ? ' · 已伪装可见' : ''));
    } else if (v) {
      ui.status('已接管视频元素（等待加载）· 目标 ' + num(cfg.speed) + '×');
    } else if (hasCatalog()) {
      ui.status('未找到视频元素 · 章节 ' + chapterNodes().length + ' 项 · 目标 ' + num(cfg.speed) + '×');
    } else {
      ui.status('运行中（视频/PPT 在子框架内同样生效）· 目标 ' + num(cfg.speed) + '×');
    }
  }

  function safe(fn) {
    try { fn(); } catch (e) { log('异常：' + (e && e.message)); }
  }

  var tickN = 0;
  var pptLastRun = 0;

  function loop() {
    tickN++;

    safe(function () { applySpeed(false); });

    // 每轮都补一遍伪装：新冒出来的 iframe realm 也能被覆盖
    if (cfg.antiLeave) {
      safe(shieldAll);
      safe(activityPulse);
    }

    if (IS_TOP) {
      if (tickN % 3 === 0) postChildren({ type: 'cfg', cfg: cfg });
      if (tickN % 2 === 0) refreshStatus();
    } else if (tickN <= 3) {
      postUp({ type: 'getCfg' });
    }

    if (cfg.confirmPopups) safe(confirmPopups);

    if (cfg.pptAuto) {
      var now = Date.now();
      if (now - pptLastRun >= cfg.pptInterval) {
        pptLastRun = now;
        safe(pptTick);
      }
    }
  }

  /* ============================================================
   * 8. 启动
   * ============================================================ */
  function boot() {
    if (cfg.antiLeave) { safe(shieldAll); startHeartbeat(); }
    if (IS_TOP) {
      safe(mountUI);
    } else {
      postUp({ type: 'getCfg' });
    }
    setInterval(loop, 1000);
    loop();
    log('已注入：', location.href, IS_TOP ? '(顶层)' : '(子框架)');
  }

  /* 关键：document-start 阶段就先把「离开检测」拆掉，
   * 抢在页面自己的播放器脚本注册 visibilitychange / blur 之前上补丁，
   * 否则那些监听已经进了事件表，事后无法逐个清掉。 */
  if (cfg.antiLeave) {
    try { shieldAll(); } catch (e) { /* ignore */ }
    try { startHeartbeat(); } catch (e) { /* ignore */ }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot, { once: true });
  } else {
    boot();
  }
})();