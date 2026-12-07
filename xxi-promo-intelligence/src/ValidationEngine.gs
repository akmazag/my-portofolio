/**
 * ValidationEngine.gs — deterministic validation, sanitisation, grounding
 * checks for AI output, confidence scoring and benefit summary.
 * Nothing is stored before passing through validate().
 */
var ValidationEngine = (function () {
  var NUM_FIELDS = ['discountPercent', 'discountAmount', 'cashbackAmount', 'cashbackPercent', 'minTransaction', 'maxDiscount'];
  var LIST_FIELDS = ['categories', 'platforms', 'paymentMethods', 'applicableDays', 'regions', 'outlets'];
  var TEXT_LIMITS = { title: 300, description: 1500, terms: 8000, mechanism: 5000, partnerName: 120, promoCode: 30,
    applicableHours: 60, ticketType: 120, productName: 160 };
  var CRITICAL = ['title', 'endDate', 'benefit', 'primarySourceUrl'];

  function hasBenefit(p) {
    return !!(p.discountPercent || p.discountAmount || p.cashbackAmount || p.cashbackPercent || p.b1g1 ||
      (p.categories || []).some(function (c) { return c === 'B1G1' || c === 'BUNDLING'; }));
  }

  function benefitSummary(p) {
    var parts = [];
    if (p.b1g1 || (p.categories || []).indexOf('B1G1') >= 0) parts.push('Buy 1 Get 1');
    if (p.discountPercent) parts.push('Diskon ' + p.discountPercent + '%' + (p.maxDiscount ? ' (maks. ' + Utils.formatRupiah(p.maxDiscount) + ')' : ''));
    if (p.discountAmount) parts.push('Potongan ' + Utils.formatRupiah(p.discountAmount));
    if (p.cashbackPercent) parts.push('Cashback ' + p.cashbackPercent + '%' + (p.maxDiscount && !p.discountPercent ? ' (maks. ' + Utils.formatRupiah(p.maxDiscount) + ')' : ''));
    if (p.cashbackAmount) parts.push('Cashback ' + Utils.formatRupiah(p.cashbackAmount));
    if (!parts.length && (p.categories || []).indexOf('BUNDLING') >= 0) parts.push('Paket bundling');
    if (p.minTransaction) parts.push('min. transaksi ' + Utils.formatRupiah(p.minTransaction));
    return parts.join(' · ') || null;
  }

  /** True when a value can be found in the source text (anti-hallucination). */
  function grounded(field, value, text) {
    if (Utils.isEmpty(value)) return true;
    var t = String(text || '').toLowerCase();
    var compact = t.replace(/[.\s]/g, '');
    if (NUM_FIELDS.indexOf(field) >= 0) {
      var n = Number(value);
      if (isNaN(n)) return false;
      var variants = [String(n), Utils.formatRupiah(n).replace('Rp', '').toLowerCase().replace(/\./g, '')];
      if (n >= 1000 && n % 1000 === 0) variants.push(String(n / 1000) + 'rb', String(n / 1000) + 'k', String(n / 1000) + 'ribu');
      if (n >= 1000000 && n % 100000 === 0) variants.push(String(n / 1000000).replace('.', ',') + 'jt', String(n / 1000000) + 'juta');
      return variants.some(function (v) { return compact.indexOf(v) >= 0; });
    }
    if (field === 'promoCode') return String(text || '').indexOf(String(value)) >= 0;
    if (field === 'startDate' || field === 'endDate') {
      var dt = Utils.parseDate(value);
      if (!dt) return false;
      var day = Number(Utils.fmt(dt, 'd'));
      var mon = Number(Utils.fmt(dt, 'M'));
      var monthNames = Object.keys(Utils.MONTHS).filter(function (k) { return Utils.MONTHS[k] === mon; });
      var hasDay = new RegExp('(^|\\D)0?' + day + '(\\D|$)').test(t);
      var hasMonth = monthNames.some(function (mn) { return t.indexOf(mn) >= 0; }) || new RegExp('[\\/.\\-]0?' + mon + '[\\/.\\-]').test(t);
      return hasDay && hasMonth;
    }
    return true;
  }

  /**
   * Validate & sanitise a candidate promo.
   * ctx = { sourceGroup: 'PRIMARY'|'SECONDARY'|'MANUAL', evidence:{}, text }
   * returns { promo, errors[], warnings[], missing[], confidence, verificationStatus }
   */
  function validate(input, ctx) {
    ctx = ctx || {};
    var p = {}, errors = [], warnings = [], missing = [];
    Object.keys(TEXT_LIMITS).forEach(function (k) {
      var v = input[k];
      p[k] = Utils.isEmpty(v) ? null : Utils.sanitize(v, TEXT_LIMITS[k]);
    });
    NUM_FIELDS.forEach(function (k) {
      var v = input[k];
      if (Utils.isEmpty(v)) { p[k] = null; return; }
      var n = Number(v);
      if (isNaN(n) || n < 0) { errors.push(k + ' tidak valid'); p[k] = null; return; }
      p[k] = n;
    });
    if (p.discountPercent !== null && p.discountPercent > 100) { errors.push('discountPercent > 100'); p.discountPercent = null; }
    if (p.cashbackPercent !== null && p.cashbackPercent > 100) { errors.push('cashbackPercent > 100'); p.cashbackPercent = null; }
    ['discountAmount', 'cashbackAmount', 'maxDiscount', 'minTransaction'].forEach(function (k) {
      if (p[k] !== null && p[k] > 100000000) { warnings.push(k + ' tidak wajar'); }
    });
    LIST_FIELDS.forEach(function (k) {
      p[k] = Utils.toList(input[k]).map(function (s) { return Utils.sanitize(s, 120); }).slice(0, 200);
    });
    p.categories = p.categories.filter(function (c) { return CATEGORIES[c]; });
    p.platforms = p.platforms.filter(function (c) { return PLATFORMS[c]; });
    p.paymentMethods = p.paymentMethods.filter(function (c) { return PAYMENT_METHODS[c]; });
    p.b1g1 = !!input.b1g1 || p.categories.indexOf('B1G1') >= 0;
    p.partnerId = input.partnerId ? Utils.sanitize(input.partnerId, 40) : null;
    p.scope = SCOPE[input.scope] ? input.scope : null;

    ['startDate', 'endDate', 'publishedDate'].forEach(function (k) {
      var v = input[k];
      if (Utils.isEmpty(v)) { p[k] = null; return; }
      if (!Utils.isValidYmd(v)) { errors.push(k + ' format tidak valid'); p[k] = null; return; }
      p[k] = v;
    });
    if (p.startDate && p.endDate && p.endDate < p.startDate) errors.push('Tanggal berakhir sebelum tanggal mulai');
    if (p.endDate && p.startDate && Utils.daysBetween(p.startDate, p.endDate) > 731) warnings.push('Periode promo > 2 tahun');

    ['imageUrl', 'primarySourceUrl'].forEach(function (k) {
      var v = input[k];
      p[k] = (v && Utils.isHttpUrl(v) && /^https?:/i.test(v)) ? String(v).substring(0, 1000) : null;
    });
    if (p.imageUrl && !/^https:/i.test(p.imageUrl)) p.imageUrl = null; // no mixed content

    if (!p.title || p.title.length < 4) missing.push('title');
    if (!p.endDate) missing.push('endDate');
    if (!p.startDate) warnings.push('startDate tidak tersedia');
    if (!hasBenefit(p)) missing.push('benefit');
    if (!p.primarySourceUrl) missing.push('primarySourceUrl');
    if (!p.terms) warnings.push('Syarat & ketentuan tidak ditemukan');
    if (!p.scope) warnings.push('Cakupan outlet/wilayah belum terverifikasi');

    p.benefitSummary = benefitSummary(p);
    var conf = confidence(p, ctx, errors);
    var status = VERIFICATION.VERIFIED;
    var minConf = Settings.get('MIN_CONFIDENCE_VERIFIED') || 75;
    if (errors.length || CRITICAL.some(function (c) { return missing.indexOf(c) >= 0; }) || conf < minConf) {
      status = VERIFICATION.NEEDS_VERIFICATION;
    }
    p.missingFields = missing;
    return { promo: p, errors: errors, warnings: warnings, missing: missing, confidence: conf, verificationStatus: status };
  }

  function confidence(p, ctx, errors) {
    var s = 0;
    if (p.title && p.title.length >= 5) s += 10;
    if (p.startDate) s += 12;
    if (p.endDate) s += 18;
    if (ctx.evidence && ctx.evidence.yearInferred) s -= 5;
    if (hasBenefit(p)) s += 20;
    if (p.partnerId || p.partnerName) s += 8;
    if ((p.paymentMethods || []).length) s += 7;
    if (p.terms) s += 10;
    if (p.mechanism) s += 5;
    var g = ctx.sourceGroup;
    s += g === 'PRIMARY' || g === 'MANUAL' ? 10 : g === 'SECONDARY' ? 7 : 3;
    s -= 15 * (errors || []).length;
    if (ctx.aiDisagreements) s -= 5 * ctx.aiDisagreements;
    return Utils.clamp(Math.round(s), 0, 100);
  }

  /** Validate a parsed AI JSON object against the extraction schema (types only). */
  function validateAiJson(obj) {
    var errs = [];
    if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return ['Output AI bukan object'];
    var schema = AIExtraction.schema().properties;
    Object.keys(obj).forEach(function (k) {
      var def = schema[k];
      if (!def) { errs.push('Field tidak dikenal: ' + k); return; }
      var v = obj[k];
      if (v === null) return;
      var t = def.type;
      if (t === 'STRING' && typeof v !== 'string') errs.push(k + ' harus string');
      if (t === 'NUMBER' && typeof v !== 'number') errs.push(k + ' harus number');
      if (t === 'BOOLEAN' && typeof v !== 'boolean') errs.push(k + ' harus boolean');
      if (t === 'ARRAY' && !Array.isArray(v)) errs.push(k + ' harus array');
      if (def.enum && t === 'STRING' && def.enum.indexOf(v) < 0) errs.push(k + ' di luar enum');
      if (def.items && def.items.enum && Array.isArray(v)) {
        v.forEach(function (x) { if (def.items.enum.indexOf(x) < 0) errs.push(k + ' berisi nilai di luar enum'); });
      }
    });
    return errs;
  }

  return { validate: validate, grounded: grounded, benefitSummary: benefitSummary, hasBenefit: hasBenefit,
    validateAiJson: validateAiJson, confidence: confidence, NUM_FIELDS: NUM_FIELDS };
})();
