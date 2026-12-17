/* ============================================================
   红旗LINK 网页版 1.0.0 · 本机服务（零依赖，Node.js 18+）
   · 托管 public/ 静态页面
   · /api/hq/* 做浏览器的「原生薄壳」：mTLS 客户端证书 + 证书固定
     + atsCode 动态签名 + 短信登录 + 车况/控车/驾驶数据代理
   · 网关协议与 Android 版 Api.java / MainActivity.java 完全一致
   运行：node server.mjs   （默认 http://localhost:8787）
   ============================================================ */
import http from 'node:http';
import https from 'node:https';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { exec } from 'node:child_process';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.join(__dirname, 'public');
const CERT_DIR = path.join(__dirname, 'certs');
const PORT = Number(process.env.PORT || 8787);
const VERSION = '1.0.5-web';
const PARK_DIR = process.env.PARK_DIR ? path.resolve(process.env.PARK_DIR) : path.join(__dirname, 'parking');
const PARK_META = path.join(PARK_DIR, 'index.json');
const PARK_MAX = 9;

/* ---------------- 网关常量（与 Api.java 对齐） ---------------- */
const HOST = 'https://fawtsp-appgw.faw.cn';
const HQAPP = 'https://hqapp.faw.cn/fawcshop';
const AES_KEY = '12A63EDBA74F77CF';
const AES_IV = '51C1A11FFB006C10';
const APP_KEY = '7261076202';
const APP_VER = '6.1.01';
const APP_VER_CODE = '2026120213';
const P12_PASS = 'car123';
const DEFAULT_VIN = 'LFPH4ACP7L1B00001';
const DEVICE_ID = 'hqweb000000000000';

/* ---------------- 证书 ---------------- */
let P12 = null;
let PINNED_FP = '';
try {
  P12 = fs.readFileSync(path.join(CERT_DIR, 'client.p12'));
  const leafDer = fs.readFileSync(path.join(CERT_DIR, 'pinned_leaf.der'));
  PINNED_FP = new crypto.X509Certificate(leafDer).fingerprint256;
} catch (e) {
  console.error('[证书] 读取 certs/client.p12 或 pinned_leaf.der 失败：', e.message);
}

/* ---------------- 加解密 / 签名 ---------------- */
function aesEnc(s) {
  const c = crypto.createCipheriv('aes-128-cbc', Buffer.from(AES_KEY, 'utf8'), Buffer.from(AES_IV, 'utf8'));
  return Buffer.concat([c.update(String(s), 'utf8'), c.final()]).toString('base64');
}
function nonce() { return crypto.randomUUID().replace(/-/g, ''); }
function atsCode(signt, nc) { return aesEnc(String(signt) + nc); }

/* ---------------- 通用网关请求（mTLS + 固定网关叶子证书） ---------------- */
function httpsRequest(urlStr, { method = 'GET', headers = {}, body = null, timeout = 16000, insecure = false } = {}) {
  return new Promise((resolve, reject) => {
    let u;
    try { u = new URL(urlStr); } catch (e) { reject(new Error('URL 无效')); return; }
    const lib = u.protocol === 'http:' ? http : https;
    const opts = {
      hostname: u.hostname, port: u.port || (u.protocol === 'http:' ? 80 : 443),
      path: u.pathname + u.search, method,
      headers: Object.assign({ 'User-Agent': 'okhttp/4.9.3', Accept: '*/*' }, headers),
      timeout, agent: false
    };
    if (u.protocol === 'https:') {
      if (insecure) {
        opts.rejectUnauthorized = false;
        opts.servername = u.hostname;
      } else {
        if (!P12 || !PINNED_FP) { reject(new Error('缺少网关证书文件')); return; }
        opts.pfx = P12;
        opts.passphrase = P12_PASS;
        opts.servername = u.hostname;
        opts.minVersion = 'TLSv1.2';
        opts.rejectUnauthorized = false; // 链校验由下面的固定证书指纹完成（与 Android pinnedTrustManager 等价）
      }
    }
    let done = false;
    const finish = (fn, arg) => { if (done) return; done = true; fn(arg); };

    const req = lib.request(opts, (res) => {
      if (u.protocol === 'https:' && !insecure) {
        const sock = res.socket;
        const peer = sock && typeof sock.getPeerCertificate === 'function' ? sock.getPeerCertificate() : null;
        if (!peer || peer.fingerprint256 !== PINNED_FP) {
          res.destroy();
          finish(reject, new Error('网关证书指纹不匹配，已中断连接'));
          return;
        }
      }
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => finish(resolve, { code: res.statusCode, body: Buffer.concat(chunks).toString('utf8'), headers: res.headers }));
      res.on('error', (e) => finish(reject, e));
    });
    if (u.protocol === 'https:' && !insecure) {
      req.on('socket', (sock) => {
        sock.on('secureConnect', () => {
          try {
            const peer = sock.getPeerCertificate();
            if (!peer || peer.fingerprint256 !== PINNED_FP) {
              req.destroy(new Error('网关证书指纹不匹配，已中断连接'));
            }
          } catch (e) { req.destroy(e); }
        });
      });
    }
    req.on('timeout', () => req.destroy(new Error('网关请求超时')));
    req.on('error', (e) => finish(reject, e));
    if (body != null) req.write(body);
    req.end();
  });
}

function gwBaseHeaders() {
  const signt = Date.now();
  const nc = nonce();
  return {
    signt: String(signt),
    devModel: 'HBP-AL00',
    simAudit: 'SUCCEED',
    os: 'android',
    appVer: APP_VER,
    appkey: APP_KEY,
    nonce: nc,
    atsCode: atsCode(signt, nc),
    appVerCode: APP_VER_CODE,
    manufacturer: 'HUAWEI'
  };
}

async function gwRequest(url, { method = 'GET', body = null, withSession = null, extraHeaders = {} } = {}) {
  const headers = gwBaseHeaders();
  if (withSession) {
    headers.token = withSession.token || '';
    headers.Authorization = 'Bearer ' + (withSession.token || '');
    headers.vin = withSession.vin || DEFAULT_VIN;
  }
  Object.assign(headers, extraHeaders);
  let payload = null;
  if (body != null) {
    payload = typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body);
    if (!headers['Content-Type']) headers['Content-Type'] = 'application/json';
  }
  try {
    const r = await httpsRequest(url, { method, headers, body: payload });
    return parseGw(r.code, r.body);
  } catch (e) {
    return { code: 0, body: '', ok: false, error: e.message || String(e), sessionExpired: false };
  }
}

