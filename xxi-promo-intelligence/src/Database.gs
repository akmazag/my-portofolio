/**
 * Database.gs — Repository layer over Google Sheets.
 *
 * Design goals
 *  - One getValues() per table per execution (in-memory table cache).
 *  - All writes batched; commit() re-reads the block under a script lock and
 *    applies FIELD-LEVEL patches by primary key, so a long sync never
 *    overwrites a concurrent edit to other fields (no lost updates).
 *  - Values are stored as plain text (number format '@') and typed on read,
 *    so Sheets never auto-converts dates/numbers. Formula injection blocked.
 *  - The public surface (table(), find, insert, update, commit) is storage
 *    agnostic, so a BigQuery / Cloud SQL implementation can replace it
 *    without touching services or frontend (see docs/ARCHITECTURE.md).
 */
var DB = (function () {
  var override_ = null;
  var ss_ = null;
  var tables_ = {};

  function props_() { return PropertiesService.getScriptProperties(); }

  function env() {
    if (override_) return 'TEST';
    return (props_().getProperty(PROP.APP_ENV) || 'PRODUCTION').toUpperCase();
  }

  function spreadsheetId() {
    if (override_) return override_;
    var key = env() === 'DEMO' ? PROP.DEMO_DB_ID : PROP.DB_ID;
    return props_().getProperty(key);
  }

  function ss() {
    if (ss_) return ss_;
    var id = spreadsheetId();
    if (!id) throw new Error('Database belum di-setup. Jalankan setupDatabase() dari editor Apps Script.');
    ss_ = SpreadsheetApp.openById(id);
    return ss_;
  }

  /** Switch the whole data layer to another spreadsheet (tests / demo). */
  function useSpreadsheet(id) {
    override_ = id || null;
    ss_ = null;
    tables_ = {};
  }

  function reset() { ss_ = null; tables_ = {}; }

  function withLock(fn, timeoutMs) {
    var lock = LockService.getScriptLock();
    if (!lock.tryLock(timeoutMs || 20000)) throw new Error('Sistem sedang sibuk menyimpan data. Coba lagi beberapa detik lagi.');
    try { return fn(); } finally { lock.releaseLock(); }
  }

  // ---------------------------------------------------------------- serialization
  function serialize(type, v) {
    if (v === null || v === undefined) return '';
    var out;
    switch (type) {
      case 'list': out = Utils.toList(v).join('|'); break;
      case 'json': out = typeof v === 'string' ? v : JSON.stringify(v); break;
      case 'bool': out = (v === true || v === 'TRUE' || v === 'true' || v === 1) ? 'TRUE' : 'FALSE'; break;
      case 'number': out = (v === '' || isNaN(Number(v))) ? '' : String(Number(v)); break;
      case 'datetime': out = v instanceof Date ? Utils.fmt(v) : String(v); break;
      case 'date': out = v instanceof Date ? Utils.fmt(v, APP.DATE_FMT) : String(v); break;
      default: out = String(v);
    }
    if (out.length > APP.MAX_CELL_CHARS) out = out.substring(0, APP.MAX_CELL_CHARS);
    return Utils.sheetSafe(out);
  }

  function deserialize(type, raw) {
    if (raw instanceof Date) raw = type === 'date' ? Utils.fmt(raw, APP.DATE_FMT) : Utils.fmt(raw);
    if (raw === '' || raw === null || raw === undefined) {
      if (type === 'list') return [];
      if (type === 'bool') return false;
      return null;
    }
    switch (type) {
      case 'number': var n = Number(raw); return isNaN(n) ? null : n;
      case 'bool': return raw === true || String(raw).toUpperCase() === 'TRUE';
      case 'list': return Utils.toList(String(raw).split('|'));
      case 'json': return Utils.safeJson(raw, null);
      default: return String(raw);
    }
  }

  // ---------------------------------------------------------------- Table
  function Table(name) {
    var schema = SCHEMA[name];
    if (!schema) throw new Error('Unknown table ' + name);
    this.name = name;
    this.schema = schema;
    this.pk = schema.pk;
    this.cols = schema.cols.concat(schema.audit ? auditCols_() : []);
    this.types = {};
    var self = this;
    this.cols.forEach(function (c) { self.types[c[0]] = c[1]; });
    this.loaded = false;
    this.rows = [];
    this.byId = {};
    this.header = null;
    this.pendingInserts = [];
    this.patches = {};       // pk -> {field: value}
    this.deletes = {};       // pk -> true
  }

  Table.prototype.sheet = function () {
    var sh = ss().getSheetByName(this.name);
    if (!sh) throw new Error('Sheet ' + this.name + ' tidak ditemukan. Jalankan setupDatabase().');
    return sh;
  };

  Table.prototype.readBlock_ = function () {
    var sh = this.sheet();
    var lastRow = sh.getLastRow(), lastCol = sh.getLastColumn();
    if (lastCol < 1) return { header: [], values: [] };
    var all = sh.getRange(1, 1, Math.max(lastRow, 1), lastCol).getValues();
    return { header: all[0].map(String), values: all.slice(1) };
  };

  Table.prototype.rowToObj_ = function (header, row) {
    var o = {};
    for (var i = 0; i < header.length; i++) {
      var col = header[i];
      if (!col || !this.types[col]) continue;
      o[col] = deserialize(this.types[col], row[i]);
    }
    return o;
  };

  Table.prototype.objToRow_ = function (header, obj, baseRow) {
    var row = baseRow ? baseRow.slice() : [];
    for (var i = 0; i < header.length; i++) {
      var col = header[i];
      if (!this.types[col]) { if (!baseRow) row[i] = ''; continue; }
      if (obj.hasOwnProperty(col) || !baseRow) row[i] = serialize(this.types[col], obj[col]);
    }
    return row;
  };

  Table.prototype.load = function (force) {
    if (this.loaded && !force) return this;
    var block = this.readBlock_();
    this.header = block.header;
    this.rows = [];
    this.byId = {};
    for (var r = 0; r < block.values.length; r++) {
      var o = this.rowToObj_(block.header, block.values[r]);
      if (o[this.pk] === null || o[this.pk] === '') continue;
      this.rows.push(o);
      this.byId[o[this.pk]] = o;
    }
    this.loaded = true;
    return this;
  };

  Table.prototype.all = function () { return this.load().rows; };

  Table.prototype.active = function () {
    return this.all().filter(function (r) { return r.recordStatus !== 'DELETED'; });
  };

  Table.prototype.get = function (id) { return this.load().byId[id] || null; };

  Table.prototype.find = function (pred) { return this.all().filter(pred); };

  Table.prototype.findOne = function (pred) {
    var rows = this.all();
    for (var i = 0; i < rows.length; i++) if (pred(rows[i])) return rows[i];
    return null;
  };

  Table.prototype.where = function (col, val) {
    return this.all().filter(function (r) { return r[col] === val; });
  };

  Table.prototype.insert = function (obj, actor) {
    this.load();
    var rec = {};
    var self = this;
    this.cols.forEach(function (c) { rec[c[0]] = obj[c[0]] !== undefined ? obj[c[0]] : null; });
    if (!rec[this.pk]) rec[this.pk] = Utils.uuid(this.schema.prefix);
    if (this.byId[rec[this.pk]]) throw new Error('Duplicate primary key ' + rec[this.pk] + ' in ' + this.name);
    var ts = Utils.nowIso();
    if (this.schema.audit) {
      rec.recordStatus = rec.recordStatus || 'ACTIVE';
      rec.createdAt = rec.createdAt || ts;
      rec.updatedAt = ts;
      rec.createdBy = rec.createdBy || actor || 'system';
      rec.updatedBy = actor || 'system';
      rec.dataVersion = 1;
    } else if (this.types.dataVersion && !rec.dataVersion) {
      rec.dataVersion = 1;
    }
    if (this.types.createdAt && !rec.createdAt) rec.createdAt = ts;
    this.rows.push(rec);
    this.byId[rec[this.pk]] = rec;
    this.pendingInserts.push(rec);
    return rec;
  };

  /** Patch fields of a record. Only changed fields are tracked & written. */
  Table.prototype.update = function (id, patch, actor) {
    var rec = this.get(id);
    if (!rec) throw new Error(this.name + ': record ' + id + ' tidak ditemukan');
    var changed = {};
    var self = this;
    Object.keys(patch).forEach(function (k) {
      if (!self.types[k] || k === self.pk) return;
      if (!Utils.sameValue(rec[k], patch[k]) || (typeof patch[k] === 'boolean' && rec[k] !== patch[k])) {
        changed[k] = patch[k];
      }
    });
    if (!Object.keys(changed).length) return { record: rec, changed: {} };
    var isPending = this.pendingInserts.indexOf(rec) >= 0;
    Object.keys(changed).forEach(function (k) { rec[k] = changed[k]; });
    if (this.schema.audit) {
      rec.updatedAt = Utils.nowIso();
      rec.updatedBy = actor || 'system';
      rec.dataVersion = (Number(rec.dataVersion) || 0) + 1;
      changed.updatedAt = rec.updatedAt; changed.updatedBy = rec.updatedBy;
    }
    if (!isPending) {
      var p = this.patches[id] || (this.patches[id] = {});
      Object.keys(changed).forEach(function (k) { p[k] = changed[k]; });
      if (this.schema.audit) p.__bumpVersion = true;
    }
    return { record: rec, changed: changed };
  };

  Table.prototype.softDelete = function (id, actor) {
    if (!this.schema.audit) return this.hardDelete(id);
    return this.update(id, { recordStatus: 'DELETED' }, actor);
  };

  Table.prototype.hardDelete = function (id) {
    var rec = this.get(id);
    if (!rec) return;
    this.rows.splice(this.rows.indexOf(rec), 1);
    delete this.byId[id];
    var pi = this.pendingInserts.indexOf(rec);
    if (pi >= 0) this.pendingInserts.splice(pi, 1); else this.deletes[id] = true;
    delete this.patches[id];
  };

  Table.prototype.hasChanges = function () {
    return this.pendingInserts.length > 0 || Object.keys(this.patches).length > 0 || Object.keys(this.deletes).length > 0;
  };

  /**
   * Persist pending changes. Runs under the script lock; re-reads the current
   * block and applies field-level patches by PK so concurrent edits survive.
   */
  Table.prototype.commit = function () {
    if (!this.hasChanges()) return { inserted: 0, updated: 0, deleted: 0 };
    var self = this;
    var res = withLock(function () {
      var sh = self.sheet();
      var block = self.readBlock_();
      var header = block.header;
      var pkIdx = header.indexOf(self.pk);
      var verIdx = header.indexOf('dataVersion');
      if (pkIdx < 0) throw new Error(self.name + ': kolom primary key tidak ditemukan');
      var values = block.values;
      var dirtyRows = {};
      var updated = 0, deleted = 0;

      var patchIds = Object.keys(self.patches);
      if (patchIds.length) {
        var pos = {};
        for (var r = 0; r < values.length; r++) pos[values[r][pkIdx]] = r;
        patchIds.forEach(function (id) {
          var r = pos[id];
          if (r === undefined) return; // deleted by someone else meanwhile
          var patch = self.patches[id];
          var fresh = self.rowToObj_(header, values[r]);
          var merged = {};
          Object.keys(patch).forEach(function (k) { if (k !== '__bumpVersion') merged[k] = patch[k]; });
          if (patch.__bumpVersion && verIdx >= 0) merged.dataVersion = (Number(fresh.dataVersion) || 0) + 1;
          values[r] = self.objToRow_(header, merged, values[r]);
          dirtyRows[r] = true;
          updated++;
        });
      }

      var deleteIds = Object.keys(self.deletes);
      if (deleteIds.length) {
        var del = {};
        deleteIds.forEach(function (id) { del[id] = true; });
        var kept = values.filter(function (row) { return !del[row[pkIdx]]; });
        deleted = values.length - kept.length;
        if (deleted > 0) {
          if (kept.length) sh.getRange(2, 1, kept.length, header.length).setValues(kept);
          sh.getRange(2 + kept.length, 1, deleted, header.length).clearContent();
          values = kept;
          dirtyRows = {};
        }
      } else {
        var dirtyList = Object.keys(dirtyRows).map(Number).sort(function (a, b) { return a - b; });
        if (dirtyList.length > 25) {
          sh.getRange(2, 1, values.length, header.length).setValues(values);
        } else {
          // write contiguous runs of dirty rows
          var i = 0;
          while (i < dirtyList.length) {
            var start = dirtyList[i], end = start;
            while (i + 1 < dirtyList.length && dirtyList[i + 1] === end + 1) { i++; end++; }
            sh.getRange(start + 2, 1, end - start + 1, header.length).setValues(values.slice(start, end + 1));
            i++;
          }
        }
      }

      var inserted = 0;
      if (self.pendingInserts.length) {
        var newRows = self.pendingInserts.map(function (o) { return self.objToRow_(header, o, null); });
        sh.getRange(values.length + 2, 1, newRows.length, header.length).setValues(newRows);
        inserted = newRows.length;
      }
      return { inserted: inserted, updated: updated, deleted: deleted };
    }, 30000);

    this.pendingInserts = [];
    this.patches = {};
    this.deletes = {};
    this.loaded = false; // next read reflects merged state
    if (typeof CacheManager !== 'undefined') CacheManager.invalidate(this.name);
    return res;
  };

  /** Fast append without loading the table (logs). */
  Table.prototype.appendRows = function (objs) {
    if (!objs || !objs.length) return 0;
    var self = this;
    var ts = Utils.nowIso();
    return withLock(function () {
      var sh = self.sheet();
      var header = sh.getRange(1, 1, 1, sh.getLastColumn()).getValues()[0].map(String);
      var rows = objs.map(function (o) {
        var rec = Object.assign({}, o);
        if (!rec[self.pk]) rec[self.pk] = Utils.uuid(self.schema.prefix);
        if (self.types.createdAt && !rec.createdAt) rec.createdAt = ts;
        return self.objToRow_(header, rec, null);
      });
      sh.getRange(sh.getLastRow() + 1, 1, rows.length, header.length).setValues(rows);
      if (typeof CacheManager !== 'undefined') CacheManager.invalidate(self.name);
      self.loaded = false;
      return rows.length;
    }, 20000);
  };

  /** Read only the last N rows (logs) without loading the full sheet. */
  Table.prototype.tail = function (n) {
    var sh = this.sheet();
    var last = sh.getLastRow();
    if (last < 2) return [];
    var start = Math.max(2, last - n + 1);
    var header = sh.getRange(1, 1, 1, sh.getLastColumn()).getValues()[0].map(String);
    var vals = sh.getRange(start, 1, last - start + 1, header.length).getValues();
    var self = this;
    return vals.map(function (row) { return self.rowToObj_(header, row); }).reverse();
  };

  function table(name) {
    if (!tables_[name]) tables_[name] = new Table(name);
    return tables_[name];
  }

  function commitAll() {
    var out = {};
    Object.keys(tables_).forEach(function (n) {
      if (tables_[n].hasChanges()) out[n] = tables_[n].commit();
    });
    return out;
  }

  // ---------------------------------------------------------------- setup / maintenance
  /**
   * Idempotent: creates the spreadsheet & sheets when missing, adds new
   * columns at the end, never deletes or reorders existing data.
   */
  function setup(options) {
    options = options || {};
    var p = props_();
    var key = options.propertyKey || PROP.DB_ID;
    var id = options.spreadsheetId || p.getProperty(key);
    var book;
    if (id) {
      book = SpreadsheetApp.openById(id);
    } else {
      book = SpreadsheetApp.create(options.title || (APP.NAME + ' — Database'));
      p.setProperty(key, book.getId());
    }
    var report = [];
    Object.keys(SCHEMA).forEach(function (name) {
      var t = new Table(name);
      var cols = t.cols.map(function (c) { return c[0]; });
      var sh = book.getSheetByName(name);
      var created = false;
      if (!sh) { sh = book.insertSheet(name); created = true; }
      var lastCol = sh.getLastColumn();
      var header = lastCol ? sh.getRange(1, 1, 1, lastCol).getValues()[0].map(String) : [];
      var missing = cols.filter(function (c) { return header.indexOf(c) < 0; });
      if (missing.length) {
        sh.getRange(1, header.filter(String).length + 1, 1, missing.length).setValues([missing]);
      }
      var width = header.filter(String).length + missing.length;
      if (sh.getMaxColumns() > width && created) sh.deleteColumns(width + 1, sh.getMaxColumns() - width);
      sh.getRange(1, 1, 1, width).setFontWeight('bold').setBackground('#0B1F3A').setFontColor('#FFFFFF');
      sh.setFrozenRows(1);
      // keep every value as plain text; types are restored by the repository
      sh.getRange(2, 1, Math.max(sh.getMaxRows() - 1, 1), width).setNumberFormat('@');
      report.push({ sheet: name, created: created, addedColumns: missing });
    });
    var def = book.getSheetByName('Sheet1') || book.getSheetByName('Sheet 1');
    if (def && book.getSheets().length > 1 && def.getLastRow() === 0) book.deleteSheet(def);
    ss_ = null; tables_ = {};
    return { spreadsheetId: book.getId(), url: book.getUrl(), sheets: report };
  }

  /** Logical FK validation across RELATIONS. */
  function checkIntegrity() {
    var issues = [];
    RELATIONS.forEach(function (rel) {
      var target = table(rel.to);
      var ids = {};
      target.all().forEach(function (r) { ids[r[target.pk]] = true; });
      table(rel.from).all().forEach(function (r) {
        var v = r[rel.col];
        if ((v === null || v === '') && rel.optional) return;
        if (v === null || v === '' || !ids[v]) {
          issues.push({ table: rel.from, id: r[table(rel.from).pk], column: rel.col, value: v, references: rel.to });
        }
      });
    });
    // duplicate primary keys
    Object.keys(SCHEMA).forEach(function (name) {
      var block = table(name).readBlock_();
      var pkIdx = block.header.indexOf(SCHEMA[name].pk);
      var seen = {};
      block.values.forEach(function (row) {
        var id = row[pkIdx];
        if (!id) return;
        if (seen[id]) issues.push({ table: name, id: id, column: SCHEMA[name].pk, value: id, references: 'DUPLICATE_PK' });
        seen[id] = true;
      });
    });
    return issues;
  }

  /** Copy the database spreadsheet into a Drive backup folder and prune old copies. */
  function backup(keep) {
    var p = props_();
    var folderId = p.getProperty(PROP.BACKUP_FOLDER_ID);
    var folder;
    try { folder = folderId ? DriveApp.getFolderById(folderId) : null; } catch (e) { folder = null; }
    if (!folder) {
      folder = DriveApp.createFolder(APP.SHORT_NAME + ' — Backups');
      p.setProperty(PROP.BACKUP_FOLDER_ID, folder.getId());
    }
    var file = DriveApp.getFileById(spreadsheetId());
    var copy = file.makeCopy(APP.SHORT_NAME + ' Backup ' + Utils.fmt(new Date(), 'yyyy-MM-dd HHmm'), folder);
    var files = [], it = folder.getFiles();
    while (it.hasNext()) files.push(it.next());
    files.sort(function (a, b) { return b.getDateCreated() - a.getDateCreated(); });
    files.slice(keep || 8).forEach(function (f) { f.setTrashed(true); });
    return { backupId: copy.getId(), url: copy.getUrl() };
  }

  return {
    env: env, ss: ss, spreadsheetId: spreadsheetId, useSpreadsheet: useSpreadsheet, reset: reset,
    table: table, commitAll: commitAll, withLock: withLock, setup: setup, checkIntegrity: checkIntegrity,
    backup: backup, serialize: serialize, deserialize: deserialize
  };
})();

