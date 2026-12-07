/**
 * SyncEngine.gs — orchestrates one synchronisation run.
 *
 *  fetch (parallel prefetch per batch) -> RAW_DATA (content-hash gate)
 *   -> rule extraction -> [optional AI] -> validation -> dedupe/merge -> write
 *   -> lifecycle refresh -> notifications -> cache invalidation -> SYNC_LOG
 *
 * Reliability
 *  - Sync mutex (ScriptProperties + heartbeat, guarded by LockService) so two
 *    triggers / a manual run never overlap; stale mutex (>10 min) is taken over.
 *  - Time budget: before ~4.5 min a checkpoint is saved and a one-off
 *    continuation trigger resumes from the next source.
 *  - Failed / empty / blocked sources never overwrite existing valid data.
 *  - Progress committed per batch (durable even if the execution is killed).
 *
 * This is polling, NOT real-time. The UI always shows "last verified" times.
 */
var SyncEngine = (function () {
  var MUTEX_STALE_MS = 10 * 60 * 1000;
  var RELEVANCE_RX = /cinema\s?xxi|\bxxi\b|21\s?cineplex|m\.?\s?tix|bioskop|nonton|tiket film|movie ticket|cinema|the premiere|imax/i;

  function props_() { return PropertiesService.getScriptProperties(); }

  /** Mutex & checkpoint are scoped per environment so TEST/DEMO never block PRODUCTION. */
  function key_(base) { var env = DB.env(); return env === 'PRODUCTION' ? base : base + ':' + env; }

  function acquire(syncId) {
    var lock = LockService.getScriptLock();
    if (!lock.tryLock(10000)) return false;
    try {
      var cur = Utils.safeJson(props_().getProperty(key_(PROP.SYNC_MUTEX)), null);
      if (cur && cur.syncId !== syncId && Date.now() - cur.heartbeat < MUTEX_STALE_MS) return false;
      props_().setProperty(key_(PROP.SYNC_MUTEX), JSON.stringify({ syncId: syncId, heartbeat: Date.now(), startedAt: (cur && cur.syncId === syncId) ? cur.startedAt : Date.now() }));
      return true;
    } finally { lock.releaseLock(); }
  }

  function heartbeat(syncId, progress) {
    var cur = Utils.safeJson(props_().getProperty(key_(PROP.SYNC_MUTEX)), null);
    if (cur && cur.syncId === syncId) {
      cur.heartbeat = Date.now();
      cur.progress = progress || cur.progress;
      props_().setProperty(key_(PROP.SYNC_MUTEX), JSON.stringify(cur));
    }
  }

  function release(syncId) {
    var lock = LockService.getScriptLock();
    if (!lock.tryLock(10000)) return;
    try {
      var cur = Utils.safeJson(props_().getProperty(key_(PROP.SYNC_MUTEX)), null);
      if (cur && cur.syncId === syncId) props_().deleteProperty(key_(PROP.SYNC_MUTEX));
    } finally { lock.releaseLock(); }
  }

  function running() {
    var cur = Utils.safeJson(props_().getProperty(key_(PROP.SYNC_MUTEX)), null);
    if (!cur || Date.now() - cur.heartbeat > MUTEX_STALE_MS) return null;
    return cur;
  }

  function isRelevant(item, source) {
    var cfg = source.configJson || {};
    if (cfg.relevanceKeywords) {
      var rx = new RegExp(Utils.toList(cfg.relevanceKeywords).map(function (k) { return k.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); }).join('|'), 'i');
      return rx.test(item.title + ' ' + item.text);
    }
    if (source.sourceGroup === 'PRIMARY' && source.sourceType !== 'GMAIL') return true;
    return RELEVANCE_RX.test(item.title + ' ' + item.text);
  }

  function emptyStats_() {
    return { sourcesTotal: 0, sourcesOk: 0, sourcesFailed: 0, itemsRetrieved: 0, newPromos: 0, updatedPromos: 0,
      unchangedItems: 0, aiCalls: 0, skipped: 0, failedSources: [] };
  }

  /**
   * @param {string} triggerType SCHEDULED | MANUAL | CONTINUATION | TEST
   * @param {string} initiatedBy email or 'trigger'
   * @param {object} options { budgetMs, sourceIds }
   */
  function run(triggerType, initiatedBy, options) {
    options = options || {};
    var t0 = Date.now();
    var budget = options.budgetMs || APP.EXEC_BUDGET_MS;
    var cp = Utils.safeJson(props_().getProperty(key_(PROP.SYNC_CHECKPOINT)), null);
    if (cp && triggerType !== 'CONTINUATION' && Date.now() - cp.savedAt > 3600000) { cp = null; props_().deleteProperty(key_(PROP.SYNC_CHECKPOINT)); }
    var syncId = cp ? cp.syncId : Utils.uuid('SYN');
    var segment = cp ? cp.segment + 1 : 1;

    if (!acquire(syncId)) {
      var cur = running();
      DB.table('SYNC_LOG').appendRows([{ syncId: Utils.uuid('SYN'), triggerType: triggerType, startedAt: Utils.nowIso(), finishedAt: Utils.nowIso(),
        durationMs: 0, status: 'SKIPPED_LOCKED', message: 'Sinkronisasi lain sedang berjalan' + (cur ? ' (' + cur.syncId + ')' : ''), initiatedBy: initiatedBy }]);
      return { status: 'SKIPPED_LOCKED', syncId: cur ? cur.syncId : null };
    }

    var stats = cp ? cp.stats : emptyStats_();
    var startedAtIso = cp ? cp.startedAtIso : Utils.nowIso();
    var status = 'SUCCESS', message = '';
    var s = null;
    try {
      Settings.clearMemo();
      var sources;
      if (cp) sources = cp.sourceIds.map(SourceRegistry.get).filter(Boolean);
      else if (options.sourceIds) sources = options.sourceIds.map(SourceRegistry.get).filter(function (x) { return x && x.enabled && x.verifiedByAdmin; });
      else sources = SourceRegistry.runnable();
      if (!cp) stats.sourcesTotal = sources.length;
      var next = cp ? cp.next : 0;
      var ctx = { partners: MasterData.partners(), outlets: MasterData.outlets(), raw: rawIndex_() };
      s = PromoService.session('sync');
      var batchSize = Settings.get('SYNC_PARALLEL_BATCH') || 5;

      while (next < sources.length) {
        if (Date.now() - t0 > budget) {
          saveCheckpoint_({ syncId: syncId, segment: segment, sourceIds: sources.map(function (x) { return x.sourceId; }), next: next, stats: stats, startedAtIso: startedAtIso, triggerType: triggerType });
          status = 'CHECKPOINTED';
          message = 'Batas waktu eksekusi hampir tercapai. Dilanjutkan otomatis dari sumber ke-' + (next + 1) + '.';
          TriggerManager.scheduleContinuation();
          break;
        }
        var batch = sources.slice(next, next + batchSize);
        var prefetched = prefetch_(batch);
        batch.forEach(function (src) {
          try { processSource_(src, s, stats, ctx, syncId, prefetched[src.sourceId], t0, budget); }
          catch (e) {
            stats.sourcesFailed++; stats.failedSources.push(src.name);
            AuditService.error('SyncEngine.processSource', e, { sourceId: src.sourceId, syncId: syncId });
            SourceRegistry.recordResult(src.sourceId, { ok: false, error: Utils.errMsg(e) });
          }
        });
        next += batch.length;
        // durable progress per batch
        PromoService.commit(s);
        DB.table('RAW_DATA').commit();
        DB.table('SOURCE_HEALTH').commit();
        heartbeat(syncId, { next: next, total: sources.length });
        publishProgress_(syncId, next, sources.length, stats);
      }

      if (status !== 'CHECKPOINTED') {
        props_().deleteProperty(key_(PROP.SYNC_CHECKPOINT));
        PromoService.refreshLifecycle(s);
        PromoService.commit(s);
        sourceAlerts_(s);
        NotificationService.emitAll(s.events);
        if (stats.sourcesFailed > 0) status = stats.sourcesOk > 0 ? 'PARTIAL' : (stats.sourcesTotal ? 'FAILED' : 'SUCCESS');
        if (!stats.sourcesTotal) message = 'Tidak ada sumber yang dijadwalkan (sumber aktif & terverifikasi, interval terpenuhi). Lifecycle & notifikasi diperbarui.';
      } else {
        NotificationService.emitAll(s.events);
      }
    } catch (e) {
      status = 'FAILED';
      message = Utils.errMsg(e);
      AuditService.error('SyncEngine.run', e, { syncId: syncId });
    } finally {
      try {
        DB.table('SYNC_LOG').appendRows([{
          syncId: segment > 1 || status === 'CHECKPOINTED' ? syncId + '#' + segment : syncId, triggerType: triggerType,
          startedAt: startedAtIso, finishedAt: Utils.nowIso(), durationMs: Date.now() - t0, status: status,
          sourcesTotal: stats.sourcesTotal, sourcesOk: stats.sourcesOk, sourcesFailed: stats.sourcesFailed,
          itemsRetrieved: stats.itemsRetrieved, newPromos: stats.newPromos, updatedPromos: stats.updatedPromos,
          unchangedItems: stats.unchangedItems, aiCalls: stats.aiCalls, failedSources: stats.failedSources,
          message: message + (stats.skipped ? ' ' + stats.skipped + ' item tidak relevan/ bukan promo dilewati.' : ''), initiatedBy: initiatedBy
        }]);
      } catch (e2) { AuditService.error('SyncEngine.log', e2, { syncId: syncId }); }
      if (status !== 'CHECKPOINTED') TriggerManager.clearContinuation();
      release(syncId);
      CacheService.getScriptCache().remove('sync-progress');
      AuditService.flush();
    }
    return { status: status, syncId: syncId, stats: stats, message: message, durationMs: Date.now() - t0 };
  }

  function saveCheckpoint_(cp) {
    cp.savedAt = Date.now();
    props_().setProperty(key_(PROP.SYNC_CHECKPOINT), JSON.stringify(cp));
  }

  function publishProgress_(syncId, done, total, stats) {
    CacheService.getScriptCache().put('sync-progress', JSON.stringify({ syncId: syncId, done: done, total: total,
      newPromos: stats.newPromos, updatedPromos: stats.updatedPromos, at: Utils.nowIso() }), 900);
  }

  function rawIndex_() {
    var idx = {};
    DB.table('RAW_DATA').all().forEach(function (r) {
      (idx[r.sourceId] || (idx[r.sourceId] = {}))[r.externalId] = r;
    });
    return idx;
  }

  /** One UrlFetchApp.fetchAll for the primary requests of a batch of HTTP sources. */
  function prefetch_(batch) {
    var reqs = [], owners = [];
    batch.forEach(function (src) {
      var adapter = SourceAdapters.get(src.sourceType);
      if (!adapter.request) return;
      try {
        reqs.push(adapter.request(src, { health: SourceRegistry.health(src.sourceId), allow: SourceRegistry.allowedHosts(src) }));
        owners.push(src.sourceId);
      } catch (e) { /* collect() will surface the error */ }
    });
    var out = {};
    if (!reqs.length) return out;
    var res = FetchEngine.fetchAll(reqs);
    res.forEach(function (r, i) { out[owners[i]] = r; });
    return out;
  }

  function processSource_(src, s, stats, ctx, syncId, prefetched, t0, budget) {
    var health = SourceRegistry.health(src.sourceId);
    var allow = SourceRegistry.allowedHosts(src);
    var raws = ctx.raw[src.sourceId] || (ctx.raw[src.sourceId] = {});
    var adapter = SourceAdapters.get(src.sourceType);
    var res;
    try {
      res = adapter.collect(src, { health: health, allow: allow, rawByExternal: raws, syncId: syncId, prefetched: prefetched });
    } catch (e) {
      res = { ok: false, error: Utils.errMsg(e) };
    }
    var items = res.items || [];
    stats.itemsRetrieved += items.length;

    if (!res.ok) {
      var h = SourceRegistry.recordResult(src.sourceId, res);
      stats.sourcesFailed++; stats.failedSources.push(src.name);
      AuditService.error('Source:' + src.name, new Error(res.error || 'Gagal'), { sourceId: src.sourceId, syncId: syncId, code: res.code, severity: res.blocked ? 'WARN' : 'ERROR' });
      var limit = Settings.get('SOURCE_FAIL_ALERT') || 3;
      if (h && Number(h.consecutiveFailures) >= limit) {
        s.events.push({ type: EVENTS.SOURCE_FAILING, promoId: '', title: 'Sumber gagal: ' + src.name,
          message: src.name + ' gagal ' + h.consecutiveFailures + ' kali berturut-turut. Error terakhir: ' + Utils.truncate(res.error, 200) + '. Data terakhir yang valid tetap dipertahankan (Stale).',
          severity: 'ERROR', scope: 'ADMIN', dedupeKey: 'SRCFAIL|' + src.sourceId + '|' + Utils.today() });
      }
      return;
    }
    if (res.notModified) {
      SourceRegistry.recordResult(src.sourceId, { ok: true, code: res.code || 304, latencyMs: res.latencyMs, items: health ? health.itemsLastRun : 0 });
      touchSource_(s, src.sourceId);
      stats.sourcesOk++;
      return;
    }
    var hadItems = health && Number(health.itemsLastRun) > 0;
    if (!items.length && hadItems && res.fullListing !== undefined && src.sourceType !== 'GMAIL' && src.sourceType !== 'WEBHOOK') {
      // empty response after non-empty history: keep last valid data, mark degraded
      SourceRegistry.recordResult(src.sourceId, { ok: true, empty: true, code: res.code, latencyMs: res.latencyMs, items: health.itemsLastRun });
      stats.sourcesOk++;
      return;
    }

    var seen = (res.seenExternalIds || []).slice();
    var rt = DB.table('RAW_DATA');
    for (var i = 0; i < items.length; i++) {
      if (Date.now() - t0 > budget + 30000) break; // hard safety; checkpoint handles the rest
      var item = items[i];
      item.title = Utils.sanitize(item.title, 300);
      item.text = Utils.truncate(String(item.text || ''), APP.MAX_RAW_SNIPPET);
      var externalId = String(item.externalId || item.url || Utils.sha256(item.title)).substring(0, 500);
      seen.push(externalId);
      var hash = Utils.sha256([item.title, item.text, item.url, item.imageUrl].join('|'));
      var raw = raws[externalId];
      if (raw && raw.contentHash === hash && (raw.processStatus === 'PROCESSED' || raw.processStatus === 'SKIPPED')) {
        if (raw.promoId) {
          var ref = DB.table('PROMO_SOURCES').findOne(function (r) { return r.sourceId === src.sourceId && r.externalId === externalId; });
          var master = DB.table('PROMO_MASTER').get(raw.promoId);
          if (ref && master) PromoService.applyCandidate(s, { promo: master, validation: { confidence: master.confidenceScore, verificationStatus: master.verificationStatus, missing: [], errors: [] }, sourceId: src.sourceId, externalId: externalId, contentHash: ref.contentHash });
        }
        stats.unchangedItems++;
        continue;
      }
      var nowIso = Utils.nowIso();
      if (raw) {
        rt.update(raw.rawId, { title: item.title, url: item.url, contentHash: hash, contentSnippet: item.text, imageUrl: item.imageUrl, publishedAt: item.publishedAt, fetchedAt: nowIso, processStatus: 'NEW' });
      } else {
        raw = rt.insert({ sourceId: src.sourceId, externalId: externalId, url: item.url, title: item.title, contentHash: hash, contentSnippet: item.text,
          imageUrl: item.imageUrl, publishedAt: item.publishedAt, fetchedAt: nowIso, processStatus: 'NEW', aiProcessed: false, isDemo: false });
        raws[externalId] = raw;
      }
      if (!isRelevant(item, src)) {
        rt.update(raw.rawId, { processStatus: 'SKIPPED', processedAt: nowIso });
        stats.skipped++;
        continue;
      }
      var outcome = extractAndApply_(item, src, s, ctx, allow, hash, externalId, stats);
      rt.update(raw.rawId, { processStatus: outcome.skipped ? 'SKIPPED' : 'PROCESSED', processedAt: Utils.nowIso(), aiProcessed: !!outcome.ai, promoId: outcome.promoId || '' });
    }
    if (res.pendingRawIds) {
      res.pendingRawIds.forEach(function (id) { var r = rt.get(id); if (r && r.processStatus === 'NEW') rt.update(id, { processStatus: 'PROCESSED', processedAt: Utils.nowIso() }); });
    }
    if (res.fullListing) PromoService.registerMisses(s, src.sourceId, seen);
    SourceRegistry.recordResult(src.sourceId, { ok: true, code: res.code, latencyMs: res.latencyMs, etag: res.etag, lastModified: res.lastModified, contentHash: res.contentHash, items: items.length });
    stats.sourcesOk++;
  }

  /** Extraction pipeline for one item (rules -> optional AI -> validation -> merge). */
  function extractAndApply_(item, src, s, ctx, allow, hash, externalId, stats) {
    var refDate = Utils.parseIso(item.publishedAt) || new Date();
    var ext = RuleExtractor.extract(item, { partners: ctx.partners, outlets: ctx.outlets, source: src, refDate: refDate });
    var vctx = { sourceGroup: src.sourceGroup, evidence: ext.evidence };
    var v0 = ValidationEngine.validate(ext.fields, vctx);
    var fields = ext.fields, method = 'RULE', ai = null;
    if (AIExtraction.shouldUse(v0.confidence)) {
      ai = AIExtraction.enhance(item, ext.fields, { allow: allow, outlets: ctx.outlets, partners: ctx.partners });
      if (ai.used) stats.aiCalls++;
      if (ai.notPromotion && v0.confidence < 40) { stats.skipped++; return { skipped: true, ai: true }; }
      if (ai.used) { fields = ai.fields; method = 'RULE+AI'; vctx.aiDisagreements = ai.disagreements; }
    }
    var v = ValidationEngine.validate(fields, vctx);
    if (ai && ai.imageOnlyFields && ai.imageOnlyFields.length) {
      v.verificationStatus = VERIFICATION.NEEDS_VERIFICATION;
      v.warnings.push('Nilai dari gambar (tidak ada di teks): ' + ai.imageOnlyFields.join(', '));
    }
    v.promo.outlets = fields.outlets || [];
    if (fields.partnerId && !v.promo.partnerId) v.promo.partnerId = fields.partnerId;
    var r = PromoService.applyCandidate(s, {
      promo: v.promo, validation: v, sourceId: src.sourceId, externalId: externalId, sourceUrl: item.url || src.url,
      sourceTitle: item.title, contentHash: hash, method: method
    });
    if (r.action === 'CREATED') stats.newPromos++;
    else if (r.action !== 'UNCHANGED') stats.updatedPromos++;
    if (ai && ai.error && r.promoId) {
      PromoService.enqueue(s, r.promoId, QUEUE_TYPES.AI_FAILURE, { error: ai.error, fallback: 'rule-engine' }, '', src.sourceId, 'LOW');
    }
    return { promoId: r.promoId, ai: !!(ai && ai.used) };
  }

  /** A 304 / unchanged list still means "seen now": refresh lastSeen (throttled). */
  function touchSource_(s, sourceId) {
    var ps = DB.table('PROMO_SOURCES'), pm = DB.table('PROMO_MASTER');
    ps.find(function (r) { return r.sourceId === sourceId && r.refStatus === 'ACTIVE' && r.recordStatus !== 'DELETED'; }).forEach(function (r) {
      var last = Utils.parseIso(r.lastSeenAt);
      if (last && Date.now() - last.getTime() < 3600000) return;
      ps.update(r.refId, { lastSeenAt: s.now, missCount: 0 });
      if (pm.get(r.promoId)) pm.update(r.promoId, { lastSeenAt: s.now, lastVerifiedAt: s.now });
    });
  }

  /** Stale detection across all enabled sources -> admin notification (once per day). */
  function sourceAlerts_(s) {
    SourceRegistry.healthOverview().forEach(function (h) {
      if (h.enabled && h.stale && h.status !== HEALTH.DISABLED) {
        s.events.push({ type: EVENTS.SOURCE_FAILING, promoId: '', title: 'Data sumber STALE: ' + h.name,
          message: 'Tidak ada verifikasi sukses sejak ' + (h.lastSuccessAt || 'belum pernah') + '. Data terakhir dipertahankan.',
          severity: 'WARN', scope: 'ADMIN', dedupeKey: 'STALE|' + h.sourceId + '|' + Utils.today() });
      }
    });
  }

  /** Status for the UI (Last Sync, Last Successful Sync, Next Scheduled Sync...). */
  function status() {
    var rows = DB.table('SYNC_LOG').tail(30);
    var last = rows.filter(function (r) { return r.status !== 'SKIPPED_LOCKED'; })[0] || null;
    var lastOk = rows.filter(function (r) { return r.status === 'SUCCESS' || r.status === 'PARTIAL'; })[0] || null;
    var interval = Settings.get('SYNC_INTERVAL_MINUTES') || 15;
    var triggers = TriggerManager.status();
    var next = null;
    if (triggers.sync && last) {
      var base = Utils.parseIso(last.startedAt);
      if (base) {
        var n = base.getTime() + interval * 60000;
        while (n < Date.now()) n += interval * 60000;
        next = Utils.fmt(new Date(n));
      }
    }
    var progress = Utils.safeJson(CacheService.getScriptCache().get('sync-progress'), null);
    return {
      running: running(), progress: progress, last: last, lastSuccess: lastOk, nextScheduledEstimate: next,
      intervalMinutes: interval, syncEnabled: !!Settings.get('SYNC_ENABLED'), triggers: triggers,
      checkpoint: Utils.safeJson(props_().getProperty(key_(PROP.SYNC_CHECKPOINT)), null), mode: 'POLLING',
      aiUsage: AIExtraction.usage()
    };
  }

  function logs(params) {
    params = params || {};
    var rows = DB.table('SYNC_LOG').tail(Math.min(Number(params.limit) || 500, 3000));
    if (params.status) rows = rows.filter(function (r) { return r.status === params.status; });
    return AuditService.paginate(rows, params.page, params.pageSize || 25);
  }

  return { run: run, status: status, logs: logs, running: running, isRelevant: isRelevant, acquire: acquire, release: release };
})();
