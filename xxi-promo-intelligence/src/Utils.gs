/**
 * Utils.gs — pure helpers (no sheet access). Safe to unit-test in isolation.
 */
var Utils = (function () {
  var MONTHS = {
    januari: 1, jan: 1, january: 1, februari: 2, feb: 2, february: 2, pebruari: 2, maret: 3, mar: 3, march: 3,
    april: 4, apr: 4, mei: 5, may: 5, juni: 6, jun: 6, june: 6, juli: 7, jul: 7, july: 7,
    agustus: 8, agu: 8, agt: 8, aug: 8, august: 8, agst: 8, september: 9, sep: 9, sept: 9,
    oktober: 10, okt: 10, oct: 10, october: 10, november: 11, nov: 11, nop: 11,
    desember: 12, des: 12, dec: 12, december: 12
  };
  var STOPWORDS = ('dan atau di ke dari untuk dengan yang pada promo promosi spesial special the a an of for ' +
    'with on at in to by xxi cinema cinemaxxi nikmati dapatkan berlaku periode hanya setiap bagi ' +
    'nasabah pengguna pakai pake via new baru hingga sampai s d sd').split(' ');
  var STOP = {};
  STOPWORDS.forEach(function (w) { STOP[w] = true; });

  function uuid(prefix) {
    var id = Utilities.getUuid().replace(/-/g, '').substring(0, 16).toUpperCase();
    return (prefix ? prefix + '-' : '') + id;
  }

  function now() { return new Date(); }

  function fmt(date, pattern) {
    return Utilities.formatDate(date, APP.TZ, pattern || APP.TS_FMT);
  }

  function nowIso() { return fmt(new Date(), APP.TS_FMT); }

  function today() { return fmt(new Date(), APP.DATE_FMT); }

  /** Parse 'yyyy-MM-dd' as a WIB calendar date (00:00 WIB). */
  function parseDate(s) {
    if (!s) return null;
    if (s instanceof Date) return s;
    var m = String(s).match(/^(\d{4})-(\d{2})-(\d{2})/);
    if (!m) return null;
    // WIB = UTC+7, fixed (no DST)
    return new Date(Date.UTC(+m[1], +m[2] - 1, +m[3], -7, 0, 0));
  }

  function parseIso(s) {
    if (!s) return null;
    if (s instanceof Date) return s;
    var d = new Date(String(s));
    return isNaN(d.getTime()) ? null : d;
  }

  function isValidYmd(s) {
    var m = String(s || '').match(/^(\d{4})-(\d{2})-(\d{2})$/);
    if (!m) return false;
    var y = +m[1], mo = +m[2], d = +m[3];
    if (mo < 1 || mo > 12 || d < 1) return false;
    var dim = new Date(Date.UTC(y, mo, 0)).getUTCDate();
    return d <= dim && y >= 2000 && y <= 2100;
  }

  function ymd(y, m, d) {
    var s = y + '-' + (m < 10 ? '0' : '') + m + '-' + (d < 10 ? '0' : '') + d;
    return isValidYmd(s) ? s : null;
  }

  /** Whole-day difference between two yyyy-MM-dd strings (b - a). */
  function daysBetween(a, b) {
    var da = parseDate(a), db = parseDate(b);
    if (!da || !db) return null;
    return Math.round((db.getTime() - da.getTime()) / 86400000);
  }

  function addDays(ymdStr, n) {
    var d = parseDate(ymdStr);
    if (!d) return null;
    return fmt(new Date(d.getTime() + n * 86400000), APP.DATE_FMT);
  }

  function bytesToHex(bytes) {
    var out = [];
    for (var i = 0; i < bytes.length; i++) {
      var b = (bytes[i] + 256) % 256;
      out.push((b < 16 ? '0' : '') + b.toString(16));
    }
    return out.join('');
  }

  function sha256(str) {
    return bytesToHex(Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, String(str), Utilities.Charset.UTF_8));
  }

  function hmac(str, key) {
    return bytesToHex(Utilities.computeHmacSha256Signature(String(str), String(key), Utilities.Charset.UTF_8));
  }

  /** Constant-time string comparison. */
  function safeEqual(a, b) {
    a = String(a || ''); b = String(b || '');
    var diff = a.length ^ b.length;
    for (var i = 0; i < Math.max(a.length, b.length); i++) {
      diff |= (a.charCodeAt(i) || 0) ^ (b.charCodeAt(i) || 0);
    }
    return diff === 0;
  }

  function randomToken() {
    return sha256(Utilities.getUuid() + ':' + Utilities.getUuid() + ':' + Date.now() + ':' + Math.random());
  }

  var ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', ndash: '-', mdash: '-',
    rsquo: "'", lsquo: "'", rdquo: '"', ldquo: '"', hellip: '...', bull: '•', middot: '·' };

  function decodeEntities(s) {
    return String(s || '').replace(/&(#x?[0-9a-f]+|[a-z]+);/gi, function (all, code) {
      if (code.charAt(0) === '#') {
        var n = code.charAt(1).toLowerCase() === 'x' ? parseInt(code.substring(2), 16) : parseInt(code.substring(1), 10);
        return isNaN(n) || n > 0x10FFFF ? '' : String.fromCodePoint(n);
      }
      var v = ENTITIES[code.toLowerCase()];
      return v === undefined ? all : v;
    });
  }

  /** HTML → readable plain text (block elements become newlines). */
  function stripHtml(html) {
    var s = String(html || '');
    s = s.replace(/<!--[\s\S]*?-->/g, ' ')
      .replace(/<(script|style|noscript|svg|iframe|template)[\s\S]*?<\/\1>/gi, ' ')
      .replace(/<br\s*\/?>/gi, '\n')
      .replace(/<\/(p|div|li|h[1-6]|tr|section|article|ul|ol|table)>/gi, '\n')
      .replace(/<li[^>]*>/gi, '\n• ')
      .replace(/<[^>]+>/g, ' ');
    s = decodeEntities(s);
    return s.replace(/[ \t\f\v ]+/g, ' ').replace(/\s*\n\s*/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
  }

  /** Remove control chars, markup and cap length. Used for every untrusted string. */
  function sanitize(s, maxLen) {
    if (s === null || s === undefined) return '';
    var out = String(s).replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '');
    out = out.replace(/<[^>]*>/g, '').trim();
    var cap = maxLen || 2000;
    return out.length > cap ? out.substring(0, cap) : out;
  }

  function escapeHtml(s) {
    return String(s === null || s === undefined ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  function normalizeText(s) {
    return String(s || '').toLowerCase()
      .normalize('NFD').replace(/[̀-ͯ]/g, '')
      .replace(/&/g, ' dan ')
      .replace(/[^a-z0-9%]+/g, ' ')
      .replace(/\s+/g, ' ').trim();
  }

  function tokens(s) {
    return normalizeText(s).split(' ').filter(function (t) { return t && !STOP[t] && t.length > 1; });
  }

  function jaccard(a, b) {
    var A = {}, B = {}, inter = 0, union = 0, k;
    tokens(a).forEach(function (t) { A[t] = true; });
    tokens(b).forEach(function (t) { B[t] = true; });
    for (k in A) { union++; if (B[k]) inter++; }
    for (k in B) { if (!A[k]) union++; }
    return union === 0 ? 0 : inter / union;
  }

  /** Sørensen–Dice on character bigrams (robust to small spelling differences). */
  function dice(a, b) {
    a = normalizeText(a).replace(/ /g, ''); b = normalizeText(b).replace(/ /g, '');
    if (a === b) return a ? 1 : 0;
    if (a.length < 2 || b.length < 2) return 0;
    var map = {}, i, bg, hits = 0;
    for (i = 0; i < a.length - 1; i++) { bg = a.substr(i, 2); map[bg] = (map[bg] || 0) + 1; }
    for (i = 0; i < b.length - 1; i++) {
      bg = b.substr(i, 2);
      if (map[bg] > 0) { map[bg]--; hits++; }
    }
    return (2 * hits) / (a.length + b.length - 2);
  }

  function similarity(a, b) {
    return Math.round((0.55 * jaccard(a, b) + 0.45 * dice(a, b)) * 1000) / 1000;
  }

  function safeJson(s, fallback) {
    if (s === null || s === undefined || s === '') return fallback === undefined ? null : fallback;
    if (typeof s === 'object') return s;
    try { return JSON.parse(s); } catch (e) { return fallback === undefined ? null : fallback; }
  }

  function chunk(arr, n) {
    var out = [];
    for (var i = 0; i < arr.length; i += n) out.push(arr.slice(i, i + n));
    return out;
  }

  function uniq(arr) {
    var seen = {}, out = [];
    (arr || []).forEach(function (v) {
      if (v === null || v === undefined || v === '') return;
      var k = String(v);
      if (!seen[k]) { seen[k] = true; out.push(v); }
    });
    return out;
  }

  function toList(v) {
    if (v === null || v === undefined || v === '') return [];
    if (Array.isArray(v)) return uniq(v.map(function (x) { return String(x).trim(); }));
    return uniq(String(v).split(/[|,]/).map(function (x) { return x.trim(); }));
  }

  function hostOf(url) {
    var m = String(url || '').match(/^https?:\/\/([^\/?#:]+)/i);
    return m ? m[1].toLowerCase() : '';
  }

  /** true if host equals an allowlisted host or is a subdomain of it. */
  function hostAllowed(host, allowlist) {
    host = String(host || '').toLowerCase();
    if (!host) return false;
    return (allowlist || []).some(function (h) {
      h = String(h || '').toLowerCase().replace(/^\*\./, '');
      return h && (host === h || host.slice(-(h.length + 1)) === '.' + h);
    });
  }

  function isHttpUrl(url) { return /^https?:\/\/[^\s<>"']+$/i.test(String(url || '')); }

  function absoluteUrl(href, base) {
    href = decodeEntities(String(href || '').trim());
    if (!href || /^(javascript|data|mailto|tel):/i.test(href)) return '';
    if (/^https?:\/\//i.test(href)) return href;
    var m = String(base || '').match(/^(https?:\/\/[^\/]+)(\/[^?#]*)?/i);
    if (!m) return '';
    if (href.indexOf('//') === 0) return base.split(':')[0] + ':' + href;
    if (href.charAt(0) === '/') return m[1] + href;
    var path = (m[2] || '/').replace(/[^\/]*$/, '');
    return m[1] + path + href;
  }

  function clamp(n, lo, hi) { return Math.max(lo, Math.min(hi, n)); }

  function truncate(s, n) { s = String(s || ''); return s.length > n ? s.substring(0, n - 1) + '…' : s; }

  function formatRupiah(n) {
    if (n === null || n === undefined || n === '' || isNaN(n)) return '';
    return 'Rp' + Math.round(Number(n)).toString().replace(/\B(?=(\d{3})+(?!\d))/g, '.');
  }

  /** Prevent formula injection in Sheets/CSV: values starting with = + - @ are stored as text. */
  function sheetSafe(v) {
    if (typeof v !== 'string') return v;
    return /^[=+\-@]/.test(v) ? "'" + v : v;
  }

  function pick(obj, keys) {
    var o = {};
    keys.forEach(function (k) { if (obj && obj[k] !== undefined) o[k] = obj[k]; });
    return o;
  }

  function isEmpty(v) {
    return v === null || v === undefined || v === '' || (Array.isArray(v) && v.length === 0);
  }

  function sameValue(a, b) {
    if (isEmpty(a) && isEmpty(b)) return true;
    if (Array.isArray(a) || Array.isArray(b)) {
      var x = toList(a).slice().sort().join('|'), y = toList(b).slice().sort().join('|');
      return x === y;
    }
    if (typeof a === 'number' || typeof b === 'number') return Number(a) === Number(b);
    return String(a) === String(b);
  }

  function errMsg(e) { return (e && e.message) ? e.message : String(e); }

  return {
    MONTHS: MONTHS, uuid: uuid, now: now, fmt: fmt, nowIso: nowIso, today: today, parseDate: parseDate,
    parseIso: parseIso, isValidYmd: isValidYmd, ymd: ymd, daysBetween: daysBetween, addDays: addDays,
    sha256: sha256, hmac: hmac, safeEqual: safeEqual, randomToken: randomToken, decodeEntities: decodeEntities,
    stripHtml: stripHtml, sanitize: sanitize, escapeHtml: escapeHtml, normalizeText: normalizeText,
    tokens: tokens, jaccard: jaccard, dice: dice, similarity: similarity, safeJson: safeJson, chunk: chunk,
    uniq: uniq, toList: toList, hostOf: hostOf, hostAllowed: hostAllowed, isHttpUrl: isHttpUrl,
    absoluteUrl: absoluteUrl, clamp: clamp, truncate: truncate, formatRupiah: formatRupiah,
    sheetSafe: sheetSafe, pick: pick, isEmpty: isEmpty, sameValue: sameValue, errMsg: errMsg
  };
})();
