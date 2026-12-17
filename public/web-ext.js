/* ============================================================
   红旗LINK 网页版 · 浏览器增强（demo 入口 / 轻提示 / 文件模式引导）
   ============================================================ */
(function () {
  'use strict';

  function $(id) { return document.getElementById(id); }

  /* ---------- 网页版轻提示 ---------- */
  var wToastEl = null, wToastTimer = 0;
  function webToast(msg) {
    if (!msg) return;
    if (!wToastEl) {
      wToastEl = document.createElement('div');
      wToastEl.id = 'web-toast';
      wToastEl.className = 'web-toast';
      document.body.appendChild(wToastEl);
    }
    wToastEl.textContent = String(msg);
    wToastEl.classList.add('show');
    clearTimeout(wToastTimer);
    wToastTimer = setTimeout(function () { wToastEl.classList.remove('show'); }, 2400);
  }
  window.__webToast = webToast;
  if (window.HQWeb) window.HQWeb.toast = webToast;

  /* ---------- 体验模式入口 ---------- */
  function bindDemo() {
    var demo = $('lnk-demo');
    if (demo && !demo.__bound) {
      demo.__bound = true;
      demo.addEventListener('click', function (e) {
        e.preventDefault();
        try { localStorage.removeItem('hqweb_demo_return'); } catch (err) {}
        if (window.HQ && window.HQ.enterDemo) window.HQ.enterDemo();
      });
    }
    var imp = $('lnk-import');
    if (imp) imp.title = '粘贴另一设备（网页版 / 安卓版）的同步码，快速恢复登录态';
  }

  function showFileHint() {
    if (location.protocol !== 'file:' && location.protocol !== 'content:') return;
    if (window.HQWeb && window.HQWeb.isDemo()) return;
    var err = $('login-err');
    if (err && !err.textContent) {
      err.style.fontSize = '12px';
      err.style.fontWeight = '500';
      err.textContent = '当前是以本地文件方式打开：在线登录需先双击「启动网页版.bat」并访问 http://localhost:8787；也可以直接点下方「体验模式」预览全部功能。';
    }
  }

  function init() {
    bindDemo();
    showFileHint();
    if (window.__HQ_PUBLISHED__) {
      try {
        var d = $('lnk-demo');
        if (d && d.parentNode && !$('pub-hint')) {
          var hint = document.createElement('div');
          hint.id = 'pub-hint';
          hint.style.cssText = 'margin:8px auto 0;text-align:center;font-size:11.5px;line-height:1.6;color:#93a1b8;max-width:320px';
          hint.textContent = '真车数据与控车：云端中转已接入，直接登录或导入登录态即可使用，无需电脑开机；「体验模式」可免登录预览全部功能';
          d.parentNode.insertBefore(hint, d.nextSibling);
        }
      } catch (e) {}
    }
    /* 网页版：禁用双指缩放页面（桌面端 Ctrl+滚轮不拦截） */
    document.addEventListener('gesturestart', function (e) { e.preventDefault(); }, { passive: false });
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();