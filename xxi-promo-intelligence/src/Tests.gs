/**
 * Tests.gs — automated test suite + DEMO fixtures.
 *
 * runAllTests() runs against a SEPARATE test spreadsheet (TEST_SPREADSHEET_ID,
 * auto-created). It wipes and reseeds ONLY that spreadsheet, injects mock
 * transports for HTTP / AI / notifications, and never creates real triggers.
 * Production data is never touched; all fixtures are labelled [DEMO].
 */
var TestKit = (function () {
  var results = [];

  function assert(cond, msg) { if (!cond) throw new Error('Assertion failed: ' + msg); }
  function eq(a, b, msg) { if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error((msg || 'eq') + ' — expected ' + JSON.stringify(b) + ' got ' + JSON.stringify(a)); }

  function test(name, fn) {
    var t0 = Date.now();
    try { fn(); results.push({ name: name, ok: true, ms: Date.now() - t0 }); }
    catch (e) { results.push({ name: name, ok: false, ms: Date.now() - t0, error: Utils.errMsg(e) }); }
  }

  function reset() { results = []; }
  function report() { return results.slice(); }
  return { assert: assert, eq: eq, test: test, reset: reset, report: report };
})();

/** Mock HTTP transport: routes[url] = response | function(params) -> response */
var MockHttp = (function () {
  var routes = {}, calls = [];
  function set(url, resp) { routes[url] = resp; }
  function clear() { routes = {}; calls = []; }
  function fetch(params) {
    calls.push(params.url);
    var r = routes[params.url];
    if (r === undefined) {
      if (/\/robots\.txt$/.test(params.url)) return { code: 404, text: '', headers: {} };
      return { code: 404, text: 'not found', headers: {} };
    }
    return typeof r === 'function' ? r(params) : r;
  }
  function count(url) { return calls.filter(function (c) { return c === url; }).length; }
  return { set: set, clear: clear, fetch: fetch, count: count, calls: function () { return calls; } };
})();

function rss_(items) {
  return '<?xml version="1.0"?><rss version="2.0"><channel><title>DEMO</title>' + items.map(function (i) {
    return '<item><guid>' + i.id + '</guid><title><![CDATA[' + i.title + ']]></title><link>' + (i.link || 'https://demo.test.invalid/p/' + i.id) +
      '</link><description><![CDATA[' + i.body + ']]></description><pubDate>' + (i.pub || 'Mon, 01 Dec 2026 08:00:00 +0700') + '</pubDate></item>';
  }).join('') + '</channel></rss>';
}

