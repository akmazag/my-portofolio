#!/usr/bin/env node
/**
 * UI smoke test against tools/preview-server.js (DEMO data):
 * logs in, visits every page on desktop + mobile, fails on console errors,
 * failed API calls or horizontal overflow, and saves screenshots.
 * Usage: node tools/preview-server.js & node tools/ui-check.js [outDir]
 */
'use strict';
const { chromium } = require('playwright');
const path = require('path');
const fs = require('fs');

const BASE = process.env.PREVIEW_URL || 'http://127.0.0.1:8765/';
const OUT = process.argv[2] || path.join(__dirname, '..', 'docs', 'screenshots');
const ROUTES = ['dashboard', 'promos', 'promos-new', 'promos-upcoming', 'promos-ending', 'promos-expired', 'calendar', 'analytics', 'reports',
  'verification', 'sources', 'sync-log', 'notifications', 'outlets', 'partners', 'users', 'audit', 'settings'];
const SHOTS = { desktop: ['login', 'dashboard', 'promos', 'detail', 'calendar', 'analytics', 'sources', 'verification', 'reports', 'settings'], mobile: ['login', 'dashboard', 'promos', 'detail', 'drawer'] };

(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  const browser = await chromium.launch();
  let problems = 0;
  for (const vp of [{ name: 'desktop', width: 1440, height: 900 }, { name: 'mobile', width: 390, height: 844 }]) {
    const page = await browser.newPage({ viewport: { width: vp.width, height: vp.height }, deviceScaleFactor: 1 });
    const errors = [];
    page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
    page.on('console', (m) => { if (m.type() === 'error') errors.push('console: ' + m.text()); });
    page.on('dialog', (d) => { errors.push('native dialog used: ' + d.type()); d.dismiss(); });
    const shot = async (name) => { if (SHOTS[vp.name].includes(name)) await page.screenshot({ path: path.join(OUT, `${vp.name}-${name}.png`), fullPage: name !== 'drawer' }); };
    const overflow = async (label) => {
      const o = await page.evaluate(() => ({ sw: document.documentElement.scrollWidth, cw: document.documentElement.clientWidth }));
      if (o.sw > o.cw + 1) { problems++; console.log(`  OVERFLOW ${vp.name} ${label}: scrollWidth ${o.sw} > ${o.cw}`); }
    };
    await page.goto(BASE);
    await page.waitForSelector('#login:not([hidden])');
    await page.waitForTimeout(400);
    await shot('login'); await overflow('login');
    await page.fill('#login-email', 'owner@demo.invalid');
    await page.fill('#login-password', 'DemoPreview2026');
    await page.click('#btn-login');
    await page.waitForSelector('#shell:not([hidden])');
    for (const r of ROUTES) {
      await page.evaluate((route) => Router.go(route, {}), r);
      await page.waitForTimeout(700);
      const bad = await page.$('.empty.err');
      if (bad) { problems++; console.log(`  ERROR-STATE ${vp.name} ${r}: ` + (await bad.innerText()).replace(/\s+/g, ' ')); }
      await overflow(r);
      await shot(r === 'promos' ? 'promos' : r);
    }
    // promo detail
    await page.evaluate(() => Router.go('promos', {}));
    await page.waitForSelector('[data-promo]');
    await page.click('.promo-card [data-promo]');
    await page.waitForSelector('.detail-hero');
    await page.waitForTimeout(500);
    await overflow('detail'); await shot('detail');
    // logout dialog uses the custom modal (no native confirm)
    if (vp.name === 'mobile') {
      await page.click('#menu-toggle'); await page.waitForTimeout(400); await shot('drawer');
      await page.mouse.click(vp.width - 12, vp.height / 2); await page.waitForTimeout(300);
    }
    await page.evaluate(() => App.confirmLogout());
    await page.waitForSelector('.modal');
    await page.click('.modal [data-act=yes]');
    await page.waitForSelector('#login:not([hidden])');
    errors.forEach((e) => { problems++; console.log(`  ${vp.name} ${e}`); });
    console.log(`${vp.name}: ${ROUTES.length + 1} pages visited, ${errors.length} console/page errors`);
    await page.close();
  }
  // role scoping: AREA user must not see admin menus
  const page = await browser.newPage();
  await page.goto(BASE);
  await page.waitForSelector('#login:not([hidden])');
  await page.fill('#login-email', 'area@demo.invalid');
  await page.fill('#login-password', 'DemoPreview2026');
  await page.click('#btn-login');
  await page.waitForSelector('#shell:not([hidden])');
  const menu = await page.$$eval('.sb-link', (a) => a.map((x) => x.getAttribute('data-nav')));
  const forbidden = ['users', 'sources', 'settings-system', 'audit', 'verification'].filter((m) => menu.includes(m));
  if (forbidden.length) { problems++; console.log('  AREA user sees forbidden menus: ' + forbidden.join(', ')); }
  const res = await page.evaluate(() => Api.call('user.list').then(() => 'ALLOWED', (e) => e.code));
  if (res !== 'FORBIDDEN') { problems++; console.log('  AREA user user.list => ' + res); }
  console.log('AREA role menu: ' + menu.join(', ') + ' · user.list → ' + res);
  await browser.close();
  console.log(problems ? `UI CHECK: ${problems} problem(s)` : 'UI CHECK: OK');
  process.exit(problems ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
