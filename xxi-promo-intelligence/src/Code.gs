/**
 * Code.gs — entry points.
 *  doGet            : serves the SPA
 *  doPost           : authorised webhook receiver (WEBHOOK sources)
 *  api(token, action, payload) : the ONLY server function the frontend calls.
 *                     Every route declares its permission; checked server-side.
 *  Trigger handlers : scheduledSync, continueSync, manualSyncJob, dailyDigestJob, maintenanceJob
 *  Editor helpers   : setupDatabase, setupTriggers, createSuperAdmin, setupDemoEnvironment, ...
 */

function doGet(e) {
  var t = HtmlService.createTemplateFromFile('Index');
  var gEmail = '';
  try { gEmail = Auth.googleEmail(); } catch (err) { gEmail = ''; }
  var env = 'PRODUCTION';
  try { env = DB.env(); } catch (err2) { env = 'PRODUCTION'; }
  // '<' escaped so the JSON can never close the <script> element it is embedded in
  t.boot = JSON.stringify({ appName: APP.NAME, shortName: APP.SHORT_NAME, version: APP.VERSION, env: env, googleEmail: gEmail, tz: APP.TZ }).replace(/</g, '\\u003c');
  return t.evaluate()
    .setTitle(APP.NAME)
    .addMetaTag('viewport', 'width=device-width, initial-scale=1, viewport-fit=cover')
    .setXFrameOptionsMode(HtmlService.XFrameOptionsMode.DEFAULT);
}

/** Server-side include for HtmlService templates. */
function include(name) {
  return HtmlService.createHtmlOutputFromFile(name).getContent();
}

