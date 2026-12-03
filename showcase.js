/* ==========================================================================
   Design System Showcase — 交互
   全部原生实现，无第三方依赖。
   ========================================================================== */
(function () {
  'use strict';

  var root = document.documentElement;
  var $ = function (sel, ctx) { return (ctx || document).querySelector(sel); };
  var $$ = function (sel, ctx) { return Array.prototype.slice.call((ctx || document).querySelectorAll(sel)); };
  var reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  /* ---------- 1. 外观：跟随系统 + 手动覆盖 ---------- */
  var THEME_KEY = 'hvm-showcase-theme';
  var SKIN_KEY = 'hvm-showcase-skin';

  function applyTheme(theme) {
    root.setAttribute('data-theme', theme);
    var btn = $('#themeBtn');
    if (btn) {
      btn.innerHTML = '<svg><use href="#' + (theme === 'dark' ? 'i-sun' : 'i-moon') + '"/></svg>';
      btn.setAttribute('aria-label', theme === 'dark' ? '切换到浅色外观' : '切换到深色外观');
      btn.setAttribute('title', btn.getAttribute('aria-label'));
    }
  }

  var savedTheme = null;
  try { savedTheme = localStorage.getItem(THEME_KEY); } catch (e) { /* 隐私模式 */ }
  var prefersDark = window.matchMedia('(prefers-color-scheme: dark)').matches;
  applyTheme(savedTheme || (prefersDark ? 'dark' : 'light'));

  $('#themeBtn').addEventListener('click', function () {
    var next = root.getAttribute('data-theme') === 'dark' ? 'light' : 'dark';
    applyTheme(next);
    try { localStorage.setItem(THEME_KEY, next); } catch (e) { /* noop */ }
    syncAllThumbs();
  });

  /* ---------- 2. 优化前 / 优化后 ---------- */
  function applySkin(skin) {
    root.setAttribute('data-skin', skin);
    $$('#skinSwitch button').forEach(function (b) {
      b.setAttribute('aria-selected', String(b.dataset.skin === skin));
    });
    try { localStorage.setItem(SKIN_KEY, skin); } catch (e) { /* noop */ }
    syncAllThumbs();
  }

  $$('#skinSwitch button').forEach(function (b) {
    b.addEventListener('click', function () { applySkin(b.dataset.skin); });
  });

  var savedSkin = null;
  try { savedSkin = localStorage.getItem(SKIN_KEY); } catch (e) { /* noop */ }
  if (savedSkin === 'before' || savedSkin === 'after') applySkin(savedSkin);

  // 允许用链接直接分享某个状态：?skin=before&theme=dark
  var qs = new URLSearchParams(location.search);
  var qSkin = qs.get('skin');
  var qTheme = qs.get('theme');
  if (qSkin === 'before' || qSkin === 'after') applySkin(qSkin);
  if (qTheme === 'dark' || qTheme === 'light') { applyTheme(qTheme); syncAllThumbs(); }

  /* ---------- 3. 分段控件滑块 ---------- */
  function syncThumb(seg) {
    var thumb = $('.segmented__thumb', seg);
    if (!thumb) return;
    var active = $('button[aria-selected="true"]', seg);
    if (!active) return;
    var segRect = seg.getBoundingClientRect();
    var rect = active.getBoundingClientRect();
    thumb.style.width = rect.width + 'px';
    thumb.style.transform = 'translateX(' + (rect.left - segRect.left - 2) + 'px)';
  }
  function syncAllThumbs() {
    $$('.segmented').forEach(syncThumb);
  }
  $$('.segmented').forEach(function (seg) {
    seg.addEventListener('click', function (e) {
      var btn = e.target.closest('button');
      if (!btn || btn.hasAttribute('aria-selected') === false) return;
      $$('button', seg).forEach(function (b) { b.setAttribute('aria-selected', String(b === btn)); });
      syncThumb(seg);
    });
  });
  requestAnimationFrame(syncAllThumbs);
  window.addEventListener('resize', syncAllThumbs);
  window.addEventListener('load', syncAllThumbs);

  /* ---------- 4. 开关 ---------- */
  $$('.switch').forEach(function (sw) {
    sw.addEventListener('click', function () {
      var on = sw.getAttribute('aria-checked') === 'true';
      sw.setAttribute('aria-checked', String(!on));
    });
  });

  /* ---------- 5. 浮层 ---------- */
  var scrim = $('#scrim');
  var openLayer = null;
  var lastFocus = null;

  function openOverlay(el) {
    if (!el) return;
    closeOverlay();
    lastFocus = document.activeElement;
    openLayer = el;
    scrim.setAttribute('data-open', 'true');
    el.setAttribute('data-open', 'true');
    // 焦点交给容器本身，避免打开瞬间给第一个按钮描上焦点环
    if (!el.hasAttribute('tabindex')) el.setAttribute('tabindex', '-1');
    el.focus({ preventScroll: true });
    document.body.style.overflow = 'hidden';
  }
  function closeOverlay() {
    if (!openLayer) return;
    openLayer.setAttribute('data-open', 'false');
    openLayer = null;
    scrim.setAttribute('data-open', 'false');
    document.body.style.overflow = '';
    if (lastFocus && lastFocus.focus) { lastFocus.focus({ preventScroll: true }); lastFocus = null; }
  }

  // 模态内 Tab 循环，不把焦点漏到背景
  document.addEventListener('keydown', function (e) {
    if (e.key !== 'Tab' || !openLayer) return;
    var items = Array.prototype.filter.call(
      openLayer.querySelectorAll('button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])'),
      function (n) { return !n.disabled && n.offsetParent !== null; }
    );
    if (!items.length) return;
    var first = items[0], last = items[items.length - 1];
    if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
    else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
  });

  scrim.addEventListener('click', closeOverlay);
  document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape') { closeOverlay(); closeMenu(); }
  });

  $$('[data-demo]').forEach(function (el) {
    el.addEventListener('click', function (e) {
      var kind = el.dataset.demo;
      if (kind === 'dialog') { e.stopPropagation(); openOverlay($('#dialogInfo')); }
      if (kind === 'alert') { e.stopPropagation(); openOverlay($('#dialogAlert')); }
      if (kind === 'sheet') { e.stopPropagation(); openOverlay($('#sheetDemo')); }
      if (kind === 'toast') { toast('已打开「' + (el.dataset.name || '版本') + '」'); }
    });
  });

  $$('[data-close]').forEach(function (el) {
    el.addEventListener('click', function () {
      var msg = el.dataset.toast;
      closeOverlay();
      if (msg) toast(msg);
    });
  });

  /* ---------- 6. 菜单 ---------- */
  var menuBtn = $('#menuBtn');
  var menuPop = $('#menuPop');
  function closeMenu() {
    if (!menuPop) return;
    menuPop.setAttribute('data-open', 'false');
    menuBtn.setAttribute('aria-expanded', 'false');
  }
  if (menuBtn) {
    menuBtn.addEventListener('click', function (e) {
      e.stopPropagation();
      var open = menuPop.getAttribute('data-open') === 'true';
      menuPop.setAttribute('data-open', String(!open));
      menuBtn.setAttribute('aria-expanded', String(!open));
    });
    document.addEventListener('click', function (e) {
      if (!menuPop.contains(e.target) && e.target !== menuBtn) closeMenu();
    });
    $$('.menu__item', menuPop).forEach(function (item) {
      item.addEventListener('click', function () {
        closeMenu();
        toast('已归档到「' + item.textContent.replace(/\d+$/, '').trim() + '」');
      });
    });
  }

  /* ---------- 7. Toast ---------- */
  var toastEl = $('#toast');
  var toastTimer = null;
  function toast(text) {
    if (!toastEl) return;
    $('#toastText').textContent = text;
    toastEl.setAttribute('data-open', 'true');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { toastEl.setAttribute('data-open', 'false'); }, 2200);
  }

  /* ---------- 8. 标签页 ---------- */
  var tabs = $('#tabs');
  if (tabs) {
    tabs.addEventListener('click', function (e) {
      var btn = e.target.closest('button[data-tab]');
      if (!btn) return;
      $$('button', tabs).forEach(function (b) { b.setAttribute('aria-selected', String(b === btn)); });
      $$('.tabpanel').forEach(function (p) { p.hidden = p.dataset.panel !== btn.dataset.tab; });
    });
  }

  /* ---------- 9. 折叠面板 ---------- */
  $$('.acc__item').forEach(function (item) {
    var btn = $('.acc__btn', item);
    btn.addEventListener('click', function () {
      item.setAttribute('data-open', item.getAttribute('data-open') === 'true' ? 'false' : 'true');
    });
  });

  /* ---------- 10. 滑块与步进 ---------- */
  var slider = $('.slider');
  if (slider) {
    var out = $('[data-slider-out]');
    var sync = function () {
      if (out) out.textContent = slider.value + '%';
      slider.style.background =
        'linear-gradient(90deg, var(--accent) ' + slider.value + '%, var(--fill-strong) ' + slider.value + '%)';
    };
    slider.addEventListener('input', sync);
    sync();
  }

  var stepperVal = $('[data-stepper]');
  if (stepperVal) {
    $$('[data-step]').forEach(function (b) {
      b.addEventListener('click', function () {
        var v = parseInt(stepperVal.textContent, 10) + parseInt(b.dataset.step, 10);
        stepperVal.textContent = Math.min(96, Math.max(6, v));
      });
    });
  }

  /* ---------- 11. 颜色复制 ---------- */
  $$('.swatch').forEach(function (sw) {
    sw.addEventListener('click', function () {
      var name = sw.dataset.copy;
      var value = getComputedStyle(root).getPropertyValue('--' + name).trim();
      var text = 'var(--' + name + ')  ·  ' + value;
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(text).then(function () {
          toast('已复制 ' + name);
        }).catch(function () { toast(name + '  ' + value); });
      } else {
        toast(name + '  ' + value);
      }
    });
  });

  /* ---------- 12. 按钮加载态 ---------- */
  $$('[data-loading]').forEach(function (btn) {
    btn.addEventListener('click', function () {
      if (btn.dataset.busy === '1') return;
      btn.dataset.busy = '1';
      var original = btn.textContent;
      btn.innerHTML = '<span class="btn__spinner"></span>处理中';
      setTimeout(function () {
        btn.textContent = original;
        btn.dataset.busy = '0';
        toast('已完成');
      }, 1400);
    });
  });

  /* ---------- 13. 导航高亮 ---------- */
  var sections = $$('main section[id]');
  var navLinks = $$('.nav__link');
  function syncNav() {
    var y = window.scrollY + 120;
    var current = sections[0];
    sections.forEach(function (s) { if (s.offsetTop <= y) current = s; });
    navLinks.forEach(function (l) {
      l.setAttribute('aria-current', String(current && l.dataset.nav === current.id));
    });
  }
  var navTicking = false;
  window.addEventListener('scroll', function () {
    if (navTicking) return;
    navTicking = true;
    requestAnimationFrame(function () { syncNav(); navTicking = false; });
  }, { passive: true });
  syncNav();

  /* ---------- 14. 提示气泡 / 平滑滚动 ---------- */
  $$('[data-nav]').forEach(function (b) {
    b.addEventListener('click', function () {
      var el = document.getElementById(b.dataset.nav);
      if (el) el.scrollIntoView({ behavior: reduceMotion ? 'auto' : 'smooth', block: 'start' });
    });
  });

  /* ---------- 15. 演示态直达（?demo=dialog|alert|sheet） ---------- */
  var qDemo = qs.get('demo');
  if (qDemo === 'dialog') openOverlay($('#dialogInfo'));
  if (qDemo === 'alert') openOverlay($('#dialogAlert'));
  if (qDemo === 'sheet') openOverlay($('#sheetDemo'));

  /* ---------- 16. 深链接定位（?y=1200 直接滚到该位置） ---------- */
  var deepY = Number(new URLSearchParams(location.search).get('y') || 0);
  if (deepY > 0) {
    document.documentElement.style.scrollBehavior = 'auto';
    var jump = function () { window.scrollTo(0, deepY); };
    [60, 300, 800, 1500].forEach(function (t) { setTimeout(jump, t); });
  }

  /* ---------- 17. 快捷键 ---------- */
  document.addEventListener('keydown', function (e) {
    if (e.key !== 'd' && e.key !== 'D') return;
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    if (/^(INPUT|TEXTAREA)$/.test(document.activeElement.tagName)) return;
    $('#themeBtn').click();
  });
})();