var DemoData = (function () {
  var OUTLETS = [
    { outletCode: 'DEMO-JKT1', name: '[DEMO] Plaza Demo XXI', city: 'Jakarta Pusat', province: 'DKI Jakarta', area: 'Jakarta', aliases: ['plaza demo xxi'] },
    { outletCode: 'DEMO-JKT2', name: '[DEMO] Demo Square XXI', city: 'Jakarta Selatan', province: 'DKI Jakarta', area: 'Jakarta', aliases: ['demo square xxi'] },
    { outletCode: 'DEMO-BDG1', name: '[DEMO] Bandung Demo Mall XXI', city: 'Bandung', province: 'Jawa Barat', area: 'Jawa Barat', aliases: ['bandung demo mall xxi'] },
    { outletCode: 'DEMO-BAL1', name: '[DEMO] Bali Demo Walk XXI', city: 'Badung', province: 'Bali', area: 'Bali Nusra', aliases: ['bali demo walk xxi'] },
    { outletCode: 'DEMO-MKS1', name: '[DEMO] Makassar Demo XXI', city: 'Makassar', province: 'Sulawesi Selatan', area: 'Sulawesi', aliases: ['makassar demo xxi'] }
  ];
  var PARTNERS = [
    { name: '[DEMO] Bank Demo Nusantara', partnerType: 'BANK', aliases: ['bank demo nusantara', 'bdn'], allowedHosts: ['demo.test.invalid'] },
    { name: '[DEMO] DemoPay', partnerType: 'EWALLET', aliases: ['demopay'], defaultPaymentMethods: ['EWALLET'], allowedHosts: ['demo.test.invalid'] }
  ];

  function ensureMasters(actor) {
    OUTLETS.forEach(function (o) { try { MasterData.saveOutlet(o, { email: actor }); } catch (e) { /* exists */ } });
    PARTNERS.forEach(function (p) { try { MasterData.savePartner(p, { email: actor }); } catch (e) { /* exists */ } });
    CacheManager.invalidate('MASTER_OUTLET'); CacheManager.invalidate('MASTER_PARTNER');
  }

  function fmtId(d) {
    var M = ['Januari', 'Februari', 'Maret', 'April', 'Mei', 'Juni', 'Juli', 'Agustus', 'September', 'Oktober', 'November', 'Desember'];
    return Number(d.substring(8, 10)) + ' ' + M[Number(d.substring(5, 7)) - 1] + ' ' + d.substring(0, 4);
  }

  /** Scenario catalogue, dates relative to today so every lifecycle state is present. */
  function scenarios() {
    var t = Utils.today(), a = function (n) { return Utils.addDays(t, n); };
    return [
      ['[DEMO] Diskon 50% Tiket Nonton dengan Kartu Kredit Bank Demo Nusantara', 'Nikmati diskon 50% maks. Rp25.000 untuk pembelian tiket di aplikasi Cinema XXI menggunakan kartu kredit Bank Demo Nusantara. Periode ' + fmtId(a(-10)) + ' - ' + fmtId(a(20)) + '. Berlaku di seluruh bioskop Cinema XXI.\nSyarat & Ketentuan:\n1. Minimal transaksi Rp100.000.\n2. Kuota terbatas per hari.\nCara mendapatkan:\nPilih kartu kredit saat pembayaran di m.tix.', true],
      ['[DEMO] Cashback Rp20.000 DemoPay untuk Popcorn Combo', 'Cashback Rp20.000 untuk pembelian Popcorn Combo di Cafe XXI dengan DemoPay. Berlaku ' + fmtId(a(-3)) + ' - ' + fmtId(a(2)) + '. Berlaku di seluruh bioskop. S&K: minimal transaksi Rp50.000, berlaku setiap Senin - Kamis.', false],
      ['[DEMO] Buy 1 Get 1 Tiket IMAX Weekend', 'Beli 1 gratis 1 tiket IMAX setiap Sabtu dan Minggu di Plaza Demo XXI. Promo berlaku ' + fmtId(a(5)) + ' - ' + fmtId(a(35)) + '. Khusus di Plaza Demo XXI.\nSyarat & Ketentuan: pembelian via TIX ID.', true],
      ['[DEMO] Potongan Rp15.000 QRIS Akhir Pekan', 'Potongan Rp15.000 pembayaran QRIS di box office. Berlaku ' + fmtId(a(-30)) + ' - ' + fmtId(a(-2)) + '. Berlaku di seluruh bioskop Cinema XXI.', false],
      ['[DEMO] Promo Spesial Wilayah Jawa Barat', 'Diskon 30% tiket reguler khusus wilayah Jawa Barat dengan kartu debit Bank Demo Nusantara. Periode ' + fmtId(a(-1)) + ' - ' + fmtId(a(1)) + '.', false],
      ['[DEMO] Nobar Premiere Film Lokal', 'Special screening premiere film lokal. Info lengkap menyusul di aplikasi Cinema XXI.', false],
      ['[DEMO] Diskon 25% The Premiere Bali', 'Diskon 25% The Premiere khusus di Bali Demo Walk XXI dengan DemoPay. Berlaku ' + fmtId(a(0)) + ' - ' + fmtId(a(14)) + '. Hanya berlaku di Bali Demo Walk XXI.', false],
      ['[DEMO] Cashback 10% Member Poin', 'Cashback 10% maks. Rp30.000 dalam bentuk poin untuk member. Berlaku ' + fmtId(a(-5)) + ' - ' + fmtId(a(45)) + ' di seluruh bioskop Cinema XXI. Kode promo: DEMOXXI10', false]
    ];
  }

  /** Seeds DEMO promos into the current (demo/test) database through the real pipeline. */
  function seed() {
    var env = DB.env();
    if (env === 'PRODUCTION') throw new Error('DemoData.seed() ditolak di database PRODUCTION.');
    ensureMasters('demo');
    var srcT = DB.table('SOURCE_CONFIG');
    var src = srcT.findOne(function (x) { return x.name === '[DEMO] Feed Simulasi'; });
    if (!src) {
      src = srcT.insert({ name: '[DEMO] Feed Simulasi', sourceGroup: 'PRIMARY', sourceType: 'MANUAL', url: '', enabled: true, verifiedByAdmin: true,
        respectRobots: true, minIntervalMinutes: 60, maxItemsPerRun: 50, fullListing: false, configJson: {}, legalBasis: 'Data simulasi DEMO', notes: 'DEMO' }, 'demo');
      srcT.commit();
      DB.table('SOURCE_HEALTH').insert({ sourceId: src.sourceId, status: HEALTH.HEALTHY, lastSuccessAt: Utils.nowIso(), lastAttemptAt: Utils.nowIso(), consecutiveFailures: 0, totalRuns: 1, totalFailures: 0, itemsLastRun: 8 });
      DB.table('SOURCE_HEALTH').commit();
    }
    var s = PromoService.session('demo');
    var partners = MasterData.partners(), outlets = MasterData.outlets();
    var created = 0;
    scenarios().forEach(function (sc, i) {
      var item = { externalId: 'DEMO-' + (i + 1), title: sc[0], text: sc[1], url: 'https://demo.test.invalid/promo/' + (i + 1), imageUrl: '', publishedAt: Utils.nowIso() };
      var ext = RuleExtractor.extract(item, { partners: partners, outlets: outlets, source: src, refDate: new Date() });
      var v = ValidationEngine.validate(ext.fields, { sourceGroup: 'PRIMARY', evidence: ext.evidence });
      v.promo.outlets = ext.fields.outlets;
      var r = PromoService.applyCandidate(s, { promo: v.promo, validation: v, sourceId: src.sourceId, externalId: item.externalId, sourceUrl: item.url,
        sourceTitle: item.title, contentHash: Utils.sha256(item.text), method: 'RULE', isDemo: true });
      if (r.action === 'CREATED') { created++; if (sc[2]) DB.table('PROMO_MASTER').update(r.promoId, { featured: true }, 'demo'); }
    });
    PromoService.commit(s);
    NotificationService.emitAll(s.events.map(function (e) { e.isDemo = true; return e; }));
    DB.table('SYNC_LOG').appendRows([{ syncId: Utils.uuid('SYN'), triggerType: 'TEST', startedAt: Utils.nowIso(), finishedAt: Utils.nowIso(), durationMs: 1200, status: 'SUCCESS',
      sourcesTotal: 1, sourcesOk: 1, sourcesFailed: 0, itemsRetrieved: 8, newPromos: created, updatedPromos: 0, unchangedItems: 0, aiCalls: 0, message: 'DEMO seed', initiatedBy: 'demo' }]);
    return { created: created };
  }

  return { seed: seed, ensureMasters: ensureMasters, scenarios: scenarios, fmtId: fmtId, OUTLETS: OUTLETS, PARTNERS: PARTNERS };
})();