// ============================================================================ API router
var ROUTES = {
  // ---- auth (public)
  'auth.login': { pub: true, write: true, fn: function (p) { return Auth.login(p.email, p.password); } },
  'auth.google': { pub: true, write: true, fn: function () { return Auth.loginWithGoogle(); } },
  'auth.logout': { pub: true, fn: function (p, u, token) { return Auth.logout(token); } },
  // ---- session / profile
  'auth.me': { perm: 'dashboard.view', fn: function (p, u) { return bootstrap_(u); } },
  'auth.changePassword': { perm: 'profile.manage', write: true, allowMustChange: true, fn: function (p, u) { return Auth.changePassword(u, p.current, p.next); } },
  'profile.update': { perm: 'profile.manage', write: true, fn: function (p, u) { return Auth.updateProfile(u, p); } },
  // ---- promos
  'dashboard.get': { perm: 'dashboard.view', fn: function (p, u) { return dashboardCached_(u); } },
  'filters.options': { perm: 'promo.read', fn: function () { return MasterData.filterOptions(); } },
  'promo.list': { perm: 'promo.read', fn: function (p, u) { return PromoService.list(p, u); } },
  'promo.detail': { perm: 'promo.read', fn: function (p, u) { return PromoService.detail(String(p.promoId || ''), u); } },
  'promo.save': { perm: 'promo.write', write: true, fn: function (p, u) { return PromoService.saveManual(p, u); } },
  'promo.action': { perm: 'promo.verify', write: true, fn: function (p, u) {
    var need = { SUSPEND: 'promo.suspend', UNSUSPEND: 'promo.suspend', DELETE: 'promo.write', FEATURE: 'promo.write', UNFEATURE: 'promo.write' }[p.action];
    if (need) Permission.require(u, need);
    return PromoService.adminAction(String(p.promoId || ''), String(p.action || ''), p, u);
  } },
  'promo.exportPdf': { perm: 'report.export', fn: function (p, u) { return ReportService.promoPdf(String(p.promoId || ''), u); } },
  'promo.exportList': { perm: 'report.export', fn: function (p, u) { return ReportService.exportList(p, u); } },
  'calendar.get': { perm: 'calendar.view', fn: function (p, u) { return PromoService.calendar(p.year, p.month, u); } },
  'analytics.get': { perm: 'analytics.view', fn: function (p, u) { return PromoService.analytics(p, u); } },
  'report.build': { perm: 'report.export', fn: function (p, u) { var r = ReportService.build(p.type, p, u); r.rows = r.rows.slice(0, 200); return r; } },
  'report.export': { perm: 'report.export', fn: function (p, u) { return ReportService.exportReport(p.type, p.format, p, u); } },
  // ---- sync
  'sync.status': { perm: 'sync.view', fn: function () { return SyncEngine.status(); } },
  'sync.now': { perm: 'sync.run', write: true, fn: function (p, u) {
    PropertiesService.getScriptProperties().setProperty('MANUAL_SYNC_BY', u.email);
    return TriggerManager.scheduleManualSync();
  } },
  'sync.logs': { perm: 'logs.view', fn: function (p) { return SyncEngine.logs(p); } },
  'errors.list': { perm: 'logs.view', fn: function (p) { return AuditService.errors(p); } },
  // ---- sources
  'source.list': { perm: 'source.view', fn: function () {
    return { health: SourceRegistry.healthOverview(), configs: SourceRegistry.list(), types: Object.keys(SOURCE_TYPES) };
  } },
  'source.save': { perm: 'source.manage', write: true, fn: function (p, u) { return SourceRegistry.save(p, u); } },
  'source.probe': { perm: 'source.manage', fn: function (p) { return SourceRegistry.probe(String(p.url || ''), Utils.toList(p.allowedHosts)); } },
  // ---- verification
  'verification.list': { perm: 'verification.manage', fn: function (p) { return VerificationService.list(p); } },
  'verification.resolve': { perm: 'verification.manage', write: true, fn: function (p, u) { return VerificationService.resolve(String(p.queueId || ''), String(p.action || ''), p, u); } },
  // ---- notifications
  'notification.list': { perm: 'notification.read', fn: function (p, u) { return NotificationService.listForUser(u, p); } },
  'notification.unread': { perm: 'notification.read', fn: function (p, u) { return NotificationService.unreadCount(u); } },
  'notification.markRead': { perm: 'notification.read', write: true, fn: function (p, u) { return NotificationService.markAllRead(u); } },
  'notification.test': { perm: 'settings.manage', fn: function (p, u) { return NotificationService.testChannel(String(p.channel || ''), u); } },
  // ---- master data
  'master.outlets': { perm: 'master.view', fn: function (p) { return filterPage_(MasterData.outlets(), p, ['name', 'city', 'province', 'area', 'outletCode']); } },
  'master.partners': { perm: 'master.view', fn: function (p) { return filterPage_(MasterData.partners(), p, ['name', 'partnerType']); } },
  'master.saveOutlet': { perm: 'master.manage', write: true, fn: function (p, u) { return MasterData.saveOutlet(p, u); } },
  'master.importOutlets': { perm: 'master.manage', write: true, fn: function (p, u) { return MasterData.bulkUpsertOutlets(p.rows, u); } },
  'master.savePartner': { perm: 'master.manage', write: true, fn: function (p, u) { return MasterData.savePartner(p, u); } },
  'master.remove': { perm: 'master.manage', write: true, fn: function (p, u) {
    if (['MASTER_OUTLET', 'MASTER_PARTNER'].indexOf(p.table) < 0) throw new Error('Tabel tidak valid.');
    return MasterData.remove(p.table, String(p.id || ''), u);
  } },
  // ---- users / audit / settings
  'user.list': { perm: 'user.manage', fn: function () { return Auth.listUsers(); } },
  'user.create': { perm: 'user.manage', write: true, fn: function (p, u) { return Auth.createUser(p, u); } },
  'user.update': { perm: 'user.manage', write: true, fn: function (p, u) { return Auth.updateUser(String(p.userId || ''), p, u); } },
  'user.resetPassword': { perm: 'user.manage', write: true, fn: function (p, u) { return Auth.resetPassword(String(p.userId || ''), u); } },
  'audit.list': { perm: 'audit.view', fn: function (p) { return AuditService.query(p); } },
  'settings.get': { perm: 'settings.manage', fn: function () { return settingsView_(); } },
  'settings.set': { perm: 'settings.manage', write: true, fn: function (p, u) { return settingsSet_(p, u); } },
  'settings.installTriggers': { perm: 'settings.manage', write: true, fn: function () { return TriggerManager.installAll(); } },
  'settings.testAi': { perm: 'settings.manage', fn: function () { return AIExtraction.selfTest(); } },
  'system.integrity': { perm: 'settings.manage', fn: function () { return DB.checkIntegrity().slice(0, 200); } },
  'system.backup': { perm: 'settings.manage', write: true, fn: function () { return DB.backup(Settings.get('BACKUP_KEEP')); } }
};