function parseGw(code, body) {
  return {
    code,
    body: body || '',
    ok: code === 200 && ((body || '').includes('"SUCCEED"') || (body || '').includes('"statusCode":"0"')),
    sessionExpired: (body || '').includes('user.0032') || (body || '').includes('登录信息已过期'),
    error: ''
  };
}

function firstMsg(o) {
  if (!o || typeof o !== 'object') return '';
  for (const k of ['errorMessage', 'statusMessage', 'errMessage', 'message']) {
    const v = o[k];
    if (v != null && v !== '' && v !== 'null') return String(v);
  }
  return '';
}
function messageOf(r) {
  if (r.error) return r.error;
  const b = r.body || '';
  if (!b) return '网络异常，请重试';
  try {
    const o = JSON.parse(b);
    let m = firstMsg(o);
    if (!m && o && o.result && typeof o.result === 'object') m = firstMsg(o.result);
    if (m) return m;
  } catch (e) {}
  return '请求失败（HTTP ' + r.code + '）';
}
function resultJson(r) {
  const o = { ok: !!r.ok, code: r.code || 0, expired: !!r.sessionExpired, body: r.body || '' };
  if (!r.ok) o.msg = messageOf(r);
  return o;
}

/* ---------------- 多账号 VIN 解析（每个账号有自己的车，不能共用默认 VIN） ---------------- */
const VIN_RE = /^[A-HJ-NPR-Z0-9]{17}$/;
const vinCache = new Map();
const vinInflight = new Map();
function vinCacheKey(sess) {
  return String(sess.aid || '') + '|' + String(sess.token || '').slice(-32);
}
function rememberVin(sess, vin) {
  if (!vin || !VIN_RE.test(vin)) return;
  if (vinCache.size > 300) vinCache.clear();
  vinCache.set(vinCacheKey(sess), { vin, ts: Date.now() });
}
function extractVinFromBody(body) {
  let o;
  try { o = JSON.parse(body || ''); } catch (e) { return ''; }
  const found = [];
  const add = (v) => { if (typeof v === 'string') { const x = v.trim().toUpperCase(); if (VIN_RE.test(x)) found.push(x); } };
  const walk = (v, depth) => {
    if (!v || typeof v !== 'object' || depth > 5 || found.length) return;
    if (Array.isArray(v)) { for (const it of v.slice(0, 5)) { walk(it, depth + 1); if (found.length) return; } return; }
    for (const k of ['vin', 'vinCode', 'defaultVin', 'defaultVIN', 'selectedVin']) add(v[k]);
    if (found.length) return;
    add(v.data); add(v.result);
    if (found.length) return;
    for (const k of ['vehicleInfoVO', 'vehicleInfo', 'data', 'result']) {
      if (v[k] && typeof v[k] === 'object') { walk(v[k], depth + 1); if (found.length) return; }
    }
  };
  walk(o, 0);
  return found[0] || '';
}
async function resolveAccountVin(sess) {
  if (!sess.token) return '';
  const key = vinCacheKey(sess);
  const hit = vinCache.get(key);
  if (hit && Date.now() - hit.ts < 15 * 60 * 1000) return hit.vin;
  if (vinInflight.has(key)) return vinInflight.get(key);
  const p = (async () => {
    try {
      const url = HOST + '/fusionLayer/ownership/queryDefaultVinByUserId?aid=' + encodeURIComponent(sess.aid) + '&token=' + encodeURIComponent(sess.token);
      const r = await gwRequest(url, { method: 'GET', withSession: sess, extraHeaders: { 'Content-Type': 'application/json' } });
      if (!r.ok) return '';
      const vin = extractVinFromBody(r.body);
      if (vin) rememberVin(sess, vin);
      return vin;
    } catch (e) { return ''; }
  })();
  vinInflight.set(key, p);
  try { return await p; } finally { vinInflight.delete(key); }
}

/* ---------------- 官方会员云端（hqapp.faw.cn） ---------------- */
function hqHeaders(sess, extra = {}) {
  return Object.assign({
    Authorization: sess.token || '',
    aid: sess.kcId || '',
    platform: '2',
    o35xzbbp: 'qjzsuioa',
    version: APP_VER,
    'X-Feature': 'sprint3-demo',
    anonymousId: DEVICE_ID,
    tenantId: '03001001',
    'Content-Type': 'application/json'
  }, extra);
}
function parseHq(code, body) {
  const r = { code, body: body || '', ok: false, error: '' };
  if (code === 200 && r.body) {
    try {
      const o = JSON.parse(r.body);
      const c = String(o.code != null ? o.code : (o.statusCode != null ? o.statusCode : ''));
      r.ok = c === '000000' || c === '0';
      if (!r.ok) {
        const m = o.msg || o.statusMessage || '';
        r.error = m ? String(m) : '云端返回异常';
      }
    } catch (e) {}
  } else if (code !== 200) {
    r.error = 'HTTP ' + code;
  }
  return r;
}
async function hqAppRequest(pathAndQuery, { method = 'GET', sess, body = null, extraHeaders = {} } = {}) {
  const headers = hqHeaders(sess, extraHeaders);
  let payload = null;
  if (body != null) {
    payload = typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body);
  }
  try {
    const r = await httpsRequest(HQAPP + pathAndQuery, { method, headers, body: payload });
    return parseHq(r.code, r.body);
  } catch (e) {
    return { code: 0, body: '', ok: false, error: e.message || String(e) };
  }
}

