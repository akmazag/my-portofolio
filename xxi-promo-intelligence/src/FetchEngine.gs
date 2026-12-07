/**
 * FetchEngine.gs — the ONLY place that performs outbound HTTP.
 *
 *  - Host allowlist enforcement (https only) before any request.
 *  - robots.txt compliance (RFC 9309) for source requests, cached 24h.
 *  - Parallel execution with UrlFetchApp.fetchAll(), max one request per host
 *    per wave to respect source rate limits.
 *  - Retry with exponential backoff + jitter for 408/425/429/5xx and network
 *    errors; honours Retry-After (capped).
 *  - Conditional requests (ETag / Last-Modified) -> 304 = not modified.
 *  - Pluggable transport so Tests.gs can simulate failures deterministically.
 */
var FetchEngine = (function () {
  var transport_ = null;
  var RETRYABLE = { 408: true, 425: true, 429: true, 500: true, 502: true, 503: true, 504: true };
  var MAX_BODY = 3 * 1024 * 1024;
  var UA_TOKENS = ['google-apps-script', 'xxi-promo-intelligence'];

  /** Test hook: transport = { fetch(params) -> {code, text, headers} } */
  function setTransport(t) { transport_ = t; }

  function toParams_(req) {
    var p = {
      url: req.url, method: (req.method || 'get').toLowerCase(), muteHttpExceptions: true,
      followRedirects: req.followRedirects !== false, headers: req.headers || {}, validateHttpsCertificates: true
    };
    if (req.payload !== undefined) p.payload = typeof req.payload === 'string' ? req.payload : JSON.stringify(req.payload);
    if (req.contentType) p.contentType = req.contentType;
    return p;
  }

  function wrap_(resp) {
    var headers = {};
    var raw = resp.getAllHeaders ? resp.getAllHeaders() : {};
    Object.keys(raw || {}).forEach(function (k) { headers[k.toLowerCase()] = String(raw[k]); });
    var text = '';
    try { text = resp.getContentText(); } catch (e) { text = ''; }
    if (text.length > MAX_BODY) text = text.substring(0, MAX_BODY);
    return { code: resp.getResponseCode(), text: text, headers: headers };
  }

  function executeWave_(reqs) {
    if (transport_) {
      return reqs.map(function (r) {
        try { return transport_.fetch(toParams_(r)); } catch (e) { return { error: Utils.errMsg(e) }; }
      });
    }
    var params = reqs.map(toParams_);
    try {
      return UrlFetchApp.fetchAll(params).map(wrap_);
    } catch (e) {
      // fetchAll throws for the whole batch on a single DNS/TLS failure -> isolate
      return params.map(function (p) {
        try { return wrap_(UrlFetchApp.fetch(p.url, p)); } catch (e2) { return { error: Utils.errMsg(e2) }; }
      });
    }
  }

  function assertAllowed(url, allow) {
    if (!/^https:\/\//i.test(String(url || ''))) throw new Error('URL ditolak (hanya HTTPS): ' + Utils.truncate(url, 120));
    var host = Utils.hostOf(url);
    var list = (allow || []).concat(SYSTEM_HOSTS).concat(Settings.get('ALLOWED_HOSTS') || []);
    if (!Utils.hostAllowed(host, list)) throw new Error('Host tidak ada di allowlist: ' + host);
  }

  // ------------------------------------------------------------- robots.txt
  function parseRobots(text) {
    var groups = [], cur = null, lastWasAgent = false;
    String(text || '').split(/\r?\n/).forEach(function (line) {
      line = line.replace(/#.*$/, '').trim();
      var m = line.match(/^([a-z-]+)\s*:\s*(.*)$/i);
      if (!m) return;
      var field = m[1].toLowerCase(), val = m[2].trim();
      if (field === 'user-agent') {
        if (!cur || !lastWasAgent) { cur = { agents: [], rules: [] }; groups.push(cur); }
        cur.agents.push(val.toLowerCase());
        lastWasAgent = true;
      } else if ((field === 'allow' || field === 'disallow') && cur) {
        if (val !== '' || field === 'allow') cur.rules.push({ allow: field === 'allow', path: val });
        lastWasAgent = false;
      } else {
        lastWasAgent = false;
      }
    });
    var specific = groups.filter(function (g) {
      return g.agents.some(function (a) { return UA_TOKENS.some(function (t) { return a !== '*' && t.indexOf(a) >= 0; }); });
    });
    var chosen = specific.length ? specific : groups.filter(function (g) { return g.agents.indexOf('*') >= 0; });
    var rules = [];
    chosen.forEach(function (g) { rules = rules.concat(g.rules); });
    return rules;
  }

  function pathAllowed(path, rules) {
    var best = null;
    (rules || []).forEach(function (r) {
      if (!r.path) return;
      var p = r.path, anchored = p.slice(-1) === '$';
      if (anchored) p = p.slice(0, -1);
      var rx = new RegExp('^' + p.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*') + (anchored ? '$' : ''));
      if (rx.test(path)) {
        if (!best || r.path.length > best.path.length || (r.path.length === best.path.length && r.allow)) best = r;
      }
    });
    return !best || best.allow;
  }

  /** Returns {allowed: bool, reason} for a URL. */
  function robotsCheck(url) {
    var host = Utils.hostOf(url);
    var origin = String(url).match(/^https?:\/\/[^\/]+/i)[0];
    var path = String(url).substring(origin.length) || '/';
    var key = 'robots:' + host;
    var c = CacheService.getScriptCache();
    var cached = c.get(key);
    var state;
    if (cached) state = JSON.parse(cached);
    else {
      var res = executeWave_([{ url: origin + '/robots.txt', headers: {} }])[0];
      if (res.error || res.code >= 500) state = { mode: 'DISALLOW_ALL', reason: 'robots.txt tidak dapat diakses (' + (res.error || res.code) + ')' };
      else if (res.code >= 400) state = { mode: 'ALLOW_ALL', reason: 'robots.txt tidak ada (' + res.code + ')' };
      else state = { mode: 'RULES', rules: parseRobots(res.text) };
      c.put(key, JSON.stringify(state), state.mode === 'DISALLOW_ALL' ? 900 : 21600);
    }
    if (state.mode === 'ALLOW_ALL') return { allowed: true, reason: state.reason };
    if (state.mode === 'DISALLOW_ALL') return { allowed: false, reason: state.reason };
    var ok = pathAllowed(path, state.rules);
    return { allowed: ok, reason: ok ? 'Diizinkan robots.txt' : 'Diblokir robots.txt untuk path ' + path };
  }

  // ------------------------------------------------------------- main API
  /**
   * requests: [{url, method, headers, payload, contentType, allow:[hosts], respectRobots, tag}]
   * returns:  [{ok, code, text, headers, latencyMs, attempts, error, notModified, blocked, url, tag}]
   */
  function fetchAll(requests, options) {
    options = options || {};
    var maxRetries = options.maxRetries !== undefined ? options.maxRetries : (Settings.get('FETCH_MAX_RETRIES') || 3);
    var base = Settings.get('FETCH_BACKOFF_BASE_MS') || 800;
    var batchSize = options.batchSize || Settings.get('SYNC_PARALLEL_BATCH') || 5;
    var sleepBudget = options.sleepBudgetMs || 30000;
    var results = new Array(requests.length);
    var pending = [];

    requests.forEach(function (req, i) {
      try {
        assertAllowed(req.url, req.allow);
        if (req.respectRobots) {
          var rb = robotsCheck(req.url);
          if (!rb.allowed) {
            results[i] = { ok: false, blocked: true, code: 0, error: rb.reason, url: req.url, tag: req.tag, attempts: 0 };
            return;
          }
        }
        pending.push({ i: i, req: req, attempts: 0 });
      } catch (e) {
        results[i] = { ok: false, code: 0, error: Utils.errMsg(e), url: req.url, tag: req.tag, attempts: 0, blocked: true };
      }
    });

    var slept = 0;
    while (pending.length) {
      // one request per host per wave; at most batchSize per wave
      var wave = [], hosts = {}, rest = [];
      pending.forEach(function (p) {
        var h = Utils.hostOf(p.req.url);
        if (wave.length < batchSize && !hosts[h]) { hosts[h] = true; wave.push(p); } else rest.push(p);
      });
      var t0 = Date.now();
      var resps = executeWave_(wave.map(function (p) { return p.req; }));
      var latency = Date.now() - t0;
      var retry = [], waitMs = 0;
      wave.forEach(function (p, k) {
        var r = resps[k] || { error: 'No response' };
        p.attempts++;
        var retryable = r.error || RETRYABLE[r.code];
        if (retryable && p.attempts <= maxRetries) {
          var ra = r.headers && r.headers['retry-after'] ? Number(r.headers['retry-after']) * 1000 : 0;
          var backoff = base * Math.pow(2, p.attempts - 1) + Math.floor(Math.random() * base / 2);
          waitMs = Math.max(waitMs, Math.min(Math.max(ra || 0, backoff), 20000));
          retry.push(p);
          return;
        }
        results[p.i] = {
          ok: !r.error && ((r.code >= 200 && r.code < 300) || r.code === 304),
          notModified: r.code === 304, code: r.code || 0, text: r.text || '', headers: r.headers || {},
          error: r.error || (r.code >= 400 ? 'HTTP ' + r.code : null), latencyMs: latency,
          attempts: p.attempts, url: p.req.url, tag: p.req.tag
        };
      });
      if (retry.length) {
        if (slept + waitMs > sleepBudget) {
          retry.forEach(function (p) {
            results[p.i] = { ok: false, code: 0, error: 'Retry budget habis setelah ' + p.attempts + ' percobaan', attempts: p.attempts, url: p.req.url, tag: p.req.tag };
          });
          retry = [];
        } else {
          Utilities.sleep(waitMs);
          slept += waitMs;
        }
      }
      pending = rest.concat(retry);
    }
    return results;
  }

  function fetchOne(req, options) { return fetchAll([req], options)[0]; }

  /** Fetch an image as base64 (for optional AI vision). Max 4 MB, image/* only. */
  function fetchImageBase64(url, allow) {
    assertAllowed(url, allow);
    if (transport_) {
      var t = transport_.fetch({ url: url, method: 'get', binary: true });
      return t && t.base64 ? { mimeType: t.mimeType || 'image/jpeg', data: t.base64 } : null;
    }
    var resp = UrlFetchApp.fetch(url, { muteHttpExceptions: true, followRedirects: true });
    if (resp.getResponseCode() !== 200) return null;
    var blob = resp.getBlob();
    var type = String(blob.getContentType() || '');
    var bytes = blob.getBytes();
    if (!/^image\/(png|jpe?g|webp|gif)$/i.test(type) || bytes.length > 4 * 1024 * 1024) return null;
    return { mimeType: type, data: Utilities.base64Encode(bytes) };
  }

  /** Conditional headers from the last successful response of a source. */
  function conditionalHeaders(health) {
    var h = {};
    if (health && health.lastEtag) h['If-None-Match'] = health.lastEtag;
    if (health && health.lastModified) h['If-Modified-Since'] = health.lastModified;
    return h;
  }

  /** Binary GET (e.g. Google Sheets -> XLSX export) returned as base64. */
  function fetchBinaryBase64(url, headers, allow) {
    assertAllowed(url, allow);
    if (transport_) {
      var t = transport_.fetch({ url: url, method: 'get', binary: true, headers: headers });
      return { code: t.code || 200, base64: t.base64 || '', mimeType: t.mimeType || 'application/octet-stream' };
    }
    var resp = UrlFetchApp.fetch(url, { muteHttpExceptions: true, headers: headers || {}, followRedirects: true });
    var blob = resp.getBlob();
    return { code: resp.getResponseCode(), base64: Utilities.base64Encode(blob.getBytes()), mimeType: blob.getContentType() };
  }

  return { setTransport: setTransport, fetchAll: fetchAll, fetchOne: fetchOne, fetchImageBase64: fetchImageBase64, fetchBinaryBase64: fetchBinaryBase64, assertAllowed: assertAllowed,
    robotsCheck: robotsCheck, parseRobots: parseRobots, pathAllowed: pathAllowed, conditionalHeaders: conditionalHeaders };
})();
