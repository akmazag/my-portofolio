/**
 * gas-mock.js — in-memory emulation of the Google Apps Script services used by
 * this project, so the REAL .gs sources can be executed in Node for automated
 * verification (tools/run-tests.js) and UI previews (tools/preview-server.js).
 *
 * This is a test double, not a full implementation: only the APIs the project
 * calls are emulated, with the semantics that matter (plain-text cells,
 * leading-apostrophe text, 100 KB cache values, trigger bookkeeping...).
 */
'use strict';
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

function toSignedBytes(buf) { return Array.from(buf).map((b) => (b > 127 ? b - 256 : b)); }
function fromBytes(v) { return Buffer.from(Array.isArray(v) ? v.map((b) => (b + 256) % 256) : v); }

// ------------------------------------------------------------------ Sheets
class Range {
  constructor(sheet, r, c, nr, nc) { Object.assign(this, { sheet, r, c, nr: nr || 1, nc: nc || 1 }); }
  getValues() {
    const out = [];
    for (let i = 0; i < this.nr; i++) {
      const row = [];
      for (let j = 0; j < this.nc; j++) {
        const v = (this.sheet.data[this.r - 1 + i] || [])[this.c - 1 + j];
        row.push(v === undefined || v === null ? '' : v);
      }
      out.push(row);
    }
    return out;
  }
  setValues(vals) {
    if (vals.length !== this.nr || vals.some((r) => r.length !== this.nc)) {
      throw new Error(`setValues: data ${vals.length}x${(vals[0] || []).length} does not match range ${this.nr}x${this.nc}`);
    }
    vals.forEach((row, i) => row.forEach((v, j) => {
      let val = v;
      if (typeof val === 'string' && val.charAt(0) === "'") val = val.substring(1); // Sheets hides the apostrophe
      if (typeof val === 'string' && val.length > 50000) throw new Error('Cell exceeds 50000 chars');
      const rr = this.r - 1 + i;
      while (this.sheet.data.length <= rr) this.sheet.data.push([]);
      this.sheet.data[rr][this.c - 1 + j] = val;
    }));
    this.sheet.maxRows = Math.max(this.sheet.maxRows, this.r + this.nr - 1);
    this.sheet.maxCols = Math.max(this.sheet.maxCols, this.c + this.nc - 1);
    return this;
  }
  setValue(v) { return this.setValues([[v]]); }
  clearContent() {
    for (let i = 0; i < this.nr; i++) for (let j = 0; j < this.nc; j++) {
      const row = this.sheet.data[this.r - 1 + i];
      if (row) row[this.c - 1 + j] = '';
    }
    return this;
  }
}
['setNumberFormat', 'setFontWeight', 'setBackground', 'setFontColor', 'setFontSize'].forEach((m) => { Range.prototype[m] = function () { return this; }; });

class Sheet {
  constructor(name) { this.name = name; this.data = []; this.maxRows = 1000; this.maxCols = 26; }
  getName() { return this.name; }
  setName(n) { this.name = n; return this; }
  getLastRow() {
    for (let i = this.data.length - 1; i >= 0; i--) if ((this.data[i] || []).some((v) => v !== '' && v !== undefined && v !== null)) return i + 1;
    return 0;
  }
  getLastColumn() {
    let m = 0;
    this.data.forEach((row) => { for (let j = (row || []).length - 1; j >= 0; j--) if (row[j] !== '' && row[j] !== undefined) { m = Math.max(m, j + 1); break; } });
    return m;
  }
  getMaxRows() { return this.maxRows; }
  getMaxColumns() { return this.maxCols; }
  deleteColumns(start, n) { this.maxCols = Math.max(start - 1, 1); return this; }
  getRange(r, c, nr, nc) {
    if (r < 1 || c < 1 || (nr !== undefined && nr < 1) || (nc !== undefined && nc < 1)) throw new Error(`Invalid range ${r},${c},${nr},${nc}`);
    return new Range(this, r, c, nr, nc);
  }
  setFrozenRows() { return this; }
}

class Spreadsheet {
  constructor(id, name) { this.id = id; this.name = name; this.sheets = [new Sheet('Sheet1')]; }
  getId() { return this.id; }
  getUrl() { return 'https://docs.google.com/spreadsheets/d/' + this.id; }
  getSheetByName(n) { return this.sheets.find((s) => s.name === n) || null; }
  insertSheet(n) { const s = new Sheet(n); this.sheets.push(s); return s; }
  getSheets() { return this.sheets; }
  deleteSheet(s) { this.sheets = this.sheets.filter((x) => x !== s); }
}

