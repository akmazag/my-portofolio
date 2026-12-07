/**
 * Permission.gs — Role Based Access Control + row-level data scoping.
 * The frontend menu is derived from here, but EVERY api action is checked
 * server-side in Code.gs (route.perm) and promo rows are filtered by scope.
 */
var Permission = (function () {
  var SA = ROLES.SUPER_ADMIN, AD = ROLES.ADMIN, MG = ROLES.MANAGEMENT, AR = ROLES.AREA, OU = ROLES.OUTLET;
  var ALL = [SA, AD, MG, AR, OU];

  var MATRIX = {
    'dashboard.view': ALL,
    'promo.read': ALL,
    'promo.write': [SA, AD],
    'promo.verify': [SA, AD],
    'promo.suspend': [SA, AD],
    'calendar.view': ALL,
    'analytics.view': [SA, AD, MG],
    'report.export': ALL,                 // data is still scoped per user
    'sync.run': [SA, AD],
    'sync.view': [SA, AD, MG],
    'source.view': [SA, AD],
    'source.manage': [SA],
    'verification.manage': [SA, AD],
    'notification.read': ALL,
    'master.view': [SA, AD, MG],
    'master.manage': [SA, AD],
    'user.manage': [SA],
    'audit.view': [SA],
    'logs.view': [SA, AD],
    'settings.manage': [SA],
    'profile.manage': ALL
  };

  var MENU = [
    { group: 'Overview', id: 'dashboard', label: 'Dashboard', icon: 'grid', perm: 'dashboard.view' },
    { group: 'Promotions', id: 'promos', label: 'All Promotions', icon: 'tag', perm: 'promo.read' },
    { group: 'Promotions', id: 'promos-new', label: 'New Promotions', icon: 'sparkle', perm: 'promo.read' },
    { group: 'Promotions', id: 'promos-upcoming', label: 'Upcoming', icon: 'clock', perm: 'promo.read' },
    { group: 'Promotions', id: 'promos-ending', label: 'Ending Soon', icon: 'hourglass', perm: 'promo.read' },
    { group: 'Promotions', id: 'promos-expired', label: 'Expired', icon: 'archive', perm: 'promo.read' },
    { group: 'Promotions', id: 'calendar', label: 'Promo Calendar', icon: 'calendar', perm: 'calendar.view' },
    { group: 'Insights', id: 'analytics', label: 'Promo Analytics', icon: 'chart', perm: 'analytics.view' },
    { group: 'Insights', id: 'reports', label: 'Reports & Export', icon: 'file', perm: 'report.export' },
    { group: 'Operations', id: 'verification', label: 'Verification Center', icon: 'shield', perm: 'verification.manage' },
    { group: 'Operations', id: 'sources', label: 'Source Management', icon: 'database', perm: 'source.view' },
    { group: 'Operations', id: 'sync-log', label: 'Synchronization Log', icon: 'refresh', perm: 'logs.view' },
    { group: 'Operations', id: 'notifications', label: 'Notification Center', icon: 'bell', perm: 'notification.read' },
    { group: 'Master Data', id: 'outlets', label: 'Master Outlet', icon: 'pin', perm: 'master.view' },
    { group: 'Master Data', id: 'partners', label: 'Master Partner', icon: 'briefcase', perm: 'master.view' },
    { group: 'Administration', id: 'users', label: 'User Management', icon: 'users', perm: 'user.manage' },
    { group: 'Administration', id: 'audit', label: 'Audit Log', icon: 'list', perm: 'audit.view' },
    { group: 'Administration', id: 'settings', label: 'Settings', icon: 'settings', perm: 'profile.manage' }
  ];

  function can(user, perm) {
    if (!user || !user.role) return false;
    var roles = MATRIX[perm];
    return !!roles && roles.indexOf(user.role) >= 0;
  }

  function require(user, perm) {
    if (!can(user, perm)) {
      var e = new Error('Akses ditolak: Anda tidak memiliki izin untuk tindakan ini.');
      e.code = 'FORBIDDEN';
      throw e;
    }
  }

  function permissionsOf(role) {
    return Object.keys(MATRIX).filter(function (p) { return MATRIX[p].indexOf(role) >= 0; });
  }

  function menuFor(user) {
    return MENU.filter(function (m) { return can(user, m.perm); });
  }

  /** Is the user scoped (sees only national + own area/outlet promos)? */
  function isScoped(user) { return user.role === ROLES.AREA || user.role === ROLES.OUTLET; }

  /**
   * Row-level visibility.
   *  - National / unspecified-scope promos: everyone (unspecified is labelled
   *    in the UI as "cakupan belum terverifikasi" rather than hidden).
   *  - Regional: AREA users whose areas intersect promo regions; OUTLET users
   *    whose outlet's area/city/province is in promo regions.
   *  - Outlet: users mapped to one of the promo outlets (or the outlet's area).
   */
  function canSeePromo(user, promo, ctx) {
    if (!isScoped(user)) return true;
    var scope = promo.scope || SCOPE.UNSPECIFIED;
    if (scope === SCOPE.NATIONAL || scope === SCOPE.UNSPECIFIED) return true;
    ctx = ctx || scopeContext(user);
    var regions = (promo.regions || []).map(Utils.normalizeText);
    var outlets = promo.outletIds || [];
    if (scope === SCOPE.REGIONAL) {
      return regions.some(function (r) { return ctx.regionKeys[r]; });
    }
    if (scope === SCOPE.OUTLET) {
      if (outlets.some(function (o) { return ctx.outletIds[o]; })) return true;
      return user.role === ROLES.AREA && outlets.some(function (o) { return ctx.areaOutletIds[o]; });
    }
    return false;
  }

  /** Pre-computed lookup of the user's areas/outlets (one per request). */
  function scopeContext(user) {
    var ctx = { regionKeys: {}, outletIds: {}, areaOutletIds: {} };
    var outlets = [];
    try { outlets = MasterData.outlets(); } catch (e) { outlets = []; }
    (user.areas || []).forEach(function (a) { ctx.regionKeys[Utils.normalizeText(a)] = true; });
    (user.outlets || []).forEach(function (id) {
      ctx.outletIds[id] = true;
      var o = outlets.filter(function (x) { return x.outletId === id; })[0];
      if (o) [o.area, o.city, o.province].forEach(function (v) { if (v) ctx.regionKeys[Utils.normalizeText(v)] = true; });
    });
    if (user.role === ROLES.AREA) {
      outlets.forEach(function (o) {
        if ((user.areas || []).some(function (a) { return Utils.normalizeText(a) === Utils.normalizeText(o.area); })) {
          ctx.areaOutletIds[o.outletId] = true;
          if (o.city) ctx.regionKeys[Utils.normalizeText(o.city)] = true;
          if (o.province) ctx.regionKeys[Utils.normalizeText(o.province)] = true;
        }
      });
    }
    return ctx;
  }

  return { MATRIX: MATRIX, MENU: MENU, can: can, require: require, permissionsOf: permissionsOf,
    menuFor: menuFor, isScoped: isScoped, canSeePromo: canSeePromo, scopeContext: scopeContext };
})();
