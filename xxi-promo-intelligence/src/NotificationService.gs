/**
 * NotificationService.gs — intelligent notifications.
 *
 *  - Deduplication: every event carries a dedupeKey; keys already present in
 *    NOTIFICATION_LOG are never re-sent (no repeated alerts per sync).
 *  - Channels: In-App (NOTIFICATION_LOG), Email (MailApp, one aggregated email
 *    per recipient per run), Telegram Bot API, WhatsApp Business Cloud API (optional).
 *  - Audience: promo events respect row-level visibility (AREA/OUTLET users only
 *    receive promos they can see); source events go to Admin/Super Admin only.
 *  - Daily Promo Digest at DIGEST_HOUR (default 08:00 WIB).
 */
var NotificationService = (function () {
  var transport_ = null;
  /** Test hook: { email(to, subject, html), telegram(chatId, text), whatsapp(to, text) } */
  function setTransport(t) { transport_ = t; }

  var TITLES = {
    NEW_PROMO: 'Promo baru', ENDING_SOON: 'Segera berakhir', ENDS_TODAY: 'Berakhir hari ini', TERMS_CHANGED: 'S&K berubah',
    PERIOD_CHANGED: 'Periode berubah', DATA_CONFLICT: 'Konflik data', SOURCE_FAILING: 'Sumber bermasalah', DAILY_DIGEST: 'Daily Digest'
  };

  function recentKeys_() {
    var keys = {};
    DB.table('NOTIFICATION_LOG').tail(4000).forEach(function (n) { keys[n.dedupeKey] = true; });
    return keys;
  }

  function audienceOf_(e) { return e.scope === 'ADMIN' ? 'ADMIN' : (e.promoId ? 'PROMO' : 'ALL'); }

  function recipients_(events) {
    var users = DB.table('USERS').all().filter(function (u) { return u.recordStatus === 'ACTIVE'; });
    var out = [];
    users.forEach(function (u) {
      var pu = Auth.publicUser(u);
      var ctx = Permission.isScoped(pu) ? Permission.scopeContext(pu) : null;
      var mine = events.filter(function (e) {
        var aud = audienceOf_(e);
        if (aud === 'ADMIN') return pu.role === ROLES.SUPER_ADMIN || pu.role === ROLES.ADMIN;
        if (aud === 'PROMO') return !ctx || Permission.canSeePromo(pu, { scope: e.scope, regions: e.regions, outletIds: e.outletIds }, ctx);
        return true;
      });
      if (mine.length) out.push({ user: u, events: mine });
    });
    return out;
  }

  function appUrl_() { return Settings.get('APP_BASE_URL') || ''; }

  function emailHtml_(title, intro, events) {
    var base = appUrl_();
    var rows = events.map(function (e) {
      var link = base && e.promoId ? '<a href="' + Utils.escapeHtml(base + '#/promo/' + e.promoId) + '" style="color:#0E9F6E">Lihat detail</a>' : '';
      return '<tr><td style="padding:10px 12px;border-bottom:1px solid #E5E7EB"><div style="font-size:11px;color:#64748B;text-transform:uppercase;letter-spacing:.04em">' +
        Utils.escapeHtml(TITLES[e.type] || e.type) + '</div><div style="font-weight:600;color:#0B1F3A;margin:2px 0">' + Utils.escapeHtml(e.title || '') +
        '</div><div style="color:#334155;font-size:13px">' + Utils.escapeHtml(e.message || '') + '</div>' + link + '</td></tr>';
    }).join('');
    return '<div style="font-family:Segoe UI,Arial,sans-serif;max-width:640px;margin:auto;background:#fff;border:1px solid #E5E7EB;border-radius:12px;overflow:hidden">' +
      '<div style="background:#0B1F3A;color:#fff;padding:16px 20px"><div style="font-size:12px;opacity:.8">' + Utils.escapeHtml(APP.NAME) + '</div>' +
      '<div style="font-size:18px;font-weight:600">' + Utils.escapeHtml(title) + '</div></div><div style="padding:14px 20px;color:#334155;font-size:14px">' +
      Utils.escapeHtml(intro) + '</div><table style="width:100%;border-collapse:collapse">' + rows + '</table>' +
      '<div style="padding:14px 20px;color:#94A3B8;font-size:11px">Data diperoleh melalui sinkronisasi berkala (polling), bukan real-time. Selalu cek sumber resmi sebelum menginformasikan ke pelanggan.</div></div>';
  }

  function sendEmail_(to, subject, html) {
    if (transport_) return transport_.email(to, subject, html);
    if (MailApp.getRemainingDailyQuota() < 1) throw new Error('Kuota email harian habis');
    MailApp.sendEmail({ to: to, subject: subject, htmlBody: html, name: APP.SHORT_NAME });
    return true;
  }

  function sendTelegram_(chatId, text) {
    if (transport_) return transport_.telegram(chatId, text);
    var token = PropertiesService.getScriptProperties().getProperty(PROP.TELEGRAM_TOKEN);
    if (!token) throw new Error('TELEGRAM_BOT_TOKEN belum diisi');
    var res = FetchEngine.fetchOne({
      url: 'https://api.telegram.org/bot' + token + '/sendMessage', method: 'post', contentType: 'application/json',
      payload: JSON.stringify({ chat_id: chatId, text: Utils.truncate(text, 4000), parse_mode: 'HTML', disable_web_page_preview: true }),
      allow: ['api.telegram.org']
    }, { maxRetries: 2 });
    if (!res.ok) throw new Error('Telegram HTTP ' + res.code);
    return true;
  }

  function sendWhatsApp_(to, text) {
    if (transport_) return transport_.whatsapp(to, text);
    var p = PropertiesService.getScriptProperties();
    var token = p.getProperty(PROP.WA_TOKEN), phoneId = p.getProperty(PROP.WA_PHONE_ID);
    var tpl = Settings.get('WA_TEMPLATE_NAME');
    if (!token || !phoneId || !tpl) throw new Error('Konfigurasi WhatsApp belum lengkap');
    var res = FetchEngine.fetchOne({
      url: 'https://graph.facebook.com/' + encodeURIComponent(Settings.get('WA_API_VERSION') || 'v21.0') + '/' + encodeURIComponent(phoneId) + '/messages',
      method: 'post', contentType: 'application/json', headers: { Authorization: 'Bearer ' + token },
      payload: JSON.stringify({ messaging_product: 'whatsapp', to: String(to).replace(/[^\d]/g, ''), type: 'template',
        template: { name: tpl, language: { code: Settings.get('WA_TEMPLATE_LANG') || 'id' },
          components: [{ type: 'body', parameters: [{ type: 'text', text: Utils.truncate(text, 900) }] }] } }),
      allow: ['graph.facebook.com']
    }, { maxRetries: 2 });
    if (!res.ok) throw new Error('WhatsApp HTTP ' + res.code);
    return true;
  }

  function tgLine_(e) {
    return '<b>' + Utils.escapeHtml(TITLES[e.type] || e.type) + '</b> — ' + Utils.escapeHtml(e.title || '') + '\n' + Utils.escapeHtml(e.message || '') +
      (appUrl_() && e.promoId ? '\n' + Utils.escapeHtml(appUrl_() + '#/promo/' + e.promoId) : '');
  }

  /**
   * Persist + deliver events. Returns {stored, skippedDuplicates, delivery}.
   */
  function emitAll(events) {
    events = (events || []).filter(Boolean);
    if (!events.length) return { stored: 0, skippedDuplicates: 0 };
    var keys = recentKeys_();
    var fresh = [], seenNow = {};
    events.forEach(function (e) {
      if (!e.dedupeKey) e.dedupeKey = [e.type, e.promoId, Utils.today()].join('|');
      if (keys[e.dedupeKey] || seenNow[e.dedupeKey]) return;
      seenNow[e.dedupeKey] = true;
      fresh.push(e);
    });
    var skipped = events.length - fresh.length;
    if (!fresh.length) return { stored: 0, skippedDuplicates: skipped };

    var status = {};
    var channels = ['IN_APP'];
    var delivery = { email: 0, telegram: 0, whatsapp: 0, errors: [] };
    if (Settings.get('NOTIFY_EMAIL_ENABLED')) {
      channels.push('EMAIL');
      recipients_(fresh).forEach(function (r) {
        if (!r.user.notifyEmail) return;
        try {
          var subj = '[' + APP.SHORT_NAME + '] ' + r.events.length + ' pembaruan promo';
          sendEmail_(r.user.email, subj, emailHtml_('Pembaruan Promo', 'Berikut pembaruan dari sinkronisasi terakhir:', r.events.slice(0, 40)));
          delivery.email++;
        } catch (e) { delivery.errors.push('email ' + r.user.email + ': ' + Utils.errMsg(e)); }
      });
    }
    if (Settings.get('NOTIFY_TELEGRAM_ENABLED')) {
      channels.push('TELEGRAM');
      var broadcast = fresh.filter(function (e) { return audienceOf_(e) !== 'ADMIN' && (!e.scope || e.scope === SCOPE.NATIONAL || e.scope === SCOPE.UNSPECIFIED); });
      var adminOnly = fresh.filter(function (e) { return audienceOf_(e) === 'ADMIN'; });
      (Settings.get('TELEGRAM_CHAT_IDS') || []).forEach(function (chat) {
        try {
          var msg = broadcast.length > 8
            ? '<b>' + broadcast.length + ' pembaruan promo</b>\n' + broadcast.slice(0, 8).map(function (e) { return '• ' + Utils.escapeHtml(e.title); }).join('\n') + '\n…'
            : broadcast.map(tgLine_).join('\n\n');
          if (msg) { sendTelegram_(chat, msg); delivery.telegram++; }
        } catch (e) { delivery.errors.push('telegram: ' + Utils.errMsg(e)); }
      });
      recipients_(fresh).forEach(function (r) {
        if (!r.user.notifyTelegram || !r.user.telegramChatId) return;
        try { sendTelegram_(r.user.telegramChatId, r.events.slice(0, 8).map(tgLine_).join('\n\n')); delivery.telegram++; }
        catch (e) { delivery.errors.push('telegram user: ' + Utils.errMsg(e)); }
      });
      if (adminOnly.length) { /* already included in per-user messages for admins */ }
    }
    if (Settings.get('NOTIFY_WHATSAPP_ENABLED')) {
      channels.push('WHATSAPP');
      var summary = fresh.filter(function (e) { return audienceOf_(e) !== 'ADMIN'; }).slice(0, 5).map(function (e) { return (TITLES[e.type] || e.type) + ': ' + e.title; }).join('; ');
      if (summary) (Settings.get('WA_RECIPIENTS') || []).forEach(function (to) {
        try { sendWhatsApp_(to, summary); delivery.whatsapp++; } catch (e) { delivery.errors.push('whatsapp: ' + Utils.errMsg(e)); }
      });
    }
    status = { email: delivery.email, telegram: delivery.telegram, whatsapp: delivery.whatsapp, errors: delivery.errors.slice(0, 10) };
    if (delivery.errors.length) AuditService.error('NotificationService', new Error(delivery.errors.slice(0, 3).join(' | ')), { severity: 'WARN' });

    DB.table('NOTIFICATION_LOG').appendRows(fresh.map(function (e) {
      return { dedupeKey: e.dedupeKey, eventType: e.type, promoId: e.promoId || '', title: Utils.truncate(e.title, 300), message: Utils.truncate(e.message, 2000),
        severity: e.severity || 'INFO', audienceScope: audienceOf_(e) === 'PROMO' ? 'PROMO:' + (e.scope || 'UNSPECIFIED') : audienceOf_(e),
        channels: channels, channelStatus: status, createdAt: Utils.nowIso(), isDemo: !!e.isDemo };
    }));
    return { stored: fresh.length, skippedDuplicates: skipped, delivery: status };
  }

  /** Daily Promo Digest: per-recipient scoped summary. */
  function dailyDigest() {
    var key = 'DIGEST|' + Utils.today();
    if (recentKeys_()[key]) return { skipped: true, reason: 'Digest hari ini sudah dikirim' };
    var users = DB.table('USERS').all().filter(function (u) { return u.recordStatus === 'ACTIVE'; });
    var sent = 0, errors = [];
    var since = Utils.addDays(Utils.today(), -1);
    var globalSummary = null;
    users.forEach(function (u) {
      var pu = Auth.publicUser(u);
      var rows = PromoService.visible(pu);
      var active = rows.filter(function (r) { return r.status === LIFECYCLE.ACTIVE || r.status === LIFECYCLE.ENDING_SOON; });
      var fresh = rows.filter(function (r) { return r.createdAt && r.createdAt.substring(0, 10) >= since && r.status !== LIFECYCLE.EXPIRED; });
      var ending = rows.filter(function (r) { return r.status === LIFECYCLE.ENDING_SOON; });
      if (!globalSummary && !Permission.isScoped(pu)) globalSummary = { active: active.length, fresh: fresh, ending: ending };
      if (!u.notifyEmail || !Settings.get('NOTIFY_EMAIL_ENABLED')) return;
      var events = fresh.slice(0, 15).map(function (r) { return { type: 'NEW_PROMO', promoId: r.promoId, title: r.title, message: (r.benefitSummary || '') + ' · s.d. ' + (r.endDate || '?') }; })
        .concat(ending.slice(0, 15).map(function (r) { return { type: 'ENDING_SOON', promoId: r.promoId, title: r.title, message: 'Berakhir ' + r.endDate }; }));
      try {
        sendEmail_(u.email, '[' + APP.SHORT_NAME + '] Daily Promo Digest ' + Utils.today(),
          emailHtml_('Daily Promo Digest — ' + Utils.today(), active.length + ' promo aktif · ' + fresh.length + ' promo baru (24 jam) · ' + ending.length + ' segera berakhir.', events));
        sent++;
      } catch (e) { errors.push(Utils.errMsg(e)); }
    });
    if (globalSummary && Settings.get('NOTIFY_TELEGRAM_ENABLED')) {
      var txt = '<b>Daily Promo Digest ' + Utils.today() + '</b>\nAktif: ' + globalSummary.active + '\nBaru (24 jam): ' + globalSummary.fresh.length +
        '\nSegera berakhir: ' + globalSummary.ending.length + '\n' + globalSummary.ending.slice(0, 5).map(function (r) { return '• ' + Utils.escapeHtml(r.title) + ' (' + r.endDate + ')'; }).join('\n');
      (Settings.get('TELEGRAM_CHAT_IDS') || []).forEach(function (c) { try { sendTelegram_(c, txt); } catch (e) { errors.push(Utils.errMsg(e)); } });
    }
    DB.table('NOTIFICATION_LOG').appendRows([{ dedupeKey: key, eventType: EVENTS.DAILY_DIGEST, title: 'Daily Promo Digest ' + Utils.today(),
      message: globalSummary ? (globalSummary.active + ' promo aktif, ' + globalSummary.fresh.length + ' baru, ' + globalSummary.ending.length + ' segera berakhir.') : 'Digest dikirim.',
      severity: 'INFO', audienceScope: 'ALL', channels: ['IN_APP', 'EMAIL'], channelStatus: { email: sent, errors: errors.slice(0, 5) }, createdAt: Utils.nowIso() }]);
    return { sent: sent, errors: errors.length };
  }

  function visibleFor_(user, rows) {
    var ids = null;
    var isAdmin = user.role === ROLES.SUPER_ADMIN || user.role === ROLES.ADMIN;
    return rows.filter(function (n) {
      if (n.audienceScope === 'ADMIN') return isAdmin;
      if (n.promoId && Permission.isScoped(user)) {
        if (!ids) { ids = {}; PromoService.visible(user).forEach(function (p) { ids[p.promoId] = true; }); }
        return !!ids[n.promoId];
      }
      return true;
    });
  }

  function listForUser(user, params) {
    params = params || {};
    var rows = visibleFor_(user, DB.table('NOTIFICATION_LOG').tail(1500));
    if (params.type) rows = rows.filter(function (n) { return n.eventType === params.type; });
    var last = user.notifLastReadAt || '';
    var res = AuditService.paginate(rows, params.page, params.pageSize || 20);
    res.items = res.items.map(function (n) {
      return { notifId: n.notifId, eventType: n.eventType, typeLabel: TITLES[n.eventType] || n.eventType, promoId: n.promoId, title: n.title,
        message: n.message, severity: n.severity, createdAt: n.createdAt, unread: !last || String(n.createdAt) > last };
    });
    res.unread = rows.filter(function (n) { return !last || String(n.createdAt) > last; }).length;
    return res;
  }

  function unreadCount(user) {
    return CacheManager.remember('unread:' + user.userId + ':' + (user.notifLastReadAt || ''), ['NOTIFICATION_LOG'], 120, function () {
      var last = user.notifLastReadAt || '';
      return visibleFor_(user, DB.table('NOTIFICATION_LOG').tail(500)).filter(function (n) { return !last || String(n.createdAt) > last; }).length;
    });
  }

  function markAllRead(user) {
    DB.table('USERS').update(user.userId, { notifLastReadAt: Utils.nowIso() }, user.email);
    DB.table('USERS').commit();
    return true;
  }

  function testChannel(channel, user) {
    var text = 'Tes notifikasi dari ' + APP.NAME + ' — ' + Utils.nowIso();
    if (channel === 'EMAIL') return sendEmail_(user.email, '[' + APP.SHORT_NAME + '] Tes notifikasi', emailHtml_('Tes Notifikasi', text, []));
    if (channel === 'TELEGRAM') {
      var chats = (Settings.get('TELEGRAM_CHAT_IDS') || []).concat(user.telegramChatId ? [user.telegramChatId] : []);
      if (!chats.length) throw new Error('Belum ada chat ID Telegram.');
      chats.forEach(function (c) { sendTelegram_(c, text); });
      return true;
    }
    if (channel === 'WHATSAPP') {
      var to = (Settings.get('WA_RECIPIENTS') || [])[0] || user.whatsappNumber;
      if (!to) throw new Error('Belum ada nomor WhatsApp penerima.');
      return sendWhatsApp_(to, text);
    }
    throw new Error('Kanal tidak dikenal');
  }

  return { emitAll: emitAll, dailyDigest: dailyDigest, listForUser: listForUser, unreadCount: unreadCount,
    markAllRead: markAllRead, testChannel: testChannel, setTransport: setTransport };
})();