// ------------------------------------------------------------------ mini XML (XmlService)
function parseXml(text) {
  let i = 0;
  const src = text.replace(/^﻿/, '');
  const nsStack = [{ '': '' }];
  function decode(s) { return s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&'); }
  function el(name, attrs, ns) {
    const [prefix, local] = name.includes(':') ? name.split(':') : ['', name];
    return { prefix, local, ns: ns[prefix] || '', attrs, children: [], text: '' };
  }
  function parseNode(parent) {
    while (i < src.length) {
      if (src.startsWith('<![CDATA[', i)) { const e = src.indexOf(']]>', i); parent.text += src.substring(i + 9, e); i = e + 3; continue; }
      if (src.startsWith('<!--', i)) { i = src.indexOf('-->', i) + 3; continue; }
      if (src.startsWith('<?', i) || src.startsWith('<!', i)) { i = src.indexOf('>', i) + 1; continue; }
      if (src.startsWith('</', i)) { i = src.indexOf('>', i) + 1; return; }
      if (src[i] === '<') {
        const end = src.indexOf('>', i);
        let tag = src.substring(i + 1, end);
        const selfClose = tag.endsWith('/');
        if (selfClose) tag = tag.slice(0, -1);
        const m = tag.match(/^([^\s]+)([\s\S]*)$/);
        const attrs = {};
        (m[2].match(/[\w:.-]+\s*=\s*("[^"]*"|'[^']*')/g) || []).forEach((a) => {
          const k = a.substring(0, a.indexOf('=')).trim(); attrs[k] = decode(a.substring(a.indexOf('=') + 1).trim().slice(1, -1));
        });
        const ns = Object.assign({}, nsStack[nsStack.length - 1]);
        Object.keys(attrs).forEach((k) => { if (k === 'xmlns') ns[''] = attrs[k]; else if (k.startsWith('xmlns:')) ns[k.substring(6)] = attrs[k]; });
        const node = el(m[1], attrs, ns);
        parent.children.push(node);
        i = end + 1;
        if (!selfClose) { nsStack.push(ns); parseNode(node); nsStack.pop(); }
        continue;
      }
      const next = src.indexOf('<', i);
      parent.text += decode(src.substring(i, next < 0 ? src.length : next));
      i = next < 0 ? src.length : next;
    }
  }
  const root = { children: [], text: '' };
  parseNode(root);
  if (!root.children.length) throw new Error('Invalid XML');
  return root.children[0];
}
function wrapEl(n) {
  const nsOf = (ns) => (ns && ns.uri !== undefined ? ns.uri : '');
  return {
    getName: () => n.local,
    getText: () => n.text,
    getChild: (name, ns) => { const c = n.children.find((x) => x.local === name && x.ns === nsOf(ns)); return c ? wrapEl(c) : null; },
    getChildren: (name, ns) => n.children.filter((x) => (name === undefined || x.local === name) && (name === undefined || x.ns === nsOf(ns))).map(wrapEl),
    getAttribute: (name) => (n.attrs[name] !== undefined ? { getValue: () => n.attrs[name] } : null)
  };
}

// ------------------------------------------------------------------ Utilities.formatDate
function formatDate(date, tz, pattern) {
  const d = date instanceof Date ? date : new Date(date);
  const parts = {};
  new Intl.DateTimeFormat('en-US', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', weekday: 'short', hourCycle: 'h23' })
    .formatToParts(d).forEach((p) => { parts[p.type] = p.value; });
  const asUtc = Date.UTC(+parts.year, +parts.month - 1, +parts.day, +parts.hour, +parts.minute, +parts.second);
  const offMin = Math.round((asUtc - Math.floor(d.getTime() / 1000) * 1000) / 60000);
  const sign = offMin >= 0 ? '+' : '-';
  const oh = String(Math.floor(Math.abs(offMin) / 60)).padStart(2, '0'), om = String(Math.abs(offMin) % 60).padStart(2, '0');
  const dow = { Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6, Sun: 7 }[parts.weekday];
  let out = '';
  const tokens = pattern.match(/'[^']*'|yyyy|MM|M|dd|d|HH|mm|ss|XXX|u|./g) || [];
  tokens.forEach((t) => {
    switch (t) {
      case 'yyyy': out += parts.year; break;
      case 'MM': out += parts.month; break;
      case 'M': out += String(+parts.month); break;
      case 'dd': out += parts.day; break;
      case 'd': out += String(+parts.day); break;
      case 'HH': out += parts.hour; break;
      case 'mm': out += parts.minute; break;
      case 'ss': out += parts.second; break;
      case 'XXX': out += sign + oh + ':' + om; break;
      case 'u': out += String(dow); break;
      default: out += t.startsWith("'") ? t.slice(1, -1) : t;
    }
  });
  return out;
}

// ------------------------------------------------------------------ HtmlService templating
function compileTemplate(source, ctx) {
  let code = 'var __o = [];\n';
  const re = /<\?(!=|=)?([\s\S]*?)\?>/g;
  let last = 0, m;
  while ((m = re.exec(source))) {
    code += '__o.push(' + JSON.stringify(source.substring(last, m.index)) + ');\n';
    const expr = m[2].trim().replace(/;\s*$/, ''); // Apps Script tolerates a trailing ';' in printing scriptlets
    if (m[1] === '!=') code += '__o.push(String(' + expr + '));\n';
    else if (m[1] === '=') code += '__o.push(__esc(String(' + expr + ')));\n';
    else code += m[2] + '\n';
    last = re.lastIndex;
  }
  code += '__o.push(' + JSON.stringify(source.substring(last)) + ');\nreturn __o.join("");';
  return code;
}

// ------------------------------------------------------------------ build context
function createContext(opts) {
  opts = opts || {};
  const srcDir = opts.srcDir;
  const books = {};
  const props = Object.assign({}, opts.properties || {});
  const cache = {};
  const triggers = [];
  const sentMail = [];
  let idSeq = 0;

  const ctx = {
    console, JSON, Math, Date, Object, Array, String, Number, Boolean, RegExp, Error, TypeError, ReferenceError, RangeError, SyntaxError, isNaN, parseInt, parseFloat, encodeURIComponent, decodeURIComponent,
    Logger: { log: (...a) => { if (!opts.quiet) console.log('[Logger]', ...a); } },
    SpreadsheetApp: {
      openById: (id) => { if (!books[id]) throw new Error('Spreadsheet not found ' + id); return books[id]; },
      create: (name) => { const id = 'SS' + (++idSeq) + crypto.randomBytes(4).toString('hex'); books[id] = new Spreadsheet(id, name); return books[id]; },
      flush: () => {}
    },
    PropertiesService: { getScriptProperties: () => ({
      getProperty: (k) => (props[k] === undefined ? null : props[k]),
      setProperty: (k, v) => { if (String(v).length > 9000) throw new Error('Property value too large: ' + k); props[k] = String(v); },
      deleteProperty: (k) => { delete props[k]; },
      getProperties: () => Object.assign({}, props)
    }) },
    CacheService: { getScriptCache: () => ({
      get: (k) => { const e = cache[k]; if (!e || e.exp < Date.now()) return null; return e.v; },
      put: (k, v, ttl) => { if (String(v).length > 100000) throw new Error('Cache value too large'); if (k.length > 250) throw new Error('Cache key too long'); cache[k] = { v: String(v), exp: Date.now() + (ttl || 600) * 1000 }; },
      remove: (k) => { delete cache[k]; },
      getAll: (keys) => { const o = {}; keys.forEach((k) => { const e = cache[k]; if (e && e.exp >= Date.now()) o[k] = e.v; }); return o; },
      putAll: (map, ttl) => { Object.keys(map).forEach((k) => { if (String(map[k]).length > 100000) throw new Error('Cache value too large'); cache[k] = { v: String(map[k]), exp: Date.now() + (ttl || 600) * 1000 }; }); }
    }) },
    LockService: { getScriptLock: () => ({ tryLock: () => true, waitLock: () => {}, releaseLock: () => {} }) },
    Utilities: {
      getUuid: () => crypto.randomUUID(),
      DigestAlgorithm: { SHA_256: 'sha256' }, Charset: { UTF_8: 'utf8' },
      computeDigest: (alg, s) => toSignedBytes(crypto.createHash('sha256').update(String(s), 'utf8').digest()),
      computeHmacSha256Signature: (s, key) => toSignedBytes(crypto.createHmac('sha256', String(key)).update(String(s), 'utf8').digest()),
      formatDate,
      base64Encode: (v) => (typeof v === 'string' ? Buffer.from(v, 'utf8') : fromBytes(v)).toString('base64'),
      sleep: () => {},
      newBlob: (data, mime, name) => ({ getAs: (m) => ({ getBytes: () => toSignedBytes(Buffer.from('%PDF-MOCK ' + String(data).length)), getContentType: () => m }), getBytes: () => toSignedBytes(Buffer.from(String(data))) })
    },
    Session: {
      getActiveUser: () => ({ getEmail: () => opts.activeUser || '' }),
      getEffectiveUser: () => ({ getEmail: () => opts.effectiveUser || 'owner@demo.invalid' })
    },
    XmlService: { parse: (t) => ({ getRootElement: () => wrapEl(parseXml(t)) }), getNamespace: (uri) => ({ uri }) },
    MailApp: { getRemainingDailyQuota: () => 100, sendEmail: (o) => sentMail.push(o) },
    GmailApp: { search: () => [] },
    ScriptApp: {
      getProjectTriggers: () => triggers.slice(),
      deleteTrigger: (t) => { const i = triggers.indexOf(t); if (i >= 0) triggers.splice(i, 1); },
      newTrigger: (fn) => { const b = { timeBased: () => b, everyMinutes: () => b, everyHours: () => b, everyDays: () => b, atHour: () => b, nearMinute: () => b, inTimezone: () => b, after: () => b,
        create: () => { const t = { getHandlerFunction: () => fn }; triggers.push(t); return t; } }; return b; },
      getOAuthToken: () => 'mock-token',
      getService: () => ({ getUrl: () => 'https://script.google.com/macros/s/MOCK/exec' })
    },
    DriveApp: {
      getFileById: () => ({ setTrashed: () => {}, makeCopy: () => ({ getId: () => 'copy', getUrl: () => 'https://drive.google.com/copy' }) }),
      createFolder: () => ({ getId: () => 'folder', getFiles: () => ({ hasNext: () => false }) }),
      getFolderById: () => ({ getFiles: () => ({ hasNext: () => false }) })
    },
    UrlFetchApp: { fetch: () => { throw new Error('UrlFetchApp disabled in mock: use FetchEngine.setTransport'); }, fetchAll: () => { throw new Error('UrlFetchApp disabled in mock'); } },
    ContentService: { MimeType: { JSON: 'json' }, createTextOutput: (s) => ({ setMimeType() { return this; }, getContent: () => s }) },
    HtmlService: {
      XFrameOptionsMode: { DEFAULT: 'DEFAULT', ALLOWALL: 'ALLOWALL' },
      createHtmlOutputFromFile: (name) => ({ getContent: () => fs.readFileSync(path.join(srcDir, name + '.html'), 'utf8') }),
      createTemplateFromFile: (name) => {
        const tpl = { _src: fs.readFileSync(path.join(srcDir, name + '.html'), 'utf8') };
        tpl.evaluate = function () {
          const body = compileTemplate(tpl._src);
          const keys = Object.keys(tpl).filter((k) => !k.startsWith('_') && k !== 'evaluate');
          const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
          const fn = vm.runInContext('(function(' + ['__esc'].concat(keys).join(',') + '){' + body + '})', ctx);
          const html = fn.apply(null, [esc].concat(keys.map((k) => tpl[k])));
          const out = { getContent: () => html, setTitle() { return out; }, addMetaTag() { return out; }, setXFrameOptionsMode() { return out; } };
          return out;
        };
        return tpl;
      }
    }
  };
  ctx.globalThis = ctx;
  vm.createContext(ctx);
  ctx.__mock = { books, props, cache, triggers, sentMail };
  return ctx;
}

/** Load every .gs file (Config & Utils first) into the context. */
function loadProject(ctx, srcDir) {
  const files = fs.readdirSync(srcDir).filter((f) => f.endsWith('.gs'));
  const order = ['Config.gs', 'Utils.gs'];
  files.sort((a, b) => (order.indexOf(a) + 1 || 99) - (order.indexOf(b) + 1 || 99) || a.localeCompare(b));
  files.forEach((f) => vm.runInContext(fs.readFileSync(path.join(srcDir, f), 'utf8'), ctx, { filename: f }));
  return files;
}

module.exports = { createContext, loadProject, formatDate, parseXml };
