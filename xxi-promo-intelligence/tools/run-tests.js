#!/usr/bin/env node
/**
 * Runs the project's own Tests.gs (runAllTests) inside the Apps Script mock,
 * plus a syntax check of every inline <script> in the HTML files.
 * Usage: node tools/run-tests.js
 */
'use strict';
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { createContext, loadProject } = require('./gas-mock');

const SRC = path.join(__dirname, '..', 'src');
let failures = 0;

// 1. HTML inline scripts must parse
fs.readdirSync(SRC).filter((f) => f.endsWith('.html')).forEach((f) => {
  const html = fs.readFileSync(path.join(SRC, f), 'utf8');
  const re = /<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/gi;
  let m, n = 0;
  while ((m = re.exec(html))) {
    n++;
    try { new vm.Script(m[1].replace(/<\?!?=?[\s\S]*?\?>/g, 'null'), { filename: f + '#script' + n }); }
    catch (e) { failures++; console.error('SYNTAX ' + f + ' script#' + n + ': ' + e.message); }
  }
});

// 2. Backend test suite
const ctx = createContext({ srcDir: SRC, quiet: true, effectiveUser: 'owner@demo.invalid' });
const files = loadProject(ctx, SRC);
console.log('Loaded ' + files.length + ' .gs files');
const t0 = Date.now();
const res = vm.runInContext('runAllTests()', ctx);
res.results.forEach((r) => console.log((r.ok ? '  PASS ' : '  FAIL ') + r.name + (r.ok ? '' : '\n        → ' + r.error)));
console.log(`\nTests: ${res.total} · passed ${res.passed} · failed ${res.failed} · ${Date.now() - t0} ms`);
const prodTouched = ctx.__mock.props.DB_SPREADSHEET_ID;
console.log('Production DB touched by tests: ' + (prodTouched ? 'YES (BUG)' : 'no'));
const realTriggers = ctx.__mock.triggers.length;
console.log('Real triggers created by tests: ' + realTriggers);
failures += res.failed + (prodTouched ? 1 : 0) + realTriggers;
process.exit(failures ? 1 : 0);
