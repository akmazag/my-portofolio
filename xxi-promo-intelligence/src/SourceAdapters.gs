/**
 * SourceAdapters.gs — Source Adapter Pattern.
 *
 * Each adapter implements:
 *   collect(source, ctx) -> CollectResult
 *   CollectResult = { ok, items:RawItem[], code, latencyMs, error, blocked, notModified,
 *                     etag, lastModified, contentHash, fullListing }
 * Adding a source type = adding one adapter; nothing else changes.
 * ctx = { health, allow:[hosts], rawByExternal:{externalId: RAW_DATA row}, syncId }
 */
var SourceAdapters = (function () {

  function authHeaders_(source) {
    var h = {};
    if (!source.authPropertyKey) return h;
    var token = PropertiesService.getScriptProperties().getProperty(source.authPropertyKey);
    if (!token) throw new Error('Script Property ' + source.authPropertyKey + ' kosong.');
    var cfg = source.configJson || {};
    h[cfg.authHeader || 'Authorization'] = (cfg.authPrefix === undefined ? 'Bearer ' : cfg.authPrefix) + token;
    return h;
  }

  function baseResult_(res) {
    return {
      ok: res.ok, code: res.code, latencyMs: res.latencyMs, error: res.error, blocked: !!res.blocked,
      notModified: !!res.notModified, etag: (res.headers || {}).etag || '', lastModified: (res.headers || {})['last-modified'] || '',
      contentHash: res.ok && !res.notModified ? Utils.sha256(res.text || '') : null, items: []
    };
  }

  function cap_(items, source) {
    var max = Number(source.maxItemsPerRun) || 50;
    return items.filter(function (i) { return i && i.title; }).slice(0, max);
  }

  /** Primary request of an HTTP source (lets SyncEngine prefetch many sources with one fetchAll). */
  function primaryRequest_(source, ctx, accept) {
    var headers = Object.assign(accept ? { Accept: accept } : {}, FetchEngine.conditionalHeaders(ctx.health), authHeaders_(source));
    return { url: source.url, headers: headers, allow: ctx.allow, respectRobots: source.respectRobots, tag: source.sourceId };
  }

  var RSS = {
    request: function (source, ctx) { return primaryRequest_(source, ctx, null); },
    collect: function (source, ctx) {
      var res = ctx.prefetched || FetchEngine.fetchOne(RSS.request(source, ctx));
      var out = baseResult_(res);
      out.fullListing = !!source.fullListing;
      if (!res.ok || res.notModified) return out;
      if (ctx.health && ctx.health.lastContentHash === out.contentHash) { out.notModified = true; return out; }
      out.items = cap_(Parser.rss(res.text, source.url), source);
      return out;
    }
  };

  var JSON_API = {
    request: function (source, ctx) { return primaryRequest_(source, ctx, 'application/json'); },
    collect: function (source, ctx) {
      var res = ctx.prefetched || FetchEngine.fetchOne(JSON_API.request(source, ctx));
      var out = baseResult_(res);
      out.fullListing = !!source.fullListing;
      if (!res.ok || res.notModified) return out;
      if (ctx.health && ctx.health.lastContentHash === out.contentHash) { out.notModified = true; return out; }
      try { out.items = cap_(Parser.json(res.text, (source.configJson || {}).mapping, source.url), source); }
      catch (e) { out.ok = false; out.error = 'Parse JSON gagal: ' + Utils.errMsg(e); }
      return out;
    }
  };

  var HTML = {
    request: function (source, ctx) { return primaryRequest_(source, ctx, 'text/html'); },
    collect: function (source, ctx) {
      var cfg = source.configJson || {};
      var res = ctx.prefetched || FetchEngine.fetchOne(HTML.request(source, ctx));
      var out = baseResult_(res);
      out.fullListing = !!source.fullListing;
      if (!res.ok || res.notModified) return out;
      var listUnchanged = ctx.health && ctx.health.lastContentHash === out.contentHash;
      var parsed = Parser.html(res.text, cfg, source.url);
      var items = parsed.items;
      // follow detail pages (incremental: only unseen or older than refreshHours)
      var follow = Number(cfg.followLimit) || 0;
      if (follow > 0 && parsed.links.length) {
        var refreshMs = (Number(cfg.refreshHours) || 24) * 3600000;
        var seen = [], toFetch = [];
        parsed.links.forEach(function (link) {
          var raw = ctx.rawByExternal[link];
          var fresh = raw && raw.fetchedAt && (Date.now() - Utils.parseIso(raw.fetchedAt).getTime() < refreshMs);
          if (fresh) seen.push(link); else if (toFetch.length < follow) toFetch.push(link);
        });
        if (listUnchanged && !toFetch.length) { out.notModified = true; out.seenExternalIds = seen; return out; }
        var details = FetchEngine.fetchAll(toFetch.map(function (u) {
          return { url: u, allow: ctx.allow, respectRobots: source.respectRobots, headers: { Accept: 'text/html' } };
        }));
        details.forEach(function (d, i) {
          if (d.ok && !d.notModified) {
            var it = Parser.page(d.text, toFetch[i]);
            it.externalId = toFetch[i];
            items.push(it);
          } else if (!d.ok) {
            AuditService.error('SourceAdapters.HTML', new Error('Detail gagal: ' + d.error), { sourceId: source.sourceId, url: toFetch[i], severity: 'WARN', syncId: ctx.syncId });
          }
        });
        out.seenExternalIds = seen;
      } else if (listUnchanged) {
        out.notModified = true;
        return out;
      }
      out.items = cap_(items, source);
      return out;
    }
  };

  var GMAIL = {
    collect: function (source, ctx) {
      var cfg = source.configJson || {};
      var q = [cfg.query || ''];
      if (cfg.label) q.push('label:' + String(cfg.label).replace(/[^\w\-\/]/g, ''));
      var lastOk = ctx.health && Utils.parseIso(ctx.health.lastSuccessAt);
      if (lastOk) q.push('after:' + Utils.fmt(new Date(lastOk.getTime() - 86400000), 'yyyy/MM/dd'));
      var t0 = Date.now();
      var out = { ok: true, code: 200, items: [], fullListing: false, etag: '', lastModified: '' };
      try {
        var threads = GmailApp.search(q.join(' ').trim(), 0, Utils.clamp(Number(cfg.maxThreads) || 30, 1, 100));
        var senders = Utils.toList(cfg.fromAllowlist).map(function (s) { return s.toLowerCase(); });
        var msgs = [];
        threads.forEach(function (th) {
          th.getMessages().forEach(function (m) {
            var from = String(m.getFrom() || '').toLowerCase();
            if (senders.length && !senders.some(function (s) { return from.indexOf(s) >= 0; })) return;
            msgs.push({ id: m.getId(), subject: m.getSubject(), date: Utils.fmt(m.getDate()), from: from, html: m.getBody(), plain: m.getPlainBody() });
          });
        });
        out.items = cap_(Parser.gmail(msgs), source);
        out.contentHash = Utils.sha256(msgs.map(function (m) { return m.id; }).join(','));
      } catch (e) {
        out.ok = false; out.code = 0; out.error = 'Gmail: ' + Utils.errMsg(e);
      }
      out.latencyMs = Date.now() - t0;
      return out;
    }
  };

  /** Drains payloads previously stored by doPost() as RAW_DATA (processStatus=NEW). */
  var WEBHOOK = {
    collect: function (source, ctx) {
      var rows = DB.table('RAW_DATA').find(function (r) { return r.sourceId === source.sourceId && r.processStatus === 'NEW'; });
      return {
        ok: true, code: 200, latencyMs: 0, fullListing: false, pendingRawIds: rows.map(function (r) { return r.rawId; }),
        items: rows.map(function (r) {
          return { externalId: r.externalId, title: r.title, text: r.contentSnippet, url: r.url, imageUrl: r.imageUrl, publishedAt: r.publishedAt, hints: {} };
        })
      };
    }
  };

  var MANUAL = { collect: function () { return { ok: true, code: 200, items: [], fullListing: false }; } };

  var REGISTRY = { RSS: RSS, JSON_API: JSON_API, HTML: HTML, GMAIL: GMAIL, WEBHOOK: WEBHOOK, MANUAL: MANUAL };

  function get(type) {
    var a = REGISTRY[type];
    if (!a) throw new Error('Adapter tidak tersedia untuk tipe ' + type);
    return a;
  }

  function register(type, adapter) { REGISTRY[type] = adapter; }

  return { get: get, register: register };
})();