/** 头像下载并转 dataURL（部分头像域名同样使用 FAW 私有证书，故不校验证书链） */
function fetchImageBuffer(urlStr, redirect = 0) {
  return new Promise((resolve, reject) => {
    let u;
    try { u = new URL(urlStr); } catch (e) { reject(new Error('URL 无效')); return; }
    const lib = u.protocol === 'http:' ? http : https;
    const opts = {
      hostname: u.hostname, port: u.port || (u.protocol === 'http:' ? 80 : 443),
      path: u.pathname + u.search, method: 'GET', timeout: 8000, agent: false,
      headers: { 'User-Agent': 'okhttp/4.9.3', Accept: 'image/*,*/*' }
    };
    if (u.protocol === 'https:') { opts.rejectUnauthorized = false; opts.servername = u.hostname; }
    const req = lib.request(opts, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location && redirect < 3) {
        res.resume();
        fetchImageBuffer(new URL(res.headers.location, urlStr).toString(), redirect + 1).then(resolve, reject);
        return;
      }
      const chunks = []; let size = 0;
      res.on('data', (c) => { size += c.length; if (size <= 3 * 1024 * 1024) chunks.push(c); });
      res.on('end', () => resolve({ code: res.statusCode, headers: res.headers, buf: Buffer.concat(chunks) }));
      res.on('error', reject);
    });
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.on('error', reject);
    req.end();
  });
}

/* ---------------- HTTP 工具 ---------------- */
function readBody(req, limit = 6 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = []; let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size > limit) { reject(new Error('请求体过大')); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      if (!raw) { resolve({}); return; }
      try { resolve(JSON.parse(raw)); } catch (e) { resolve({}); }
    });
    req.on('error', reject);
  });
}
function sendJson(res, obj, status = 200) {
  const b = Buffer.from(JSON.stringify(obj), 'utf8');
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'Content-Length': b.length });
  res.end(b);
}

