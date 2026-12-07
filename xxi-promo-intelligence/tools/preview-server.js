#!/usr/bin/env node
/**
 * Local UI preview: runs the real backend (.gs) inside the Apps Script mock with a
 * DEMO database, serves the real Index.html, and bridges google.script.run → api().
 * Never touches production data or real Google services.
 *
 * Usage: node tools/preview-server.js [port]
 * Login (DEMO only): owner@demo.invalid / DemoPreview2026
 */
'use strict';
const http = require('http');
const path = require('path');
const vm = require('vm');
const { createContext, loadProject } = require('./gas-mock');

const SRC = path.join(__dirname, '..', 'src');
const PORT = Number(process.argv[2] || process.env.PORT || 8765);
const PASSWORD = 'DemoPreview2026';

const ctx = createContext({ srcDir: SRC, quiet: true, effectiveUser: 'owner@demo.invalid' });
loadProject(ctx, SRC);
vm.runInContext(`
  setupDemoEnvironment();
  (function () {
    function setPw(email) {
      var u = Auth.findByEmail(email);
      DB.table('USERS').update(u.userId, { passwordSalt: 'preview-salt', passwordHash: Auth.hashPassword(${JSON.stringify(PASSWORD)}, 'preview-salt'), mustChangePassword: false, authMethod: 'BOTH' }, 'preview');
      DB.table('USERS').commit();
    }
    setPw('owner@demo.invalid');
    var areas = MasterData.filterOptions().areas;
    Auth.createUser({ email: 'area@demo.invalid', name: '[DEMO] Area Manager', role: 'AREA', areas: [areas[0]], authMethod: 'PASSWORD' }, { email: 'preview', userId: '' });
    setPw('area@demo.invalid');
    CacheManager.invalidateAll();
  })();
`, ctx);

const SHIM = `<script>
window.google = { script: { run: (function () {
  function runner(ok, fail) {
    return {
      withSuccessHandler: function (f) { return runner(f, fail); },
      withFailureHandler: function (f) { return runner(ok, f); },
      api: function () {
        fetch('/__api', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(Array.prototype.slice.call(arguments)) })
          .then(function (r) { return r.json(); }).then(function (d) { setTimeout(function () { ok && ok(d); }, 120); }, function (e) { fail && fail(e); });
      }
    };
  }
  return runner(null, null);
})() } };
</script>`;

function page() {
  const out = vm.runInContext('doGet({})', ctx);
  return out.getContent().replace('<head>', '<head><meta name="viewport" content="width=device-width, initial-scale=1">' + SHIM);
}

http.createServer((req, res) => {
  if (req.method === 'POST' && req.url === '/__api') {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      let out;
      try {
        ctx.__args = JSON.parse(body);
        out = vm.runInContext('JSON.stringify(api.apply(null, __args))', ctx);
      } catch (e) { out = JSON.stringify({ ok: false, error: { code: 'PREVIEW', message: e.message } }); }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(out);
    });
    return;
  }
  if (req.url === '/' || req.url.startsWith('/?') || req.url.startsWith('/#')) {
    try { const h = page(); res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }); res.end(h); }
    catch (e) { console.error(e); res.writeHead(500, { 'Content-Type': 'text/plain' }); res.end(String(e.stack || e)); }
    return;
  }
  res.writeHead(404); res.end();
}).listen(PORT, () => console.log('Preview (DEMO) on http://localhost:' + PORT + '  login owner@demo.invalid / ' + PASSWORD));
