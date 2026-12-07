/**
 * PromoService.gs — promo domain logic.
 *  - Write session: apply extracted candidates (new / update / merge / conflict)
 *  - Lifecycle engine (UPCOMING / ACTIVE / ENDING_SOON / EXPIRED / SUSPENDED / NEEDS_VERIFICATION)
 *  - Read models: list (server-side filter+pagination), detail, dashboard, analytics, calendar
 *  - Admin actions: manual create/edit, verify, suspend, feature
 */
var PromoService = (function () {
  var TZ_IANA = { WIB: 'Asia/Jakarta', WITA: 'Asia/Makassar', WIT: 'Asia/Jayapura' };
  var EXTRACTED_FIELDS = ['title', 'description', 'categories', 'platforms', 'partnerId', 'partnerName', 'paymentMethods',
    'discountPercent', 'discountAmount', 'cashbackAmount', 'cashbackPercent', 'minTransaction', 'maxDiscount', 'promoCode',
    'startDate', 'endDate', 'applicableDays', 'applicableHours', 'scope', 'regions', 'ticketType', 'productName', 'terms',
    'mechanism', 'benefitSummary', 'imageUrl', 'publishedDate'];
  var UNION_FIELDS = ['categories', 'platforms', 'paymentMethods', 'regions', 'applicableDays'];

  function PM() { return DB.table('PROMO_MASTER'); }
  function PS() { return DB.table('PROMO_SOURCES'); }

  // ------------------------------------------------------------------ lifecycle
  function todays() {
    var now = new Date(), out = {};
    Object.keys(TZ_IANA).forEach(function (k) { out[k] = Utilities.formatDate(now, TZ_IANA[k], APP.DATE_FMT); });
    return out;
  }

  /** p._tz (WIB/WITA/WIT) is set when every outlet of an outlet-scoped promo shares a zone. */
  function lifecycle(p, td, endingSoonDays) {
    if (p.statusOverride === LIFECYCLE.SUSPENDED) return LIFECYCLE.SUSPENDED;
    var today = (td || todays())[p._tz || 'WIB'];
    if (!p.endDate) {
      if (p.startDate && today < p.startDate) return LIFECYCLE.UPCOMING;
      return LIFECYCLE.NEEDS_VERIFICATION;
    }
    if (p.startDate && p.endDate < p.startDate) return LIFECYCLE.NEEDS_VERIFICATION;
    if (today > p.endDate) return LIFECYCLE.EXPIRED;
    if (p.startDate && today < p.startDate) return LIFECYCLE.UPCOMING;
    var left = Utils.daysBetween(today, p.endDate);
    if (left !== null && left <= (endingSoonDays === undefined ? 3 : endingSoonDays)) return LIFECYCLE.ENDING_SOON;
    return LIFECYCLE.ACTIVE;
  }

  function outletMap_() {
    var map = {};
    DB.table('PROMO_OUTLETS').all().forEach(function (m) {
      if (m.recordStatus === 'DELETED') return;
      (map[m.promoId] || (map[m.promoId] = [])).push(m.outletId);
    });
    return map;
  }

  function tzOf_(outletIds, outletsById) {
    if (!outletIds || !outletIds.length) return null;
    var zones = Utils.uniq(outletIds.map(function (id) { return (outletsById[id] || {}).timezone || 'WIB'; }));
    return zones.length === 1 ? zones[0] : null;
  }

  // ------------------------------------------------------------------ write session
  function session(actor) {
    var s = {
      actor: actor || 'system', now: Utils.nowIso(), events: [], queue: [],
      stats: { created: 0, updated: 0, merged: 0, unchanged: 0, conflicts: 0 },
      idx: DuplicateEngine.buildIndex(PM().all(), PS().all()),
      outletIds: {}, mappedOutlets: outletMap_(), openQueue: {}
    };
    MasterData.outlets().forEach(function (o) { s.outletIds[o.outletId] = o; });
    DB.table('VERIFICATION_QUEUE').all().forEach(function (q) {
      if (q.status === 'OPEN') s.openQueue[[q.promoId, q.issueType, q.relatedPromoId || ''].join('|')] = true;
    });
    return s;
  }

  function history_(s, promoId, changeType, field, oldV, newV, sourceId) {
    DB.table('PROMO_HISTORY').insert({
      promoId: promoId, changeType: changeType, field: field || '', oldValue: fmtVal_(oldV), newValue: fmtVal_(newV),
      sourceId: sourceId || '', changedBy: s.actor, changedAt: s.now
    });
  }

  function fmtVal_(v) {
    if (v === null || v === undefined) return '';
    if (Array.isArray(v)) return v.join(', ');
    if (typeof v === 'object') return JSON.stringify(v);
    return String(v);
  }

  function enqueue_(s, promoId, type, detail, relatedPromoId, sourceId, priority) {
    var key = [promoId, type, relatedPromoId || ''].join('|');
    if (s.openQueue[key]) return;
    s.openQueue[key] = true;
    DB.table('VERIFICATION_QUEUE').insert({
      promoId: promoId, issueType: type, detail: detail || {}, relatedPromoId: relatedPromoId || '', sourceId: sourceId || '',
      priority: priority || 'MEDIUM', status: 'OPEN'
    }, s.actor);
    s.queue.push({ promoId: promoId, type: type });
  }

  function event_(s, type, promo, message, severity, key) {
    s.events.push({
      type: type, promoId: promo.promoId, title: promo.title, message: message, severity: severity || 'INFO',
      scope: promo.scope, regions: promo.regions || [], outletIds: s.mappedOutlets[promo.promoId] || [],
      dedupeKey: key || [type, promo.promoId, promo.endDate || '', promo.dataVersion || 1].join('|'), isDemo: !!promo.isDemo
    });
  }

  function mapOutlets_(s, promoId, outletIds, method) {
    var have = s.mappedOutlets[promoId] || (s.mappedOutlets[promoId] = []);
    (outletIds || []).forEach(function (id) {
      if (!s.outletIds[id] || have.indexOf(id) >= 0) return;
      DB.table('PROMO_OUTLETS').insert({ promoId: promoId, outletId: id, matchMethod: method || 'AUTO' }, s.actor);
      have.push(id);
    });
  }

  function finalize_(s, master, extra) {
    var p = Object.assign({}, master, extra || {});
    p.benefitSummary = ValidationEngine.benefitSummary(p) || p.benefitSummary;
    var patch = {
      fingerprint: DuplicateEngine.fingerprint(p), normalizedTitle: Utils.normalizeText(p.title),
      benefitSummary: p.benefitSummary,
      contentHash: Utils.sha256(EXTRACTED_FIELDS.map(function (k) { return fmtVal_(p[k]); }).join('|'))
    };
    var tz = tzOf_(s.mappedOutlets[master.promoId], s.outletIds);
    patch.lifecycleStatus = lifecycle(Object.assign({}, p, { _tz: tz }), null, Settings.get('ENDING_SOON_DAYS'));
    return patch;
  }

  /**
   * Apply one validated candidate.
   * c = { promo, validation, sourceId, externalId, sourceUrl, sourceTitle, contentHash, method, isDemo }
   * returns { action, promoId }
   */
  function applyCandidate(s, c) {
    var p = c.promo;
    var v = c.validation;
    var m = DuplicateEngine.match(p, c.sourceId, c.externalId, s.idx);
    var t = PM();

    if (m.action === 'SAME_SOURCE') {
      var master = t.get(m.promoId);
      var ref = PS().findOne(function (r) { return r.sourceId === c.sourceId && r.externalId === c.externalId && r.recordStatus !== 'DELETED'; });
      if (!master || master.recordStatus === 'DELETED') return { action: 'IGNORED_DELETED', promoId: m.promoId };
      if (ref && ref.contentHash === c.contentHash) {
        touch_(s, master, ref);
        s.stats.unchanged++;
        return { action: 'UNCHANGED', promoId: master.promoId };
      }
      // source changed its own content: update non-empty fields only (never blank out valid data)
      var patch = {};
      EXTRACTED_FIELDS.forEach(function (k) {
        if (k === 'partnerName' && p.partnerId) return;
        var nv = p[k];
        if (Utils.isEmpty(nv)) return;
        if (UNION_FIELDS.indexOf(k) >= 0 && (master.sourceCount || 1) > 1) nv = Utils.uniq((master[k] || []).concat(nv));
        if (!Utils.sameValue(master[k], nv)) patch[k] = nv;
      });
      var before = Object.assign({}, master);
      var other = otherSourceConflicts_(master.promoId, c.sourceId, p);
      Object.assign(patch, {
        lastSeenAt: s.now, lastVerifiedAt: s.now, primarySourceUrl: master.primarySourceUrl || c.sourceUrl,
        confidenceScore: Math.max(v.confidence, other.length ? 0 : v.confidence),
        verificationStatus: other.length ? VERIFICATION.CONFLICT : mergeVerification_(master, v),
        missingFields: v.missing
      });
      var res = t.update(master.promoId, patch, s.actor);
      t.update(master.promoId, finalize_(s, res.record), s.actor);
      recordChanges_(s, master.promoId, res.changed, c.sourceId, before);
      PS().update(ref.refId, { contentHash: c.contentHash, lastSeenAt: s.now, missCount: 0, refStatus: 'ACTIVE',
        extractedJson: snapshot_(p), sourceUrl: c.sourceUrl, sourceTitle: c.sourceTitle, confidence: v.confidence, extractionMethod: c.method }, s.actor);
      mapOutlets_(s, master.promoId, p.outlets, c.method);
      if (other.length) {
        enqueue_(s, master.promoId, QUEUE_TYPES.DATA_CONFLICT, { conflicts: other, sourceId: c.sourceId }, '', c.sourceId, 'HIGH');
        event_(s, EVENTS.DATA_CONFLICT, res.record, 'Informasi antar sumber berbeda: ' + other.map(function (x) { return x.field; }).join(', '), 'WARN');
        s.stats.conflicts++;
      }
      if (v.verificationStatus === VERIFICATION.NEEDS_VERIFICATION) {
        enqueue_(s, master.promoId, QUEUE_TYPES.MISSING_FIELDS, { missing: v.missing, errors: v.errors }, '', c.sourceId, 'MEDIUM');
      }
      s.stats.updated++;
      return { action: 'UPDATED', promoId: master.promoId };
    }

    if (m.action === 'EXACT' || m.action === 'MERGE' || m.action === 'MERGE_CONFLICT') {
      var mm = t.get(m.promoId);
      var fill = {};
      EXTRACTED_FIELDS.forEach(function (k) {
        if (UNION_FIELDS.indexOf(k) >= 0) {
          var u = Utils.uniq((mm[k] || []).concat(p[k] || []));
          if (!Utils.sameValue(u, mm[k])) fill[k] = u;
        } else if (Utils.isEmpty(mm[k]) && !Utils.isEmpty(p[k])) fill[k] = p[k];
      });
      var hasConflict = m.action === 'MERGE_CONFLICT';
      var beforeMerge = Object.assign({}, mm);
      fill.sourceCount = (Number(mm.sourceCount) || 1) + 1;
      fill.lastSeenAt = s.now;
      fill.lastVerifiedAt = s.now;
      fill.confidenceScore = Math.min(100, Math.max(Number(mm.confidenceScore) || 0, v.confidence) + 5);
      fill.verificationStatus = hasConflict ? VERIFICATION.CONFLICT : mergeVerification_(mm, v);
      var r2 = t.update(mm.promoId, fill, s.actor);
      t.update(mm.promoId, finalize_(s, r2.record), s.actor);
      recordChanges_(s, mm.promoId, r2.changed, c.sourceId, beforeMerge);
      history_(s, mm.promoId, 'MERGED', 'source', '', c.sourceId + ' (' + (c.sourceTitle || c.externalId) + '), skor ' + m.score, c.sourceId);
      addRef_(s, mm.promoId, c, p, v);
      DuplicateEngine.addToIndex(s.idx, r2.record, c.sourceId, c.externalId);
      mapOutlets_(s, mm.promoId, p.outlets, c.method);
      if (hasConflict) {
        enqueue_(s, mm.promoId, QUEUE_TYPES.DATA_CONFLICT, { conflicts: m.conflicts, sourceId: c.sourceId, score: m.score }, '', c.sourceId, 'HIGH');
        event_(s, EVENTS.DATA_CONFLICT, r2.record, 'Data berbeda antar sumber: ' + m.conflicts.map(function (x) { return x.field; }).join(', '), 'WARN');
        s.stats.conflicts++;
      }
      s.stats.merged++;
      return { action: m.action, promoId: mm.promoId };
    }

    // NEW
    var rec = {};
    EXTRACTED_FIELDS.forEach(function (k) { rec[k] = p[k] === undefined ? null : p[k]; });
    Object.assign(rec, {
      primarySourceUrl: p.primarySourceUrl || c.sourceUrl, lastSeenAt: s.now, lastVerifiedAt: s.now,
      confidenceScore: v.confidence, verificationStatus: v.verificationStatus, statusOverride: '', featured: false,
      sourceCount: 1, missingFields: v.missing, isDemo: !!c.isDemo
    });
    var created = t.insert(rec, s.actor);
    mapOutlets_(s, created.promoId, p.outlets, c.method);
    t.update(created.promoId, finalize_(s, created), s.actor);
    history_(s, created.promoId, 'CREATED', '', '', created.title, c.sourceId);
    addRef_(s, created.promoId, c, p, v);
    DuplicateEngine.addToIndex(s.idx, created, c.sourceId, c.externalId);
    if (v.verificationStatus === VERIFICATION.NEEDS_VERIFICATION) {
      var type = v.missing.length || v.errors.length ? QUEUE_TYPES.MISSING_FIELDS : QUEUE_TYPES.LOW_CONFIDENCE;
      enqueue_(s, created.promoId, type, { missing: v.missing, errors: v.errors, warnings: v.warnings, confidence: v.confidence }, '', c.sourceId, 'MEDIUM');
    }
    (m.review || []).forEach(function (rv) {
      enqueue_(s, created.promoId, QUEUE_TYPES.POSSIBLE_DUPLICATE, { score: rv.score, hard: rv.hard, soft: rv.soft }, rv.promoId, c.sourceId, 'LOW');
    });
    if (created.lifecycleStatus !== LIFECYCLE.EXPIRED) {
      event_(s, EVENTS.NEW_PROMO, created, 'Promo baru terdeteksi: ' + (created.benefitSummary || created.title), 'INFO', 'NEW|' + created.promoId);
    }
    s.stats.created++;
    return { action: 'CREATED', promoId: created.promoId };
  }

  function mergeVerification_(master, v) {
    if (master.verificationStatus === VERIFICATION.VERIFIED && v.verificationStatus === VERIFICATION.VERIFIED) return VERIFICATION.VERIFIED;
    if (master.verificationStatus === VERIFICATION.CONFLICT) return VERIFICATION.CONFLICT;
    return v.verificationStatus;
  }

  function snapshot_(p) {
    var o = {};
    ['title', 'partnerId', 'discountPercent', 'discountAmount', 'cashbackAmount', 'cashbackPercent', 'minTransaction',
      'maxDiscount', 'promoCode', 'startDate', 'endDate'].forEach(function (k) { if (!Utils.isEmpty(p[k])) o[k] = p[k]; });
    return o;
  }

  function addRef_(s, promoId, c, p, v) {
    PS().insert({
      promoId: promoId, sourceId: c.sourceId, externalId: c.externalId, sourceUrl: c.sourceUrl, sourceTitle: c.sourceTitle,
      contentHash: c.contentHash, firstSeenAt: s.now, lastSeenAt: s.now, missCount: 0, refStatus: 'ACTIVE',
      extractedJson: snapshot_(p), extractionMethod: c.method, confidence: v.confidence
    }, s.actor);
  }

  /** Compare against other sources' snapshots of the same promo. */
  function otherSourceConflicts_(promoId, sourceId, p) {
    var out = [];
    PS().find(function (r) { return r.promoId === promoId && r.sourceId !== sourceId && r.recordStatus !== 'DELETED'; }).forEach(function (r) {
      var snap = r.extractedJson || {};
      Object.keys(snap).forEach(function (k) {
        if (k === 'title') return;
        if (!Utils.isEmpty(p[k]) && !Utils.sameValue(p[k], snap[k])) out.push({ field: k, a: p[k], b: snap[k], otherSourceId: r.sourceId });
      });
    });
    return out;
  }

  function recordChanges_(s, promoId, changed, sourceId, before) {
    var master = PM().get(promoId);
    before = before || {};
    Object.keys(changed || {}).forEach(function (k) {
      if (TRACKED_FIELDS.indexOf(k) < 0) return;
      history_(s, promoId, 'UPDATED', k, before[k], changed[k], sourceId);
    });
    if (changed.startDate !== undefined || changed.endDate !== undefined) {
      event_(s, EVENTS.PERIOD_CHANGED, master, 'Periode promo berubah menjadi ' + (master.startDate || '?') + ' s.d. ' + (master.endDate || '?'), 'WARN');
    }
    if (changed.terms !== undefined || changed.mechanism !== undefined || changed.minTransaction !== undefined || changed.maxDiscount !== undefined) {
      event_(s, EVENTS.TERMS_CHANGED, master, 'Syarat & ketentuan / mekanisme promo berubah.', 'WARN');
    }
  }

  function touch_(s, master, ref) {
    var last = Utils.parseIso(master.lastSeenAt);
    if (!last || Date.now() - last.getTime() > 3600000) {
      PM().update(master.promoId, { lastSeenAt: s.now, lastVerifiedAt: s.now }, s.actor);
    }
    var rl = Utils.parseIso(ref.lastSeenAt);
    if (!rl || Date.now() - rl.getTime() > 3600000 || ref.missCount) {
      PS().update(ref.refId, { lastSeenAt: s.now, missCount: 0, refStatus: 'ACTIVE' }, s.actor);
    }
  }

  /** Called by SyncEngine for full-listing sources: count misses, never auto-expire. */
  function registerMisses(s, sourceId, seenExternalIds) {
    var seen = {};
    seenExternalIds.forEach(function (id) { seen[id] = true; });
    var threshold = Settings.get('MISS_THRESHOLD') || 3;
    PS().find(function (r) { return r.sourceId === sourceId && r.refStatus === 'ACTIVE' && r.recordStatus !== 'DELETED'; }).forEach(function (r) {
      if (seen[r.externalId]) return;
      var n = (Number(r.missCount) || 0) + 1;
      var firstMiss = n === 1 ? s.now : null;
      var patch = { missCount: n };
      if (n >= threshold) {
        var lastSeen = Utils.parseIso(r.lastSeenAt);
        var olderThanDay = !lastSeen || Date.now() - lastSeen.getTime() > 86400000;
        if (olderThanDay) {
          patch.refStatus = 'NOT_FOUND';
          var promo = PM().get(r.promoId);
          if (promo && lifecycle(promo, null, 0) !== LIFECYCLE.EXPIRED) {
            enqueue_(s, r.promoId, QUEUE_TYPES.NOT_FOUND_IN_SOURCE, { sourceId: sourceId, missCount: n, lastSeenAt: r.lastSeenAt }, '', sourceId, 'MEDIUM');
          }
        }
      }
      if (firstMiss) patch.updatedAt = firstMiss;
      PS().update(r.refId, patch, s.actor);
    });
  }

  function commit(s) {
    PM().commit(); PS().commit();
    DB.table('PROMO_HISTORY').commit(); DB.table('PROMO_OUTLETS').commit(); DB.table('VERIFICATION_QUEUE').commit();
  }

  /** Recompute lifecycle for all promos; emits ENDING_SOON / ENDS_TODAY events. */
  function refreshLifecycle(s) {
    var td = todays();
    var days = Settings.get('ENDING_SOON_DAYS');
    var mapped = s.mappedOutlets;
    var changedCount = 0;
    PM().all().forEach(function (p) {
      if (p.recordStatus === 'DELETED') return;
      var tz = tzOf_(mapped[p.promoId], s.outletIds);
      var st = lifecycle(Object.assign({}, p, { _tz: tz }), td, days);
      if (st !== p.lifecycleStatus) {
        history_(s, p.promoId, 'STATUS_CHANGED', 'lifecycleStatus', p.lifecycleStatus, st, '');
        PM().update(p.promoId, { lifecycleStatus: st }, s.actor);
        changedCount++;
        if (st === LIFECYCLE.ENDING_SOON) event_(s, EVENTS.ENDING_SOON, p, 'Promo akan berakhir pada ' + p.endDate + '.', 'WARN', 'ENDSOON|' + p.promoId + '|' + p.endDate);
      }
      var today = td[tz || 'WIB'];
      if (p.endDate === today && st !== LIFECYCLE.SUSPENDED) {
        event_(s, EVENTS.ENDS_TODAY, p, 'Promo berakhir hari ini (' + p.endDate + ').', 'WARN', 'ENDTODAY|' + p.promoId + '|' + p.endDate);
      }
    });
    return changedCount;
  }

  // ------------------------------------------------------------------ read models
  /** Compact cached index of all promos — the source for list/dashboard/analytics. */
  function index_() {
    return CacheManager.remember('promo-index', ['PROMO_MASTER', 'PROMO_OUTLETS', 'MASTER_OUTLET'], 900, function () {
      var om = outletMap_();
      var outlets = {};
      MasterData.outlets().forEach(function (o) { outlets[o.outletId] = o; });
      return PM().all().filter(function (p) { return p.recordStatus !== 'DELETED'; }).map(function (p) {
        var ids = om[p.promoId] || [];
        return {
          promoId: p.promoId, title: p.title, benefitSummary: p.benefitSummary, categories: p.categories, platforms: p.platforms,
          partnerId: p.partnerId, partnerName: p.partnerName, paymentMethods: p.paymentMethods, startDate: p.startDate,
          endDate: p.endDate, scope: p.scope || SCOPE.UNSPECIFIED, regions: p.regions, outletIds: ids,
          outletAreas: Utils.uniq(ids.map(function (id) { return (outlets[id] || {}).area; })),
          _tz: tzOf_(ids, outlets), imageUrl: p.imageUrl, primarySourceUrl: p.primarySourceUrl, lastVerifiedAt: p.lastVerifiedAt,
          verificationStatus: p.verificationStatus, statusOverride: p.statusOverride, featured: p.featured,
          confidenceScore: p.confidenceScore, createdAt: p.createdAt, updatedAt: p.updatedAt, sourceCount: p.sourceCount,
          discountPercent: p.discountPercent, cashbackAmount: p.cashbackAmount, discountAmount: p.discountAmount,
          promoCode: p.promoCode, isDemo: p.isDemo, normalizedTitle: p.normalizedTitle || Utils.normalizeText(p.title)
        };
      });
    });
  }

  function visible_(user) {
    var td = todays(), days = Settings.get('ENDING_SOON_DAYS');
    var ctx = Permission.isScoped(user) ? Permission.scopeContext(user) : null;
    return index_().filter(function (p) { return !ctx || Permission.canSeePromo(user, p, ctx); }).map(function (p) {
      var o = Object.assign({}, p);
      o.status = lifecycle(p, td, days);
      return o;
    });
  }

  function partnerTypes_() {
    var m = {};
    MasterData.partners().forEach(function (p) { m[p.partnerId] = p.partnerType; });
    return m;
  }

  /**
   * Server-side filtering + pagination.
   * params: keyword, status[], platform, partnerId, bankId, paymentMethod, category, area, outletId,
   *         dateFrom, dateTo, scopeType (NATIONAL|LOCAL), preset (new|featured|needs_verification),
   *         sort (ending|newest|title|confidence), page, pageSize
   */
  function list(params, user) {
    params = params || {};
    var rows = visible_(user);
    var kw = Utils.normalizeText(params.keyword || '');
    var statuses = Utils.toList(params.status);
    var ptypes = partnerTypes_();
    var newDays = Settings.get('NEW_PROMO_DAYS') || 7;
    var newSince = Utils.addDays(Utils.today(), -newDays);
    rows = rows.filter(function (p) {
      if (kw && (p.normalizedTitle + ' ' + Utils.normalizeText((p.partnerName || '') + ' ' + (p.benefitSummary || '') + ' ' + (p.promoCode || ''))).indexOf(kw) < 0) return false;
      if (statuses.length && statuses.indexOf(p.status) < 0) return false;
      if (params.platform && (p.platforms || []).indexOf(params.platform) < 0) return false;
      if (params.partnerId && p.partnerId !== params.partnerId) return false;
      if (params.bankId && (p.partnerId !== params.bankId || ptypes[p.partnerId] !== 'BANK')) return false;
      if (params.paymentMethod && (p.paymentMethods || []).indexOf(params.paymentMethod) < 0) return false;
      if (params.category && (p.categories || []).indexOf(params.category) < 0) return false;
      if (params.area) {
        var a = Utils.normalizeText(params.area);
        var inRegion = (p.regions || []).some(function (r) { return Utils.normalizeText(r) === a; }) || (p.outletAreas || []).some(function (r) { return Utils.normalizeText(r) === a; });
        if (!inRegion && p.scope !== SCOPE.NATIONAL) return false;
      }
      if (params.outletId && p.scope !== SCOPE.NATIONAL && (p.outletIds || []).indexOf(params.outletId) < 0) return false;
      if (params.dateFrom && p.endDate && p.endDate < params.dateFrom) return false;
      if (params.dateTo && p.startDate && p.startDate > params.dateTo) return false;
      if (params.scopeType === 'NATIONAL' && p.scope !== SCOPE.NATIONAL) return false;
      if (params.scopeType === 'LOCAL' && p.scope !== SCOPE.REGIONAL && p.scope !== SCOPE.OUTLET) return false;
      if (params.preset === 'new' && !(p.createdAt && p.createdAt.substring(0, 10) >= newSince && p.status !== LIFECYCLE.EXPIRED)) return false;
      if (params.preset === 'featured' && !p.featured) return false;
      if (params.preset === 'needs_verification' && p.verificationStatus === VERIFICATION.VERIFIED) return false;
      if (params.verification && p.verificationStatus !== params.verification) return false;
      return true;
    });
    var sort = params.sort || 'ending';
    rows.sort(function (a, b) {
      if (sort === 'newest') return String(b.createdAt).localeCompare(String(a.createdAt));
      if (sort === 'title') return String(a.title).localeCompare(String(b.title));
      if (sort === 'confidence') return (b.confidenceScore || 0) - (a.confidenceScore || 0);
      var rank = { ENDING_SOON: 0, ACTIVE: 1, UPCOMING: 2, NEEDS_VERIFICATION: 3, SUSPENDED: 4, EXPIRED: 5 };
      var d = rank[a.status] - rank[b.status];
      if (d) return d;
      if (a.status === LIFECYCLE.EXPIRED) return String(b.endDate || '').localeCompare(String(a.endDate || ''));
      return String(a.endDate || '9999').localeCompare(String(b.endDate || '9999'));
    });
    var res = AuditService.paginate(rows, params.page, params.pageSize || APP.PAGE_SIZE_DEFAULT);
    res.items = res.items.map(function (p) { delete p.normalizedTitle; delete p._tz; return p; });
    return res;
  }

  function detail(promoId, user) {
    var p = PM().get(promoId);
    if (!p || p.recordStatus === 'DELETED') throw new Error('Promo tidak ditemukan.');
    var om = outletMap_();
    var outletsById = {};
    MasterData.outlets().forEach(function (o) { outletsById[o.outletId] = o; });
    var ids = om[promoId] || [];
    var visCheck = Object.assign({}, p, { outletIds: ids });
    if (!Permission.canSeePromo(user, visCheck)) {
      var e = new Error('Promo tidak ditemukan.'); e.code = 'NOT_FOUND'; throw e;
    }
    var sources = {};
    DB.table('SOURCE_CONFIG').all().forEach(function (s) { sources[s.sourceId] = s; });
    var refs = PS().find(function (r) { return r.promoId === promoId && r.recordStatus !== 'DELETED'; }).map(function (r) {
      var s = sources[r.sourceId] || {};
      return { sourceId: r.sourceId, sourceName: s.name || r.sourceId, sourceGroup: s.sourceGroup, sourceType: s.sourceType,
        sourceUrl: r.sourceUrl, sourceTitle: r.sourceTitle, firstSeenAt: r.firstSeenAt, lastSeenAt: r.lastSeenAt,
        refStatus: r.refStatus, extractionMethod: r.extractionMethod, confidence: r.confidence };
    });
    var history = DB.table('PROMO_HISTORY').find(function (h) { return h.promoId === promoId; })
      .sort(function (a, b) { return String(b.changedAt).localeCompare(String(a.changedAt)); }).slice(0, 100);
    var canManage = Permission.can(user, 'verification.manage');
    var queue = canManage ? DB.table('VERIFICATION_QUEUE').find(function (q) { return q.promoId === promoId && q.status === 'OPEN'; }) : [];
    var tz = tzOf_(ids, outletsById);
    var out = Utils.pick(p, Object.keys(DB.table('PROMO_MASTER').types));
    delete out.fingerprint; delete out.contentHash; delete out.normalizedTitle;
    out.status = lifecycle(Object.assign({}, p, { _tz: tz }), null, Settings.get('ENDING_SOON_DAYS'));
    out.timezone = tz || 'WIB';
    out.outlets = ids.map(function (id) { return outletsById[id]; }).filter(Boolean);
    out.sources = refs;
    out.history = history;
    out.queue = queue;
    out.categoryLabels = (p.categories || []).map(function (k) { return CATEGORIES[k] || k; });
    out.platformLabels = (p.platforms || []).map(function (k) { return PLATFORMS[k] || k; });
    out.paymentLabels = (p.paymentMethods || []).map(function (k) { return PAYMENT_METHODS[k] || k; });
    return out;
  }

  function count_(rows, key, labels, top) {
    var m = {};
    rows.forEach(function (r) {
      var vals = Array.isArray(r[key]) ? r[key] : [r[key]];
      if (!vals.length || (vals.length === 1 && !vals[0])) vals = ['(Tidak diketahui)'];
      vals.forEach(function (v) { m[v] = (m[v] || 0) + 1; });
    });
    var arr = Object.keys(m).map(function (k) { return { key: k, label: labels && labels[k] ? labels[k] : k, count: m[k] }; });
    arr.sort(function (a, b) { return b.count - a.count; });
    return top ? arr.slice(0, top) : arr;
  }

  function lastSync_() {
    return CacheManager.remember('last-sync', ['SYNC_LOG'], 300, function () {
      var rows = DB.table('SYNC_LOG').tail(50);
      var last = rows[0] || null;
      var ok = rows.filter(function (r) { return r.status === 'SUCCESS' || r.status === 'PARTIAL'; })[0] || null;
      return { last: last, lastSuccess: ok };
    });
  }

  function dashboard(user) {
    var rows = visible_(user);
    var today = Utils.today();
    var by = function (st) { return rows.filter(function (r) { return r.status === st; }); };
    var live = rows.filter(function (r) { return r.status === LIFECYCLE.ACTIVE || r.status === LIFECYCLE.ENDING_SOON; });
    var ending = by(LIFECYCLE.ENDING_SOON).sort(function (a, b) { return String(a.endDate).localeCompare(String(b.endDate)); });
    var latest = rows.filter(function (r) { return r.status !== LIFECYCLE.EXPIRED; })
      .sort(function (a, b) { return String(b.createdAt).localeCompare(String(a.createdAt)); });
    var featured = live.filter(function (r) { return r.featured; });
    if (!featured.length) featured = live.slice().sort(function (a, b) { return (b.confidenceScore || 0) - (a.confidenceScore || 0); });
    var partners = {};
    MasterData.partners().forEach(function (p) { partners[p.partnerId] = p.name; });
    var health = Permission.can(user, 'sync.view') || Permission.can(user, 'source.view') ? SourceRegistry.healthOverview() : [];
    var activeSources = health.filter(function (h) { return h.enabled; });
    var sync = lastSync_();
    var strip = function (r) { delete r.normalizedTitle; delete r._tz; return r; };
    return {
      generatedAt: Utils.nowIso(),
      kpi: {
        active: live.length, newToday: rows.filter(function (r) { return r.createdAt && r.createdAt.substring(0, 10) === today; }).length,
        upcoming: by(LIFECYCLE.UPCOMING).length, endingSoon: ending.length, expired: by(LIFECYCLE.EXPIRED).length,
        needsVerification: rows.filter(function (r) { return r.verificationStatus !== VERIFICATION.VERIFIED && r.status !== LIFECYCLE.EXPIRED; }).length,
        sourcesHealthy: activeSources.filter(function (h) { return h.status === HEALTH.HEALTHY; }).length,
        sourcesTotal: activeSources.length,
        sourcesFailing: activeSources.filter(function (h) { return h.status === HEALTH.DOWN || h.status === HEALTH.BLOCKED || h.status === HEALTH.DEGRADED; }).length,
        lastSuccessfulSync: sync.lastSuccess ? sync.lastSuccess.finishedAt : null
      },
      latest: latest.slice(0, 6).map(strip),
      endingSoon: ending.slice(0, 6).map(strip),
      featured: featured.slice(0, 4).map(strip),
      byCategory: count_(live, 'categories', CATEGORIES, 8),
      byPlatform: count_(live, 'platforms', PLATFORMS),
      byPayment: count_(live, 'paymentMethods', PAYMENT_METHODS),
      byPartner: count_(live.map(function (r) { return { p: r.partnerName || partners[r.partnerId] || '' }; }), 'p', null, 8),
      sourceHealth: health.filter(function (h) { return h.enabled; }).slice(0, 12),
      sync: sync
    };
  }

  function analytics(params, user) {
    params = params || {};
    var rows = visible_(user);
    var months = [];
    var now = new Date();
    var y = Number(Utils.fmt(now, 'yyyy')), m = Number(Utils.fmt(now, 'M'));
    for (var i = 11; i >= 0; i--) {
      var mm = m - i, yy = y;
      while (mm <= 0) { mm += 12; yy--; }
      var start = Utils.ymd(yy, mm, 1);
      var end = Utils.ymd(yy, mm, new Date(Date.UTC(yy, mm, 0)).getUTCDate());
      var activeIn = rows.filter(function (r) { return r.endDate && r.endDate >= start && (r.startDate || r.endDate) <= end; }).length;
      var created = rows.filter(function (r) { return r.createdAt && r.createdAt.substring(0, 7) === start.substring(0, 7); }).length;
      months.push({ month: start.substring(0, 7), active: activeIn, detected: created });
    }
    var withPeriod = rows.filter(function (r) { return r.startDate && r.endDate; });
    var avgDuration = withPeriod.length ? Math.round(withPeriod.reduce(function (s, r) { return s + Utils.daysBetween(r.startDate, r.endDate) + 1; }, 0) / withPeriod.length) : null;
    var disc = rows.filter(function (r) { return r.discountPercent; });
    var avgDisc = disc.length ? Math.round(disc.reduce(function (s, r) { return s + r.discountPercent; }, 0) / disc.length) : null;
    var live = rows.filter(function (r) { return r.status === LIFECYCLE.ACTIVE || r.status === LIFECYCLE.ENDING_SOON; });
    var srcContribution = [];
    if (Permission.can(user, 'source.view')) {
      var names = {};
      DB.table('SOURCE_CONFIG').all().forEach(function (s) { names[s.sourceId] = s.name; });
      srcContribution = count_(PS().all().filter(function (r) { return r.recordStatus !== 'DELETED'; }), 'sourceId', names, 10);
    }
    return {
      months: months, total: rows.length, live: live.length, avgDurationDays: avgDuration, avgDiscountPercent: avgDisc,
      multiSourceShare: rows.length ? Math.round(100 * rows.filter(function (r) { return (r.sourceCount || 1) > 1; }).length / rows.length) : 0,
      byStatus: count_(rows.map(function (r) { return { s: r.status }; }), 's'),
      byVerification: count_(rows, 'verificationStatus'),
      byCategory: count_(live, 'categories', CATEGORIES),
      byPlatform: count_(live, 'platforms', PLATFORMS),
      byPayment: count_(live, 'paymentMethods', PAYMENT_METHODS),
      byPartner: count_(live, 'partnerName', null, 12),
      byScope: count_(live, 'scope'),
      sourceContribution: srcContribution
    };
  }

  function calendar(year, month, user) {
    year = Number(year); month = Number(month);
    if (!(year > 2000 && month >= 1 && month <= 12)) throw new Error('Bulan tidak valid');
    var start = Utils.ymd(year, month, 1);
    var end = Utils.ymd(year, month, new Date(Date.UTC(year, month, 0)).getUTCDate());
    var items = visible_(user).filter(function (r) {
      return r.endDate && r.endDate >= start && (r.startDate || r.endDate) <= end;
    }).map(function (r) {
      return { promoId: r.promoId, title: r.title, startDate: r.startDate || r.endDate, endDate: r.endDate, status: r.status, partnerName: r.partnerName, benefitSummary: r.benefitSummary };
    });
    return { year: year, month: month, start: start, end: end, items: items };
  }

  // ------------------------------------------------------------------ admin actions
  function saveManual(data, actor) {
    var input = {};
    PROMO_FIELDS.forEach(function (k) { input[k] = data[k]; });
    input.partnerId = data.partnerId || null;
    if (input.partnerId) {
      var p = DB.table('MASTER_PARTNER').get(input.partnerId);
      if (!p) throw new Error('Partner tidak ditemukan.');
      input.partnerName = p.name;
    }
    if (!input.categories || !input.categories.length) input.categories = Classifier.classify(input, Utils.normalizeText([input.title, input.description, input.terms].join(' ')));
    var v = ValidationEngine.validate(input, { sourceGroup: 'MANUAL' });
    if (v.errors.length) throw new Error('Validasi gagal: ' + v.errors.join('; '));
    if (!v.promo.title) throw new Error('Judul promo wajib diisi.');
    var s = session(actor.email);
    var result;
    if (data.promoId) {
      var t = PM();
      var cur = t.get(data.promoId);
      if (!cur) throw new Error('Promo tidak ditemukan.');
      var beforeEdit = Object.assign({}, cur);
      var patch = {};
      EXTRACTED_FIELDS.forEach(function (k) { if (v.promo[k] !== undefined) patch[k] = v.promo[k]; });
      patch.primarySourceUrl = v.promo.primarySourceUrl || cur.primarySourceUrl;
      patch.missingFields = v.missing;
      if (data.verified) { patch.verificationStatus = VERIFICATION.VERIFIED; patch.lastVerifiedAt = s.now; }
      var r = t.update(data.promoId, patch, actor.email);
      // replace outlet mapping for manual edits
      var desired = Utils.toList(v.promo.outlets);
      DB.table('PROMO_OUTLETS').find(function (m) { return m.promoId === data.promoId && m.recordStatus !== 'DELETED'; }).forEach(function (m) {
        if (desired.indexOf(m.outletId) < 0) DB.table('PROMO_OUTLETS').softDelete(m.mapId, actor.email);
      });
      s.mappedOutlets[data.promoId] = (s.mappedOutlets[data.promoId] || []).filter(function (id) { return desired.indexOf(id) >= 0; });
      mapOutlets_(s, data.promoId, desired, 'MANUAL');
      t.update(data.promoId, finalize_(s, r.record), actor.email);
      recordChanges_(s, data.promoId, r.changed, 'MANUAL', beforeEdit);
      result = { action: 'UPDATED', promoId: data.promoId };
    } else {
      var srcId = SourceRegistry.manualSourceId();
      if (!srcId) throw new Error('Sumber "Input Manual Admin" belum ada. Jalankan setupDatabase().');
      if (!v.promo.primarySourceUrl) throw new Error('URL sumber resmi wajib diisi agar promo dapat diverifikasi.');
      result = applyCandidate(s, {
        promo: v.promo, validation: v, sourceId: srcId, externalId: 'MANUAL-' + Utils.uuid(), sourceUrl: v.promo.primarySourceUrl,
        sourceTitle: 'Input manual oleh ' + actor.email, contentHash: Utils.sha256(JSON.stringify(v.promo)), method: 'MANUAL'
      });
      if (data.verified && result.promoId) PM().update(result.promoId, { verificationStatus: VERIFICATION.VERIFIED, lastVerifiedAt: s.now }, actor.email);
    }
    commit(s);
    NotificationService.emitAll(s.events);
    return result;
  }

  function adminAction(promoId, action, payload, actor) {
    var t = PM();
    var p = t.get(promoId);
    if (!p || p.recordStatus === 'DELETED') throw new Error('Promo tidak ditemukan.');
    var s = session(actor.email);
    var reason = Utils.sanitize((payload || {}).reason, 500);
    var patch;
    switch (action) {
      case 'VERIFY': patch = { verificationStatus: VERIFICATION.VERIFIED, lastVerifiedAt: s.now }; break;
      case 'UNVERIFY': patch = { verificationStatus: VERIFICATION.NEEDS_VERIFICATION }; break;
      case 'SUSPEND':
        if (!reason) throw new Error('Alasan suspend wajib diisi (berdasarkan informasi terverifikasi).');
        patch = { statusOverride: LIFECYCLE.SUSPENDED }; break;
      case 'UNSUSPEND': patch = { statusOverride: '' }; break;
      case 'FEATURE': patch = { featured: true }; break;
      case 'UNFEATURE': patch = { featured: false }; break;
      case 'DELETE':
        if (!reason) throw new Error('Alasan wajib diisi.');
        patch = { recordStatus: 'DELETED' }; break;
      default: throw new Error('Aksi tidak dikenal.');
    }
    var r = t.update(promoId, patch, actor.email);
    t.update(promoId, finalize_(s, r.record), actor.email);
    history_(s, promoId, action, Object.keys(patch).join(','), '', reason || action, 'ADMIN');
    commit(s);
    return { promoId: promoId, action: action };
  }

  return {
    lifecycle: lifecycle, todays: todays, session: session, applyCandidate: applyCandidate, registerMisses: registerMisses,
    commit: commit, refreshLifecycle: refreshLifecycle, list: list, detail: detail, dashboard: dashboard, analytics: analytics,
    calendar: calendar, saveManual: saveManual, adminAction: adminAction, enqueue: enqueue_, history: history_, visible: visible_
  };
})();