/* ---------------- 停车拍照（上传到 NAS 本机 /opt/hongqilink/parking 或程序目录 parking） ---------------- */
const PARK_EXT_MIME = { '.jpg': 'image/jpeg', '.png': 'image/png', '.webp': 'image/webp', '.gif': 'image/gif' };
let parkQueue = Promise.resolve();
function parkWithLock(fn) {
  const p = parkQueue.then(fn, fn);
  parkQueue = p.catch(() => {});
  return p;
}
function ensureParkDir() { fs.mkdirSync(PARK_DIR, { recursive: true }); }
function loadParkMeta() {
  try {
    const raw = fs.readFileSync(PARK_META, 'utf8');
    const arr = JSON.parse(raw);
    const list = Array.isArray(arr) ? arr : (arr && Array.isArray(arr.photos) ? arr.photos : []);
    return list.filter((p) => p && p.id && p.file && /^p_[a-z0-9]+_[a-f0-9]+\.(jpg|png|webp|gif)$/.test(p.file) &&
      fs.existsSync(path.join(PARK_DIR, p.file)));
  } catch (e) { return []; }
}
function saveParkMeta(list) {
  ensureParkDir();
  const tmp = PARK_META + '.tmp-' + process.pid;
  fs.writeFileSync(tmp, JSON.stringify({ version: 1, photos: list }, null, 2), 'utf8');
  fs.renameSync(tmp, PARK_META);
}
function parkPhotoUrl(file) { return '/api/hq/parkPhotos/file/' + encodeURIComponent(file); }
function publicParkList(list) {
  return list.map((p) => ({
    id: p.id, url: parkPhotoUrl(p.file), name: p.name || '停车照片',
    size: p.size || 0, mime: p.mime || 'image/jpeg', ts: p.ts || 0
  }));
}
function detectImage(buf) {
  if (!buf || buf.length < 12) return null;
  if (buf[0] === 0xFF && buf[1] === 0xD8 && buf[2] === 0xFF) return { mime: 'image/jpeg', ext: 'jpg' };
  if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4E && buf[3] === 0x47) return { mime: 'image/png', ext: 'png' };
  if (buf.slice(0, 4).toString('ascii') === 'RIFF' && buf.slice(8, 12).toString('ascii') === 'WEBP') return { mime: 'image/webp', ext: 'webp' };
  if (buf.slice(0, 4).toString('ascii') === 'GIF8') return { mime: 'image/gif', ext: 'gif' };
  return null;
}
function cleanPhotoName(v) {
  let s = String(v || '').replace(/[\\/:*?"<>|\r\n\t]+/g, ' ').trim();
  if (!s) s = '停车照片';
  return s.slice(0, 80);
}
function serveParkFile(req, res, name) {
  if (!/^p_[a-z0-9]+_[a-f0-9]+\.(jpg|png|webp|gif)$/i.test(name)) { res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' }); res.end('Bad file'); return; }
  const file = path.join(PARK_DIR, name);
  fs.stat(file, (err, st) => {
    if (err || !st.isFile()) { res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }); res.end('Not found'); return; }
    const ext = path.extname(file).toLowerCase();
    const etag = '"' + st.size.toString(16) + '-' + Math.floor(st.mtimeMs).toString(16) + '"';
    if (req.headers['if-none-match'] === etag) { res.writeHead(304); res.end(); return; }
    const headers = {
      'Content-Type': PARK_EXT_MIME[ext] || 'application/octet-stream',
      'Content-Length': st.size,
      'Cache-Control': 'public, max-age=31536000, immutable',
      'ETag': etag
    };
    res.writeHead(200, headers);
    if ((req.method || 'GET') === 'HEAD') { res.end(); return; }
    fs.createReadStream(file).pipe(res);
  });
}
/* 允许豆包在线版（https://*.doubao.link 等）直连本机服务：
   - CORS：仅放行豆包域名 / 本机 / 局域网来源
   - Private Network Access：响应 Chrome 的预检要求 */
function applyCors(req, res) {
  const origin = req.headers && req.headers.origin;
  if (!origin) return;
  let ok = false;
  try {
    const u = new URL(origin);
    const h = u.hostname || '';
    ok = /(^|\.)doubao\.link$/i.test(h) || /(^|\.)doubao\.com$/i.test(h) || /(^|\.)doubaoapp\.cn$/i.test(h) ||
      h === 'localhost' || h === '127.0.0.1' || /^192\.168\./.test(h) || /^10\./.test(h) || /^172\.(1[6-9]|2\d|3[01])\./.test(h);
  } catch (e) {}
  if (!ok) return;
  res.setHeader('Access-Control-Allow-Origin', origin);
  res.setHeader('Vary', 'Origin');
  res.setHeader('Access-Control-Allow-Methods', 'GET,POST,OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, X-HQ-Token, X-HQ-Aid, X-HQ-Kcid, X-HQ-Vin, X-HQ-Phone, X-HQ-Pin');
  res.setHeader('Access-Control-Allow-Private-Network', 'true');
  res.setHeader('Access-Control-Max-Age', '600');
}
function getSess(req) {
  const h = req.headers;
  let phone = '';
  try { phone = decodeURIComponent(String(h['x-hq-phone'] || '')); } catch (e) { phone = String(h['x-hq-phone'] || ''); }
  let pin = '';
  try { pin = decodeURIComponent(String(h['x-hq-pin'] || '')); } catch (e) { pin = String(h['x-hq-pin'] || ''); }
  return {
    token: String(h['x-hq-token'] || '').trim(),
    aid: String(h['x-hq-aid'] || '').trim(),
    vin: String(h['x-hq-vin'] || '').trim().toUpperCase(),
    kcId: String(h['x-hq-kcid'] || '').trim(),
    phone: phone.trim(),
    pin: pin.replace(/\D/g, '')
  };
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/* ---------------- 业务处理 ---------------- */
async function handleApi(req, res, pathname) {
  const sess = getSess(req);
  const method = req.method || 'GET';

  if (pathname === '/api/hq/ping') {
    sendJson(res, { ok: true, service: 'hongqilink-web', version: VERSION, node: process.version, cert: !!(P12 && PINNED_FP) });
    return true;
  }

  /* 停车拍照：最多 9 张，图片持久化保存在本机（NAS 上即 /opt/hongqilink/parking） */
  if (pathname === '/api/hq/parkPhotos' && method === 'GET') {
    await parkWithLock(async () => {
      const list = loadParkMeta();
      sendJson(res, { ok: true, max: PARK_MAX, photos: publicParkList(list) });
    });
    return true;
  }
  if (pathname === '/api/hq/parkPhotos' && method === 'POST') {
    await parkWithLock(async () => {
      let b;
      try { b = await readBody(req, 18 * 1024 * 1024); }
      catch (e) { sendJson(res, { ok: false, msg: '图片过大，单张请控制在 12MB 以内' }); return; }
      const dataUrl = String(b.dataUrl || b.data || '');
      const m = /^data:([^;,]+);base64,([\s\S]+)$/i.exec(dataUrl);
      if (!m) { sendJson(res, { ok: false, msg: '图片数据无效' }); return; }
      let buf;
      try { buf = Buffer.from(m[2].replace(/\s+/g, ''), 'base64'); } catch (e) { buf = null; }
      if (!buf || !buf.length) { sendJson(res, { ok: false, msg: '图片内容为空' }); return; }
      if (buf.length > 12 * 1024 * 1024) { sendJson(res, { ok: false, msg: '单张图片不能超过 12MB' }); return; }
      const info = detectImage(buf);
      if (!info) { sendJson(res, { ok: false, msg: '仅支持 JPG / PNG / WebP / GIF 图片' }); return; }
      const list = loadParkMeta();
      if (list.length >= PARK_MAX) { sendJson(res, { ok: false, code: 'FULL', msg: '最多保存 9 张停车照片，请先删除一张' }); return; }
      const id = 'p_' + Date.now().toString(36) + '_' + crypto.randomBytes(3).toString('hex');
      const file = id + '.' + info.ext;
      const abs = path.join(PARK_DIR, file);
      try {
        ensureParkDir();
        fs.writeFileSync(abs, buf);
        const item = { id, file, name: cleanPhotoName(b.name), size: buf.length, mime: info.mime, ts: Date.now() };
        list.push(item);
        saveParkMeta(list);
        sendJson(res, { ok: true, max: PARK_MAX, photo: publicParkList([item])[0], photos: publicParkList(list) });
      } catch (e) {
        try { fs.unlinkSync(abs); } catch (_) {}
        sendJson(res, { ok: false, msg: '照片保存失败：' + (e && e.message ? e.message : e) }, 500);
      }
    });
    return true;
  }
  if (pathname === '/api/hq/parkPhotos/delete' && method === 'POST') {
    await parkWithLock(async () => {
      let b;
      try { b = await readBody(req, 256 * 1024); } catch (e) { sendJson(res, { ok: false, msg: '请求无效' }); return; }
      const id = String(b.id || '').trim();
      const list = loadParkMeta();
      const idx = list.findIndex((p) => p.id === id);
      if (idx < 0) { sendJson(res, { ok: true, max: PARK_MAX, photos: publicParkList(list) }); return; }
      const [item] = list.splice(idx, 1);
      try { fs.unlinkSync(path.join(PARK_DIR, item.file)); } catch (e) {}
      try { saveParkMeta(list); } catch (e) { sendJson(res, { ok: false, msg: '删除失败：' + (e && e.message ? e.message : e) }, 500); return; }
      sendJson(res, { ok: true, max: PARK_MAX, photos: publicParkList(list) });
    });
    return true;
  }
  if (pathname.startsWith('/api/hq/parkPhotos/file/') && (method === 'GET' || method === 'HEAD')) {
    let name = '';
    try { name = decodeURIComponent(pathname.slice('/api/hq/parkPhotos/file/'.length)); } catch (e) {}
    serveParkFile(req, res, name);
    return true;
  }

  /* 手机联机码：电脑端登录页生成二维码，豆包在线版扫码后经局域网访问本机服务 */
  if (pathname === '/api/hq/netCode') {
    const urls = lanAddresses().map((ip) => 'http://' + ip + ':' + PORT);
    const primary = urls[0] || ('http://localhost:' + PORT);
    const name = os.hostname();
    const payload = { v: 1, u: primary, n: name, p: PORT };
    const code = 'HQNET.' + Buffer.from(JSON.stringify(payload), 'utf8').toString('base64');
    sendJson(res, { ok: true, code, url: primary, urls, name, version: VERSION });
    return true;
  }

  if (pathname === '/api/hq/sendCode' && method === 'POST') {
    const b = await readBody(req);
    const phone = String(b.phone || '').replace(/\D/g, '');
    if (!/^1[3-9]\d{9}$/.test(phone)) { sendJson(res, { ok: false, msg: '请输入正确的 11 位手机号' }); return true; }
    const url = HOST + '/faw-gaia/user/verifyCode/getVerifyCode?useFlag=carOwner_app_verifyLogin&mobile=' + encodeURIComponent(aesEnc(phone));
    const r = await gwRequest(url, { method: 'GET', extraHeaders: { 'Content-Type': '*/*' } });
    sendJson(res, resultJson(r));
    return true;
  }

  if (pathname === '/api/hq/login' && method === 'POST') {
    const b = await readBody(req);
    const phone = String(b.phone || '').replace(/\D/g, '');
    const code = String(b.code || '').replace(/\D/g, '');
    const payload = { inviteCode: '', mobile: aesEnc(phone), deviceId: DEVICE_ID + 'tsp2', verificationCode: aesEnc(code) };
    const r = await gwRequest(HOST + '/faw-gaia/user/account/vc/login', { method: 'POST', body: payload });
    if (!r.ok) { sendJson(res, Object.assign({ ok: false, msg: messageOf(r), expired: r.sessionExpired }, { code: r.code })); return true; }
    try {
      const o = JSON.parse(r.body);
      const d = o.data || {};
      const token = d.token || '';
      if (!token) { sendJson(res, { ok: false, msg: '登录失败，请稍后重试' }); return true; }
      sendJson(res, {
        ok: true, token, phone,
        nickName: d.nickName || '', aid: d.aid || '', kcId: d.cid || '',
        grayRefreshToken: d.grayRefreshToken || ''
      });
    } catch (e) { sendJson(res, { ok: false, msg: '解析登录结果失败' }); }
    return true;
  }

  /* 云端个人资料 */
  if (pathname === '/api/hq/cloudProfile' && method === 'POST') {
    if (!sess.kcId) { sendJson(res, { ok: false, msg: '当前登录态缺少云端资料标识，请重新登录' }); return true; }
    const q = '/members/nova/visitor/queryHomePageInfo?interviewId=' + encodeURIComponent(sess.kcId) + '&refreshTime=' + Date.now();
    const r = await hqAppRequest(q, { method: 'GET', sess });
    if (!r.ok) { sendJson(res, { ok: false, msg: r.error || '获取云端资料失败' }); return true; }
    try {
      const d = (JSON.parse(r.body) || {}).data || {};
      const nickName = d.nickname || '';
      const bio = d.userSignature || '';
      const avatarUrl = d.userImg || '';
      let avatar = '';
      if (avatarUrl) {
        try {
          const img = await fetchImageBuffer(avatarUrl);
          const ct = String((img.headers && img.headers['content-type']) || 'image/jpeg').split(';')[0].trim() || 'image/jpeg';
          if (img.code === 200 && img.buf.length > 0 && img.buf.length <= 2.5 * 1024 * 1024) {
            avatar = 'data:' + (ct.startsWith('image/') ? ct : 'image/jpeg') + ';base64,' + img.buf.toString('base64');
          }
        } catch (e) {}
      }
      sendJson(res, { ok: true, nickName, bio, avatarUrl, avatar, phone: sess.phone });
    } catch (e) { sendJson(res, { ok: false, msg: '解析云端资料失败' }); }
    return true;
  }

  if (pathname === '/api/hq/saveProfile' && method === 'POST') {
    const b = await readBody(req);
    const nick = String(b.nick == null ? '' : b.nick).trim();
    const bio = String(b.bio == null ? '' : b.bio).trim();
    const oldNick = String(b.oldNick == null ? '' : b.oldNick);
    if (!sess.kcId) { sendJson(res, { ok: false, msg: '当前登录态缺少云端资料标识，请重新登录' }); return true; }
    const payload = {};
    if (nick !== oldNick) payload.nickname = nick;
    payload.userSignature = bio;
    const r = await hqAppRequest('/mall/v1/apiCus/jc_user_ext/modifyUserExt', { method: 'POST', sess, body: payload });
    if (!r.ok) {
      let m = r.error || '同步失败';
      if (m === '同步失败' || !m) m = '请求失败';
      sendJson(res, { ok: false, msg: m });
      return true;
    }
    sendJson(res, { ok: true });
    return true;
  }

  if (pathname === '/api/hq/uploadAvatar' && method === 'POST') {
    const b = await readBody(req);
    if (!sess.kcId) { sendJson(res, { ok: false, msg: '当前登录态缺少云端资料标识，请重新登录' }); return true; }
    const m = /^data:image\/[a-zA-Z0-9.+-]+;base64,(.+)$/.exec(String(b.dataUrl || ''));
    if (!m) { sendJson(res, { ok: false, msg: '图片数据无效' }); return true; }
    const jpg = Buffer.from(m[1], 'base64');
    const boundary = '----HQWebBoundary' + crypto.randomBytes(10).toString('hex');
    const head = Buffer.from(
      '--' + boundary + '\r\n' +
      'Content-Disposition: form-data; name="imgFile"; filename="avatar.jpg"\r\n' +
      'Content-Type: image/jpeg\r\n\r\n', 'utf8');
    const tail = Buffer.from('\r\n--' + boundary + '--\r\n', 'utf8');
    const multipart = Buffer.concat([head, jpg, tail]);
    const up = await hqAppRequest('/contentcenter/base/v2/content/uploadPicUtils', {
      method: 'POST', sess, body: multipart,
      extraHeaders: { 'Content-Type': 'multipart/form-data; boundary=' + boundary, 'Content-Length': String(multipart.length) }
    });
    if (!up.ok) { sendJson(res, { ok: false, msg: up.error || '上传失败' }); return true; }
    let remoteUrl = '';
    try {
      const o = JSON.parse(up.body);
      const arr = o && o.data && o.data.result;
      if (Array.isArray(arr) && arr.length) remoteUrl = arr[0].mediaFullPath || '';
    } catch (e) {}
    if (!remoteUrl) { sendJson(res, { ok: false, msg: '云端未返回头像地址' }); return true; }
    const mod = await hqAppRequest('/mall/v1/apiCus/jc_user_ext/modifyUserExt', { method: 'POST', sess, body: { userImg: remoteUrl } });
    if (!mod.ok) { sendJson(res, { ok: false, msg: mod.error || '头像同步失败' }); return true; }
    sendJson(res, { ok: true, avatarUrl: remoteUrl });
    return true;
  }

  /* 高德网页逆地理（与 Android Api.reverseGeocode 对齐，无需登录态） */
  if (pathname === '/api/hq/regeo' && method === 'GET') {
    let q;
    try { q = new URL(req.url, 'http://localhost').searchParams; } catch (e) { q = null; }
    const lat = q ? String(q.get('lat') || '') : '';
    const lng = q ? String(q.get('lng') || '') : '';
    const la = Number(lat), lo = Number(lng);
    if (!lat || !lng || !isFinite(la) || !isFinite(lo) || la < -90 || la > 90 || lo < -180 || lo > 180) {
      sendJson(res, { ok: false, code: 0, body: '', msg: '坐标无效' });
      return true;
    }
    try {
      const r = await httpsRequest('https://www.amap.com/service/regeo?longitude=' + encodeURIComponent(lng) + '&latitude=' + encodeURIComponent(lat), {
        method: 'GET', insecure: true, timeout: 12000,
        headers: {
          'User-Agent': 'Mozilla/5.0 (Linux; Android 12) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Mobile Safari/537.36',
          Referer: 'https://www.amap.com/',
          Accept: 'application/json,text/plain,*/*'
        }
      });
      const body = r.body || '';
      sendJson(res, { ok: r.code === 200 && body.includes('"status":"1"'), code: r.code || 0, body: body });
    } catch (e) {
      sendJson(res, { ok: false, code: 0, body: '', msg: (e && e.message) || '逆地理查询失败' });
    }
    return true;
  }

  /* 需要登录态的业务接口 */
  const authed = new Set([
    '/api/hq/snapshot', '/api/hq/location', '/api/hq/vhl', '/api/hq/vehicleInfo',
    '/api/hq/driveSta', '/api/hq/driveHistory', '/api/hq/driveSummary', '/api/hq/driveList',
    '/api/hq/parking', '/api/hq/control', '/api/hq/pin/sendCode', '/api/hq/pin/reset',
    '/api/hq/hqRequest'
  ]);
  if (!authed.has(pathname)) return false;

  if (!sess.token) { sendJson(res, { ok: false, code: 401, expired: true, body: '', msg: '登录信息已过期，请重新登录' }); return true; }

  /* 当前账号的真实 VIN：未携带、格式不对或仍是公共默认占位 VIN 时，用登录令牌向官方查询该账号的默认车辆 */
  if (!VIN_RE.test(sess.vin) || sess.vin === DEFAULT_VIN) {
    const resolved = await resolveAccountVin(sess);
    if (resolved) sess.vin = resolved;
  }

  if (pathname === '/api/hq/snapshot' && method === 'POST') {
    const r = await gwRequest(HOST + '/vehicle-status/public/condition/getSnapshotV2', { method: 'POST', body: { vin: sess.vin }, withSession: sess });
    sendJson(res, resultJson(r)); return true;
  }
  if (pathname === '/api/hq/location' && method === 'GET') {
    const r = await gwRequest(HOST + '/location/public/location/getLastLocation?uniqueId=' + encodeURIComponent(sess.vin), { method: 'GET', withSession: sess });
    sendJson(res, resultJson(r)); return true;
  }
  if (pathname === '/api/hq/vhl' && method === 'GET') {
    const r = await gwRequest(HOST + '/vehicle-customer/vehCusRelation/getVhlInfo?vin=' + encodeURIComponent(sess.vin), { method: 'GET', withSession: sess });
    sendJson(res, resultJson(r)); return true;
  }
  if (pathname === '/api/hq/vehicleInfo' && method === 'GET') {
    const url = HOST + '/fusionLayer/ownership/queryDefaultVinByUserId?aid=' + encodeURIComponent(sess.aid) + '&token=' + encodeURIComponent(sess.token);
    const r = await gwRequest(url, { method: 'GET', withSession: sess, extraHeaders: { 'Content-Type': 'application/json' } });
    if (r.ok) {
      const vin = extractVinFromBody(r.body);
      if (vin) { sess.vin = vin; rememberVin(sess, vin); }
    }
    sendJson(res, resultJson(r)); return true;
  }
  if (pathname === '/api/hq/driveSta' && method === 'POST') {
    const r = await gwRequest(HOST + '/drive-behavior/public/drive/getAppDriveSta', { method: 'POST', body: { vin: sess.vin }, withSession: sess });
    sendJson(res, resultJson(r)); return true;
  }
  if (pathname === '/api/hq/driveHistory' && method === 'POST') {
    const r = await gwRequest(HOST + '/drive-behavior/public/ev-drive/getHistoryDriveInfos', { method: 'POST', body: { vin: sess.vin }, withSession: sess });
    sendJson(res, resultJson(r)); return true;
  }
  if (pathname === '/api/hq/driveSummary' && method === 'POST') {
    const b = await readBody(req);
    const period = String(b.period || 'year');
    const sub = period === 'week' ? '/getWeekDriveInfos' : (period === 'month' ? '/getMonthDriveInfos' : '/getYearDriveInfos');
    const r = await gwRequest(HOST + '/drive-behavior/public/ev-drive' + sub, { method: 'POST', body: { vin: sess.vin }, withSession: sess });
    sendJson(res, resultJson(r)); return true;
  }
  if (pathname === '/api/hq/driveList' && method === 'POST') {
    const b = await readBody(req);
    let pi = parseInt(b.pageIndex, 10); if (!Number.isFinite(pi) || pi < 1) pi = 1;
    let ps = parseInt(b.pageSize, 10); if (!Number.isFinite(ps) || ps < 1) ps = 10; if (ps > 50) ps = 50;
    const r = await gwRequest(HOST + '/drive-behavior/public/ev-drive/getDriveInfoList', { method: 'POST', body: { vin: sess.vin, pageIndex: pi, pageSize: ps }, withSession: sess });
    sendJson(res, resultJson(r)); return true;
  }
  if (pathname === '/api/hq/parking' && method === 'POST') {
    const r = await gwRequest(HOST + '/parkingphoto/queryParkingPhoto', { method: 'POST', body: { opId: '', vin: sess.vin }, withSession: sess });
    sendJson(res, resultJson(r)); return true;
  }
  /* 同步官方「红旗智联」控车服务安全密码（6 位 PIN）：短信验证码 + resetPinCode */
  if (pathname === '/api/hq/pin/sendCode' && method === 'POST') {
    if (!/^1[3-9]\d{9}$/.test(sess.phone)) {
      sendJson(res, { ok: false, msg: '当前登录账号缺少绑定手机号，请重新登录后再试' });
      return true;
    }
    const url = HOST + '/user/verifyCode/getVerifyCode?ruleFlag=defaultRule&useFlag=carOwner_app_resetPinCode&mobile=' + encodeURIComponent(sess.phone);
    const r = await gwRequest(url, { method: 'GET', withSession: sess, extraHeaders: { 'Content-Type': '*/*' } });
    if (!r.ok) {
      sendJson(res, { ok: false, code: r.code || 0, expired: !!r.sessionExpired, body: r.body || '', msg: '验证码发送失败：' + messageOf(r) });
      return true;
    }
    sendJson(res, { ok: true, msg: '验证码已发送' });
    return true;
  }
  if (pathname === '/api/hq/pin/reset' && method === 'POST') {
    const b = await readBody(req);
    const code = String(b.code || '').replace(/\D/g, '');
    const pin = String(b.pin || b.newPin || '').replace(/\D/g, '');
    if (!/^\d{4,8}$/.test(code)) { sendJson(res, { ok: false, msg: '请输入正确的短信验证码' }); return true; }
    if (!/^\d{6}$/.test(pin)) { sendJson(res, { ok: false, msg: '请输入 6 位数字新安全码' }); return true; }
    if (!/^1[3-9]\d{9}$/.test(sess.phone)) {
      sendJson(res, { ok: false, msg: '当前登录账号缺少绑定手机号，请重新登录后再试' });
      return true;
    }
    const form = [
      'verifyCode=' + encodeURIComponent(aesEnc(code)),
      'ruleFlag=defaultRule',
      'useFlag=carOwner_app_resetPinCode',
      'pinCode=' + encodeURIComponent(aesEnc(pin)),
      'vin=' + encodeURIComponent(sess.vin || DEFAULT_VIN),
      'dealType=encrypt',
      'version=1'
    ].join('&');
    const r = await gwRequest(HOST + '/vehicle-customer/vehicleAccRel/resetPinCode', {
      method: 'POST', body: form, withSession: sess,
      extraHeaders: { 'Content-Type': 'application/x-www-form-urlencoded' }
    });
    if (!r.ok) {
      sendJson(res, { ok: false, code: r.code || 0, expired: !!r.sessionExpired, body: r.body || '', msg: '同步官方安全密码失败：' + messageOf(r) });
      return true;
    }
    sendJson(res, { ok: true, msg: '官方安全密码已修改', body: r.body || '' });
    return true;
  }

  /* 通用 hqapp（fawcshop）业务接口代理（与 Android Api.hqRequest 对齐）：
     供充电/维保预约/服务权益/服务记录/保养计划等账号业务数据使用。
     仅允许访问 hqapp.faw.cn 官方域名下的路径，避免被当作开放代理。 */
  if (pathname === '/api/hq/hqRequest' && method === 'POST') {
    let b;
    try { b = await readBody(req, 512 * 1024); } catch (e) { sendJson(res, { ok: false, code: 0, body: '', msg: '请求无效' }); return true; }
    const m = String(b.method || 'GET').trim().toUpperCase() === 'POST' ? 'POST' : 'GET';
    let p = String(b.path || '').trim();
    if (!p || p.length > 1500 || /[\r\n]/.test(p)) { sendJson(res, { ok: false, code: 0, body: '', msg: '接口路径无效' }); return true; }
    if (/^https?:\/\//i.test(p)) {
      let u;
      try { u = new URL(p); } catch (e) { u = null; }
      if (!u || u.hostname !== 'hqapp.faw.cn') { sendJson(res, { ok: false, code: 0, body: '', msg: '仅支持红旗官方业务接口' }); return true; }
      p = u.pathname.replace(/^\/fawcshop(?=\/)/, '') + u.search;
    }
    if (p.charAt(0) !== '/') p = '/' + p;
    if (p.indexOf('..') >= 0) { sendJson(res, { ok: false, code: 0, body: '', msg: '接口路径无效' }); return true; }
    let payload = null;
    if (m === 'POST') {
      if (typeof b.body === 'string') payload = b.body.trim() ? b.body : '{}';
      else if (b.body && typeof b.body === 'object') payload = JSON.stringify(b.body);
      else payload = '{}';
    }
    const r = await hqAppRequest(p, { method: m, sess, body: payload });
    const bodyText = r.body || '';
    const expired = !!r.sessionExpired || /user\.0032|登录信息已过期|登录已过期|"code"\s*:\s*"?401"?|token[^,}]*(失效|过期|无效)/i.test(bodyText);
    sendJson(res, { ok: r.code === 200, code: r.code || 0, body: bodyText, msg: r.error || '', expired: expired });
    return true;
  }

  if (pathname === '/api/hq/control' && method === 'POST') {
    const b = await readBody(req);
    const op = String(b.op || '');
    const opType = String(b.opType || '');
    let ext = {};
    try { ext = b.ext ? (typeof b.ext === 'string' ? JSON.parse(b.ext) : b.ext) : {}; } catch (e) { ext = {}; }
    const pin = String(sess.pin || '').replace(/\D/g, '');
    if (pin.length !== 6) {
      sendJson(res, { ok: false, code: 'PIN_REQUIRED', msg: '请先填写 6 位服务安全密码（与红旗智联一致）' });
      return true;
    }
    const payload = {
      vin: sess.vin, op,
      pin: aesEnc(pin), source: 'APP', deviceId: DEVICE_ID,
      extendAttribute: ext || {}, version: 1, needVehStateOnResp: true
    };
    if (opType) payload.opType = opType;
    const r = await gwRequest(HOST + '/ca-vehicle-control/public/control/control?source=user', { method: 'POST', body: payload, withSession: sess });
    if (!r.ok) { sendJson(res, resultJson(r)); return true; }
    let operationId = '';
    try { operationId = JSON.parse(r.body).operationId || ''; } catch (e) {}
    if (!operationId) { sendJson(res, { ok: true, state: 'SUCCEED', msg: '指令已下发' }); return true; }
    const deadline = Date.now() + 45000;
    while (Date.now() < deadline) {
      await sleep(1200);
      const pr = await gwRequest(HOST + '/ca-vehicle-control/public/control/polling?appId=&operationid=' + encodeURIComponent(operationId), { method: 'POST', body: '', withSession: sess });
      if (pr.code !== 200 || !pr.body) continue;
      try {
        const po = JSON.parse(pr.body);
        const rs = po.result || null;
        const st = rs ? String(rs.status || '') : '';
        if (st === 'SUCCEED') { sendJson(res, { ok: true, state: 'SUCCEED', msg: '执行成功' }); return true; }
        if (st === 'FAILED') {
          const em = rs.errMessage || rs.errorMessage || '车辆执行失败';
          sendJson(res, { ok: false, state: 'FAILED', msg: em }); return true;
        }
      } catch (e) {}
    }
    sendJson(res, { ok: true, state: 'IN_PROGRESS', msg: '指令已下发，车辆长时间无响应（可能已离线）' });
    return true;
  }

  return false;
}

/* ---------------- 静态文件 ---------------- */
const MIME = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8', '.mjs': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8', '.png': 'image/png', '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg', '.glb': 'model/gltf-binary', '.gif': 'image/gif', '.webp': 'image/webp', '.svg': 'image/svg+xml', '.ico': 'image/x-icon',
  '.glb': 'model/gltf-binary', '.gltf': 'model/gltf+json', '.txt': 'text/plain; charset=utf-8',
  '.woff2': 'font/woff2', '.wasm': 'application/wasm'
};
function serveStatic(req, res, pathname) {
  let rel = decodeURIComponent(pathname);
  if (rel === '/' || rel === '') rel = '/index.html';
  const file = path.normalize(path.join(PUBLIC_DIR, rel));
  if (!file.startsWith(PUBLIC_DIR)) { res.writeHead(403); res.end('Forbidden'); return; }
  fs.stat(file, (err, st) => {
    if (err || !st.isFile()) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Not found');
      return;
    }
    const ext = path.extname(file).toLowerCase();
    const etag = '"' + st.size.toString(16) + '-' + Math.floor(st.mtimeMs).toString(16) + '"';
    if (req.headers['if-none-match'] === etag) { res.writeHead(304); res.end(); return; }
    const headers = {
      'Content-Type': MIME[ext] || 'application/octet-stream',
      'Content-Length': st.size,
      'Cache-Control': ext === '.glb' || ext === '.jpg' || ext === '.png' ? 'public, max-age=86400' : 'no-cache',
      'ETag': etag
    };
    res.writeHead(200, headers);
    if ((req.method || 'GET') === 'HEAD') { res.end(); return; }
    fs.createReadStream(file).pipe(res);
  });
}