/**
 * Single RPC entry point used by google.script.run.
 * @return {{ok:boolean, data?:*, error?:{code:string,message:string}}}
 */
function api(token, action, payload) {
  var started = Date.now();
  var user = null;
  var route = ROUTES[action];
  try {
    if (typeof action !== 'string' || !route) throw codeErr_('BAD_REQUEST', 'Aksi tidak dikenal.');
    payload = payload && typeof payload === 'object' ? payload : {};
    if (JSON.stringify(payload).length > 400000) throw codeErr_('BAD_REQUEST', 'Payload terlalu besar.');
    rateLimit_(token || ('anon:' + action));
    if (!route.pub) {
      user = Auth.session(token);
      if (user.mustChangePassword && !route.allowMustChange && action !== 'auth.me') {
        throw codeErr_('MUST_CHANGE_PASSWORD', 'Anda wajib mengganti password sementara terlebih dahulu.');
      }
      Permission.require(user, route.perm);
    }
    var data = route.fn(payload, user, token);
    if (route.write && user) AuditService.log(user, action, '', payload.promoId || payload.userId || payload.sourceId || payload.queueId || payload.id || '', payload, 'SUCCESS');
    return { ok: true, data: data === undefined ? null : data, ms: Date.now() - started };
  } catch (e) {
    var internal = e instanceof TypeError || e instanceof ReferenceError || e instanceof RangeError || e instanceof SyntaxError;
    var ref = Utils.uuid('ERR').substring(4, 12);
    if (internal) AuditService.error('api:' + action, e, { ref: ref, userId: user && user.userId, severity: internal ? 'ERROR' : 'INFO' });
    if (route && route.write && user) AuditService.log(user, action, '', '', payload, 'FAILED');
    return { ok: false, error: { code: e.code || (internal ? 'INTERNAL' : 'ERROR'),
      message: internal ? 'Terjadi kesalahan internal. Ref: ' + ref : Utils.errMsg(e) } };
  } finally {
    AuditService.flush();
  }
}

function codeErr_(code, msg) { var e = new Error(msg); e.code = code; return e; }

function rateLimit_(key) {
  var c = CacheService.getScriptCache();
  var k = 'rl:' + Utils.sha256(String(key)).substring(0, 24) + ':' + Math.floor(Date.now() / 60000);
  var n = Number(c.get(k) || 0) + 1;
  c.put(k, String(n), 120);
  if (n > APP.API_RATE_PER_MIN) throw codeErr_('RATE_LIMITED', 'Terlalu banyak permintaan. Coba lagi dalam satu menit.');
}

function bootstrap_(u) {
  return {
    user: u, menu: Permission.menuFor(u), permissions: Permission.permissionsOf(u.role), env: DB.env(),
    labels: { categories: CATEGORIES, platforms: PLATFORMS, paymentMethods: PAYMENT_METHODS, lifecycle: LIFECYCLE, roles: ROLES, scope: SCOPE },
    settings: { endingSoonDays: Settings.get('ENDING_SOON_DAYS'), newPromoDays: Settings.get('NEW_PROMO_DAYS'), syncInterval: Settings.get('SYNC_INTERVAL_MINUTES') },
    unread: NotificationService.unreadCount(u), serverTime: Utils.nowIso(), version: APP.VERSION
  };
}