/** Wipe every data row of the TEST spreadsheet only. */
function wipeTestDb_() {
  if (DB.env() !== 'TEST') throw new Error('wipeTestDb_ hanya untuk TEST');
  var book = DB.ss();
  Object.keys(SCHEMA).forEach(function (n) {
    var sh = book.getSheetByName(n);
    if (sh && sh.getLastRow() > 1) sh.getRange(2, 1, sh.getLastRow() - 1, sh.getLastColumn()).clearContent();
  });
  DB.reset();
  CacheManager.invalidateAll();
  Settings.clearMemo();
}

function runAllTests() {
  var props = PropertiesService.getScriptProperties();
  var testId = props.getProperty(PROP.TEST_DB_ID);
  if (!testId) testId = DB.setup({ propertyKey: PROP.TEST_DB_ID, title: APP.NAME + ' — TEST (otomatis, boleh dihapus)' }).spreadsheetId;
  DB.useSpreadsheet(testId);
  DB.setup({ spreadsheetId: testId, propertyKey: PROP.TEST_DB_ID });
  DB.useSpreadsheet(testId);
  wipeTestDb_();
  Settings.ensureDefaults();
  SourceRegistry.seed('test');
  DemoData.ensureMasters('test');
  Settings.set('FETCH_BACKOFF_BASE_MS', '10', 'test');
  Settings.set('AI_ENABLED', 'false', 'test');
  Settings.set('NOTIFY_EMAIL_ENABLED', 'true', 'test');
  var sent = { email: [], telegram: [] };
  FetchEngine.setTransport(MockHttp);
  NotificationService.setTransport({
    email: function (to, s) { sent.email.push(to + '|' + s); return true; },
    telegram: function (c, t) { sent.telegram.push(c); return true; },
    whatsapp: function () { return true; }
  });
  TestKit.reset();
  try { defineTests_(sent); }
  finally {
    FetchEngine.setTransport(null);
    AIExtraction.setTransport(null);
    NotificationService.setTransport(null);
    MockHttp.clear();
    AuditService.flush();
    DB.useSpreadsheet(null);
    CacheManager.resetMemo();
    Settings.clearMemo();
  }
  var res = TestKit.report();
  var failed = res.filter(function (r) { return !r.ok; });
  res.forEach(function (r) { Logger.log((r.ok ? 'PASS ' : 'FAIL ') + r.name + ' (' + r.ms + 'ms)' + (r.ok ? '' : ' — ' + r.error)); });
  Logger.log('TOTAL ' + res.length + ' · PASSED ' + (res.length - failed.length) + ' · FAILED ' + failed.length);
  return { total: res.length, passed: res.length - failed.length, failed: failed.length, results: res };
}

