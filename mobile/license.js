/* K线训练 · 离线授权（与「交易看板」同一套算法与密钥）
 *
 * 授权码结构（v2，17 字节 → Crockford Base32 28 位，展示为 TB-XXXX-…）：
 *   [0]      版本 0x02
 *   [1..3]   到期日：自 1970-01-01 起的天数（大端 24 位），当天 23:59:59 前有效
 *   [4..7]   本机指纹摘要 4 字节（全 0 = 不绑定设备的通用码）
 *   [8..16]  HMAC-SHA256(SECRET, 前 8 字节) 的前 9 字节
 *
 * 本机指纹：SHA256("tb-fp-v1|" + 设备标识) 前 4 字节 → FP-XXXXXXXX。
 *   网页端没有 ANDROID_ID，用首次生成并存在 localStorage 的随机设备号代替（与安卓端同一盐，互不通用）。
 *
 * 试用：首次启动起 3 天；试用结束后必须输入授权码。试用起点带 HMAC 校验，手改会直接判过期。
 *
 * 注意：网页端的密钥在前端可见，属于离线方案的固有弱点；如需更强的防破解，得走服务端校验。
 */
(function () {
  'use strict';

  var SECRET = [
    0x8C, 0x2D, 0xB9, 0x9E, 0xF1, 0x6F, 0x37, 0xA3, 0xAB, 0x0B,
    0x30, 0x99, 0xFB, 0x30, 0x66, 0xC9, 0x56, 0xEF, 0x65, 0x72
  ];
  var B32 = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
  var VER = 0x02, BODY_LEN = 28, MAC_LEN = 9, RAW_LEN = 17;
  var FP_SALT = 'tb-fp-v1|';
  var TRIAL_DAYS = 3;
  var DAY = 86400000;

  /* ---------------- SHA-256 / HMAC ---------------- */
  var K = [
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2
  ];

  function rotr(x, n) { return (x >>> n) | (x << (32 - n)); }

  function sha256(bytes) {
    var H = [0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a,
             0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19];
    var l = bytes.length;
    var total = Math.ceil((l + 9) / 64) * 64;
    var buf = new Uint8Array(total);
    buf.set(bytes);
    buf[l] = 0x80;
    var bits = l * 8;
    var dv = new DataView(buf.buffer);
    dv.setUint32(total - 8, Math.floor(bits / 4294967296));
    dv.setUint32(total - 4, bits >>> 0);

    var w = new Uint32Array(64);
    for (var off = 0; off < total; off += 64) {
      for (var t = 0; t < 16; t++) w[t] = dv.getUint32(off + t * 4);
      for (t = 16; t < 64; t++) {
        var s0 = rotr(w[t - 15], 7) ^ rotr(w[t - 15], 18) ^ (w[t - 15] >>> 3);
        var s1 = rotr(w[t - 2], 17) ^ rotr(w[t - 2], 19) ^ (w[t - 2] >>> 10);
        w[t] = (w[t - 16] + s0 + w[t - 7] + s1) >>> 0;
      }
      var a = H[0], b = H[1], c = H[2], d = H[3], e = H[4], f = H[5], g = H[6], h = H[7];
      for (t = 0; t < 64; t++) {
        var S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
        var ch = (e & f) ^ (~e & g);
        var t1 = (h + S1 + ch + K[t] + w[t]) >>> 0;
        var S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
        var maj = (a & b) ^ (a & c) ^ (b & c);
        var t2 = (S0 + maj) >>> 0;
        h = g; g = f; f = e; e = (d + t1) >>> 0;
        d = c; c = b; b = a; a = (t1 + t2) >>> 0;
      }
      H[0] = (H[0] + a) >>> 0; H[1] = (H[1] + b) >>> 0;
      H[2] = (H[2] + c) >>> 0; H[3] = (H[3] + d) >>> 0;
      H[4] = (H[4] + e) >>> 0; H[5] = (H[5] + f) >>> 0;
      H[6] = (H[6] + g) >>> 0; H[7] = (H[7] + h) >>> 0;
    }
    var out = new Uint8Array(32);
    var odv = new DataView(out.buffer);
    for (var i = 0; i < 8; i++) odv.setUint32(i * 4, H[i]);
    return out;
  }

  function hmac(key, msg) {
    var block = new Uint8Array(64);
    block.set(key);
    var ipad = new Uint8Array(64), opad = new Uint8Array(64);
    for (var i = 0; i < 64; i++) {
      ipad[i] = block[i] ^ 0x36;
      opad[i] = block[i] ^ 0x5c;
    }
    var inner = new Uint8Array(64 + msg.length);
    inner.set(ipad); inner.set(msg, 64);
    var h1 = sha256(inner);
    var outer = new Uint8Array(64 + 32);
    outer.set(opad); outer.set(h1, 64);
    return sha256(outer);
  }

  function utf8(s) {
    var out = [];
    for (var i = 0; i < s.length; i++) {
      var c = s.charCodeAt(i);
      if (c < 0x80) out.push(c);
      else if (c < 0x800) { out.push(0xc0 | (c >> 6), 0x80 | (c & 63)); }
      else if (c < 0xd800 || c >= 0xe000) { out.push(0xe0 | (c >> 12), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63)); }
      else {
        i++;
        var c2 = 0x10000 + (((c & 0x3ff) << 10) | (s.charCodeAt(i) & 0x3ff));
        out.push(0xf0 | (c2 >> 18), 0x80 | ((c2 >> 12) & 63), 0x80 | ((c2 >> 6) & 63), 0x80 | (c2 & 63));
      }
    }
    return new Uint8Array(out);
  }

  function hex(bytes, n) {
    var s = '';
    for (var i = 0; i < n; i++) s += ('0' + (bytes[i] & 0xff).toString(16)).slice(-2).toUpperCase();
    return s;
  }

  /* ---------------- 设备指纹 ---------------- */
  var LS = {
    code: 'kt_license_code',
    trial: 'kt_trial_sig',
    dev: 'kt_device_id'
  };

  function read(k) { try { return localStorage.getItem(k) || ''; } catch (e) { return ''; } }
  function write(k, v) { try { localStorage.setItem(k, v); } catch (e) { } }

  function deviceId() {
    var id = read(LS.dev);
    if (id && id.length >= 16) return id;
    var rnd = [];
    if (window.crypto && crypto.getRandomValues) {
      var a = new Uint8Array(16);
      crypto.getRandomValues(a);
      for (var i = 0; i < a.length; i++) rnd.push(('0' + a[i].toString(16)).slice(-2));
    } else {
      for (var j = 0; j < 16; j++) rnd.push(('0' + Math.floor(Math.random() * 256).toString(16)).slice(-2));
    }
    id = rnd.join('') + String(Date.now());
    write(LS.dev, id);
    return id;
  }

  var fpCache = null;
  function fingerprint() {
    if (fpCache) return fpCache;
    var d = sha256(utf8(FP_SALT + deviceId()));
    fpCache = 'FP-' + hex(d, 4);
    return fpCache;
  }

  function fpBytes() {
    var f = fingerprint().slice(3);
    return [parseInt(f.slice(0, 2), 16), parseInt(f.slice(2, 4), 16),
            parseInt(f.slice(4, 6), 16), parseInt(f.slice(6, 8), 16)];
  }

  /* ---------------- 授权码 ---------------- */
  function idxOf(ch) { return B32.indexOf(ch); }

  function decode(raw) {
    if (!raw) return null;
    var up = String(raw).trim().toUpperCase();
    var sb = '';
    for (var i = 0; i < up.length; i++) {
      var ch = up.charAt(i);
      if (ch === '-' || ch === ' ' || ch === '_' || ch === '\t' || ch === '\n' || ch === '\r') continue;
      if (ch === 'I' || ch === 'L') ch = '1';
      else if (ch === 'O') ch = '0';
      if (idxOf(ch) < 0) return null;
      sb += ch;
    }
    if (sb.length === BODY_LEN + 2 && sb.slice(0, 2) === 'TB') sb = sb.slice(2);
    if (sb.length !== BODY_LEN) return null;
    if ((idxOf(sb.charAt(BODY_LEN - 1)) & 0x0f) !== 0) return null;   // 末位低 4 位必须为 0

    var out = new Uint8Array(RAW_LEN);
    var bitBuf = 0, bitCnt = 0, oi = 0;
    for (i = 0; i < sb.length; i++) {
      bitBuf = (bitBuf << 5) | idxOf(sb.charAt(i));
      bitCnt += 5;
      if (bitCnt >= 8) {
        bitCnt -= 8;
        if (oi < out.length) out[oi++] = (bitBuf >> bitCnt) & 0xff;
      }
    }
    return oi === RAW_LEN ? out : null;
  }

  /** 验签 + 解析到期时间；失败返回 -1 */
  function expiryOfBytes(b) {
    if (!b || b[0] !== VER) return -1;
    var days = ((b[1] & 0xff) << 16) | ((b[2] & 0xff) << 8) | (b[3] & 0xff);
    var msg = b.slice(0, 8);
    var mac = hmac(SECRET, msg);
    var diff = 0;
    for (var i = 0; i < MAC_LEN; i++) diff |= (mac[i] ^ b[8 + i]);
    if (diff !== 0) return -1;
    var d = new Date(days * DAY);
    // 到期日当天 23:59:59（本地时区）前有效
    return new Date(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), 23, 59, 59).getTime();
  }

  function isGeneral(b) { return b[4] === 0 && b[5] === 0 && b[6] === 0 && b[7] === 0; }

  /** 'ok' | 'bad' | 'expired' | 'device' */
  function check(raw) {
    var b = decode(raw);
    if (!b) return { status: 'bad', expiry: -1, bound: '' };
    var exp = expiryOfBytes(b);
    if (exp <= 0) return { status: 'bad', expiry: -1, bound: '' };
    var bound = isGeneral(b) ? '' : 'FP-' + hex(b.slice(4, 8), 4);
    if (exp <= Date.now()) return { status: 'expired', expiry: exp, bound: bound };
    if (bound) {
      var fp = fpBytes();
      if (fp[0] !== b[4] || fp[1] !== b[5] || fp[2] !== b[6] || fp[3] !== b[7]) {
        return { status: 'device', expiry: exp, bound: bound };
      }
    }
    return { status: 'ok', expiry: exp, bound: bound };
  }

  /* ---------------- 试用期 ---------------- */
  function sigOf(start) {
    var m = utf8(deviceId() + '|' + start);
    return hex(hmac(SECRET, m), 8);
  }

  function trialStart() {
    var raw = read(LS.trial);
    if (raw) {
      var parts = raw.split('.');
      if (parts.length === 2 && /^\d+$/.test(parts[0]) && parts[1] === sigOf(parts[0])) {
        return Number(parts[0]);
      }
      return -1;    // 被改过 → 当作已过期
    }
    var now = Date.now();
    write(LS.trial, now + '.' + sigOf(String(now)));
    return now;
  }

  /** 试用剩余天数（<=0 表示已到期） */
  function trialLeftDays() {
    var s = trialStart();
    if (s < 0) return 0;
    var left = s + TRIAL_DAYS * DAY - Date.now();
    return left <= 0 ? 0 : Math.ceil(left / DAY);
  }

  /* ---------------- 对外 ---------------- */
  function status() {
    var code = read(LS.code);
    if (code) {
      var r = check(code);
      if (r.status === 'ok') {
        return { mode: 'license', left: 0, expiry: r.expiry, fingerprint: fingerprint(), code: code };
      }
      if (r.status !== 'expired') {
        // 签名坏 / 绑错设备 → 清掉，回落到试用判断
        write(LS.code, '');
      }
    }
    var left = trialLeftDays();
    return {
      mode: left > 0 ? 'trial' : 'locked',
      left: left,
      expiry: 0,
      fingerprint: fingerprint(),
      code: ''
    };
  }

  function activate(raw) {
    var r = check(raw);
    if (r.status === 'ok') {
      write(LS.code, String(raw).trim());
      return { ok: true, status: 'ok', expiry: r.expiry };
    }
    return { ok: false, status: r.status, expiry: r.expiry, bound: r.bound, fingerprint: fingerprint() };
  }

  function fmtDay(ms) {
    if (!ms || ms <= 0) return '—';
    var d = new Date(ms);
    var p = function (n) { return (n < 10 ? '0' : '') + n; };
    return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate());
  }

  window.KTLicense = {
    TRIAL_DAYS: TRIAL_DAYS,
    status: status,
    activate: activate,
    check: check,
    fingerprint: fingerprint,
    trialLeftDays: trialLeftDays,
    fmtDay: fmtDay,
    // 便于自检与排障
    _internal: { sha256: sha256, hmac: hmac, utf8: utf8, decode: decode, SECRET: SECRET }
  };
})();