function dashboardCached_(u) {
  var sig = u.role + '|' + (u.areas || []).join(',') + '|' + (u.outlets || []).join(',') + '|' + Utils.today();
  return CacheManager.remember('dash:' + Utils.sha256(sig).substring(0, 16), ['PROMO_MASTER', 'PROMO_OUTLETS', 'SOURCE_HEALTH', 'SYNC_LOG', 'MASTER_OUTLET'], 300, function () {
    return PromoService.dashboard(u);
  });
}

function filterPage_(rows, p, fields) {
  p = p || {};
  var kw = Utils.normalizeText(p.keyword || '');
  if (kw) rows = rows.filter(function (r) { return Utils.normalizeText(fields.map(function (f) { return r[f] || ''; }).join(' ')).indexOf(kw) >= 0; });
  if (p.area) rows = rows.filter(function (r) { return r.area === p.area; });
  return AuditService.paginate(rows, p.page, p.pageSize || 25);
}

function settingsView_() {
  var props = PropertiesService.getScriptProperties();
  var secrets = [PROP.GEMINI_KEY, PROP.TELEGRAM_TOKEN, PROP.WA_TOKEN, PROP.WA_PHONE_ID, PROP.WEBHOOK_SECRET].map(function (k) {
    return { key: k, configured: !!props.getProperty(k) }; // values are NEVER sent to the browser
  });
  var url = '';
  try { url = ScriptApp.getService().getUrl(); } catch (e) { url = ''; }
  return { settings: Settings.all(), secrets: secrets, triggers: TriggerManager.status(), env: DB.env(),
    databaseUrl: DB.ss().getUrl(), webAppUrl: url, aiUsage: AIExtraction.usage(), mailQuota: MailApp.getRemainingDailyQuota() };
}

function settingsSet_(p, u) {
  var changes = p.changes || {};
  var keys = Object.keys(changes);
  if (!keys.length) throw new Error('Tidak ada perubahan.');
  keys.forEach(function (k) {
    if (k === 'SYNC_INTERVAL_MINUTES' && TriggerManager.ALLOWED_INTERVALS.indexOf(Number(changes[k])) < 0) throw new Error('Interval sinkronisasi harus 5, 10, 15, 30 atau 60 menit.');
    if (k === 'DIGEST_HOUR' && !(Number(changes[k]) >= 0 && Number(changes[k]) <= 23)) throw new Error('Jam digest 0-23.');
    Settings.set(k, changes[k], u.email);
  });
  if (keys.some(function (k) { return ['SYNC_INTERVAL_MINUTES', 'SYNC_ENABLED', 'DIGEST_HOUR', 'DIGEST_ENABLED'].indexOf(k) >= 0; })) {
    TriggerManager.installAll();
  }
  return settingsView_();
}

// ============================================================================ webhook
/**
 * POST {webAppUrl}?source=<sourceId>&key=<WEBHOOK_SECRET>
 * body: {"items":[{"externalId","title","text","url","imageUrl","publishedAt"}], "signature": "<hmac-sha256 hex of JSON.stringify(items)>"}
 * Apps Script cannot read request headers, so the shared secret travels as a
 * query parameter (HTTPS) and the body is optionally HMAC-signed.
 */