function defineTests_(sent) {
  var T = TestKit;
  var HOST = 'https://demo.test.invalid';
  var FEED = HOST + '/feed.xml', BANK = HOST + '/bank.xml';
  var t = Utils.today(), d = function (n) { return DemoData.fmtId(Utils.addDays(t, n)); };
  var admin = { userId: 'TEST-ADMIN', email: 'admin@test.invalid', role: ROLES.SUPER_ADMIN, areas: [], outlets: [] };
  Auth.createUser({ email: 'notify@test.invalid', name: 'Notify Admin', role: 'ADMIN', authMethod: 'GOOGLE', notifyEmail: true }, admin);

  function mkSource(name, url, group, extra) {
    var t2 = DB.table('SOURCE_CONFIG');
    var rec = t2.insert(Object.assign({ name: name, sourceGroup: group || 'PRIMARY', sourceType: 'RSS', url: url, allowedHosts: ['demo.test.invalid'],
      enabled: true, verifiedByAdmin: true, respectRobots: true, minIntervalMinutes: 0, maxItemsPerRun: 50, fullListing: true, configJson: {}, legalBasis: 'TEST' }, extra || {}), 'test');
    t2.commit();
    return rec;
  }
  var srcA = mkSource('[DEMO] Feed A (official)', FEED, 'PRIMARY');
  var promoText = 'Diskon 50% maks. Rp25.000 tiket nonton dengan kartu kredit Bank Demo Nusantara. Periode ' + d(-2) + ' - ' + d(20) +
    '. Berlaku di seluruh bioskop Cinema XXI. Syarat & Ketentuan: minimal transaksi Rp100.000. Kode promo: DEMO50';
  var countPromos = function () { DB.reset(); return DB.table('PROMO_MASTER').active().length; };
  var only = function (ids) { return SyncEngine.run('TEST', 'test', { sourceIds: ids }); };

  // ---------------------------------------------------------------- pure functions
  T.test('Parser: tanggal Indonesia (range, lintas bulan, numerik, s.d.)', function () {
    T.eq(RuleExtractor.dates('Periode 1 - 31 Desember 2026').endDate, '2026-12-31');
    var r = RuleExtractor.dates('berlaku 28 Nov - 5 Jan 2027');
    T.eq([r.startDate, r.endDate], ['2026-11-28', '2027-01-05']);
    T.eq(RuleExtractor.dates('01/12/2026 s.d. 15/12/2026').startDate, '2026-12-01');
    T.eq(RuleExtractor.dates('berlaku hingga 31 Januari 2027').endDate, '2027-01-31');
    T.eq(RuleExtractor.dates('tanpa tanggal').endDate, null);
  });
  T.test('Parser: nominal, persen, kode, hari, jam', function () {
    var m = RuleExtractor.money('Diskon 50% maks. Rp25.000, minimal transaksi Rp100.000, cashback Rp 20rb').values;
    T.eq([m.discountPercent, m.maxDiscount, m.minTransaction, m.cashbackAmount], [50, 25000, 100000, 20000]);
    T.eq(RuleExtractor.promoCode('Gunakan kode promo: XXIHEMAT').value, 'XXIHEMAT');
    T.eq(RuleExtractor.days('berlaku setiap Senin - Kamis'), ['Senin', 'Selasa', 'Rabu', 'Kamis']);
    T.eq(RuleExtractor.hours('jam 10.00 - 17.00 WIB'), '10:00–17:00 WIB');
  });
  T.test('robots.txt parser & matcher', function () {
    var rules = FetchEngine.parseRobots('User-agent: *\nDisallow: /private\nAllow: /private/promo\n');
    T.assert(!FetchEngine.pathAllowed('/private/x', rules), 'disallow');
    T.assert(FetchEngine.pathAllowed('/private/promo/1', rules), 'longest allow wins');
    T.assert(FetchEngine.pathAllowed('/promo', rules), 'default allow');
  });
  T.test('Lifecycle: UPCOMING/ACTIVE/ENDING_SOON/EXPIRED/SUSPENDED/NEEDS_VERIFICATION', function () {
    var L = PromoService.lifecycle;
    T.eq(L({ startDate: Utils.addDays(t, 2), endDate: Utils.addDays(t, 9) }), 'UPCOMING');
    T.eq(L({ startDate: Utils.addDays(t, -2), endDate: Utils.addDays(t, 9) }, null, 3), 'ACTIVE');
    T.eq(L({ startDate: Utils.addDays(t, -2), endDate: Utils.addDays(t, 3) }, null, 3), 'ENDING_SOON');
    T.eq(L({ startDate: Utils.addDays(t, -9), endDate: Utils.addDays(t, -1) }), 'EXPIRED');
    T.eq(L({ endDate: Utils.addDays(t, 9), statusOverride: 'SUSPENDED' }), 'SUSPENDED');
    T.eq(L({ startDate: null, endDate: null }), 'NEEDS_VERIFICATION');
  });

  // ---------------------------------------------------------------- sync pipeline
  T.test('Promo baru terdeteksi, diekstrak & diverifikasi', function () {
    MockHttp.set(FEED, { code: 200, text: rss_([{ id: 'A1', title: '[DEMO] Diskon 50% Tiket Kartu Kredit Bank Demo Nusantara', body: promoText }]), headers: { etag: '"v1"' } });
    var r = only([srcA.sourceId]);
    T.eq(r.status, 'SUCCESS', 'sync status');
    T.eq(r.stats.newPromos, 1, 'new promos');
    DB.reset();
    var p = DB.table('PROMO_MASTER').active()[0];
    T.eq([p.discountPercent, p.maxDiscount, p.minTransaction, p.promoCode, p.scope], [50, 25000, 100000, 'DEMO50', 'NATIONAL']);
    T.assert(p.paymentMethods.indexOf('CREDIT_CARD') >= 0, 'payment method');
    T.assert(p.categories.indexOf('CREDIT_CARD') >= 0 && p.categories.indexOf('DISCOUNT') >= 0, 'multi-label categories');
    T.eq(p.verificationStatus, 'VERIFIED');
    T.assert(p.partnerName && p.partnerName.indexOf('Bank Demo') >= 0, 'partner detected');
  });
  T.test('Duplikat dari sumber yang sama tidak membuat record baru', function () {
    var r = only([srcA.sourceId]);
    T.eq(r.stats.newPromos, 0);
    T.eq(countPromos(), 1);
  });
  T.test('Notifikasi tidak terduplikasi', function () {
    var ev = { type: EVENTS.NEW_PROMO, promoId: '', title: 'x', message: 'y', dedupeKey: 'TEST|DUP' };
    var a = NotificationService.emitAll([ev]);
    var b = NotificationService.emitAll([ev]);
    T.eq([a.stored, b.stored, b.skippedDuplicates], [1, 0, 1]);
    T.assert(sent.email.length > 0, 'email delivered once');
  });
  var srcB = mkSource('[DEMO] Feed Bank (secondary)', BANK, 'SECONDARY', { fullListing: false });
  T.test('Promo lintas platform digabung menjadi satu master record', function () {
    MockHttp.set(BANK, { code: 200, text: rss_([{ id: 'B1', title: '[DEMO] Diskon 50% Tiket Nonton Kartu Kredit Bank Demo Nusantara', body: promoText.replace('Kode promo: DEMO50', 'Gunakan kode DEMO50 di TIX ID') }]), headers: {} });
    var r = only([srcB.sourceId]);
    T.eq(r.stats.newPromos, 0, 'not new');
    T.eq(countPromos(), 1, 'still one master');
    var p = DB.table('PROMO_MASTER').active()[0];
    T.eq(p.sourceCount, 2);
    T.assert(p.platforms.indexOf('TIX_ID') >= 0, 'platform union');
  });
  T.test('Judul mirip tapi benefit berbeda TIDAK digabung (POSSIBLE_DUPLICATE)', function () {
    MockHttp.set(BANK, { code: 200, text: rss_([
      { id: 'B1', title: '[DEMO] Diskon 50% Tiket Nonton Kartu Kredit Bank Demo Nusantara', body: promoText.replace('Kode promo: DEMO50', 'Gunakan kode DEMO50 di TIX ID') },
      { id: 'B2', title: '[DEMO] Diskon 30% Tiket Nonton Kartu Kredit Bank Demo Nusantara', body: promoText.replace('50%', '30%').replace('Kode promo: DEMO50', '') }]), headers: {} });
    var r = only([srcB.sourceId]);
    T.eq(r.stats.newPromos, 1);
    T.eq(countPromos(), 2);
    var q = DB.table('VERIFICATION_QUEUE').find(function (x) { return x.issueType === 'POSSIBLE_DUPLICATE' && x.status === 'OPEN'; });
    T.assert(q.length >= 1, 'possible duplicate queued');
  });
  T.test('Promo tanpa tanggal -> NEEDS_VERIFICATION + antrian MISSING_FIELDS', function () {
    MockHttp.set(FEED, { code: 200, text: rss_([{ id: 'A1', title: '[DEMO] Diskon 50% Tiket Kartu Kredit Bank Demo Nusantara', body: promoText },
      { id: 'A2', title: '[DEMO] Nobar spesial film', body: 'Nonton bareng spesial di bioskop. Info menyusul.' }]), headers: { etag: '"v2"' } });
    only([srcA.sourceId]);
    DB.reset();
    var p = DB.table('PROMO_MASTER').findOne(function (x) { return x.title.indexOf('Nobar') >= 0; });
    T.assert(p, 'created');
    T.eq(p.lifecycleStatus, 'NEEDS_VERIFICATION');
    T.eq(p.verificationStatus, 'NEEDS_VERIFICATION');
    T.assert(DB.table('VERIFICATION_QUEUE').findOne(function (q) { return q.promoId === p.promoId && q.issueType === 'MISSING_FIELDS'; }), 'queued');
  });
  T.test('Perubahan periode tercatat di histori + notifikasi PERIOD_CHANGED + DATA_CONFLICT antar sumber', function () {
    var changed = promoText.replace(d(20), d(25));
    MockHttp.set(FEED, { code: 200, text: rss_([{ id: 'A1', title: '[DEMO] Diskon 50% Tiket Kartu Kredit Bank Demo Nusantara', body: changed },
      { id: 'A2', title: '[DEMO] Nobar spesial film', body: 'Nonton bareng spesial di bioskop. Info menyusul.' }]), headers: { etag: '"v3"' } });
    var r = only([srcA.sourceId]);
    T.eq(r.stats.updatedPromos >= 1, true, 'updated');
    DB.reset();
    var p = DB.table('PROMO_MASTER').findOne(function (x) { return x.promoCode === 'DEMO50'; });
    T.eq(p.endDate, Utils.addDays(t, 25));
    T.assert(DB.table('PROMO_HISTORY').findOne(function (h) { return h.promoId === p.promoId && h.field === 'endDate'; }), 'history');
    T.assert(DB.table('NOTIFICATION_LOG').findOne(function (n) { return n.promoId === p.promoId && n.eventType === 'PERIOD_CHANGED'; }), 'notified');
    T.eq(p.verificationStatus, 'DATA_CONFLICT', 'bank source still says old end date');
    T.assert(DB.table('VERIFICATION_QUEUE').findOne(function (q) { return q.promoId === p.promoId && q.issueType === 'DATA_CONFLICT'; }), 'conflict queued');
  });
  T.test('Promo khusus outlet: scope OUTLET + mapping + akses per outlet', function () {
    MockHttp.set(FEED, { code: 200, text: rss_([{ id: 'A3', title: '[DEMO] Buy 1 Get 1 IMAX', body: 'Beli 1 gratis 1 tiket IMAX khusus di Plaza Demo XXI. Periode ' + d(-1) + ' - ' + d(10) + '. Hanya berlaku di Plaza Demo XXI.' }]), headers: { etag: '"v4"' } });
    var src = DB.table('SOURCE_CONFIG').get(srcA.sourceId);
    DB.table('SOURCE_CONFIG').update(srcA.sourceId, { fullListing: false }); DB.table('SOURCE_CONFIG').commit();
    only([srcA.sourceId]);
    DB.table('SOURCE_CONFIG').update(srcA.sourceId, { fullListing: src.fullListing }); DB.table('SOURCE_CONFIG').commit();
    DB.reset(); CacheManager.resetMemo();
    var p = DB.table('PROMO_MASTER').findOne(function (x) { return x.title.indexOf('IMAX') >= 0; });
    T.eq(p.scope, 'OUTLET');
    T.assert(p.categories.indexOf('B1G1') >= 0 && p.categories.indexOf('OUTLET_EXCLUSIVE') >= 0, 'categories');
    var outlets = MasterData.outlets();
    var plaza = outlets.filter(function (o) { return o.outletCode === 'DEMO-JKT1'; })[0];
    var bali = outlets.filter(function (o) { return o.outletCode === 'DEMO-BAL1'; })[0];
    T.assert(DB.table('PROMO_OUTLETS').findOne(function (m) { return m.promoId === p.promoId && m.outletId === plaza.outletId; }), 'mapped');
    var uPlaza = { userId: 'u1', role: ROLES.OUTLET, areas: [], outlets: [plaza.outletId] };
    var uBali = { userId: 'u2', role: ROLES.OUTLET, areas: [], outlets: [bali.outletId] };
    var uArea = { userId: 'u3', role: ROLES.AREA, areas: ['Jakarta'], outlets: [] };
    T.assert(PromoService.list({ keyword: 'IMAX' }, uPlaza).total === 1, 'plaza sees it');
    T.assert(PromoService.list({ keyword: 'IMAX' }, uBali).total === 0, 'bali does not');
    T.assert(PromoService.list({ keyword: 'IMAX' }, uArea).total === 1, 'area Jakarta sees it');
    var threw = false;
    try { PromoService.detail(p.promoId, uBali); } catch (e) { threw = true; }
    T.assert(threw, 'detail blocked for other outlet');
  });
  T.test('Promo kedaluwarsa -> EXPIRED, tidak menghasilkan notifikasi NEW_PROMO', function () {
    MockHttp.set(FEED, { code: 200, text: rss_([{ id: 'A4', title: '[DEMO] Potongan QRIS lama', body: 'Potongan Rp15.000 QRIS. Berlaku ' + d(-30) + ' - ' + d(-3) + ' di seluruh bioskop Cinema XXI.' }]), headers: { etag: '"v5"' } });
    DB.table('SOURCE_CONFIG').update(srcA.sourceId, { fullListing: false }); DB.table('SOURCE_CONFIG').commit();
    only([srcA.sourceId]);
    DB.reset();
    var p = DB.table('PROMO_MASTER').findOne(function (x) { return x.title.indexOf('QRIS lama') >= 0; });
    T.eq(p.lifecycleStatus, 'EXPIRED');
    T.assert(!DB.table('NOTIFICATION_LOG').findOne(function (n) { return n.promoId === p.promoId && n.eventType === 'NEW_PROMO'; }), 'no new-promo alert');
  });
  T.test('Sumber gagal (HTTP 500) -> health DEGRADED, data lama dipertahankan', function () {
    var before = countPromos();
    MockHttp.set(FEED, { code: 500, text: 'err', headers: {} });
    var r = only([srcA.sourceId]);
    T.eq(r.status, 'FAILED');
    DB.reset();
    var h = DB.table('SOURCE_HEALTH').get(srcA.sourceId);
    T.eq(h.consecutiveFailures, 1);
    T.eq(h.status, 'DEGRADED');
    T.eq(countPromos(), before, 'no data lost');
  });
  T.test('Respons kosong tidak menghapus / meng-expire data', function () {
    var before = countPromos();
    MockHttp.set(FEED, { code: 200, text: rss_([]), headers: {} });
    DB.table('SOURCE_CONFIG').update(srcA.sourceId, { fullListing: true }); DB.table('SOURCE_CONFIG').commit();
    only([srcA.sourceId]);
    DB.reset();
    T.eq(countPromos(), before);
    T.eq(DB.table('SOURCE_HEALTH').get(srcA.sourceId).status, 'DEGRADED');
    T.assert(!DB.table('PROMO_SOURCES').findOne(function (r) { return r.sourceId === srcA.sourceId && r.missCount > 0; }), 'no miss counted');
  });
  T.test('Rate limit 429 -> retry dengan backoff lalu sukses', function () {
    var n = 0;
    MockHttp.set(HOST + '/rl.json', function () { n++; return n < 2 ? { code: 429, text: '', headers: { 'retry-after': '0' } } : { code: 200, text: '{"ok":1}', headers: {} }; });
    var r = FetchEngine.fetchOne({ url: HOST + '/rl.json', allow: ['demo.test.invalid'] });
    T.assert(r.ok, 'eventually ok');
    T.eq(r.attempts, 2);
  });
  T.test('Allowlist: host di luar allowlist ditolak', function () {
    var r = FetchEngine.fetchOne({ url: 'https://evil.example.com/x', allow: ['demo.test.invalid'] });
    T.assert(!r.ok && r.blocked, 'blocked');
  });
  T.test('Trigger bersamaan -> run kedua SKIPPED_LOCKED', function () {
    T.assert(SyncEngine.acquire('HOLDER'), 'acquired');
    var r = only([srcA.sourceId]);
    SyncEngine.release('HOLDER');
    T.eq(r.status, 'SKIPPED_LOCKED');
  });
  T.test('Checkpoint saat mendekati batas waktu & dilanjutkan', function () {
    MockHttp.set(FEED, { code: 304, text: '', headers: {} });
    var r1 = SyncEngine.run('TEST', 'test', { sourceIds: [srcA.sourceId, srcB.sourceId], budgetMs: -1 });
    T.eq(r1.status, 'CHECKPOINTED');
    T.assert(TriggerManager.testLog.continuations >= 1, 'continuation scheduled (mock)');
    var r2 = SyncEngine.run('CONTINUATION', 'test');
    T.assert(r2.status === 'SUCCESS' || r2.status === 'PARTIAL', 'resumed: ' + r2.status);
  });
  T.test('AI gagal -> fallback rule engine + antrian AI_FAILURE', function () {
    Settings.set('AI_ENABLED', 'true', 'test'); Settings.set('AI_MODE', 'ALWAYS', 'test');
    AIExtraction.setTransport(function () { throw new Error('simulated 503'); });
    MockHttp.set(FEED, { code: 200, text: rss_([{ id: 'A5', title: '[DEMO] Cashback DemoPay', body: 'Cashback Rp20.000 DemoPay di seluruh bioskop Cinema XXI. Berlaku ' + d(0) + ' - ' + d(9) + '.' }]), headers: { etag: '"v6"' } });
    DB.table('SOURCE_CONFIG').update(srcA.sourceId, { fullListing: false }); DB.table('SOURCE_CONFIG').commit();
    only([srcA.sourceId]);
    DB.reset();
    var p = DB.table('PROMO_MASTER').findOne(function (x) { return x.title.indexOf('Cashback DemoPay') >= 0; });
    T.eq(p.cashbackAmount, 20000);
    T.assert(DB.table('VERIFICATION_QUEUE').findOne(function (q) { return q.promoId === p.promoId && q.issueType === 'AI_FAILURE'; }), 'ai failure queued');
  });
  T.test('AI tidak boleh mengarang nilai (grounding check)', function () {
    AIExtraction.setTransport(function () { return JSON.stringify({ isPromotion: true, discountPercent: 70, promoCode: 'FAKE70', endDate: '2027-03-31', title: 'x' }); });
    var out = AIExtraction.enhance({ title: 'Promo', text: 'Cashback Rp20.000 berlaku 1 - 10 Desember 2026' }, { discountPercent: null, categories: [], platforms: [], paymentMethods: [] }, {});
    T.eq([out.fields.discountPercent, out.fields.promoCode, out.fields.endDate], [null, undefined, undefined]);
    T.assert(out.rejected.indexOf('discountPercent') >= 0 && out.rejected.indexOf('promoCode') >= 0, 'rejected');
    Settings.set('AI_ENABLED', 'false', 'test');
    AIExtraction.setTransport(null);
  });

  // ---------------------------------------------------------------- API / security
  T.test('Unauthorized access ditolak di backend', function () {
    var r0 = api('', 'promo.list', {});
    T.eq(r0.error.code, 'UNAUTHENTICATED');
    var outlet = MasterData.outlets()[0];
    var c = Auth.createUser({ email: 'outlet@test.invalid', name: 'Outlet', role: 'OUTLET', outlets: [outlet.outletId], authMethod: 'PASSWORD' }, admin);
    var login = Auth.login('outlet@test.invalid', c.tempPassword);
    var r1 = api(login.token, 'promo.list', {});
    T.eq(r1.error.code, 'MUST_CHANGE_PASSWORD');
    Auth.changePassword(login.user, c.tempPassword, 'PasswordBaru2026');
    var r2 = api(login.token, 'user.list', {});
    T.eq(r2.error.code, 'FORBIDDEN');
    var r3 = api(login.token, 'promo.list', {});
    T.assert(r3.ok, 'outlet may list promos');
    var bad = false;
    try { Auth.login('outlet@test.invalid', 'salah-password-1'); } catch (e) { bad = true; }
    T.assert(bad, 'wrong password rejected');
    T.assert(DB.table('USERS').all().every(function (u) { return !u.passwordHash || u.passwordHash.length === 64; }), 'hashed, not plaintext');
  });
  T.test('Konsistensi cache setelah perubahan data', function () {
    var l1 = PromoService.list({ keyword: 'Nobar' }, admin);
    T.eq(l1.total, 1);
    var id = l1.items[0].promoId;
    PromoService.saveManual({ promoId: id, title: '[DEMO] Nobar Premiere Diperbarui', description: 'x', endDate: Utils.addDays(t, 5), startDate: t, primarySourceUrl: HOST + '/nobar' }, admin);
    var l2 = PromoService.list({ keyword: 'Diperbarui' }, admin);
    T.eq(l2.total, 1, 'list reflects change immediately');
  });
  T.test('Laporan & export CSV', function () {
    var rep = ReportService.build('ACTIVE', {}, admin);
    T.assert(rep.rows.length >= 1 && rep.generatedAt && rep.period.from, 'report content');
    var ex = ReportService.exportReport('ACTIVE', 'CSV', {}, admin);
    T.assert(ex.base64.length > 20 && ex.filename.indexOf('.csv') > 0, 'csv');
  });
  T.test('Integritas referensial (logical FK & PK unik)', function () {
    var issues = DB.checkIntegrity().filter(function (i) { return i.references !== 'MASTER_PARTNER'; });
    T.eq(issues.length, 0, JSON.stringify(issues.slice(0, 3)));
  });
  T.test('Webhook menolak secret yang salah', function () {
    var out = doPost({ parameter: { key: 'wrong', source: 'x' }, postData: { contents: '{}' } });
    T.assert(/unauthorized/.test(out.getContent()), 'unauthorized');
  });
}