/**
 * Settings repository (APP_SETTINGS) with CacheService + in-execution memo.
 */
var Settings = (function () {
  var memo_ = null;

  function load_() {
    if (memo_) return memo_;
    var cached = CacheManager.getJson('settings', ['APP_SETTINGS']);
    if (cached) { memo_ = cached; return memo_; }
    var map = {};
    DEFAULT_SETTINGS.forEach(function (d) { map[d[0]] = { value: d[1], type: d[2] }; });
    try {
      DB.table('APP_SETTINGS').all().forEach(function (r) { map[r.key] = { value: r.value, type: r.type || 'string' }; });
    } catch (e) { /* DB not ready: defaults */ }
    memo_ = map;
    CacheManager.putJson('settings', ['APP_SETTINGS'], map, 600);
    return map;
  }

  function cast_(s) {
    if (!s) return null;
    var v = s.value;
    switch (s.type) {
      case 'number': return v === '' || v === null ? null : Number(v);
      case 'bool': return String(v).toLowerCase() === 'true';
      case 'list': return Utils.toList(v);
      default: return v === null ? '' : String(v);
    }
  }

  function get(key) { return cast_(load_()[key]); }

  function all() {
    var map = load_();
    var desc = {};
    DEFAULT_SETTINGS.forEach(function (d) { desc[d[0]] = d[3]; });
    return Object.keys(map).map(function (k) {
      return { key: k, value: map[k].value, type: map[k].type, description: desc[k] || '' };
    });
  }

  function set(key, value, actor) {
    var t = DB.table('APP_SETTINGS');
    var def = DEFAULT_SETTINGS.filter(function (d) { return d[0] === key; })[0];
    if (!def) throw new Error('Setting tidak dikenal: ' + key);
    var str = Array.isArray(value) ? value.join('|') : String(value);
    if (def[2] === 'number' && isNaN(Number(str))) throw new Error('Nilai ' + key + ' harus angka');
    if (def[2] === 'bool') str = String(str === 'true' || str === true || str === 'TRUE');
    if (t.get(key)) t.update(key, { value: str, updatedAt: Utils.nowIso(), updatedBy: actor });
    else t.insert({ key: key, value: str, type: def[2], description: def[3], updatedAt: Utils.nowIso(), updatedBy: actor });
    t.commit();
    memo_ = null;
    return get(key);
  }

  /** Insert defaults that do not exist yet. */
  function ensureDefaults() {
    var t = DB.table('APP_SETTINGS');
    DEFAULT_SETTINGS.forEach(function (d) {
      if (!t.get(d[0])) t.insert({ key: d[0], value: d[1], type: d[2], description: d[3], updatedAt: Utils.nowIso(), updatedBy: 'setup' });
    });
    t.commit();
    memo_ = null;
  }

  function clearMemo() { memo_ = null; }

  return { get: get, all: all, set: set, ensureDefaults: ensureDefaults, clearMemo: clearMemo };
})();
