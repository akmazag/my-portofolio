/**
 * SourceRegistry.gs — source configuration, health tracking, seed catalogue
 * and the built-in Source Feasibility Probe.
 *
 * IMPORTANT: seeded sources contain ONLY the official root domains of each
 * organisation, are DISABLED and NOT verified. An admin must confirm the
 * exact promo page / feed URL (via the probe) and the source's terms of use
 * before enabling. No endpoint, token or response structure is invented.
 */
var SourceRegistry = (function () {

  /** [name, group, type, rootUrl, partnerKey, defaultPlatforms, defaultPayments, note] */
  var SEED = [
    ['Cinema XXI — Website Resmi', 'PRIMARY', 'HTML', 'https://21cineplex.com/', 'XXI', ['XXI_WEB'], [], 'Domain resmi Cinema XXI. Verifikasi URL halaman promo & ketentuan penggunaan situs.'],
    ['Cinema XXI App / m.tix', 'PRIMARY', 'MANUAL', 'https://21cineplex.com/', 'XXI', ['XXI_APP'], [], 'Promo di aplikasi umumnya tidak memiliki API publik; gunakan input manual / newsletter resmi.'],
    ['TIX ID', 'PRIMARY', 'HTML', 'https://www.tix.id/', 'TIXID', ['TIX_ID'], [], 'Tidak ada API publik terdokumentasi. Verifikasi halaman promo/robots.txt sebelum mengaktifkan.'],
    ['Publikasi Resmi Cinema XXI (Newsletter)', 'PRIMARY', 'GMAIL', '', 'XXI', [], [], 'Newsletter resmi yang sudah Anda langgani, diberi label Gmail XXI-PROMO.'],
    ['Bank BCA — Promo', 'SECONDARY', 'HTML', 'https://www.bca.co.id/', 'BCA', [], [], 'Verifikasi URL halaman promo hiburan/bioskop.'],
    ['Bank Mandiri — Promo', 'SECONDARY', 'HTML', 'https://www.bankmandiri.co.id/', 'MANDIRI', [], [], 'Verifikasi URL halaman promo.'],
    ['Bank BRI — Promo', 'SECONDARY', 'HTML', 'https://bri.co.id/', 'BRI', [], [], 'Verifikasi URL halaman promo.'],
    ['Bank BNI — Promo', 'SECONDARY', 'HTML', 'https://www.bni.co.id/', 'BNI', [], [], 'Verifikasi URL halaman promo.'],
    ['Bank CIMB Niaga — Promo', 'SECONDARY', 'HTML', 'https://www.cimbniaga.co.id/', 'CIMB', [], [], 'Verifikasi URL halaman promo.'],
    ['DANA — Promo', 'SECONDARY', 'HTML', 'https://www.dana.id/', 'DANA', [], ['EWALLET'], 'Verifikasi URL halaman promo.'],
    ['GoPay — Promo', 'SECONDARY', 'HTML', 'https://www.gojek.com/', 'GOPAY', [], ['EWALLET'], 'Verifikasi URL halaman promo GoPay.'],
    ['OVO — Promo', 'SECONDARY', 'HTML', 'https://www.ovo.id/', 'OVO', [], ['EWALLET'], 'Verifikasi URL halaman promo.'],
    ['ShopeePay — Promo', 'SECONDARY', 'MANUAL', '', 'SHOPEEPAY', [], ['EWALLET'], 'Isi URL halaman promo resmi ShopeePay setelah diverifikasi.'],
    ['Input Manual Admin', 'PRIMARY', 'MANUAL', '', '', [], [], 'Promo yang dimasukkan Admin dari materi resmi (brosur, memo internal, email partner).'],
    ['Webhook Partner', 'SECONDARY', 'WEBHOOK', '', '', [], [], 'Untuk partner yang mendukung push notification ke endpoint doPost.']
  ];

  /** [key, name, type, aliases, website(root), defaultPayments] — root domains only */
  var PARTNER_SEED = [
    ['XXI', 'Cinema XXI', 'CINEMA', ['cinema xxi', 'cinema 21', '21cineplex', 'xxi'], 'https://21cineplex.com/', []],
    ['TIXID', 'TIX ID', 'PLATFORM', ['tix id', 'tixid', 'tix.id'], 'https://www.tix.id/', []],
    ['BCA', 'Bank BCA', 'BANK', ['bca', 'bank central asia'], 'https://www.bca.co.id/', []],
    ['MANDIRI', 'Bank Mandiri', 'BANK', ['mandiri', 'livin by mandiri', 'livin'], 'https://www.bankmandiri.co.id/', []],
    ['BRI', 'Bank BRI', 'BANK', ['bri', 'bank rakyat indonesia', 'brimo'], 'https://bri.co.id/', []],
    ['BNI', 'Bank BNI', 'BANK', ['bni', 'bank negara indonesia', 'wondr'], 'https://www.bni.co.id/', []],
    ['CIMB', 'Bank CIMB Niaga', 'BANK', ['cimb niaga', 'cimb', 'octo'], 'https://www.cimbniaga.co.id/', []],
    ['DANA', 'DANA', 'EWALLET', ['dana'], 'https://www.dana.id/', ['EWALLET']],
    ['GOPAY', 'GoPay', 'EWALLET', ['gopay', 'go pay'], 'https://www.gojek.com/', ['EWALLET']],
    ['OVO', 'OVO', 'EWALLET', ['ovo'], 'https://www.ovo.id/', ['EWALLET']],
    ['SHOPEEPAY', 'ShopeePay', 'EWALLET', ['shopeepay', 'shopee pay'], '', ['EWALLET']]
  ];

  function list() { return DB.table('SOURCE_CONFIG').active(); }

  function get(id) { return DB.table('SOURCE_CONFIG').get(id); }

  function health(id) { return DB.table('SOURCE_HEALTH').get(id); }

  /** All hosts a source may contact: its own + explicit allowlist + partner hosts. */
  function allowedHosts(src) {
    var hosts = (src.allowedHosts || []).slice();
    if (src.url) hosts.push(Utils.hostOf(src.url));
    if (src.partnerId) {
      var p = DB.table('MASTER_PARTNER').get(src.partnerId);
      if (p) hosts = hosts.concat(p.allowedHosts || []);
    }
    return Utils.uniq(hosts.filter(Boolean));
  }

  /** Sources due for this sync run. */
  function runnable(now) {
    var t = (now || new Date()).getTime();
    return list().filter(function (s) {
      if (!s.enabled || !s.verifiedByAdmin) return false;
      if (s.sourceType === SOURCE_TYPES.MANUAL) return false;
      if (s.sourceType === SOURCE_TYPES.WEBHOOK) return true; // drains pushed payloads
      var h = health(s.sourceId);
      var min = Number(s.minIntervalMinutes) || 0;
      if (h && h.lastAttemptAt && min > 0) {
        var last = Utils.parseIso(h.lastAttemptAt);
        // back off further when failing: interval * 2^failures (max 24h)
        var factor = Math.min(Math.pow(2, Number(h.consecutiveFailures) || 0), 24 * 60 / Math.max(min, 1));
        if (last && t - last.getTime() < min * factor * 60000) return false;
      }
      return true;
    });
  }

  function validateConfig_(d) {
    var type = String(d.sourceType || '').toUpperCase();
    if (!SOURCE_TYPES[type]) throw new Error('Tipe sumber tidak valid.');
    var url = String(d.url || '').trim();
    if (url && !/^https:\/\/[^\s]+$/i.test(url)) throw new Error('URL sumber wajib HTTPS.');
    if ((type === 'RSS' || type === 'JSON_API' || type === 'HTML') && !url) throw new Error('URL wajib diisi untuk tipe ' + type);
    var cfg = d.configJson;
    if (typeof cfg === 'string') {
      cfg = cfg.trim() ? Utils.safeJson(cfg, undefined) : {};
      if (cfg === undefined) throw new Error('configJson bukan JSON valid.');
    }
    cfg = cfg || {};
    ['itemPattern', 'linkPattern'].forEach(function (k) {
      if (cfg[k]) { try { new RegExp(cfg[k]); } catch (e) { throw new Error(k + ' bukan regex valid: ' + e.message); } }
    });
    if (type === 'GMAIL' && !cfg.query && !cfg.label) throw new Error('Sumber GMAIL wajib memiliki configJson.query atau configJson.label.');
    if (d.authPropertyKey && !/^[A-Z0-9_]{3,60}$/.test(d.authPropertyKey)) throw new Error('authPropertyKey harus NAMA Script Property (huruf besar/angka/_), bukan token.');
    return {
      name: Utils.sanitize(d.name, 120), sourceGroup: d.sourceGroup === 'SECONDARY' ? 'SECONDARY' : 'PRIMARY', sourceType: type, url: url,
      allowedHosts: Utils.toList(d.allowedHosts).map(function (h) { return h.toLowerCase().replace(/^https?:\/\//, '').replace(/\/.*$/, ''); }),
      partnerId: d.partnerId || '', defaultPlatforms: Utils.toList(d.defaultPlatforms).filter(function (x) { return PLATFORMS[x]; }),
      defaultPaymentMethods: Utils.toList(d.defaultPaymentMethods).filter(function (x) { return PAYMENT_METHODS[x]; }),
      enabled: !!d.enabled, verifiedByAdmin: !!d.verifiedByAdmin, respectRobots: d.respectRobots !== false,
      minIntervalMinutes: Utils.clamp(Number(d.minIntervalMinutes) || 60, 5, 1440), maxItemsPerRun: Utils.clamp(Number(d.maxItemsPerRun) || 50, 1, 300),
      fullListing: !!d.fullListing, configJson: cfg, authPropertyKey: d.authPropertyKey || '',
      legalBasis: Utils.sanitize(d.legalBasis, 1000), notes: Utils.sanitize(d.notes, 2000)
    };
  }

  function save(d, actor) {
    var v = validateConfig_(d);
    if (v.enabled && !v.verifiedByAdmin && v.sourceType !== 'MANUAL') throw new Error('Sumber harus ditandai "Diverifikasi Admin" (URL & ketentuan penggunaan) sebelum diaktifkan.');
    if (v.enabled && v.sourceType !== 'MANUAL' && v.sourceType !== 'GMAIL' && v.sourceType !== 'WEBHOOK' && !v.legalBasis) {
      throw new Error('Isi "Dasar Legal / Izin Akses" (mis. API resmi, RSS publik, izin tertulis) sebelum mengaktifkan.');
    }
    var t = DB.table('SOURCE_CONFIG');
    var rec;
    if (d.sourceId && t.get(d.sourceId)) rec = t.update(d.sourceId, v, actor.email).record;
    else rec = t.insert(v, actor.email);
    t.commit();
    var h = DB.table('SOURCE_HEALTH');
    if (!h.get(rec.sourceId)) { h.insert({ sourceId: rec.sourceId, status: v.enabled ? HEALTH.NEVER : HEALTH.DISABLED, consecutiveFailures: 0, totalRuns: 0, totalFailures: 0, updatedAt: Utils.nowIso() }); }
    else if (!v.enabled) h.update(rec.sourceId, { status: HEALTH.DISABLED, updatedAt: Utils.nowIso() });
    h.commit();
    return rec;
  }

  /** Record the outcome of a run for a source. */
  function recordResult(sourceId, r) {
    var t = DB.table('SOURCE_HEALTH');
    var h = t.get(sourceId) || t.insert({ sourceId: sourceId, consecutiveFailures: 0, totalRuns: 0, totalFailures: 0 });
    var patch = {
      lastAttemptAt: Utils.nowIso(), lastHttpCode: r.code || 0, lastLatencyMs: r.latencyMs || 0,
      totalRuns: (Number(h.totalRuns) || 0) + 1, updatedAt: Utils.nowIso()
    };
    if (r.blocked) {
      patch.status = HEALTH.BLOCKED; patch.lastError = r.error; patch.robotsAllowed = 'NO';
      patch.consecutiveFailures = (Number(h.consecutiveFailures) || 0) + 1;
      patch.totalFailures = (Number(h.totalFailures) || 0) + 1;
    } else if (r.ok) {
      patch.lastSuccessAt = Utils.nowIso();
      patch.consecutiveFailures = 0;
      patch.status = r.empty ? HEALTH.DEGRADED : HEALTH.HEALTHY;
      patch.lastError = r.empty ? 'Respons kosong — data terakhir dipertahankan' : '';
      if (r.etag !== undefined) patch.lastEtag = r.etag || '';
      if (r.lastModified !== undefined) patch.lastModified = r.lastModified || '';
      if (r.contentHash) patch.lastContentHash = r.contentHash;
      if (r.items !== undefined) patch.itemsLastRun = r.items;
      patch.robotsAllowed = 'YES';
    } else {
      var fails = (Number(h.consecutiveFailures) || 0) + 1;
      patch.consecutiveFailures = fails;
      patch.totalFailures = (Number(h.totalFailures) || 0) + 1;
      patch.status = fails >= 3 ? HEALTH.DOWN : HEALTH.DEGRADED;
      patch.lastError = Utils.truncate(r.error || 'Unknown error', 1000);
    }
    t.update(sourceId, patch);
    return t.get(sourceId);
  }

  /** Health list with derived staleness (no successful verification within N hours). */
  function healthOverview() {
    var staleH = Settings.get('STALE_AFTER_HOURS') || 24;
    var now = Date.now();
    var hmap = {};
    DB.table('SOURCE_HEALTH').all().forEach(function (h) { hmap[h.sourceId] = h; });
    return list().map(function (s) {
      var h = hmap[s.sourceId] || {};
      var status = h.status || (s.enabled ? HEALTH.NEVER : HEALTH.DISABLED);
      if (!s.enabled) status = HEALTH.DISABLED;
      var last = Utils.parseIso(h.lastSuccessAt);
      var stale = s.enabled && s.sourceType !== 'MANUAL' && s.sourceType !== 'WEBHOOK' && (!last || now - last.getTime() > staleH * 3600000);
      if (stale && status === HEALTH.HEALTHY) status = HEALTH.STALE;
      return {
        sourceId: s.sourceId, name: s.name, sourceGroup: s.sourceGroup, sourceType: s.sourceType, url: s.url, enabled: s.enabled,
        verifiedByAdmin: s.verifiedByAdmin, status: status, stale: stale, lastAttemptAt: h.lastAttemptAt || null,
        lastSuccessAt: h.lastSuccessAt || null, lastHttpCode: h.lastHttpCode || null, lastLatencyMs: h.lastLatencyMs || null,
        consecutiveFailures: h.consecutiveFailures || 0, lastError: h.lastError || '', itemsLastRun: h.itemsLastRun || 0,
        totalRuns: h.totalRuns || 0, totalFailures: h.totalFailures || 0, robotsAllowed: h.robotsAllowed || ''
      };
    });
  }

  /**
   * Feasibility probe for a URL: HTTP status, content type, robots.txt,
   * RSS/Atom autodiscovery, JSON-LD, OpenGraph, client-side rendering hint.
   * Writes nothing; returns a report the admin can read before enabling.
   */
  function probe(url, extraHosts) {
    if (!/^https:\/\//i.test(String(url || ''))) throw new Error('URL wajib HTTPS.');
    var allow = Utils.uniq([Utils.hostOf(url)].concat(extraHosts || []));
    var report = { url: url, checkedAt: Utils.nowIso(), robots: null, http: null, contentType: null, discovery: null, recommendation: '' };
    try { report.robots = FetchEngine.robotsCheck(url); } catch (e) { report.robots = { allowed: false, reason: Utils.errMsg(e) }; }
    var res = FetchEngine.fetchOne({ url: url, allow: allow, respectRobots: false }, { maxRetries: 1 });
    report.http = { code: res.code, ok: res.ok, error: res.error || null, latencyMs: res.latencyMs, bytes: (res.text || '').length };
    report.contentType = (res.headers || {})['content-type'] || '';
    report.etag = !!(res.headers || {}).etag;
    report.lastModified = !!(res.headers || {})['last-modified'];
    if (res.ok) {
      var ct = report.contentType.toLowerCase();
      if (/json/.test(ct)) report.discovery = { format: 'JSON', keys: Object.keys(Utils.safeJson(res.text, {}) || {}).slice(0, 20) };
      else if (/xml|rss|atom/.test(ct) || /^\s*<\?xml|<rss|<feed/i.test(res.text)) report.discovery = { format: 'FEED', items: Parser.rss(res.text, url).length };
      else report.discovery = Object.assign({ format: 'HTML' }, Parser.discover(res.text, url));
    }
    var rec = [];
    if (report.robots && !report.robots.allowed) rec.push('robots.txt tidak mengizinkan akses otomatis → gunakan input manual / newsletter / minta izin resmi.');
    if (!res.ok) rec.push('URL tidak dapat diakses dari Apps Script (' + (res.error || res.code) + ').');
    var d = report.discovery || {};
    if (d.format === 'FEED') rec.push('Feed tersedia → gunakan tipe RSS (paling stabil).');
    if (d.format === 'JSON') rec.push('Respons JSON → gunakan JSON_API hanya jika endpoint terdokumentasi/diizinkan pemilik.');
    if (d.feeds && d.feeds.length) rec.push('Feed terdeteksi: ' + d.feeds[0] + ' → uji URL tersebut.');
    if (d.jsonLdCount) rec.push('Structured data JSON-LD tersedia (' + d.jsonLdCount + ' item).');
    if (d.likelyClientRendered) rec.push('Konten tampaknya dirender JavaScript (SPA) → UrlFetchApp tidak dapat membacanya; gunakan alternatif resmi.');
    if (d.format === 'HTML' && !d.jsonLdCount && !(d.feeds || []).length && !d.likelyClientRendered) rec.push('HTML statis → butuh linkPattern/itemPattern yang dikonfigurasi Admin; pastikan ketentuan situs mengizinkan.');
    report.recommendation = rec.join(' ');
    return report;
  }

  /** Seed catalogue + partners (idempotent, by name). */
  function seed(actor) {
    var pt = DB.table('MASTER_PARTNER');
    var keyToId = {};
    PARTNER_SEED.forEach(function (p) {
      var ex = pt.findOne(function (x) { return x.name === p[1]; });
      if (!ex) ex = pt.insert({ name: p[1], partnerType: p[2], aliases: p[3], website: p[4], allowedHosts: p[4] ? [Utils.hostOf(p[4])] : [], defaultPaymentMethods: p[5] }, actor);
      keyToId[p[0]] = ex.partnerId;
    });
    pt.commit();
    var st = DB.table('SOURCE_CONFIG');
    var ht = DB.table('SOURCE_HEALTH');
    SEED.forEach(function (s) {
      if (st.findOne(function (x) { return x.name === s[0]; })) return;
      var cfg = s[2] === 'GMAIL' ? { label: 'XXI-PROMO', query: 'newer_than:14d', maxThreads: 30 } : (s[2] === 'HTML' ? { linkPattern: '', itemPattern: '', followLimit: 10, useJsonLd: true } : {});
      var rec = st.insert({
        name: s[0], sourceGroup: s[1], sourceType: s[2], url: s[3], allowedHosts: s[3] ? [Utils.hostOf(s[3])] : [],
        partnerId: keyToId[s[4]] || '', defaultPlatforms: s[5], defaultPaymentMethods: s[6], enabled: s[2] === 'MANUAL',
        verifiedByAdmin: s[2] === 'MANUAL', respectRobots: true, minIntervalMinutes: s[2] === 'GMAIL' ? 30 : 60, maxItemsPerRun: 50,
        fullListing: false, configJson: cfg, authPropertyKey: '', legalBasis: s[2] === 'MANUAL' ? 'Input manusia dari materi resmi' : '',
        notes: 'BELUM DIVERIFIKASI. ' + s[7]
      }, actor);
      ht.insert({ sourceId: rec.sourceId, status: rec.enabled ? HEALTH.NEVER : HEALTH.DISABLED, consecutiveFailures: 0, totalRuns: 0, totalFailures: 0, updatedAt: Utils.nowIso() });
    });
    st.commit(); ht.commit();
  }

  function manualSourceId() {
    var s = list().filter(function (x) { return x.sourceType === 'MANUAL' && x.name === 'Input Manual Admin'; })[0] ||
      list().filter(function (x) { return x.sourceType === 'MANUAL'; })[0];
    return s ? s.sourceId : null;
  }

  return { list: list, get: get, health: health, allowedHosts: allowedHosts, runnable: runnable, save: save,
    recordResult: recordResult, healthOverview: healthOverview, probe: probe, seed: seed, manualSourceId: manualSourceId };
})();
