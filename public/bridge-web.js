/* ============================================================
   红旗LINK 网页版 1.0.0 · Web 桥接层
   兼容 app.js 里 window.HQ 的全部原生方法签名：
   · 在线模式：经本机 server.mjs（mTLS 客户端证书 + 签名）直连红旗官方网关
   · 体验模式：内置演示数据，离线也能完整体验界面与控车交互
   ============================================================ */
(function () {
  'use strict';

  var VERSION = '1.0.0-cloud';
  var CLOUD_BASE = (window.__HQ_CLOUD_BASE__ || '').replace(/\/+$/, '');
  var DEFAULT_VIN = 'LFPH4ACP7L1B00001';
  var LS_SESS = 'hqweb_session_v1';
  var LS_DEMO = 'hqweb_demo';
  var LS_STATE = 'hqweb_demo_state_v1';
  var LS_NET = 'hqweb_net_v1';
  var fileMode = location.protocol === 'file:' || location.protocol === 'content:';

  /* ---------------- 手机联机配置（豆包在线页 ↔ 电脑端本机服务） ---------------- */
  function loadNet() {
    try { return JSON.parse(localStorage.getItem(LS_NET) || 'null'); } catch (e) { return null; }
  }
  function saveNet(n) {
    try { if (n) localStorage.setItem(LS_NET, JSON.stringify(n)); else localStorage.removeItem(LS_NET); } catch (e) {}
  }
  function parseNetCode(code) {
    if (!code) return null;
    var c = String(code).trim();
    function validUrl(u) {
      try {
        var x = new URL(u);
        if (!/^https?:$/.test(x.protocol)) return null;
        var h = x.hostname;
        if (!(h === 'localhost' || /^127\./.test(h) || /^192\.168\./.test(h) || /^10\./.test(h) || /^172\.(1[6-9]|2\d|3[01])\./.test(h) || /^[a-z0-9.-]+$/i.test(h))) return null;
        return x.origin;
      } catch (e) { return null; }
    }
    if (/^https?:\/\//i.test(c)) {
      var only = validUrl(c);
      return only ? { u: only, n: '电脑端' } : null;
    }
    if (c.indexOf('HQNET.') !== 0) return null;
    try {
      var o = JSON.parse(b64dec(c.substring(6).trim()));
      if (!o || !o.u) return null;
      var base = validUrl(String(o.u));
      if (!base) return null;
      return { u: base, n: o.n || '电脑端' };
    } catch (e) { return null; }
  }

  /* ---------------- 本地会话 ---------------- */
  function loadSess() {
    try { return JSON.parse(localStorage.getItem(LS_SESS) || '{}') || {}; } catch (e) { return {}; }
  }
  function saveSess(s) {
    try { localStorage.setItem(LS_SESS, JSON.stringify(s || {})); } catch (e) {}
  }
  function patchSess(patch) {
    var s = loadSess();
    for (var k in patch) if (Object.prototype.hasOwnProperty.call(patch, k)) s[k] = patch[k];
    saveSess(s);
    return s;
  }
function isDemo() {
    try { if (localStorage.getItem(LS_DEMO) === '1') return true; } catch (e) {}
    /* localStorage 不可用时（无痕 / 内嵌 WebView）回落到 URL 参数 */
    return /[?&]demo=1(&|$)/.test(location.search || '');
  }
  function reply(cbId, obj) {
    setTimeout(function () {
      try { window.__native(cbId, obj); } catch (e) {}
    }, 0);
  }
  function toast(msg) {
    try {
      if (window.__webToast) window.__webToast(msg);
      else if (window.HQWeb && window.HQWeb.toast) window.HQWeb.toast(msg);
    } catch (e) {}
  }

  /* 兼容旧版同步码的 UTF-8 Base64 */
  function b64enc(str) {
    return btoa(unescape(encodeURIComponent(str)));
  }
  function b64dec(b64) {
    return decodeURIComponent(escape(atob(b64)));
  }

  /* ---------------- 在线模式：本机 server.mjs API ---------------- */
  function api(path, opts) {
    opts = opts || {};
    return new Promise(function (resolve) {
      var published = !!window.__HQ_PUBLISHED__;
      var viaCloud = false;
      if (published && !fileMode) {
        /* 在线托管页：走自建云端中转（HTTPS + 有效证书 + CORS），无需电脑在线 */
        if (!CLOUD_BASE) { resolve({ ok: false, msg: '未配置云端中转地址（window.__HQ_CLOUD_BASE__）' }); return; }
        path = CLOUD_BASE + path;
        viaCloud = true;
      }
      if (fileMode) {
        resolve({ ok: false, msg: '当前以文件方式打开，未连接本机服务', offline: true });
        return;
      }
      var s = loadSess();
      var headers = { 'Content-Type': 'application/json' };
      if (s.token) headers['X-HQ-Token'] = s.token;
      if (s.aid) headers['X-HQ-Aid'] = s.aid;
      if (s.kcId) headers['X-HQ-Kcid'] = s.kcId;
      if (s.vin) headers['X-HQ-Vin'] = s.vin;
      if (s.phone) headers['X-HQ-Phone'] = s.phone;
      if (s.pin) headers['X-HQ-Pin'] = s.pin;
      var ctrl = (typeof AbortController !== 'undefined') ? new AbortController() : null;
      var timer = setTimeout(function () { try { ctrl && ctrl.abort(); } catch (e) {} }, opts.timeout || 22000);
      fetch(path, {
        method: opts.method || 'POST',
        headers: headers,
        body: opts.body ? JSON.stringify(opts.body) : undefined,
        signal: ctrl ? ctrl.signal : undefined,
        cache: 'no-store'
      }).then(function (r) {
        clearTimeout(timer);
        return r.text().then(function (t) {
          try { resolve(JSON.parse(t)); }
          catch (e) { resolve({ ok: false, msg: '本机服务返回异常（HTTP ' + r.status + '）' }); }
        });
      }).catch(function (e) {
        clearTimeout(timer);
        var aborted = e && e.name === 'AbortError';
        resolve({
          ok: false, offline: true,
          msg: aborted ? '请求超时，请稍后重试'
            : (viaCloud ? '云端中转连接失败：请检查手机网络后重试；若仍失败，请确认云端服务（NAS）在线'
              : (published ? '连接云端服务失败，请稍后重试' : '无法连接本机服务，请先运行「启动网页版.bat」'))
        });
      });
    });
  }

  /* ============================================================
     体验模式 · 本地演示数据
     ============================================================ */
  function defaultState() {
    return {
      locked: true, engine: false, ac: false,
      hostHeat: false, viceHeat: false, driverVent: false, passengerVent: false,
      mirrorHeat: false, trunk: false, window: false, sunroof: false, sunshade: false,
      mileage: 48632, oil: 62, oilL: 36.5, updated: Date.now()
    };
  }
  function loadState() {
    var st = null;
    try { st = JSON.parse(localStorage.getItem(LS_STATE) || 'null'); } catch (e) { st = null; }
    var d = defaultState();
    if (!st || typeof st !== 'object') return d;
    for (var k in d) if (typeof st[k] === typeof d[k]) d[k] = st[k];
    return d;
  }
  function saveState(st) {
    st.updated = Date.now();
    try { localStorage.setItem(LS_STATE, JSON.stringify(st)); } catch (e) {}
  }
  function bit(v) { return { val: v ? '1' : '0' }; }

  function demoSnapshotBody() {
    var st = loadState();
    /* 演示：里程随时间缓慢增长，下次刷新能看到变化 */
    var now = Date.now();
    if (st.updated && now - st.updated > 8000) {
      var add = Math.max(0, Math.min(3, Math.floor((now - st.updated) / 8000) * 0.02));
      st.mileage = Math.round((st.mileage + add) * 10) / 10;
      saveState(st);
    }
    var m = {};
    m.V015 = { val: String(st.mileage) };
    m.V001 = { val: String(st.battV || 12.4) };
    m.V176 = { val: String(st.oil) };
    m.V054 = { val: String(st.oilL) };
    m.V021 = { val: '240' }; m.V022 = { val: '238' }; m.V023 = { val: '242' }; m.V024 = { val: '239' };
    m.V537 = { val: '在线' };
    m.V003 = { val: '0' }; m.V004 = { val: '0' }; m.V005 = { val: '0' }; m.V006 = { val: '0' };
    m.V145 = { val: '0' }; m.V146 = { val: '0' }; m.V147 = { val: '0' }; m.V148 = { val: '0' };
    m.V149 = bit(st.sunroof);
    m.V002 = bit(st.trunk);
    m.V143 = bit(!st.locked); m.V173 = bit(!st.locked); m.V172 = bit(!st.locked); m.V174 = bit(!st.locked);
    m.P001 = bit(st.engine); m.V399 = bit(st.engine); m.V400 = bit(st.engine); m.V059 = bit(st.engine);
    m.V046 = bit(st.ac);
    m.V317 = bit(st.hostHeat); m.V316 = bit(st.viceHeat);
    m.V573 = bit(st.driverVent); m.V574 = bit(st.passengerVent);
    m.V504 = bit(st.mirrorHeat); m.V505 = bit(st.mirrorHeat);
    return JSON.stringify({
      code: 200, statusMessage: 'SUCCEED',
      result: { mapData: m, onlineTime: Date.now() - 1000 * 60 * 2 }
    });
  }

  function demoControl(op, type) {
    var st = loadState();
    var open = op === 'OPEN';
    if (type === 'LOCK') st.locked = op === 'LOCK';
    else if (type === 'TRUNK') st.trunk = open;
    else if (type === 'WINDOW') st.window = open;
    else if (type === 'SUNROOF') st.sunroof = open;
    else if (type === 'SUNSHADE_SWITCH') st.sunshade = open;
    else if (type === 'ENGINE') st.engine = open;
    else if (type === 'AC_CONTROL') st.ac = open;
    else if (type === 'RAPID_HEATING' || type === 'RAPID_COOLING') st.ac = true;
    else if (type === 'HOSTSEAT_HEAT') st.hostHeat = open;
    else if (type === 'VICESEAT_HEAT') st.viceHeat = open;
    else if (type === 'DRIVER_SEAT_VENTILATION') st.driverVent = open;
    else if (type === 'PASSENGER_SEAT_VENTILATION') st.passengerVent = open;
    else if (type === 'SEAT_CLOSE') { st.hostHeat = st.viceHeat = st.driverVent = st.passengerVent = false; }
    else if (type === 'EXTERNAL_REARVIEW_MIRROR_HEATING') st.mirrorHeat = open;
    saveState(st);
  }

  function demoDriveHistory() {
    return JSON.stringify({
      code: 200, statusMessage: 'SUCCEED',
      result: {
        score: 92.4,
        comment: '近 30 天驾驶平稳，急加速与急减速较少，平均油耗 7.8L，继续保持。',
        travelOdograph: 48632, travelNum: 1327, travelTime: 2145600,
        avgSpeed: 38.6, avgFuelConsumer: 7.8,
        rapidAccelerateNum: 12, rapidDecelerationNum: 9, sharpTurnNum: 6,
        exceedSpeedNum: 2, fatigueDrive: 0
      }
    });
  }
  function demoDriveSta() {
    var s = loadSess();
    var days = s.demoDays || 1268;
    return JSON.stringify({ code: 200, statusMessage: 'SUCCEED', data: { activeDays: days, totalMileage: loadState().mileage } });
  }
  function demoDriveSummary(period) {
    var map = {
      week: { travelOdograph: 186.4, travelNum: 14, travelTime: 13320, avgSpeed: 33.2, avgFuelConsumer: 7.6, rapidAccelerateNum: 1, rapidDecelerationNum: 1, sharpTurnNum: 0, exceedSpeedNum: 0, fatigueDrive: 0 },
      month: { travelOdograph: 742.8, travelNum: 52, travelTime: 53160, avgSpeed: 35.1, avgFuelConsumer: 7.7, rapidAccelerateNum: 4, rapidDecelerationNum: 3, sharpTurnNum: 2, exceedSpeedNum: 1, fatigueDrive: 0 },
      year: { travelOdograph: 9864.3, travelNum: 618, travelTime: 641880, avgSpeed: 37.4, avgFuelConsumer: 7.9, rapidAccelerateNum: 46, rapidDecelerationNum: 38, sharpTurnNum: 21, exceedSpeedNum: 7, fatigueDrive: 1 }
    };
    return JSON.stringify({ code: 200, statusMessage: 'SUCCEED', result: map[period] || map.week });
  }
  function round2(x) { return Math.round(x * 100) / 100; }
  function demoDriveList(page, pageSize) {
    page = Math.max(1, parseInt(page, 10) || 1);
    pageSize = Math.max(1, parseInt(pageSize, 10) || 10);
    var total = 26;
    var now = new Date();
    var day0 = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 8, 12, 0).getTime();
    var arr = [];
    for (var i = 0; i < total; i++) {
      var idx = (page - 1) * pageSize + i;
      if (idx >= total) break;
      var seed = idx * 37 + 11;
      var start = day0 - Math.floor(idx * 0.72) * 86400000 - (seed % 5) * 3600000 - (seed % 47) * 60000;
      if (idx === 0) start = day0 - (now.getTime() - day0 > 3 * 3600000 ? 0 : 86400000);
      var minutes = 18 + (seed % 42);
      if (idx === 0) {
        /* 最新一条：今天早上 08:12；若此刻还没到，则落在今天已发生的时段内 */
        var latest = Math.min(day0, now.getTime() - minutes * 60000 - 25 * 60000);
        start = Math.max(now.getTime() - 36 * 3600000, latest);
      }
      var end = Math.min(start + minutes * 60000 + (seed % 60) * 1000, now.getTime() - 60000);
      var km = round2(minutes * (0.52 + (seed % 17) / 40));
      var avg = round2(km / (minutes / 60));
      var high = round2(avg + 26 + (seed % 23));
      var fuel = round2(6.8 + (seed % 22) / 10);
      var score = 78 + (seed % 20);
      var rapidAcc = seed % 4 === 0 ? 1 : 0;
      var rapidDec = seed % 5 === 0 ? 1 : 0;
      var sharpTurn = seed % 6 === 0 ? 1 : 0;
      var exceed = seed % 9 === 0 ? 1 : 0;
      var startLng = 118.3225 + (seed % 13) / 1000, startLat = 31.6153 + (seed % 11) / 1000;
      var endLng = startLng + (0.012 + (seed % 9) / 1000), endLat = startLat + (0.006 + (seed % 7) / 1000);
      arr.push({
        id: 'DEMO' + (100000 + idx),
        startTime: start, endTime: end, travelTime: Math.round((end - start) / 1000),
        travelOdograph: km, avgSpeed: avg, highestSpeed: high, avgFuelConsumer: fuel,
        fuelConsumerRate: 96 - (seed % 8), score: score,
        startlongitude: startLng, startlatitude: startLat, endlongitude: endLng, endlatitude: endLat,
        rapidAccelerateNum: rapidAcc, rapidAccelerateTime: rapidAcc ? new Date(start + 600000).getTime() : 0,
        rapidDecelerationNum: rapidDec, rapidDecelerationTime: rapidDec ? new Date(start + 900000).getTime() : 0,
        sharpTurnNum: sharpTurn, sharpTurnTime: sharpTurn ? new Date(start + 1200000).getTime() : 0,
        exceedSpeedNum: exceed, exceedSpeedTime: exceed ? new Date(start + 1500000).getTime() : 0,
        fatigueDrive: 0, fatigueDriveTime: 0,
        safetyBelt: 0, safetyBeltTime: 0, handsOutNum: 0, handsOutTime: 0, faultDrive: 0, faultDriveTime: 0,
        slidingMileage: round2(km * 0.11), slidingMileageRatio: 11.2,
        idlingDuration: 240 + (seed % 180), idlingDurationRatio: 8.4,
        airUserTime: minutes * 60, outAvgTemp: 12 + (seed % 12),
        adasInfo: { fcwStatus: 1, ldwStatus: 0, lkaStatus: idx % 3 === 0 ? 0 : 1, bsdStatus: 1 },
        scoreEvaluation: score >= 95 ? '驾驶习惯优秀，继续保持。' : (score >= 85 ? '驾驶习惯良好，注意避免急加减速。' : '存在急加速/超速行为，建议平稳驾驶。')
      });
    }
    return JSON.stringify({ code: 200, statusMessage: 'SUCCEED', result: arr });
  }

  function demoVehicleBody() {
    return JSON.stringify({
      code: 200, statusMessage: 'SUCCEED',
      data: {
        vehicleInfoVO: [{
          vehicleInfo: {
            vin: DEFAULT_VIN, brandName: '红旗', seriesName: 'H5', modelYear: '2019',
            modelShortName: '智联旗享版', tdsModelName: '红旗H5 2019款 30TD 智联旗享版',
            vehicleEnergyType: 'FUEL', isNewEnergyVehicle: false
          },
          vehAccRelVo: { vehicleNumber: '皖E·H5Q20' }
        }]
      }
    });
  }
  function demoLocationBody() {
    return JSON.stringify({
      code: 200, statusMessage: 'SUCCEED',
      location: { latitude: 31.61531, longitude: 118.32258, time: Date.now() - 1000 * 60 * 7 }
    });
  }

  /* ============================================================
     window.HQ — 对齐 Android Bridge 的全部方法
     ============================================================ */
  var HQ = {};

  /* ---------- 同步方法 ---------- */
  HQ.boot = function () {
    var s = loadSess();
    var demo = isDemo() || /[?&]demo=1(&|$)/.test(location.search || '');
    if (demo) {
      /* 若浏览器禁用 localStorage，则回落到 URL 参数驱动演示模式 */
      if (!s.phone) { s.phone = '13800138000'; s.nickName = '红旗车主'; s.bio = '一路平安，红旗相伴'; s.aid = 'WEB-DEMO-100086'; s.avatar = s.avatar || ''; }
      if (!s.pin) s.pin = '989608';
      if (!s.vin) s.vin = DEFAULT_VIN;
    }
    var onlineOk = true; /* 云端中转模式：有登录令牌即可启动，连接状态由登录页云端检测单独提示 */
    var loggedIn = demo || (!!s.token && !fileMode && onlineOk) || (!!s.token && s.demo === true && onlineOk);
    if (fileMode && !demo && s.demo !== true) loggedIn = false;
    var o = {
      loggedIn: !!loggedIn,
      phone: s.phone || '',
      nickName: s.nickName || '',
      bio: s.bio || '',
      aid: s.aid || '',
      vin: s.vin || '',
      pin: s.pin || '',
      version: VERSION,
      avatar: s.avatar || '',
      demo: !!demo,
      web: true
    };
    return JSON.stringify(o);
  };

  HQ.setPin = function (pin) {
    var p = String(pin || '').replace(/\D/g, '').slice(0, 6);
    patchSess({ pin: p });
  };

  /* 当前登录账号的真实 VIN（由车型接口返回后写入会话，换账号时自动更新） */
  HQ.setVin = function (vin) {
    var v = String(vin || '').trim().toUpperCase();
    if (!/^[A-HJ-NPR-Z0-9]{17}$/.test(v)) return false;
    var s = loadSess();
    if (s.vin !== v) patchSess({ vin: v });
    return true;
  };

  HQ.setPhone = function (phone) {
    var p = String(phone || '').replace(/\D/g, '');
    if (p.length !== 11) return JSON.stringify({ ok: false, msg: '请输入 11 位手机号' });
    patchSess({ phone: p, avatarPhone: p });
    return JSON.stringify({ ok: true, phone: p });
  };

  HQ.logout = function () {
    try { localStorage.removeItem(LS_SESS); localStorage.removeItem(LS_DEMO); } catch (e) {}
    if (/[?&]demo=1(&|$)/.test(location.search || '')) {
      try { history.replaceState(null, '', location.pathname + location.hash); } catch (e) {}
    }
  };

  HQ.exportSession = function () {
    var s = loadSess();
    var demo = isDemo();
    if (!demo && !s.token) return '';
    var o = {
      phone: s.phone || '', nickName: s.nickName || '', aid: s.aid || '', kcId: s.kcId || '',
      token: s.token || '', grayRefreshToken: s.grayRefreshToken || '',
      vin: s.vin || '', pin: String(s.pin || '').replace(/\D/g, '').slice(0, 6),
      avatar: s.avatar || '', bio: s.bio || '',
      demo: demo ? '1' : '', version: VERSION
    };
    try { return 'HQ1.' + b64enc(JSON.stringify(o)); } catch (e) { return ''; }
  };

  /* 供登录页顶部「已导入账号」提示读取（不返回令牌本身） */
  HQ.getSessionInfo = function () {
    var s = loadSess();
    return JSON.stringify({ hasToken: !!s.token, demo: isDemo(), nickName: s.nickName || '', phone: s.phone || '' });
  };

  /* ---------- 云端中转状态检测（豆包在线页 → 自建云端服务） ---------- */
  HQ.checkCloud = function (cbId) {
    var t0 = (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now();
    var done = false;
    var finish = function (obj) { if (done) return; done = true; reply(cbId, obj); };
    if (fileMode) { finish({ ok: false, msg: '当前以本地文件方式打开，未连接云端服务' }); return; }
    var ctrl = (typeof AbortController !== 'undefined') ? new AbortController() : null;
    var timer = setTimeout(function () { try { ctrl && ctrl.abort(); } catch (e) {} }, 9000);
    fetch(CLOUD_BASE + '/api/hq/ping', { method: 'GET', cache: 'no-store', signal: ctrl ? ctrl.signal : undefined })
      .then(function (r) { return r.json(); })
      .then(function (j) {
        clearTimeout(timer);
        var t1 = (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now();
        if (j && j.ok) {
          finish({ ok: true, ms: Math.max(1, Math.round(t1 - t0)), cert: !!j.cert, node: j.node || '', version: j.version || '', service: j.service || '' });
        } else {
          finish({ ok: false, msg: (j && j.msg) || '云端服务返回异常' });
        }
      })
      .catch(function (e) {
        clearTimeout(timer);
        var aborted = e && e.name === 'AbortError';
        finish({ ok: false, msg: aborted ? '连接云端服务超时' : '无法连接云端服务' });
      });
  };

  /* ---------- 旧版联机配对（保留兼容；豆包在线页现已改为云端中转，不再使用） ---------- */
  HQ.getNet = function () {
    var n = loadNet();
    return JSON.stringify(n || null);
  };
  HQ.clearNet = function () {
    saveNet(null);
    return JSON.stringify({ ok: true });
  };
  /* 解析电脑端登录页生成的 HQNET. 联机二维码，并尝试直连 /api/hq/ping：
     直连成功 → direct:true（页面内直接读取车况/控车）；
     被浏览器混合内容策略拦截 → direct:false（引导一键打开电脑端在线版并带入登录态） */
  HQ.pairNet = function (code, cbId) {
    var p = parseNetCode(code);
    if (!p) { reply(cbId, { ok: false, msg: '不是有效的联机二维码，请在电脑端登录页点「手机联机」生成' }); return; }
    var done = false;
    var finish = function (obj) { if (done) return; done = true; reply(cbId, obj); };
    var ctrl = (typeof AbortController !== 'undefined') ? new AbortController() : null;
    var timer = setTimeout(function () { try { ctrl && ctrl.abort(); } catch (e) {} }, 4500);
    fetch(p.u + '/api/hq/ping', { method: 'GET', cache: 'no-store', signal: ctrl ? ctrl.signal : undefined })
      .then(function (r) { return r.json(); })
      .then(function (j) {
        clearTimeout(timer);
        if (j && j.ok) {
          saveNet({ url: p.u, name: p.n, direct: true, at: Date.now() });
          finish({ ok: true, direct: true, url: p.u, name: p.n, msg: '联机成功：电脑端在线' });
        } else {
          saveNet({ url: p.u, name: p.n, direct: false, at: Date.now() });
          finish({ ok: true, direct: false, url: p.u, name: p.n, msg: '已找到电脑端，但本页面不能直连' });
        }
      })
      .catch(function () {
        clearTimeout(timer);
        saveNet({ url: p.u, name: p.n, direct: false, at: Date.now() });
        finish({ ok: true, direct: false, url: p.u, name: p.n, msg: '已找到电脑端，但本页面不能直连' });
      });
  };
  /* 生成电脑端在线版地址：把当前已导入（含真实账号）的登录态通过 #hqsync= 带过去，
     电脑端打开即自动登录，无需再登一次 */
  HQ.buildNetJump = function () {
    var n = loadNet();
    if (!n || !n.url) return '';
    var url = String(n.url).replace(/\/$/, '') + '/';
    var code = '';
    try { code = HQ.exportSession() || ''; } catch (e) {}
    if (code) url += '#hqsync=' + encodeURIComponent(code);
    return url;
  };
  HQ.getNetCode = function (cbId) {
    reply(cbId, { ok: false, msg: '联机码请在电脑端登录页查看' });
  };

  HQ.importSession = function (code, tail) {
    try {
      if (code == null) return JSON.stringify({ ok: false, msg: '同步码为空' });
      var c = String(code).trim();
      if (c.indexOf('HQ1.') === 0) c = c.substring(4);
      var o = JSON.parse(b64dec(c));
      var demo = o.demo === '1' || o.demo === true;
      if (!demo && !o.token) return JSON.stringify({ ok: false, msg: '同步码无效' });
      var phone = String(o.phone || '').replace(/\D/g, '');
      if (!/^\d{11}$/.test(phone)) return JSON.stringify({ ok: false, msg: '同步码缺少账号手机号，无法验证尾号' });
      var tailText = String(tail == null ? '' : tail).replace(/\D/g, '');
      if (tailText.length !== 4) return JSON.stringify({ ok: false, msg: '请输入同账号手机号后 4 位' });
      if (phone.slice(-4) !== tailText) return JSON.stringify({ ok: false, msg: '手机尾号不正确，请核对同步码所属账号' });
      var old = loadSess();
      var samePhone = !!phone && (phone === old.phone || phone === old.avatarPhone);
      var syncPin = String(o.pin || '').replace(/\D/g, '').slice(0, 6);
      if (syncPin.length !== 6) syncPin = samePhone ? (old.pin || '') : '';
      var sess = {
        phone: phone, nickName: o.nickName || '', aid: o.aid || '', kcId: o.kcId || '',
        token: o.token || '', grayRefreshToken: o.grayRefreshToken || '',
        vin: o.vin || (samePhone ? (old.vin || '') : ''), pin: syncPin,
        bio: samePhone ? (old.bio || '') : (o.bio || ''),
        avatar: samePhone ? (old.avatar || '') : (o.avatar || ''),
        demo: demo
      };
      saveSess(sess);
      try {
        if (demo) localStorage.setItem(LS_DEMO, '1'); else localStorage.removeItem(LS_DEMO);
      } catch (e) {
        if (demo) { try { history.replaceState(null, '', location.pathname + '?demo=1' + location.hash); } catch (e2) {} }
      }
      return JSON.stringify({
        ok: true, nickName: sess.nickName, bio: sess.bio, phone: sess.phone,
        aid: sess.aid, avatar: sess.avatar, vin: sess.vin, pin: sess.pin || ''
      });
    } catch (e) {
      return JSON.stringify({ ok: false, msg: '同步码无效' });
    }
  };

  HQ.copyText = function (text) {
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(String(text || ''))['catch'](function () { fallbackCopy(text); });
      } else fallbackCopy(text);
    } catch (e) { fallbackCopy(text); }
  };
  function fallbackCopy(text) {
    try {
      var ta = document.createElement('textarea');
      ta.value = String(text || '');
      ta.style.cssText = 'position:fixed;left:-9999px;top:0;opacity:0';
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      document.body.removeChild(ta);
    } catch (e) {}
  }

  HQ.openMap = function (lat, lng) {
    if (lat == null || lng == null || lat === '' || lng === '') { toast('缺少位置坐标'); return; }
    var url = 'https://uri.amap.com/marker?position=' + encodeURIComponent(lng + ',' + lat) +
      '&name=' + encodeURIComponent('车辆位置') + '&coordinate=gaode&callnative=0';
    var w = null;
    try { w = window.open(url, '_blank', 'noopener,noreferrer'); } catch (e) {}
    if (!w) toast('已尝试打开高德地图；若未弹出，请允许本站打开新窗口');
  };

  HQ.toast = function (msg) { toast(msg); };

  /* 同步码 → 二维码 PNG Base64（不含 data: 前缀） */
  var qrCache = {};
  HQ.makeQr = function (text) {
    try {
      text = String(text || '');
      if (!text) return '';
      if (qrCache[text]) return qrCache[text];
      if (typeof window.qrcode !== 'function') return '';
      var qr = window.qrcode(0, 'M');
      qr.addData(text);
      qr.make();
      var n = qr.getModuleCount();
      var quiet = 4;
      var scale = Math.max(4, Math.floor(720 / (n + quiet * 2)));
      var size = (n + quiet * 2) * scale;
      var cv = document.createElement('canvas');
      cv.width = size; cv.height = size;
      var ctx = cv.getContext('2d');
      ctx.fillStyle = '#ffffff'; ctx.fillRect(0, 0, size, size);
      ctx.fillStyle = '#0d1a2f';
      for (var r = 0; r < n; r++) {
        for (var col = 0; col < n; col++) {
          if (qr.isDark(r, col)) ctx.fillRect((col + quiet) * scale, (r + quiet) * scale, scale, scale);
        }
      }
      var b64 = cv.toDataURL('image/png').split(',')[1] || '';
      qrCache[text] = b64;
      return b64;
    } catch (e) { return ''; }
  };

  /* 进入体验模式（由登录页「体验模式」入口调用） */
  HQ.enterDemo = function () {
    var ok = false;
    try {
      var old = loadSess();
      localStorage.setItem(LS_DEMO, '1');
      saveSess({
        phone: '13800138000', nickName: '红旗车主', bio: '一路平安，红旗相伴',
        aid: 'WEB-DEMO-100086', token: '', kcId: '', grayRefreshToken: '',
        vin: DEFAULT_VIN, pin: old.pin || '989608', avatar: '', demo: true
      });
      if (!localStorage.getItem(LS_STATE)) saveState(defaultState());
      ok = true;
    } catch (e) { ok = false; }
    if (ok) { location.reload(); return; }
    /* localStorage 不可用（部分内嵌 WebView 无痕模式）：用 URL 参数进入演示模式 */
    location.href = location.pathname + '?demo=1' + (location.hash || '');
  };

  /* ---------- 异步方法：登录 ---------- */
  HQ.sendCode = function (phone, cbId) {
    if (isDemo()) { reply(cbId, { ok: true, code: 200, expired: false, body: '{"statusCode":"0","statusMessage":"SUCCEED"}' }); return; }
    api('/api/hq/sendCode', { body: { phone: phone } }).then(function (r) { reply(cbId, r); });
  };

  HQ.login = function (phone, code, cbId) {
    if (isDemo()) {
      var s = patchSess({ phone: phone });
      reply(cbId, { ok: true, phone: phone, nickName: s.nickName || '红旗车主', bio: s.bio || '', aid: s.aid || 'WEB-DEMO-100086', avatar: s.avatar || '' });
      return;
    }
    api('/api/hq/login', { body: { phone: phone, code: code }, timeout: 25000 }).then(function (r) {
      if (r && r.ok) {
        var old = loadSess();
        var same = !!old.phone && old.phone === phone;
        var sess = {
          token: r.token, phone: phone, nickName: r.nickName || '', aid: r.aid || '',
          kcId: r.kcId || '', grayRefreshToken: r.grayRefreshToken || '',
          vin: same ? (old.vin || '') : '', pin: same ? (old.pin || '') : '',
          bio: same ? (old.bio || '') : '', avatar: same ? (old.avatar || '') : ''
        };
        saveSess(sess);
        try { localStorage.removeItem(LS_DEMO); } catch (e) {}
        reply(cbId, { ok: true, phone: phone, nickName: sess.nickName, bio: sess.bio, aid: sess.aid, avatar: sess.avatar, vin: sess.vin });
      } else {
        reply(cbId, r || { ok: false, msg: '登录失败，请稍后重试' });
      }
    });
  };

  /* ---------- 异步方法：云端个人资料 ---------- */
  HQ.cloudProfile = function (cbId) {
    var s = loadSess();
    if (isDemo()) {
      reply(cbId, {
        ok: true, nickName: s.nickName || '红旗车主', bio: s.bio || '',
        avatar: s.avatar || '', avatarUrl: '', phone: s.phone || ''
      });
      return;
    }
    api('/api/hq/cloudProfile', { body: {} }).then(function (r) {
      if (r && r.ok) {
        var p = patchSess({
          nickName: r.nickName || '', bio: r.bio || '',
          cloudNick: r.nickName || '', cloudBio: r.bio || '',
          avatar: r.avatar || '', avatarUrl: r.avatarUrl || '',
          avatarPhone: s.phone || r.phone || ''
        });
        reply(cbId, {
          ok: true, nickName: p.nickName, bio: p.bio, avatar: p.avatar,
          avatarUrl: r.avatarUrl || '', phone: p.phone
        });
      } else {
        reply(cbId, r || { ok: false, msg: '获取云端资料失败' });
      }
    });
  };

  HQ.saveProfile = function (nick, bio, cbId) {
    nick = String(nick == null ? '' : nick).trim();
    bio = String(bio == null ? '' : bio).trim();
    if (!nick) { reply(cbId, { ok: false, msg: '请输入昵称' }); return; }
    if (nick.length > 20) { reply(cbId, { ok: false, msg: '昵称最多 20 个字' }); return; }
    if (bio.length > 80) { reply(cbId, { ok: false, msg: '简介最多 80 个字' }); return; }
    if (isDemo()) {
      var s = patchSess({ nickName: nick, bio: bio });
      reply(cbId, { ok: true, nickName: nick, bio: bio, avatar: s.avatar || '' });
      return;
    }
    var old = loadSess();
    api('/api/hq/saveProfile', { body: { nick: nick, bio: bio, oldNick: old.cloudNick || old.nickName || '' } }).then(function (r) {
      if (r && r.ok) {
        var p = patchSess({ nickName: nick, bio: bio, cloudNick: nick, cloudBio: bio });
        reply(cbId, { ok: true, nickName: p.nickName, bio: p.bio, avatar: p.avatar || '' });
      } else {
        reply(cbId, { ok: false, msg: (r && r.msg) ? ('云端同步失败：' + r.msg) : '保存失败' });
      }
    });
  };

  /* 头像：浏览器选图 → 居中裁剪 192×192 JPEG → 上传官方云端并同步资料 */
  HQ.pickAvatar = function (cbId) {
    try {
      var inp = document.createElement('input');
      inp.type = 'file';
      inp.accept = 'image/*';
      inp.style.cssText = 'position:fixed;left:-9999px;top:0;opacity:0';
      inp.onchange = function () {
        var file = inp.files && inp.files[0];
        try { document.body.removeChild(inp); } catch (e) {}
        if (!file) { reply(cbId, { ok: false, msg: '未选择图片' }); return; }
        var fr = new FileReader();
        fr.onload = function () {
          var im = new Image();
          im.onload = function () {
            try {
              var side = Math.min(im.width, im.height);
              var sx = Math.floor((im.width - side) / 2), sy = Math.floor((im.height - side) / 2);
              var cv = document.createElement('canvas');
              cv.width = 192; cv.height = 192;
              var ctx = cv.getContext('2d');
              ctx.drawImage(im, sx, sy, side, side, 0, 0, 192, 192);
              var dataUrl = cv.toDataURL('image/jpeg', 0.86);
              if (isDemo()) {
                patchSess({ avatar: dataUrl });
                reply(cbId, { ok: true, avatar: dataUrl, avatarUrl: '' });
                return;
              }
              api('/api/hq/uploadAvatar', { body: { dataUrl: dataUrl }, timeout: 30000 }).then(function (r) {
                if (r && r.ok) {
                  patchSess({ avatar: dataUrl, avatarPhone: (loadSess().phone || ''), avatarUrl: r.avatarUrl || '' });
                  reply(cbId, { ok: true, avatar: dataUrl, avatarUrl: r.avatarUrl || '' });
                } else {
                  reply(cbId, { ok: false, msg: (r && r.msg) ? ('头像上传失败：' + r.msg) : '头像上传失败' });
                }
              });
            } catch (e) { reply(cbId, { ok: false, msg: '头像处理失败' }); }
          };
          im.onerror = function () { reply(cbId, { ok: false, msg: '无法读取图片' }); };
          im.src = fr.result;
        };
        fr.onerror = function () { reply(cbId, { ok: false, msg: '读取图片失败' }); };
        fr.readAsDataURL(file);
      };
      document.body.appendChild(inp);
      inp.click();
    } catch (e) {
      reply(cbId, { ok: false, msg: '无法打开文件选择器' });
    }
  };

  /* ---------- 停车拍照：云端持久化相册（最多 9 张） ---------- */
  function absUrl(u) {
    if (!u) return '';
    if (/^(https?:|data:|blob:)/i.test(u)) return u;
    return (window.__HQ_PUBLISHED__ && !fileMode ? CLOUD_BASE : '') + (u.charAt(0) === '/' ? u : '/' + u);
  }
  function mapParkResp(r) {
    if (r && r.ok && Array.isArray(r.photos)) {
      r.photos = r.photos.map(function (p) {
        if (p && p.url) p.url = absUrl(p.url);
        return p;
      });
    }
    return r;
  }
  HQ.assetUrl = absUrl;
  HQ.parkPhotoList = function (cbId) {
    api('/api/hq/parkPhotos', { method: 'GET', timeout: 15000 }).then(function (r) { reply(cbId, mapParkResp(r)); });
  };
  HQ.parkPhotoUpload = function (name, dataUrl, cbId) {
    api('/api/hq/parkPhotos', { method: 'POST', body: { name: name, dataUrl: dataUrl }, timeout: 90000 }).then(function (r) { reply(cbId, mapParkResp(r)); });
  };
  HQ.parkPhotoDelete = function (id, cbId) {
    api('/api/hq/parkPhotos/delete', { method: 'POST', body: { id: id }, timeout: 15000 }).then(function (r) { reply(cbId, mapParkResp(r)); });
  };

  /* ---------- 官方安全密码同步修改（短信验证码 + resetPinCode） ---------- */
  HQ.sendPinCode = function (cbId) {
    if (isDemo()) { reply(cbId, { ok: true, msg: '演示模式：验证码已发送' }); return; }
    api('/api/hq/pin/sendCode', { body: {} }).then(function (r) { reply(cbId, r); });
  };
  HQ.resetOfficialPin = function (code, pin, cbId) {
    if (isDemo()) {
      var p = String(pin || '').replace(/\D/g, '').slice(0, 6);
      patchSess({ pin: p });
      reply(cbId, { ok: true, msg: '演示模式：安全码已修改' });
      return;
    }
    api('/api/hq/pin/reset', { body: { code: code, pin: pin }, timeout: 25000 }).then(function (r) { reply(cbId, r); });
  };

  /* ---------- 异步方法：车况 / 位置 / 车型 ---------- */
  HQ.snapshot = function (cbId) {
    if (isDemo()) { reply(cbId, { ok: true, code: 200, expired: false, body: demoSnapshotBody() }); return; }
    api('/api/hq/snapshot', { body: {} }).then(function (r) { reply(cbId, r); });
  };

  HQ.location = function (cbId) {
    if (isDemo()) { reply(cbId, { ok: true, code: 200, expired: false, body: demoLocationBody() }); return; }
    api('/api/hq/location', { method: 'GET' }).then(function (r) { reply(cbId, r); });
  };

  HQ.vhl = function (cbId) {
    if (isDemo()) { reply(cbId, { ok: true, code: 200, expired: false, body: '{"code":200,"statusMessage":"SUCCEED","result":{}}' }); return; }
    api('/api/hq/vhl', { method: 'GET' }).then(function (r) { reply(cbId, r); });
  };

  HQ.vehicleInfo = function (cbId) {
    if (isDemo()) { reply(cbId, { ok: true, code: 200, expired: false, body: demoVehicleBody() }); return; }
    api('/api/hq/vehicleInfo', { method: 'GET' }).then(function (r) { reply(cbId, r); });
  };

  /* ---------- 异步方法：驾驶数据 ---------- */
  HQ.driveSta = function (cbId) {
    if (isDemo()) { reply(cbId, { ok: true, code: 200, expired: false, body: demoDriveSta() }); return; }
    api('/api/hq/driveSta', { body: {} }).then(function (r) { reply(cbId, r); });
  };
  HQ.driveHistory = function (cbId) {
    if (isDemo()) { reply(cbId, { ok: true, code: 200, expired: false, body: demoDriveHistory() }); return; }
    api('/api/hq/driveHistory', { body: {} }).then(function (r) { reply(cbId, r); });
  };
  HQ.driveSummary = function (period, cbId) {
    if (isDemo()) { reply(cbId, { ok: true, code: 200, expired: false, body: demoDriveSummary(period) }); return; }
    api('/api/hq/driveSummary', { body: { period: period } }).then(function (r) { reply(cbId, r); });
  };
  HQ.driveList = function (pageIndex, pageSize, cbId) {
    if (isDemo()) { reply(cbId, { ok: true, code: 200, expired: false, body: demoDriveList(pageIndex, pageSize) }); return; }
    api('/api/hq/driveList', { body: { pageIndex: pageIndex, pageSize: pageSize } }).then(function (r) { reply(cbId, r); });
  };

  HQ.parking = function (cbId) {
    if (isDemo()) { reply(cbId, { ok: true, code: 200, expired: false, body: '{"code":200,"statusMessage":"SUCCEED","data":{"picList":[]}}' }); return; }
    api('/api/hq/parking', { body: {} }).then(function (r) { reply(cbId, r); });
  };

  /* ---------- 异步方法：控车 ---------- */
  HQ.control = function (op, opType, ext, cbId) {
    if (isDemo()) {
      demoControl(op, opType);
      setTimeout(function () { reply(cbId, { ok: true, state: 'SUCCEED', msg: '执行成功' }); }, 650 + Math.floor(Math.random() * 350));
      return;
    }
    api('/api/hq/control', { body: { op: op, opType: opType, ext: ext || '{}' }, timeout: 60000 }).then(function (r) { reply(cbId, r); });
  };

  /* ---------- 异步方法：更新 / 扫码 ---------- */
  HQ.checkUpdate = function (cbId) {
    reply(cbId, { ok: true, hasUpdate: false });
  };
  HQ.downloadUpdate = function (url, cbId) {
    reply(cbId, { ok: false, msg: '网页版无需下载安装包，刷新页面即可获取最新版' });
  };
  HQ.installUpdate = function (cbId) {
    reply(cbId, { ok: false, msg: '网页版无需安装更新' });
  };
  HQ.scanQr = function (cbId) {
    reply(cbId, { ok: false, msg: '网页版不支持摄像头扫码，请用「从相册选择」或直接粘贴同步码' });
  };
  /* ---------- 相册二维码识别：原生 BarcodeDetector 优先，失败或不支持时用 jsQR 多尺度 / 裁剪 / 二值化重试 ---------- */
  /* 按文件头识别真实格式：WebView 选图后 file.type 可能为空或与内容不符 */
  function sniffImageMime(u8) {
    try {
      if (!u8 || u8.length < 12) return '';
      if (u8[0] === 0x89 && u8[1] === 0x50 && u8[2] === 0x4E && u8[3] === 0x47) return 'image/png';
      if (u8[0] === 0xFF && u8[1] === 0xD8 && u8[2] === 0xFF) return 'image/jpeg';
      if (u8[0] === 0x47 && u8[1] === 0x49 && u8[2] === 0x46) return 'image/gif';
      if (u8[0] === 0x52 && u8[1] === 0x49 && u8[2] === 0x46 && u8[3] === 0x46 && u8[8] === 0x57 && u8[9] === 0x45 && u8[10] === 0x42 && u8[11] === 0x50) return 'image/webp';
      if (u8[0] === 0x42 && u8[1] === 0x4D) return 'image/bmp';
      if (u8[4] === 0x66 && u8[5] === 0x74 && u8[6] === 0x79 && u8[7] === 0x70) {
        var brand = String.fromCharCode(u8[8], u8[9], u8[10], u8[11]).toLowerCase();
        if (brand === 'heic' || brand === 'heix' || brand === 'hevc' || brand === 'hevx' || brand === 'heim' || brand === 'heis' || brand === 'hevm' || brand === 'hevs' || brand === 'mif1' || brand === 'msf1') return 'image/heic';
        if (brand === 'avif' || brand === 'avis') return 'image/avif';
      }
    } catch (e) {}
    return '';
  }
  function readFileBytes(file) {
    return new Promise(function (resolve, reject) {
      try {
        var fr = new FileReader();
        fr.onload = function () { resolve(fr.result); };
        fr.onerror = function () { reject(fr.error || new Error('read')); };
        fr.readAsArrayBuffer(file);
      } catch (e) { reject(e); }
    });
  }
  function makeBitmap(blob) {
    if (typeof window.createImageBitmap !== 'function') return Promise.reject(new Error('no createImageBitmap'));
    var p = null;
    try { p = window.createImageBitmap(blob); } catch (e) { p = null; }
    if (!p || typeof p.then !== 'function') return Promise.reject(new Error('createImageBitmap'));
    return p['catch'](function () {
      return window.createImageBitmap(blob, { resizeWidth: 2400, resizeQuality: 'high' });
    });
  }
  function imageFromSrc(src) {
    return new Promise(function (resolve, reject) {
      var im = new Image();
      im.onload = function () { resolve(im); };
      im.onerror = function () { reject(new Error('img load')); };
      try { im.src = src; } catch (e) { reject(e); }
    });
  }
  function canvasFromPixels(width, height, data) {
    try {
      var cv = document.createElement('canvas');
      cv.width = width; cv.height = height;
      var ctx = cv.getContext('2d');
      if (!ctx) return null;
      var id = ctx.createImageData(width, height);
      id.data.set(data);
      ctx.putImageData(id, 0, 0);
      return cv;
    } catch (e) { return null; }
  }
  /* 纯 JS 解码 JPEG / PNG（vendor/qrimg-dec.js）：不依赖浏览器图片加载，
     CSP 拦截 blob:/data:、WebView 无 createImageBitmap 或 <img> 解码失败时仍可用 */
  function decodePureJs(u8, info) {
    try {
      if (typeof window.__HQ_DEC_IMG !== 'function') { info.decErr = 'no-pure-decoder'; return null; }
      var r = window.__HQ_DEC_IMG(u8);
      if (!r) return null;
      if (r.error) { info.decErr = r.error; return null; }
      if (!r.width || !r.height || !r.data) { info.decErr = 'pure:empty'; return null; }
      var cv = canvasFromPixels(r.width, r.height, r.data);
      if (!cv) { info.decErr = 'canvas'; return null; }
      return cv;
    } catch (e) { info.decErr = 'pure:' + String((e && e.message) || e).slice(0, 40); return null; }
  }
  /* 读取图片为 canvas / 可绘制图片源（ImageBitmap 或 HTMLImageElement）：
     1) FileReader 读字节 → 纯 JS 解码 JPEG/PNG 成像素画到 canvas（不经过 <img>/blob:/data:，兼容性最好）
     2) createImageBitmap(Blob)（内存解码）
     3) dataURL 走 <img>
     4) blob URL 走 <img>（最后兜底） */
  function loadImageFile(file) {
    var info = { size: (file && file.size) || 0, type: (file && file.type) || '', heic: false, decErr: '', stage: '' };
    function fail(err) { var e = new Error('load'); e.hqInfo = info; e.cause = err; return e; }
    function decodeWithBytes(buf) {
      if (!buf || !buf.byteLength) throw fail(new Error('empty'));
      var u8 = new Uint8Array(buf);
      var mime = sniffImageMime(u8);
      if (mime) info.type = mime;
      if (mime === 'image/heic' || mime === 'image/avif') info.heic = true;
      var pure = decodePureJs(u8, info);
      if (pure) return pure;
      var typed = new Blob([buf], { type: mime || file.type || 'application/octet-stream' });
      var second = (typeof window.createImageBitmap === 'function')
        ? makeBitmap(typed).then(function (b) { return b; }, function () { return null; })
        : Promise.resolve(null);
      return second.then(function (bmp2) {
        if (bmp2) return bmp2;
        return new Promise(function (res, rej) {
          try {
            var fr = new FileReader();
            fr.onload = function () { imageFromSrc(String(fr.result || '')).then(res, rej); };
            fr.onerror = function () { rej(new Error('dataurl')); };
            fr.readAsDataURL(typed);
          } catch (e) { rej(e); }
        })['catch'](function () {
          var url = '';
          try { url = URL.createObjectURL(typed); } catch (e) { info.stage = 'blob'; throw fail(e); }
          return imageFromSrc(url).then(function (im) { try { URL.revokeObjectURL(url); } catch (e) {} return im; }, function (e) { try { URL.revokeObjectURL(url); } catch (e2) {} info.stage = 'img'; throw fail(e); });
        });
      });
    }
    return readFileBytes(file).then(decodeWithBytes, function (readErr) {
      /* 文件字节读不出来时，最后再试 createImageBitmap(File) 或 blob URL + <img> */
      info.stage = 'read';
      var bmpTry = (typeof window.createImageBitmap === 'function')
        ? makeBitmap(file).then(function (b) { return b; }, function () { return null; })
        : Promise.resolve(null);
      return bmpTry.then(function (b) {
        if (b) return b;
        var url = '';
        try { url = URL.createObjectURL(file); } catch (e) { throw fail(readErr); }
        return imageFromSrc(url).then(function (im) { try { URL.revokeObjectURL(url); } catch (e) {} return im; }, function (e) { try { URL.revokeObjectURL(url); } catch (e2) {} info.stage = 'read-all'; throw fail(readErr); });
      });
    });
  }
  function grabPixels(img, sx, sy, sw, sh, tw, th, mode) {
    var cv = document.createElement('canvas');
    cv.width = tw; cv.height = th;
    var ctx = cv.getContext('2d');
    if (!ctx) return null;
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, tw, th);
    try { ctx.imageSmoothingEnabled = true; ctx.imageSmoothingQuality = 'high'; } catch (e) {}
    try { ctx.drawImage(img, sx, sy, sw, sh, 0, 0, tw, th); }
    catch (e) { try { ctx.drawImage(img, 0, 0, tw, th); } catch (e2) { return null; } }
    var id = null;
    try { id = ctx.getImageData(0, 0, tw, th); } catch (e) { return null; }
    if (!id || !id.data) return null;
    if (mode === 'gray') {
      /* 灰度 + Otsu 阈值二值化：提升低对比、摩尔纹、翻拍屏幕照片的识别率 */
      var d = id.data, n = tw * th, hist = new Uint32Array(256), i, g;
      for (i = 0; i < n; i++) {
        g = (d[i * 4] * 77 + d[i * 4 + 1] * 150 + d[i * 4 + 2] * 29) >> 8;
        hist[g]++;
      }
      var total = n, sum = 0;
      for (i = 0; i < 256; i++) sum += i * hist[i];
      var sumB = 0, wB = 0, best = -1, thr = 128;
      for (i = 0; i < 256; i++) {
        wB += hist[i]; if (!wB) continue;
        var wF = total - wB; if (!wF) break;
        sumB += i * hist[i];
        var mB = sumB / wB, mF = (sum - sumB) / wF;
        var between = wB * wF * (mB - mF) * (mB - mF);
        if (between > best) { best = between; thr = i; }
      }
      for (i = 0; i < n; i++) {
        g = (d[i * 4] * 77 + d[i * 4 + 1] * 150 + d[i * 4 + 2] * 29) >> 8;
        g = g > thr ? 255 : 0;
        d[i * 4] = g; d[i * 4 + 1] = g; d[i * 4 + 2] = g; d[i * 4 + 3] = 255;
      }
    }
    return { data: id.data, w: tw, h: th };
  }
  function tryJsQr(img, sx, sy, sw, sh, maxSide, mode) {
    try {
      if (typeof window.jsQR !== 'function') return null;
      var m = Math.max(sw, sh);
      var sc = Math.min(1, maxSide / m);
      var tw = Math.max(1, Math.round(sw * sc)), th = Math.max(1, Math.round(sh * sc));
      if (tw < 48 || th < 48) return null;
      var px = grabPixels(img, sx, sy, sw, sh, tw, th, mode);
      if (!px) return null;
      var res = window.jsQR(px.data, px.w, px.h, { inversionAttempts: 'attemptBoth' });
      return (res && res.data) ? String(res.data) : null;
    } catch (e) { return null; }
  }
  function decodeQrJs(img) {
    var W = img.naturalWidth || img.width || 0, H = img.naturalHeight || img.height || 0;
    if (!W || !H) return null;
    /* [裁剪起点x, 起点y, 裁剪宽, 裁剪高, 最大边长, 处理模式] */
    var passes = [
      [0, 0, 1, 1, 640, ''],
      [0, 0, 1, 1, 1024, ''],
      [0, 0, 1, 1, 1600, ''],
      [0, 0, 1, 1, 1600, 'gray'],
      [0.14, 0.14, 0.72, 0.72, 1400, ''],
      [0.25, 0.25, 0.5, 0.5, 1400, ''],
      [0.34, 0.34, 0.32, 0.32, 1400, ''],
      [0, 0, 1, 1, 2048, ''],
      [0, 0, 1, 1, 384, ''],
      [0, 0, 1, 1, 640, 'gray'],
      /* 二维码不在画面正中（整屏截图 / 聊天截图）时，分块重叠搜索四个角与中心 */
      [0, 0, 0.62, 0.62, 1400, ''],
      [0.38, 0, 0.62, 0.62, 1400, ''],
      [0, 0.38, 0.62, 0.62, 1400, ''],
      [0.38, 0.38, 0.62, 0.62, 1400, ''],
      [0, 0, 0.62, 0.62, 1400, 'gray'],
      [0.38, 0.38, 0.62, 0.62, 1400, 'gray']
    ];
    for (var i = 0; i < passes.length; i++) {
      var p = passes[i];
      var sx = Math.round(p[0] * W), sy = Math.round(p[1] * H);
      var sw = Math.round(p[2] * W), sh = Math.round(p[3] * H);
      if (sw < 16 || sh < 16) continue;
      var r = tryJsQr(img, sx, sy, sw, sh, p[4], p[5]);
      if (r) return r;
    }
    return null;
  }
  function detectQrNative(img) {
    return new Promise(function (resolve) {
      var done = false;
      function fin(v) { if (!done) { done = true; resolve(v || null); } }
      try {
        if (typeof window.BarcodeDetector !== 'function') { fin(null); return; }
        var det = new window.BarcodeDetector({ formats: ['qr_code'] });
        Promise.resolve(det.detect(img)).then(function (arr) {
          var t = arr && arr.length && arr[0].rawValue ? String(arr[0].rawValue) : '';
          fin(t || null);
        })['catch'](function () { fin(null); });
      } catch (e) { fin(null); return; }
      /* 部分 WebView 的原生识别会一直挂起，超时后交给 jsQR */
      setTimeout(function () { fin(null); }, 1500);
    });
  }
  function normalizeQrText(txt) {
    var s = String(txt || '').trim();
    var m = /HQ1\.[A-Za-z0-9+/=_-]+/.exec(s);
    return m ? m[0] : s;
  }
  HQ.pickQrImage = function (cbId) {
    try {
      /* 清掉上一次可能残留的隐藏 input（用户取消选择时不会触发 change） */
      var olds = document.querySelectorAll('input[data-hq-qr="1"]');
      for (var k = 0; k < olds.length; k++) { try { olds[k].parentNode.removeChild(olds[k]); } catch (e0) {} }
      var inp = document.createElement('input');
      inp.setAttribute('data-hq-qr', '1');
      inp.type = 'file'; inp.accept = 'image/*';
      inp.style.cssText = 'position:fixed;left:0;top:0;width:2px;height:2px;opacity:0.01;overflow:hidden;z-index:-1';
      var settled = false;
      function cleanup() { try { inp.parentNode && inp.parentNode.removeChild(inp); } catch (e) {} }
      inp.onchange = function () {
        if (settled) return; settled = true;
        var file = inp.files && inp.files[0];
        cleanup();
        if (!file) { reply(cbId, { ok: false, msg: '未选择图片' }); return; }
        toast('正在识别二维码…');
        loadImageFile(file).then(function (im) {
          return detectQrNative(im).then(function (txt) {
            if (txt) return txt;
            /* 让「正在识别」先渲染出来，再做同步解码 */
            return new Promise(function (res) { setTimeout(function () { res(decodeQrJs(im)); }, 30); });
          });
        }).then(function (txt) {
          if (txt) reply(cbId, { ok: true, text: normalizeQrText(txt) });
          else reply(cbId, { ok: false, msg: '图片中没有识别到二维码，请换一张更清晰的原图，或直接粘贴同步码' });
        }, function (err) {
          var info = (err && err.hqInfo) || {};
          var msg;
          if (info.heic) msg = '图片读取失败：这张图是 HEIC/HEIF 格式，浏览器无法解码，请用系统截图后再试，或直接粘贴同步码';
          else if (!info.size) msg = '图片读取失败：选到的文件为空，请换一张图片或直接粘贴同步码';
          else {
            var kb = Math.max(1, Math.round(info.size / 1024)) + 'KB';
            var tp = info.type ? String(info.type).replace('image/', '').toUpperCase() : '未知格式';
            var extra = info.decErr ? '，' + String(info.decErr).slice(0, 36) : (info.stage ? '，' + info.stage : '');
            msg = '图片读取失败（' + tp + '，' + kb + extra + '）：请换一张系统截图重试，或直接粘贴同步码';
          }
          reply(cbId, { ok: false, msg: msg });
        });
      };
      inp.oncancel = function () {
        if (settled) return; settled = true;
        cleanup();
        reply(cbId, { ok: false, msg: '' });
      };
      document.body.appendChild(inp);
      inp.click();
    } catch (e) { reply(cbId, { ok: false, msg: '无法打开文件选择器' }); }
  };


  /* ============================================================
     APP 对齐新增桥接方法：通用 hqapp 业务接口 / 逆地理 / 系统地图 / 拨号 / 外链
     ============================================================ */
  var LS_DEMO_APPT = 'hqweb_demo_appts';
  function loadDemoAppts() { try { return JSON.parse(localStorage.getItem(LS_DEMO_APPT) || '[]') || []; } catch (e) { return []; } }
  function saveDemoAppts(a) { try { localStorage.setItem(LS_DEMO_APPT, JSON.stringify(a || [])); } catch (e) {} }
  function demoDealerList() {
    return { code: '000000', statusMessage: 'SUCCEED', data: { result: [
      { dealerCode: 'DEMO-HQ001', dealerName: '红旗体验中心（马鞍山示范店）', dealerShortName: '马鞍山红旗', address: '安徽省马鞍山市雨山区红旗大道88号', serviceCall: '0555-8888888', salesHotline: '0555-8888888', latitude: '31.670210', longitude: '118.506330', user_distance: 3600 },
      { dealerCode: 'DEMO-HQ002', dealerName: '红旗体验中心（和县示范店）', dealerShortName: '和县红旗', address: '安徽省马鞍山市和县历阳镇迎江路66号', serviceCall: '0555-6666666', salesHotline: '0555-6666666', latitude: '31.716520', longitude: '118.356180', user_distance: 12800 }
    ] } };
  }
  function demoHqRequest(method, path, bodyStr) {
    var p = String(path || ''); var body = {};
    try { body = bodyStr ? JSON.parse(bodyStr) : {}; } catch (e) { body = {}; }
    function r(data) { return { code: '000000', statusMessage: 'SUCCEED', data: data }; }
    if (p.indexOf('/dealer/getDealerListByPostionV3') >= 0) return demoDealerList();
    if (p.indexOf('/maintenance/findAllByVin') >= 0) return r({ result: { lastMaintenanceDate: '2026-06-18', lastMaintenanceDealerName: '红旗体验中心（马鞍山示范店）', lastMaintenanceMileage: 41200, nextMaintenanceStartDate: '2026-12-20', nextMaintenanceEndDate: '2027-03-20', mileageStart: 46000, mileageEnd: 51000, fixedMaterialList: [{ partName: '机油滤清器' }, { partName: '空调滤芯' }], floatMaterialList: [{ partName: '全合成机油' }] } });
    if (p.indexOf('/queryPolicyAndRemainCount') >= 0) return r({ isMatchPolicy: 1, remainCount: 2 });
    if (p.indexOf('/isAppointment') >= 0) return r(0);
    if (p.indexOf('/carcenter/internalVehicleList') >= 0) return r({ records: [] });
    if (p.indexOf('/internalAuthorizeFindUser') >= 0) return r({ records: [{ vin: body.vin || '', userType: 'owner', userMobile: '13800138000' }] });
    if (p.indexOf('/isFull') >= 0) return r([]);
    if (p.indexOf('/reserveAppoint') >= 0) {
      var dates = Array.isArray(body.dateList) ? body.dateList : [];
      return r(dates.map(function (d) { return { date: d, isFull: false, times: [{ time: '09:00', isFull: false }, { time: '10:00', isFull: false }, { time: '14:00', isFull: false }, { time: '15:00', isFull: true }, { time: '16:00', isFull: false }] }; }));
    }
    if (p.indexOf('/saveOrUpdate') >= 0) {
      var list = loadDemoAppts();
      list.unshift({ id: 'DEMO' + Date.now(), reserveProject: body.reserveProject || '', reserveTime: body.reserveTime || '', dealerCode: body.dealerCode || '', dealerName: body.dealerCode === 'DEMO-HQ002' ? '红旗体验中心（和县示范店）' : '红旗体验中心（马鞍山示范店）', contactName: body.contactName || '', contactTel: body.contactTel || '', vehicleNumber: body.vehicleNumber || '', needPickup: body.needPickup || 0, status: 30 });
      saveDemoAppts(list);
      return r(null);
    }
    if (p.indexOf('/cancel?') >= 0 || p.indexOf('/cancelOrder') >= 0) {
      var m = p.match(/reserveId=([^&]+)/);
      if (m) { var id = decodeURIComponent(m[1]); saveDemoAppts(loadDemoAppts().filter(function (x) { return x.id !== id; })); }
      return r(null);
    }
    if (p.indexOf('/list?vin=') >= 0) return r(loadDemoAppts());
    if (p.indexOf('/process/queryProcessList') >= 0) return r({ voList: [] });
    if (p.indexOf('/qryVehiclePickupOrderMergeList') >= 0) return r({ data: [] });
    if (p.indexOf('/queryMaintenanceList') >= 0) return r([]);
    if (p.indexOf('/selectWorkOrderList') >= 0) return r([]);
    return r(null);
  }
  HQ.hqRequest = function (method, path, bodyStr, cbId) {
    if (isDemo()) {
      reply(cbId, { ok: true, code: 200, expired: false, body: JSON.stringify(demoHqRequest(method, path, bodyStr)), msg: '' });
      return;
    }
    api('/api/hq/hqRequest', { body: { method: method, path: path, body: bodyStr || '' }, timeout: 30000 }).then(function (r) {
      reply(cbId, r || { ok: false, code: 0, body: '', msg: '网络异常，请稍后重试' });
    });
  };
  HQ.regeo = function (lat, lng, cbId) {
    if (isDemo()) {
      reply(cbId, { ok: true, code: 200, body: JSON.stringify({ status: '1', data: { province: '安徽省', city: '马鞍山市', district: '和县', township: '功桥镇', road_list: [{ name: '长建村道' }], pos: '长建村附近', desc: '' } }) });
      return;
    }
    if (lat == null || lng == null || lat === '' || lng === '') { reply(cbId, { ok: false, code: 0, body: '', msg: '缺少位置坐标' }); return; }
    api('/api/hq/regeo?lat=' + encodeURIComponent(String(lat)) + '&lng=' + encodeURIComponent(String(lng)), { method: 'GET', timeout: 15000 }).then(function (r) {
      reply(cbId, r || { ok: false, code: 0, body: '', msg: '逆地理查询失败' });
    });
  };
  HQ.callPhone = function (tel) {
    var t = String(tel || '').trim();
    if (!t) return;
    try { window.location.href = 'tel:' + t.replace(/[^\d+\-]/g, ''); } catch (e) {}
    toast('正在呼叫 ' + t);
  };
  HQ.openUrl = function (url) {
    if (!url) return;
    var u = String(url).trim();
    if (!/^https?:\/\//i.test(u)) { toast('暂不支持打开该链接'); return; }
    try { var w = window.open(u, '_blank', 'noopener,noreferrer'); if (!w) toast('若未弹出页面，请允许本站打开新窗口'); } catch (e) { toast('若未弹出页面，请允许本站打开新窗口'); }
  };
  HQ.openMapSearch = function (kw) {
    var k = String(kw == null ? '' : kw).trim();
    if (!k) return;
    var url = 'https://uri.amap.com/search?keyword=' + encodeURIComponent(k) + '&view=map&callnative=0';
    try { var w = window.open(url, '_blank', 'noopener,noreferrer'); if (!w) toast('已尝试打开高德地图搜索；若未弹出，请允许本站打开新窗口'); } catch (e) { toast('已尝试打开高德地图搜索'); }
  };

  window.HQ = HQ;
  window.HQWeb = {
    version: VERSION,
    isDemo: isDemo,
    fileMode: fileMode,
    loadState: loadState,
    saveState: saveState,
    defaultState: defaultState,
    resetDemo: function () { try { localStorage.removeItem(LS_STATE); } catch (e) {} }
  };
})();