function doPost(e) {
  var out = function (obj) { return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON); };
  try {
    var secret = PropertiesService.getScriptProperties().getProperty(PROP.WEBHOOK_SECRET);
    var p = (e && e.parameter) || {};
    if (!secret || !Utils.safeEqual(p.key, secret)) return out({ ok: false, error: 'unauthorized' });
    var src = SourceRegistry.get(String(p.source || ''));
    if (!src || src.sourceType !== 'WEBHOOK' || !src.enabled) return out({ ok: false, error: 'unknown source' });
    var body = Utils.safeJson(e.postData && e.postData.contents, null);
    if (!body || !Array.isArray(body.items)) return out({ ok: false, error: 'invalid body' });
    if (body.signature && !Utils.safeEqual(body.signature, Utils.hmac(JSON.stringify(body.items), secret))) return out({ ok: false, error: 'bad signature' });
    var rt = DB.table('RAW_DATA');
    var accepted = 0;
    body.items.slice(0, 50).forEach(function (it) {
      if (!it || !it.title) return;
      var ext = Utils.sanitize(it.externalId || it.url || Utils.sha256(it.title), 300);
      var text = Utils.truncate(Utils.stripHtml(String(it.text || '')), APP.MAX_RAW_SNIPPET);
      var existing = rt.findOne(function (r) { return r.sourceId === src.sourceId && r.externalId === ext; });
      var rec = { title: Utils.sanitize(it.title, 300), contentSnippet: text, url: Utils.isHttpUrl(it.url) ? it.url : '', imageUrl: Utils.isHttpUrl(it.imageUrl) ? it.imageUrl : '',
        publishedAt: Utils.sanitize(it.publishedAt, 40), fetchedAt: Utils.nowIso(), processStatus: 'NEW', contentHash: 'webhook:' + Utils.sha256(text) };
      if (existing) rt.update(existing.rawId, rec); else rt.insert(Object.assign({ sourceId: src.sourceId, externalId: ext, aiProcessed: false, isDemo: false }, rec));
      accepted++;
    });
    rt.commit();
    AuditService.log({ email: 'webhook:' + src.name }, 'webhook.receive', 'RAW_DATA', src.sourceId, { accepted: accepted }, 'SUCCESS');
    AuditService.flush();
    return out({ ok: true, accepted: accepted });
  } catch (err) {
    AuditService.error('doPost', err, {});
    AuditService.flush();
    return out({ ok: false, error: 'server error' });
  }
}

// ============================================================================ trigger handlers
function scheduledSync() {
  if (!Settings.get('SYNC_ENABLED')) return;
  SyncEngine.run('SCHEDULED', 'trigger');
}

function continueSync() {
  TriggerManager.clearContinuation();
  SyncEngine.run('CONTINUATION', 'trigger');
}

function manualSyncJob() {
  TriggerManager.clearManual();
  var by = PropertiesService.getScriptProperties().getProperty('MANUAL_SYNC_BY') || 'manual';
  SyncEngine.run('MANUAL', by);
}

function dailyDigestJob() {
  try { if (Settings.get('DIGEST_ENABLED')) NotificationService.dailyDigest(); }
  catch (e) { AuditService.error('dailyDigestJob', e, {}); }
  finally { AuditService.flush(); }
}

/** Hourly: lifecycle & ending-soon alerts even between syncs; daily retention; weekly backup. */
function maintenanceJob() {
  var id = 'MAINT-' + Date.now();
  if (!SyncEngine.acquire(id)) return; // a sync is running; it refreshes lifecycle itself
  try {
    var s = PromoService.session('maintenance');
    PromoService.refreshLifecycle(s);
    PromoService.commit(s);
    NotificationService.emitAll(s.events);
    var props = PropertiesService.getScriptProperties();
    var today = Utils.today();
    if (props.getProperty('LAST_DAILY_MAINT') !== today) {
      retention_();
      props.setProperty('LAST_DAILY_MAINT', today);
      var dow = Utils.fmt(new Date(), 'u'); // 1 = Monday
      if (Settings.get('BACKUP_ENABLED') && dow === '1' && DB.env() === 'PRODUCTION') DB.backup(Settings.get('BACKUP_KEEP'));
    }
  } catch (e) {
    AuditService.error('maintenanceJob', e, {});
  } finally {
    SyncEngine.release(id);
    AuditService.flush();
  }
}

