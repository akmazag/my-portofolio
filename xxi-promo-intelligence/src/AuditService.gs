/**
 * AuditService.gs — audit trail + structured error log.
 * Entries are buffered in memory and flushed in one batch write at the end of
 * each request / job (Code.gs api() and SyncEngine call flush()).
 */
var AuditService = (function () {
  var buf_ = [];
  var errBuf_ = [];
  var SENSITIVE = /password|token|secret|apikey|api_key|hash|salt/i;

  function redact_(obj, depth) {
    if (obj === null || obj === undefined) return obj;
    if (typeof obj !== 'object') return typeof obj === 'string' ? Utils.truncate(obj, 500) : obj;
    if ((depth || 0) > 3) return '[…]';
    var out = Array.isArray(obj) ? [] : {};
    Object.keys(obj).slice(0, 40).forEach(function (k) {
      out[k] = SENSITIVE.test(k) ? '[REDACTED]' : redact_(obj[k], (depth || 0) + 1);
    });
    return out;
  }

  function log(user, action, entity, entityId, detail, result) {
    buf_.push({
      timestamp: Utils.nowIso(), userId: (user && user.userId) || '', email: (user && user.email) || 'system',
      action: action, entity: entity || '', entityId: entityId || '', detail: redact_(detail || {}),
      result: result || 'SUCCESS'
    });
  }

  function error(module, e, ctx) {
    ctx = ctx || {};
    var msg = Utils.errMsg(e);
    errBuf_.push({
      timestamp: Utils.nowIso(), module: module, sourceId: ctx.sourceId || '', severity: ctx.severity || 'ERROR',
      message: Utils.truncate(msg, 2000), stack: Utils.truncate((e && e.stack) || '', 4000),
      context: redact_(ctx), syncId: ctx.syncId || ''
    });
    try { console.error('[' + module + '] ' + msg); } catch (x) { /* ignore */ }
  }

  function flush() {
    try {
      if (buf_.length) { DB.table('AUDIT_LOG').appendRows(buf_); buf_ = []; }
      if (errBuf_.length) { DB.table('ERROR_LOG').appendRows(errBuf_); errBuf_ = []; }
    } catch (e) {
      try { console.error('Audit flush failed: ' + Utils.errMsg(e)); } catch (x) { /* ignore */ }
    }
  }

  /** Paged, filterable read of AUDIT_LOG (latest first; bounded tail read). */
  function query(params) {
    params = params || {};
    var rows = DB.table('AUDIT_LOG').tail(Math.min(Number(params.limit) || 2000, 5000));
    var kw = Utils.normalizeText(params.keyword || '');
    if (kw) rows = rows.filter(function (r) { return Utils.normalizeText([r.email, r.action, r.entity, r.entityId, JSON.stringify(r.detail)].join(' ')).indexOf(kw) >= 0; });
    if (params.result) rows = rows.filter(function (r) { return r.result === params.result; });
    return paginate(rows, params.page, params.pageSize);
  }

  function errors(params) {
    params = params || {};
    var rows = DB.table('ERROR_LOG').tail(Math.min(Number(params.limit) || 1000, 5000));
    if (params.sourceId) rows = rows.filter(function (r) { return r.sourceId === params.sourceId; });
    return paginate(rows, params.page, params.pageSize);
  }

  function paginate(rows, page, size) {
    size = Utils.clamp(Number(size) || 25, 5, APP.PAGE_SIZE_MAX);
    var total = rows.length;
    var pages = Math.max(1, Math.ceil(total / size));
    page = Utils.clamp(Number(page) || 1, 1, pages);
    return { items: rows.slice((page - 1) * size, page * size), total: total, page: page, pageSize: size, pages: pages };
  }

  return { log: log, error: error, flush: flush, query: query, errors: errors, paginate: paginate, redact: redact_ };
})();
