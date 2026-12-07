/**
 * MasterDataService.gs — MASTER_OUTLET & MASTER_PARTNER (cached reads, validated writes).
 */
var MasterData = (function () {
  var TZ_BY_PROVINCE = {
    'bali': 'WITA', 'nusa tenggara barat': 'WITA', 'nusa tenggara timur': 'WITA', 'kalimantan selatan': 'WITA',
    'kalimantan timur': 'WITA', 'kalimantan utara': 'WITA', 'sulawesi utara': 'WITA', 'sulawesi tengah': 'WITA',
    'sulawesi selatan': 'WITA', 'sulawesi tenggara': 'WITA', 'sulawesi barat': 'WITA', 'gorontalo': 'WITA',
    'maluku': 'WIT', 'maluku utara': 'WIT', 'papua': 'WIT', 'papua barat': 'WIT', 'papua barat daya': 'WIT',
    'papua tengah': 'WIT', 'papua pegunungan': 'WIT', 'papua selatan': 'WIT'
  };

  function outlets() {
    return CacheManager.remember('outlets', ['MASTER_OUTLET'], 1800, function () {
      return DB.table('MASTER_OUTLET').active().map(function (o) {
        return Utils.pick(o, ['outletId', 'outletCode', 'name', 'brand', 'city', 'province', 'area', 'timezone', 'address', 'aliases', 'recordStatus']);
      });
    });
  }

  function partners() {
    return CacheManager.remember('partners', ['MASTER_PARTNER'], 1800, function () {
      return DB.table('MASTER_PARTNER').active().map(function (p) {
        return Utils.pick(p, ['partnerId', 'name', 'partnerType', 'aliases', 'website', 'allowedHosts', 'defaultPaymentMethods', 'logoUrl', 'recordStatus']);
      });
    });
  }

  function tzFor(province) { return TZ_BY_PROVINCE[Utils.normalizeText(province)] || 'WIB'; }

  function saveOutlet(d, actor) {
    var v = {
      outletCode: Utils.sanitize(d.outletCode, 30).toUpperCase(), name: Utils.sanitize(d.name, 120), brand: Utils.sanitize(d.brand || 'XXI', 40),
      city: Utils.sanitize(d.city, 80), province: Utils.sanitize(d.province, 80), area: Utils.sanitize(d.area, 80),
      address: Utils.sanitize(d.address, 500), aliases: Utils.toList(d.aliases).map(function (a) { return Utils.sanitize(a, 80); })
    };
    if (!v.name || !v.city || !v.area) throw new Error('Nama outlet, kota dan area wajib diisi.');
    v.timezone = ['WIB', 'WITA', 'WIT'].indexOf(d.timezone) >= 0 ? d.timezone : tzFor(v.province);
    var t = DB.table('MASTER_OUTLET');
    var dup = t.findOne(function (o) { return o.recordStatus !== 'DELETED' && o.outletId !== d.outletId && ((v.outletCode && o.outletCode === v.outletCode) || Utils.normalizeText(o.name) === Utils.normalizeText(v.name)); });
    if (dup) throw new Error('Outlet dengan kode/nama yang sama sudah ada.');
    var rec = d.outletId && t.get(d.outletId) ? t.update(d.outletId, v, actor.email).record : t.insert(v, actor.email);
    t.commit();
    return rec;
  }

  function bulkUpsertOutlets(rows, actor) {
    var t = DB.table('MASTER_OUTLET');
    var created = 0, updated = 0, errors = [];
    (rows || []).slice(0, 2000).forEach(function (r, i) {
      try {
        if (!r.name || !r.city || !r.area) throw new Error('name/city/area kosong');
        var ex = t.findOne(function (o) { return o.recordStatus !== 'DELETED' && ((r.outletCode && o.outletCode === String(r.outletCode).toUpperCase()) || Utils.normalizeText(o.name) === Utils.normalizeText(r.name)); });
        var v = {
          outletCode: Utils.sanitize(r.outletCode, 30).toUpperCase(), name: Utils.sanitize(r.name, 120), brand: Utils.sanitize(r.brand || 'XXI', 40),
          city: Utils.sanitize(r.city, 80), province: Utils.sanitize(r.province, 80), area: Utils.sanitize(r.area, 80),
          address: Utils.sanitize(r.address, 500), aliases: Utils.toList(r.aliases), timezone: r.timezone || tzFor(r.province)
        };
        if (ex) { t.update(ex.outletId, v, actor.email); updated++; } else { t.insert(v, actor.email); created++; }
      } catch (e) { errors.push('Baris ' + (i + 1) + ': ' + Utils.errMsg(e)); }
    });
    t.commit();
    return { created: created, updated: updated, errors: errors.slice(0, 50) };
  }

  function savePartner(d, actor) {
    var types = ['BANK', 'EWALLET', 'PLATFORM', 'MERCHANT', 'CINEMA', 'PAYMENT', 'OTHER'];
    var v = {
      name: Utils.sanitize(d.name, 120), partnerType: types.indexOf(d.partnerType) >= 0 ? d.partnerType : 'OTHER',
      aliases: Utils.toList(d.aliases).map(function (a) { return Utils.sanitize(a, 80).toLowerCase(); }),
      website: d.website && /^https:\/\//i.test(d.website) ? String(d.website).substring(0, 300) : '',
      allowedHosts: Utils.toList(d.allowedHosts).map(function (h) { return h.toLowerCase().replace(/^https?:\/\//, '').replace(/\/.*$/, ''); }),
      defaultPaymentMethods: Utils.toList(d.defaultPaymentMethods).filter(function (x) { return PAYMENT_METHODS[x]; }),
      logoUrl: d.logoUrl && /^https:\/\//i.test(d.logoUrl) ? String(d.logoUrl).substring(0, 500) : ''
    };
    if (!v.name) throw new Error('Nama partner wajib diisi.');
    var t = DB.table('MASTER_PARTNER');
    var dup = t.findOne(function (p) { return p.recordStatus !== 'DELETED' && p.partnerId !== d.partnerId && Utils.normalizeText(p.name) === Utils.normalizeText(v.name); });
    if (dup) throw new Error('Partner dengan nama yang sama sudah ada.');
    var rec = d.partnerId && t.get(d.partnerId) ? t.update(d.partnerId, v, actor.email).record : t.insert(v, actor.email);
    t.commit();
    return rec;
  }

  function remove(tableName, id, actor) {
    var t = DB.table(tableName);
    if (!t.get(id)) throw new Error('Data tidak ditemukan.');
    if (tableName === 'MASTER_PARTNER') {
      var used = DB.table('PROMO_MASTER').findOne(function (p) { return p.partnerId === id && p.recordStatus !== 'DELETED'; });
      if (used) throw new Error('Partner masih direferensikan oleh promo ' + used.promoId + '. Tidak dapat dihapus.');
    }
    if (tableName === 'MASTER_OUTLET') {
      var map = DB.table('PROMO_OUTLETS').findOne(function (m) { return m.outletId === id && m.recordStatus !== 'DELETED'; });
      if (map) throw new Error('Outlet masih direferensikan oleh promo ' + map.promoId + '. Tidak dapat dihapus.');
    }
    t.softDelete(id, actor.email);
    t.commit();
    return true;
  }

  function filterOptions() {
    return CacheManager.remember('filter-options', ['MASTER_OUTLET', 'MASTER_PARTNER'], 1800, function () {
      var o = outlets();
      return {
        areas: Utils.uniq(o.map(function (x) { return x.area; })).sort(),
        cities: Utils.uniq(o.map(function (x) { return x.city; })).sort(),
        outlets: o.map(function (x) { return { id: x.outletId, label: x.name + ' — ' + x.city }; }),
        partners: partners().map(function (p) { return { id: p.partnerId, label: p.name, type: p.partnerType }; }),
        categories: Object.keys(CATEGORIES).map(function (k) { return { id: k, label: CATEGORIES[k] }; }),
        platforms: Object.keys(PLATFORMS).map(function (k) { return { id: k, label: PLATFORMS[k] }; }),
        paymentMethods: Object.keys(PAYMENT_METHODS).map(function (k) { return { id: k, label: PAYMENT_METHODS[k] }; }),
        statuses: Object.keys(LIFECYCLE).map(function (k) { return { id: k, label: k.replace(/_/g, ' ') }; })
      };
    });
  }

  return { outlets: outlets, partners: partners, saveOutlet: saveOutlet, bulkUpsertOutlets: bulkUpsertOutlets,
    savePartner: savePartner, remove: remove, filterOptions: filterOptions, tzFor: tzFor };
})();
