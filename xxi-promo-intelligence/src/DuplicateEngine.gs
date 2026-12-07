/**
 * DuplicateEngine.gs — cross-source de-duplication.
 *
 * Decision ladder for an incoming candidate:
 *  1. SAME_SOURCE  : (sourceId, externalId) already linked -> update that master.
 *  2. EXACT        : identical fingerprint (title key + partner + period + benefit).
 *  3. MERGE        : high similarity AND no hard conflict (partner, benefit
 *                    values, non-overlapping period). Soft differences (e.g. end
 *                    date moved, min. transaction) -> MERGE_CONFLICT -> Data
 *                    Conflict in the Verification Queue.
 *  4. NEW (+review): similar title but a hard conflict, or medium similarity ->
 *                    a separate record + POSSIBLE_DUPLICATE queue item.
 * Two different items from the SAME source are never auto-merged: the source
 * itself says they are distinct.
 */
var DuplicateEngine = (function () {
  var HARD = ['discountPercent', 'discountAmount', 'cashbackAmount', 'cashbackPercent'];
  var SOFT = ['startDate', 'endDate', 'minTransaction', 'maxDiscount', 'promoCode', 'applicableHours'];

  function titleKey(title) { return Utils.tokens(title).sort().join(' '); }

  function benefitKey(p) {
    return [p.discountPercent || '', p.discountAmount || '', p.cashbackAmount || '', p.cashbackPercent || '',
      (p.b1g1 || (p.categories || []).indexOf('B1G1') >= 0) ? 'B1G1' : ''].join(',');
  }

  function partnerKey(p) { return p.partnerId || Utils.normalizeText(p.partnerName || ''); }

  function fingerprint(p) {
    return Utils.sha256([titleKey(p.title), partnerKey(p), p.startDate || '', p.endDate || '', benefitKey(p)].join('|'));
  }

  function overlap(a, b) {
    if (!a.endDate || !b.endDate) return true; // unknown -> cannot exclude
    var as = a.startDate || a.endDate, bs = b.startDate || b.endDate;
    return as <= b.endDate && bs <= a.endDate;
  }

  /**
   * index = { bySourceRef: {'SRC|ext': promoId}, byFingerprint: {fp: promoId},
   *           sourcesOfPromo: {promoId: {sourceId: externalId}}, masters: [promo] }
   */
  function buildIndex(masters, refs) {
    var idx = { bySourceRef: {}, byFingerprint: {}, sourcesOfPromo: {}, masters: [] };
    masters.forEach(function (m) {
      if (m.recordStatus === 'DELETED') return;
      idx.masters.push(m);
      if (m.fingerprint) idx.byFingerprint[m.fingerprint] = m.promoId;
    });
    refs.forEach(function (r) {
      if (r.recordStatus === 'DELETED') return;
      idx.bySourceRef[r.sourceId + '|' + r.externalId] = r.promoId;
      var s = idx.sourcesOfPromo[r.promoId] || (idx.sourcesOfPromo[r.promoId] = {});
      s[r.sourceId] = r.externalId;
    });
    return idx;
  }

  function addToIndex(idx, master, sourceId, externalId) {
    if (idx.masters.indexOf(master) < 0) idx.masters.push(master);
    if (master.fingerprint) idx.byFingerprint[master.fingerprint] = master.promoId;
    if (sourceId) {
      idx.bySourceRef[sourceId + '|' + externalId] = master.promoId;
      var s = idx.sourcesOfPromo[master.promoId] || (idx.sourcesOfPromo[master.promoId] = {});
      s[sourceId] = externalId;
    }
  }

  /** Field-level comparison of two promos. */
  function compare(a, b) {
    var hard = [], soft = [];
    var pa = partnerKey(a), pb = partnerKey(b);
    if (pa && pb && pa !== pb) hard.push({ field: 'partner', a: pa, b: pb });
    if (!overlap(a, b)) hard.push({ field: 'period', a: (a.startDate || '?') + '..' + a.endDate, b: (b.startDate || '?') + '..' + b.endDate });
    HARD.forEach(function (k) {
      if (!Utils.isEmpty(a[k]) && !Utils.isEmpty(b[k]) && Number(a[k]) !== Number(b[k])) hard.push({ field: k, a: a[k], b: b[k] });
    });
    SOFT.forEach(function (k) {
      if (!Utils.isEmpty(a[k]) && !Utils.isEmpty(b[k]) && !Utils.sameValue(a[k], b[k])) soft.push({ field: k, a: a[k], b: b[k] });
    });
    var pmA = a.paymentMethods || [], pmB = b.paymentMethods || [];
    if (pmA.length && pmB.length && !pmA.some(function (x) { return pmB.indexOf(x) >= 0; })) {
      hard.push({ field: 'paymentMethods', a: pmA.join('|'), b: pmB.join('|') });
    }
    var score = Utils.similarity(a.title, b.title);
    if (a.promoCode && b.promoCode && a.promoCode === b.promoCode) score += 0.1;
    var bk = benefitKey(a);
    if (bk.replace(/,/g, '') && bk === benefitKey(b)) score += 0.05;
    return { score: Math.min(1, Math.round(score * 1000) / 1000), hard: hard, soft: soft };
  }

  function match(candidate, sourceId, externalId, idx, opts) {
    opts = opts || {};
    var mergeT = opts.mergeThreshold || Settings.get('DUP_MERGE_THRESHOLD') || 0.82;
    var reviewT = opts.reviewThreshold || Settings.get('DUP_REVIEW_THRESHOLD') || 0.6;

    var ref = sourceId ? idx.bySourceRef[sourceId + '|' + externalId] : null;
    if (ref) return { action: 'SAME_SOURCE', promoId: ref, score: 1, conflicts: [], review: [] };

    var fp = fingerprint(candidate);
    if (idx.byFingerprint[fp]) return { action: 'EXACT', promoId: idx.byFingerprint[fp], score: 1, conflicts: [], review: [] };

    var best = null, review = [];
    idx.masters.forEach(function (m) {
      if (m.recordStatus === 'DELETED') return;
      var srcs = idx.sourcesOfPromo[m.promoId] || {};
      var sameSourceOther = sourceId && srcs[sourceId] !== undefined && srcs[sourceId] !== externalId;
      var c = compare(candidate, m);
      if (c.score < reviewT) return;
      var partnerOrPeriodHard = c.hard.some(function (h) { return h.field === 'partner' || h.field === 'period'; });
      if (partnerOrPeriodHard) return; // different partner / non-overlapping period: different promo
      var entry = { promoId: m.promoId, score: c.score, hard: c.hard, soft: c.soft, sameSourceOther: sameSourceOther };
      if (c.score >= mergeT && !c.hard.length && !sameSourceOther) {
        if (!best || c.score > best.score) best = entry;
      } else {
        review.push(entry);
      }
    });
    review.sort(function (a, b) { return b.score - a.score; });
    if (best) {
      return { action: best.soft.length ? 'MERGE_CONFLICT' : 'MERGE', promoId: best.promoId, score: best.score,
        conflicts: best.soft, review: review.slice(0, 3) };
    }
    return { action: 'NEW', promoId: null, score: review.length ? review[0].score : 0, conflicts: [], review: review.slice(0, 3) };
  }

  return { fingerprint: fingerprint, titleKey: titleKey, benefitKey: benefitKey, buildIndex: buildIndex,
    addToIndex: addToIndex, compare: compare, match: match, overlap: overlap };
})();