/* ---------------- 服务启动 ---------------- */
const server = http.createServer(async (req, res) => {
  try {
    const u = new URL(req.url || '/', 'http://localhost');
    if (u.pathname.startsWith('/api/')) {
      applyCors(req, res);
      if ((req.method || 'GET') === 'OPTIONS') { res.writeHead(204); res.end(); return; }
      const handled = await handleApi(req, res, u.pathname);
      if (!handled) sendJson(res, { ok: false, msg: '接口不存在' }, 404);
      return;
    }
    serveStatic(req, res, u.pathname);
  } catch (e) {
    try { sendJson(res, { ok: false, msg: '服务内部错误：' + (e && e.message ? e.message : e) }, 500); } catch (_) {}
  }
});

function lanAddresses() {
  const arr = [];
  const virtual = /(vmware|virtualbox|vbox|hyper-v|vethernet|wsl|docker|clash|mihomo|tun|tap|meta|zerotier|tailscale|loopback|npcap|bluetooth)/i;
  try {
    for (const [name, list] of Object.entries(os.networkInterfaces())) {
      if (virtual.test(name || '')) continue;
      for (const ni of list || []) {
        if (ni.family === 'IPv4' && !ni.internal && !/^169\.254\./.test(ni.address)) arr.push(ni.address);
      }
    }
  } catch (e) {}
  /* 优先 192.168.x.x（常见家用 Wi-Fi），其次 10.x / 172.16-31.x */
  const score = (ip) => (/^192\.168\./.test(ip) ? 0 : (/^10\./.test(ip) ? 1 : 2));
  arr.sort((a, b) => score(a) - score(b));
  return arr;
}