/**
 * Verification Center — resolve queue items.
 */
var VerificationService = (function () {
  function list(params) {
    params = params || {};
    var rows = DB.table('VERIFICATION_QUEUE').all().filter(function (q) { return q.status === (params.status || 'OPEN'); });
    if (params.issueType) rows = rows.filter(function (q) { return q.issueType === params.issueType; });
    var prio = { HIGH: 0, MEDIUM: 1, LOW: 2 };
    rows.sort(function (a, b) { return (prio[a.priority] - prio[b.priority]) || String(b.createdAt).localeCompare(String(a.createdAt)); });
    var pm = DB.table('PROMO_MASTER');
    var res = AuditService.paginate(rows, params.page, params.pageSize || 20);
    res.items = res.items.map(function (q) {
      var p = pm.get(q.promoId) || {};
      var rel = q.relatedPromoId ? pm.get(q.relatedPromoId) || {} : null;
      return Object.assign({}, q, {
        promoTitle: p.title, promoStatus: p.lifecycleStatus, promoBenefit: p.benefitSummary, promoPeriod: (p.startDate || '?') + ' – ' + (p.endDate || '?'),
        relatedTitle: rel ? rel.title : null, relatedBenefit: rel ? rel.benefitSummary : null,
        relatedPeriod: rel ? (rel.startDate || '?') + ' – ' + (rel.endDate || '?') : null
      });
    });
    var counts = {};
    DB.table('VERIFICATION_QUEUE').all().forEach(function (q) { if (q.status === 'OPEN') counts[q.issueType] = (counts[q.issueType] || 0) + 1; });
    res.counts = counts;
    return res;
  }

  /**
   * action: ACCEPT (mark promo verified) | DISMISS | KEEP_SEPARATE | MERGE (merge promo into relatedPromo)
   *         | APPLY_VALUE (payload.field, payload.value) | SUSPEND
   */
  function resolve(queueId, action, payload, actor) {
    payload = payload || {};
    var qt = DB.table('VERIFICATION_QUEUE');
    var q = qt.get(queueId);
    if (!q || q.status !== 'OPEN') throw new Error('Item antrian tidak ditemukan / sudah diselesaikan.');
    var pm = DB.table('PROMO_MASTER');
    var s = PromoService.session(actor.email);
    var note = Utils.sanitize(payload.note, 1000);
    switch (action) {
      case 'ACCEPT':
        pm.update(q.promoId, { verificationStatus: VERIFICATION.VERIFIED, lastVerifiedAt: s.now }, actor.email);
        PromoService.history(s, q.promoId, 'VERIFIED', 'verificationStatus', '', 'VERIFIED', 'ADMIN');
        break;
      case 'APPLY_VALUE':
        var field = String(payload.field || '');
        if (TRACKED_FIELDS.indexOf(field) < 0) throw new Error('Field tidak dapat diubah.');
        var val = payload.value;
        var check = {}; check[field] = val;
        var v = ValidationEngine.validate(Object.assign({}, pm.get(q.promoId), check), { sourceGroup: 'MANUAL' });
        if (v.errors.length) throw new Error('Nilai tidak valid: ' + v.errors.join('; '));
        var patch = {}; patch[field] = v.promo[field] !== undefined ? v.promo[field] : val;
        patch.verificationStatus = VERIFICATION.VERIFIED; patch.lastVerifiedAt = s.now;
        pm.update(q.promoId, patch, actor.email);
        PromoService.history(s, q.promoId, 'UPDATED', field, '', patch[field], 'ADMIN');
        break;
      case 'MERGE':
        if (!q.relatedPromoId) throw new Error('Tidak ada promo terkait untuk digabung.');
        mergeInto_(s, q.promoId, q.relatedPromoId, actor);
        break;
      case 'SUSPEND':
        pm.update(q.promoId, { statusOverride: LIFECYCLE.SUSPENDED }, actor.email);
        PromoService.history(s, q.promoId, 'SUSPEND', 'statusOverride', '', note || 'Suspended via Verification Center', 'ADMIN');
        break;
      case 'KEEP_SEPARATE':
      case 'DISMISS':
        break;
      default: throw new Error('Aksi tidak dikenal.');
    }
    qt.update(queueId, { status: action === 'DISMISS' ? 'DISMISSED' : 'RESOLVED', resolution: action + (note ? ': ' + note : ''), resolvedBy: actor.email, resolvedAt: s.now }, actor.email);
    PromoService.commit(s);
    qt.commit();
    return { queueId: queueId, action: action };
  }

  /** Merge loser into winner: move source refs & outlets, keep history, soft-delete loser. */
  function mergeInto_(s, loserId, winnerId, actor) {
    var pm = DB.table('PROMO_MASTER'), ps = DB.table('PROMO_SOURCES'), po = DB.table('PROMO_OUTLETS');
    var loser = pm.get(loserId), winner = pm.get(winnerId);
    if (!loser || !winner) throw new Error('Promo tidak ditemukan.');
    ps.find(function (r) { return r.promoId === loserId; }).forEach(function (r) { ps.update(r.refId, { promoId: winnerId }, actor.email); });
    var have = po.find(function (m) { return m.promoId === winnerId && m.recordStatus !== 'DELETED'; }).map(function (m) { return m.outletId; });
    po.find(function (m) { return m.promoId === loserId && m.recordStatus !== 'DELETED'; }).forEach(function (m) {
      if (have.indexOf(m.outletId) >= 0) po.softDelete(m.mapId, actor.email); else po.update(m.mapId, { promoId: winnerId }, actor.email);
    });
    var fill = { sourceCount: (Number(winner.sourceCount) || 1) + (Number(loser.sourceCount) || 1) };
    ['description', 'terms', 'mechanism', 'imageUrl', 'promoCode', 'startDate', 'endDate', 'minTransaction', 'maxDiscount'].forEach(function (k) {
      if (Utils.isEmpty(winner[k]) && !Utils.isEmpty(loser[k])) fill[k] = loser[k];
    });
    ['categories', 'platforms', 'paymentMethods', 'regions'].forEach(function (k) { fill[k] = Utils.uniq((winner[k] || []).concat(loser[k] || [])); });
    pm.update(winnerId, fill, actor.email);
    pm.update(loserId, { recordStatus: 'DELETED' }, actor.email);
    PromoService.history(s, winnerId, 'MERGED', 'promoId', loserId, winnerId, 'ADMIN');
    PromoService.history(s, loserId, 'MERGED', 'promoId', loserId, winnerId, 'ADMIN');
  }

  return { list: list, resolve: resolve };
})();