function retention_() {
  var rawDays = Settings.get('RAW_RETENTION_DAYS') || 90;
  var cutoff = Date.now() - rawDays * 86400000;
  var rt = DB.table('RAW_DATA');
  rt.all().slice().forEach(function (r) {
    var f = Utils.parseIso(r.fetchedAt);
    if (f && f.getTime() < cutoff && r.processStatus !== 'NEW') rt.hardDelete(r.rawId);
  });
  rt.commit();
  var logDays = Settings.get('LOG_RETENTION_DAYS') || 180;
  var lc = Date.now() - logDays * 86400000;
  ['SYNC_LOG', 'ERROR_LOG'].forEach(function (name) {
    var t = DB.table(name);
    var col = name === 'SYNC_LOG' ? 'startedAt' : 'timestamp';
    t.all().slice().forEach(function (r) { var d = Utils.parseIso(r[col]); if (d && d.getTime() < lc) t.hardDelete(r[t.pk]); });
    t.commit();
  });
}

// ============================================================================ editor helpers (run manually)
/** 1st step after deploying the code. Idempotent; never deletes data. */
function setupDatabase() {
  var res = DB.setup();
  DB.reset();
  Settings.ensureDefaults();
  SourceRegistry.seed('setup');
  var props = PropertiesService.getScriptProperties();
  if (!props.getProperty(PROP.WEBHOOK_SECRET)) props.setProperty(PROP.WEBHOOK_SECRET, Utils.randomToken());
  if (!props.getProperty(PROP.APP_ENV)) props.setProperty(PROP.APP_ENV, 'PRODUCTION');
  var admin = Auth.ensureSuperAdmin(Session.getEffectiveUser().getEmail());
  CacheManager.invalidateAll();
  Logger.log('Database: ' + res.url);
  if (admin) Logger.log('SUPER ADMIN dibuat: ' + admin.email + ' | password sementara: ' + admin.tempPassword + ' (wajib diganti saat login pertama)');
  Logger.log(JSON.stringify(res.sheets));
  return res;
}

function setupTriggers() {
  var r = TriggerManager.installAll();
  Logger.log(JSON.stringify(r));
  return r;
}

function createSuperAdmin(email) {
  var t = DB.table('USERS');
  if (Auth.findByEmail(email)) throw new Error('Email sudah terdaftar.');
  var r = Auth.createUser({ email: email, name: 'Super Admin', role: ROLES.SUPER_ADMIN, authMethod: 'BOTH' }, { email: 'editor', userId: '' });
  Logger.log('Super Admin ' + email + ' | password sementara: ' + r.tempPassword);
  return r.user;
}

function checkIntegrity() {
  var issues = DB.checkIntegrity();
  Logger.log(issues.length ? JSON.stringify(issues.slice(0, 50), null, 1) : 'Integritas OK — tidak ada orphan / duplicate PK.');
  return issues;
}

function backupNow() { var r = DB.backup(Settings.get('BACKUP_KEEP')); Logger.log(r.url); return r; }

function runSyncNow() { return SyncEngine.run('MANUAL', Session.getEffectiveUser().getEmail()); }

/** Creates a SEPARATE demo spreadsheet with DEMO-labelled data and switches the app to it. */
function setupDemoEnvironment() {
  var res = DB.setup({ propertyKey: PROP.DEMO_DB_ID, title: APP.NAME + ' — DEMO (data simulasi)' });
  PropertiesService.getScriptProperties().setProperty(PROP.APP_ENV, 'DEMO');
  DB.reset(); CacheManager.invalidateAll(); Settings.clearMemo();
  Settings.ensureDefaults();
  SourceRegistry.seed('demo');
  var admin = Auth.ensureSuperAdmin(Session.getEffectiveUser().getEmail());
  var seeded = DemoData.seed();
  Logger.log('DEMO database: ' + res.url + ' | ' + JSON.stringify(seeded));
  if (admin) Logger.log('DEMO Super Admin: ' + admin.email + ' | password sementara: ' + admin.tempPassword);
  return res;
}

function switchToProduction() {
  PropertiesService.getScriptProperties().setProperty(PROP.APP_ENV, 'PRODUCTION');
  CacheManager.invalidateAll();
  Logger.log('APP_ENV = PRODUCTION');
}