server.on('error', (e) => {
  if (e && e.code === 'EADDRINUSE') {
    console.error('\n[端口被占用] ' + PORT + ' 已被占用。请关闭占用该端口的程序，或设置环境变量 PORT=其他端口 后重试。\n');
  } else {
    console.error('[服务启动失败]', e);
  }
  process.exit(1);
});

server.listen(PORT, '0.0.0.0', () => {
  console.log('');
  console.log('  ╭──────────────────────────────────────────────╮');
  console.log('  │        红旗LINK 网页版  ·  本机服务已启动       │');
  console.log('  ╰──────────────────────────────────────────────╯');
  console.log('');
  console.log('  本机访问：  http://localhost:' + PORT);
  for (const ip of lanAddresses()) console.log('  局域网访问：http://' + ip + ':' + PORT + '   （同一 Wi-Fi 下手机 / 平板可用）');
  console.log('');
  console.log('  证书状态：  ' + (P12 && PINNED_FP ? '已加载（mTLS + 固定网关证书）' : '缺失，在线登录不可用（体验模式仍可使用）'));
  console.log('  手机联机：  本页登录页点「手机联机」显示二维码；豆包在线版点「联机到电脑端」扫码即可');
  console.log('  体验模式：  打开页面点击「先逛逛 · 体验模式（演示数据）」即可免登录预览');
  console.log('  按 Ctrl+C 停止服务');
  console.log('');
  if (!process.argv.includes('--no-open')) {
    if (process.platform === 'win32') exec('start "" "http://localhost:' + PORT + '"');
    else if (process.platform === 'darwin') exec('open "http://localhost:' + PORT + '"');
  }
});