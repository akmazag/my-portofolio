/**
 * ReportService.gs — professional reports with period, generation time and
 * source references; exported as PDF, Excel (XLSX) or CSV. Data is always
 * scoped to the requesting user's visibility.
 */
var ReportService = (function () {
  var TYPES = {
    DAILY: 'Daily Promo Report', WEEKLY: 'Weekly Promo Report', MONTHLY: 'Monthly Promo Report', ACTIVE: 'Active Promo Report',
    BY_OUTLET: 'Promo by Outlet', BY_PARTNER: 'Promo by Partner', BY_PAYMENT: 'Promo by Payment Method', EXPIRING: 'Expiring Promo Report'
  };
  var COLUMNS = [
    { key: 'group', label: 'Grup' }, { key: 'promoId', label: 'Promo ID' }, { key: 'title', label: 'Judul Promo' },
    { key: 'partnerName', label: 'Partner' }, { key: 'benefitSummary', label: 'Benefit' }, { key: 'startDate', label: 'Mulai' },
    { key: 'endDate', label: 'Berakhir' }, { key: 'status', label: 'Status' }, { key: 'verificationStatus', label: 'Verifikasi' },
    { key: 'platforms', label: 'Platform' }, { key: 'paymentMethods', label: 'Metode Bayar' }, { key: 'scope', label: 'Cakupan' },
    { key: 'primarySourceUrl', label: 'Sumber Resmi' }, { key: 'lastVerifiedAt', label: 'Terakhir Diverifikasi' }
  ];
  var LIVE = [LIFECYCLE.ACTIVE, LIFECYCLE.ENDING_SOON];

  function row_(p, group) {
    return {
      group: group || '', promoId: p.promoId, title: p.title, partnerName: p.partnerName || '', benefitSummary: p.benefitSummary || '',
      startDate: p.startDate || '', endDate: p.endDate || '', status: p.status, verificationStatus: p.verificationStatus || '',
      platforms: (p.platforms || []).map(function (k) { return PLATFORMS[k] || k; }).join(', '),
      paymentMethods: (p.paymentMethods || []).map(function (k) { return PAYMENT_METHODS[k] || k; }).join(', '),
      scope: p.scope || '', primarySourceUrl: p.primarySourceUrl || '', lastVerifiedAt: p.lastVerifiedAt || ''
    };
  }

  function overlaps_(p, from, to) { return p.endDate && p.endDate >= from && (p.startDate || p.endDate) <= to; }

  function build(type, params, user) {
    if (!TYPES[type]) throw new Error('Jenis laporan tidak dikenal.');
    params = params || {};
    var all = PromoService.visible(user);
    var today = Utils.today();
    var from, to, rows = [], summary = [];
    var ref = params.date && Utils.isValidYmd(params.date) ? params.date : today;
    switch (type) {
      case 'DAILY':
        from = to = ref;
        var created = all.filter(function (p) { return p.createdAt && p.createdAt.substring(0, 10) === ref; });
        var activeD = all.filter(function (p) { return overlaps_(p, ref, ref) && p.status !== LIFECYCLE.SUSPENDED; });
        rows = created.map(function (p) { return row_(p, 'Baru terdeteksi'); }).concat(activeD.map(function (p) { return row_(p, 'Berlaku pada ' + ref); }));
        summary = [['Promo baru', created.length], ['Promo berlaku', activeD.length], ['Segera berakhir', all.filter(function (p) { return p.status === LIFECYCLE.ENDING_SOON; }).length]];
        break;
      case 'WEEKLY':
      case 'MONTHLY':
        if (type === 'WEEKLY') { to = ref; from = Utils.addDays(ref, -6); }
        else { from = ref.substring(0, 8) + '01'; var y = +ref.substring(0, 4), m = +ref.substring(5, 7); to = Utils.ymd(y, m, new Date(Date.UTC(y, m, 0)).getUTCDate()); }
        var newIn = all.filter(function (p) { return p.createdAt && p.createdAt.substring(0, 10) >= from && p.createdAt.substring(0, 10) <= to; });
        var activeIn = all.filter(function (p) { return overlaps_(p, from, to); });
        var endedIn = all.filter(function (p) { return p.endDate && p.endDate >= from && p.endDate <= to; });
        rows = newIn.map(function (p) { return row_(p, 'Baru terdeteksi'); }).concat(activeIn.map(function (p) { return row_(p, 'Berlaku dalam periode'); }));
        summary = [['Promo baru', newIn.length], ['Promo berlaku', activeIn.length], ['Berakhir dalam periode', endedIn.length]];
        break;
      case 'ACTIVE':
        from = to = today;
        rows = all.filter(function (p) { return LIVE.indexOf(p.status) >= 0; }).map(function (p) { return row_(p, p.status === LIFECYCLE.ENDING_SOON ? 'Segera berakhir' : 'Aktif'); });
        summary = [['Promo aktif', rows.length]];
        break;
      case 'EXPIRING':
        var n = Utils.clamp(Number(params.days) || 7, 1, 60);
        from = today; to = Utils.addDays(today, n);
        rows = all.filter(function (p) { return LIVE.indexOf(p.status) >= 0 && p.endDate && p.endDate <= to; })
          .sort(function (a, b) { return String(a.endDate).localeCompare(String(b.endDate)); })
          .map(function (p) { return row_(p, 'Berakhir ≤ ' + n + ' hari'); });
        summary = [['Promo berakhir dalam ' + n + ' hari', rows.length]];
        break;
      case 'BY_OUTLET':
        from = to = today;
        var outlets = MasterData.outlets();
        if (params.outletId) outlets = outlets.filter(function (o) { return o.outletId === params.outletId; });
        var live = all.filter(function (p) { return LIVE.indexOf(p.status) >= 0; });
        outlets.slice(0, 300).forEach(function (o) {
          var area = Utils.normalizeText(o.area), city = Utils.normalizeText(o.city), prov = Utils.normalizeText(o.province);
          live.forEach(function (p) {
            var applies = p.scope === SCOPE.NATIONAL || (p.outletIds || []).indexOf(o.outletId) >= 0 ||
              (p.scope === SCOPE.REGIONAL && (p.regions || []).some(function (r) { var k = Utils.normalizeText(r); return k === area || k === city || k === prov; }));
            if (applies) rows.push(row_(p, o.name + ' (' + o.city + ')'));
          });
        });
        summary = [['Outlet', outlets.length], ['Baris promo-outlet', rows.length]];
        break;
      case 'BY_PARTNER':
      case 'BY_PAYMENT':
        from = to = today;
        var liveP = all.filter(function (p) { return LIVE.indexOf(p.status) >= 0; });
        var groups = {};
        liveP.forEach(function (p) {
          var keys = type === 'BY_PARTNER' ? [p.partnerName || '(Tanpa partner)'] : ((p.paymentMethods || []).length ? p.paymentMethods.map(function (k) { return PAYMENT_METHODS[k] || k; }) : ['(Tidak disebutkan)']);
          keys.forEach(function (k) { (groups[k] || (groups[k] = [])).push(p); });
        });
        Object.keys(groups).sort().forEach(function (g) { groups[g].forEach(function (p) { rows.push(row_(p, g)); }); });
        summary = Object.keys(groups).sort(function (a, b) { return groups[b].length - groups[a].length; }).slice(0, 12).map(function (g) { return [g, groups[g].length]; });
        break;
    }
    rows = rows.slice(0, 5000);
    var sources = Utils.uniq(rows.map(function (r) { return r.primarySourceUrl; })).slice(0, 200);
    return {
      type: type, title: TYPES[type], org: Settings.get('ORG_NAME'), period: { from: from, to: to }, generatedAt: Utils.nowIso(),
      generatedBy: user.email, scopeNote: Permission.isScoped(user) ? 'Data dibatasi sesuai area/outlet pengguna.' : 'Seluruh data nasional.',
      summary: summary.map(function (s) { return { label: s[0], value: s[1] }; }), columns: COLUMNS, rows: rows, sources: sources,
      disclaimer: 'Data dikumpulkan melalui sinkronisasi berkala dari sumber resmi. Status "Needs Verification" berarti informasi belum lengkap. Selalu rujuk sumber resmi.'
    };
  }

  function csvCell_(v) {
    var s = v === null || v === undefined ? '' : String(v);
    if (/^[=+\-@]/.test(s)) s = "'" + s;
    return /[",\n;]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
  }

  function toCsv_(rep) {
    var lines = [];
    lines.push(csvCell_(rep.title) + ',' + csvCell_('Periode: ' + rep.period.from + ' s.d. ' + rep.period.to) + ',' + csvCell_('Generated: ' + rep.generatedAt));
    lines.push('');
    lines.push(rep.columns.map(function (c) { return csvCell_(c.label); }).join(','));
    rep.rows.forEach(function (r) { lines.push(rep.columns.map(function (c) { return csvCell_(r[c.key]); }).join(',')); });
    return '﻿' + lines.join('\r\n');
  }

  function reportHtml_(rep) {
    var e = Utils.escapeHtml;
    var cols = rep.columns.filter(function (c) { return c.key !== 'primarySourceUrl'; });
    var head = cols.map(function (c) { return '<th>' + e(c.label) + '</th>'; }).join('');
    var body = rep.rows.map(function (r) { return '<tr>' + cols.map(function (c) { return '<td>' + e(r[c.key]) + '</td>'; }).join('') + '</tr>'; }).join('');
    var sum = rep.summary.map(function (s) { return '<div class="k"><div class="v">' + e(s.value) + '</div><div class="l">' + e(s.label) + '</div></div>'; }).join('');
    var src = rep.sources.map(function (u, i) { return '<li>[' + (i + 1) + '] ' + e(u) + '</li>'; }).join('');
    return '<html><head><meta charset="utf-8"><style>' +
      '@page{size:A4 landscape;margin:14mm}body{font-family:Arial,sans-serif;color:#0F172A;font-size:9px}' +
      '.hdr{border-bottom:3px solid #0B1F3A;padding-bottom:8px;margin-bottom:10px}.org{color:#0E9F6E;font-weight:bold;font-size:10px;text-transform:uppercase;letter-spacing:.06em}' +
      'h1{font-size:18px;margin:4px 0;color:#0B1F3A}.meta{color:#475569}.ks{margin:10px 0}.k{display:inline-block;border:1px solid #E2E8F0;border-radius:6px;padding:6px 10px;margin:0 6px 6px 0}' +
      '.v{font-size:16px;font-weight:bold;color:#0B1F3A}.l{color:#64748B}table{width:100%;border-collapse:collapse}th{background:#0B1F3A;color:#fff;text-align:left;padding:4px}' +
      'td{border-bottom:1px solid #E2E8F0;padding:4px;vertical-align:top}tr:nth-child(even) td{background:#F8FAFC}.foot{margin-top:12px;color:#64748B;font-size:8px}</style></head><body>' +
      '<div class="hdr"><div class="org">' + e(rep.org) + '</div><h1>' + e(rep.title) + '</h1><div class="meta">Periode: <b>' + e(rep.period.from) + '</b> s.d. <b>' + e(rep.period.to) +
      '</b> · Generated: ' + e(rep.generatedAt) + ' (WIB) · Oleh: ' + e(rep.generatedBy) + ' · ' + e(rep.scopeNote) + '</div></div>' +
      '<div class="ks">' + sum + '</div><table><thead><tr>' + head + '</tr></thead><tbody>' + (body || '<tr><td colspan="' + cols.length + '">Tidak ada data pada periode ini.</td></tr>') + '</tbody></table>' +
      '<div class="foot"><b>Referensi sumber:</b><ol style="margin:4px 0 0 14px;padding:0;list-style:none">' + src + '</ol><p>' + e(rep.disclaimer) + '</p></div></body></html>';
  }

  function toXlsx_(rep) {
    var ss = SpreadsheetApp.create(rep.title + ' ' + rep.generatedAt);
    var id = ss.getId();
    try {
      var sh = ss.getSheets()[0];
      sh.setName('Report');
      var meta = [[rep.org], [rep.title], ['Periode: ' + rep.period.from + ' s.d. ' + rep.period.to], ['Generated: ' + rep.generatedAt + ' oleh ' + rep.generatedBy], [rep.scopeNote], ['']];
      sh.getRange(1, 1, meta.length, 1).setValues(meta);
      sh.getRange(2, 1).setFontSize(14).setFontWeight('bold');
      var header = rep.columns.map(function (c) { return c.label; });
      var data = rep.rows.map(function (r) { return rep.columns.map(function (c) { return Utils.sheetSafe(String(r[c.key] === null || r[c.key] === undefined ? '' : r[c.key])); }); });
      var start = meta.length + 1;
      sh.getRange(start, 1, 1, header.length).setValues([header]).setFontWeight('bold').setBackground('#0B1F3A').setFontColor('#FFFFFF');
      if (data.length) sh.getRange(start + 1, 1, data.length, header.length).setNumberFormat('@').setValues(data);
      sh.setFrozenRows(start);
      var sum = ss.insertSheet('Summary');
      sum.getRange(1, 1, 1, 2).setValues([['Indikator', 'Nilai']]).setFontWeight('bold');
      if (rep.summary.length) sum.getRange(2, 1, rep.summary.length, 2).setValues(rep.summary.map(function (s) { return [s.label, s.value]; }));
      var src = ss.insertSheet('Sources');
      src.getRange(1, 1).setValue('Referensi Sumber').setFontWeight('bold');
      if (rep.sources.length) src.getRange(2, 1, rep.sources.length, 1).setValues(rep.sources.map(function (u) { return [u]; }));
      SpreadsheetApp.flush();
      var res = FetchEngine.fetchBinaryBase64('https://docs.google.com/spreadsheets/d/' + id + '/export?format=xlsx',
        { Authorization: 'Bearer ' + ScriptApp.getOAuthToken() }, ['docs.google.com']);
      if (res.code !== 200) throw new Error('Export XLSX gagal (HTTP ' + res.code + ')');
      return res.base64;
    } finally {
      try { DriveApp.getFileById(id).setTrashed(true); } catch (e) { /* ignore */ }
    }
  }

  function fileName_(rep, ext) {
    return 'XXI-' + rep.type + '-' + rep.period.from + (rep.period.to !== rep.period.from ? '_' + rep.period.to : '') + '.' + ext;
  }

  function exportReport(type, format, params, user) {
    var rep = build(type, params, user);
    format = String(format || 'CSV').toUpperCase();
    if (format === 'CSV') return { filename: fileName_(rep, 'csv'), mimeType: 'text/csv', base64: Utilities.base64Encode(toCsv_(rep), Utilities.Charset.UTF_8) };
    if (format === 'PDF') {
      var pdf = Utilities.newBlob(reportHtml_(rep), 'text/html', 'r.html').getAs('application/pdf');
      return { filename: fileName_(rep, 'pdf'), mimeType: 'application/pdf', base64: Utilities.base64Encode(pdf.getBytes()) };
    }
    if (format === 'XLSX') return { filename: fileName_(rep, 'xlsx'), mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', base64: toXlsx_(rep) };
    throw new Error('Format tidak didukung.');
  }

  function promoPdf(promoId, user) {
    var p = PromoService.detail(promoId, user);
    var e = Utils.escapeHtml;
    var line = function (k, v) { return v ? '<tr><th>' + e(k) + '</th><td>' + e(v) + '</td></tr>' : ''; };
    var html = '<html><head><meta charset="utf-8"><style>@page{size:A4;margin:16mm}body{font-family:Arial,sans-serif;color:#0F172A;font-size:11px}' +
      '.org{color:#0E9F6E;font-weight:bold;font-size:10px;text-transform:uppercase}h1{color:#0B1F3A;font-size:20px;margin:4px 0 2px}.b{font-size:14px;color:#0E9F6E;font-weight:bold}' +
      'table{width:100%;border-collapse:collapse;margin-top:10px}th{width:30%;text-align:left;color:#475569;padding:5px;border-bottom:1px solid #E2E8F0;vertical-align:top}' +
      'td{padding:5px;border-bottom:1px solid #E2E8F0;white-space:pre-wrap}.s{margin-top:14px;color:#64748B;font-size:9px}</style></head><body>' +
      '<div class="org">' + e(Settings.get('ORG_NAME')) + ' — Promo Detail</div><h1>' + e(p.title) + '</h1><div class="b">' + e(p.benefitSummary || '') + '</div>' +
      '<table>' + line('Status', p.status + ' · ' + p.verificationStatus) + line('Periode', (p.startDate || '?') + ' s.d. ' + (p.endDate || '?') + ' (' + p.timezone + ')') +
      line('Partner', p.partnerName) + line('Platform', p.platformLabels.join(', ')) + line('Metode pembayaran', p.paymentLabels.join(', ')) +
      line('Kategori', p.categoryLabels.join(', ')) + line('Minimum transaksi', Utils.formatRupiah(p.minTransaction)) + line('Maksimum diskon', Utils.formatRupiah(p.maxDiscount)) +
      line('Kode promo', p.promoCode) + line('Hari berlaku', (p.applicableDays || []).join(', ')) + line('Jam berlaku', p.applicableHours) +
      line('Cakupan', p.scope + ((p.regions || []).length ? ' — ' + p.regions.join(', ') : '')) +
      line('Outlet', p.outlets.map(function (o) { return o.name; }).join(', ')) + line('Mekanisme', p.mechanism) + line('Syarat & ketentuan', p.terms) +
      line('Sumber resmi', p.sources.map(function (s) { return s.sourceName + ': ' + (s.sourceUrl || '-'); }).join('\n')) +
      line('Terakhir diverifikasi', p.lastVerifiedAt) + '</table><div class="s">Dokumen dibuat ' + e(Utils.nowIso()) + ' oleh ' + e(user.email) +
      '. Informasi yang tidak tercantum pada sumber resmi tidak ditampilkan. Kolom kosong = tidak tersedia di sumber.</div></body></html>';
    var pdf = Utilities.newBlob(html, 'text/html', 'p.html').getAs('application/pdf');
    return { filename: 'Promo-' + p.promoId + '.pdf', mimeType: 'application/pdf', base64: Utilities.base64Encode(pdf.getBytes()) };
  }

  /** CSV export of the current explorer filter (max 5000 rows). */
  function exportList(params, user) {
    var res = PromoService.list(Object.assign({}, params, { page: 1, pageSize: 100 }), user);
    var all = res.items;
    for (var pg = 2; pg <= Math.min(res.pages, 50); pg++) all = all.concat(PromoService.list(Object.assign({}, params, { page: pg, pageSize: 100 }), user).items);
    var rep = { title: 'Promo Explorer Export', type: 'EXPLORER', period: { from: Utils.today(), to: Utils.today() }, generatedAt: Utils.nowIso(), columns: COLUMNS, rows: all.map(function (p) { return row_(p, ''); }) };
    return { filename: 'XXI-Promo-Explorer-' + Utils.today() + '.csv', mimeType: 'text/csv', base64: Utilities.base64Encode(toCsv_(rep), Utilities.Charset.UTF_8) };
  }

  return { TYPES: TYPES, build: build, exportReport: exportReport, promoPdf: promoPdf, exportList: exportList };
})();
