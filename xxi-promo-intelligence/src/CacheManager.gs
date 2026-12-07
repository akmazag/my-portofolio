/**
 * CacheManager.gs — versioned, chunked JSON cache on top of CacheService.
 *
 * Every cached value declares the tables it depends on. A table write calls
 * invalidate(table) which bumps that table's version (ScriptProperties), so
 * all dependent keys miss automatically — no need to enumerate keys.
 * Values > 90 KB are split into chunks (CacheService limit is 100 KB/key).
 */
var CacheManager = (function () {
  var CHUNK = 90000;
  var memo_ = {};
  var versions_ = null;

  function cache_() { return CacheService.getScriptCache(); }

  function versions() {
    if (versions_) return versions_;
    var raw = PropertiesService.getScriptProperties().getProperty(PROP.CACHE_VERSION);
    versions_ = Utils.safeJson(raw, {}) || {};
    return versions_;
  }

  function envKey_() {
    try { return DB.env() + ':' + (DB.spreadsheetId() || '').slice(-6); } catch (e) { return 'NA'; }
  }

  function key_(name, deps) {
    var v = versions();
    var sig = (deps || []).map(function (d) { return d + ':' + (v[d] || 0); }).join(',');
    return 'c:' + Utils.sha256(envKey_() + '|' + name + '|' + sig).substring(0, 40);
  }

  function getJson(name, deps) {
    var k = key_(name, deps);
    if (memo_[k] !== undefined) return memo_[k];
    var c = cache_();
    var head = c.get(k);
    if (!head) return null;
    try {
      var meta = JSON.parse(head);
      if (meta.n === 0) { memo_[k] = meta.v; return meta.v; }
      var keys = [];
      for (var i = 0; i < meta.n; i++) keys.push(k + ':' + i);
      var parts = c.getAll(keys);
      var str = '';
      for (var j = 0; j < keys.length; j++) {
        if (parts[keys[j]] === undefined || parts[keys[j]] === null) return null;
        str += parts[keys[j]];
      }
      var val = JSON.parse(str);
      memo_[k] = val;
      return val;
    } catch (e) { return null; }
  }

  function putJson(name, deps, value, ttlSec) {
    var k = key_(name, deps);
    memo_[k] = value;
    var ttl = Math.min(ttlSec || 600, 21600);
    try {
      var str = JSON.stringify(value);
      var c = cache_();
      if (str.length < CHUNK) { c.put(k, JSON.stringify({ n: 0, v: value }), ttl); return; }
      var map = {}, n = 0;
      for (var i = 0; i < str.length; i += CHUNK) { map[k + ':' + n] = str.substring(i, i + CHUNK); n++; }
      if (n > 50) return; // >4.5 MB: not worth caching
      c.putAll(map, ttl);
      c.put(k, JSON.stringify({ n: n }), ttl);
    } catch (e) { /* cache is best effort */ }
  }

  /** Get from cache or compute & store. */
  function remember(name, deps, ttlSec, fn) {
    var hit = getJson(name, deps);
    if (hit !== null && hit !== undefined) return hit;
    var val = fn();
    putJson(name, deps, val, ttlSec);
    return val;
  }

  function invalidate(table) {
    var p = PropertiesService.getScriptProperties();
    var v = Utils.safeJson(p.getProperty(PROP.CACHE_VERSION), {}) || {};
    v[table] = (Number(v[table]) || 0) + 1;
    p.setProperty(PROP.CACHE_VERSION, JSON.stringify(v));
    versions_ = v;
    memo_ = {};
  }

  function invalidateAll() {
    Object.keys(SCHEMA).forEach(function (t) { invalidate(t); });
  }

  function resetMemo() { memo_ = {}; versions_ = null; }

  return { getJson: getJson, putJson: putJson, remember: remember, invalidate: invalidate,
    invalidateAll: invalidateAll, resetMemo: resetMemo, versions: versions };
})();
