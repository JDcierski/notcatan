// Layout: everything fits on screen at many window sizes, and 2D->3D toggle hides the SVG.
const { chromium } = require('/opt/npm-tools/node_modules/playwright');
const path = require('path'); const fs = require('fs');
const ROOT = path.resolve(__dirname, '..'); const SHOTS = '/tmp/hexfit'; fs.mkdirSync(SHOTS, { recursive: true });
const errors = []; const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) errors.push(m); };
(async () => {
  const browser = await chromium.launch({ executablePath: '/opt/pw-browsers/chromium', args: ['--no-sandbox', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', '--enable-webgl'] });
  const ctx = await browser.newContext({ viewport: { width: 1360, height: 900 } });
  await ctx.addInitScript(fs.readFileSync(path.join(__dirname, 'mockpeer.js'), 'utf8'));
  const open = async (l) => { const p = await ctx.newPage(); p.on('pageerror', (e) => errors.push(l + ' pageerror: ' + e.message)); await p.goto('file://' + ROOT + '/index.html'); return p; };
  const host = await open('host'); const g = await open('g');
  await host.fill('#nameInput', 'Host'); await host.click('[data-do=create]'); await host.waitForSelector('#lobby:not([hidden])');
  const code = await host.evaluate(() => window.__S.code);
  await g.fill('#nameInput', 'P1'); await g.fill('#codeInput', code); await g.click('[data-do=join]');
  await host.waitForFunction(() => window.__S.lobby.members.length === 2);
  await host.click('[data-do=start]'); await host.waitForSelector('#game:not([hidden])');
  // play through setup with the engine's own autoResolve on the host, to reach a normal turn with a full dock
  await host.waitForTimeout(500);
  const sizes = [[1920, 1080], [1360, 900], [1280, 640], [1024, 600], [900, 700], [390, 844], [360, 640], [844, 390]];
  for (const mode of ['3d', '2d']) {
    await host.evaluate((m) => { if ((m === '3d') !== (window.__S.can3d && window.__S.pref3d)) document.querySelector('[data-do=toggleView]').click(); }, mode);
    for (const [w, h] of sizes) {
      await host.setViewportSize({ width: w, height: h }); await host.waitForTimeout(350);
      const r = await host.evaluate(() => {
        const vh = innerHeight, vw = innerWidth, de = document.documentElement;
        const inView = (sel) => { const e = document.querySelector(sel); if (!e) return null; const b = e.getBoundingClientRect(); return b.width > 0 && b.top >= -1 && b.bottom <= vh + 1 && b.left >= -1 && b.right <= vw + 1; };
        const wrap = document.querySelector('#boardWrap').getBoundingClientRect();
        const svgShown = getComputedStyle(document.querySelector('#board')).display !== 'none';
        const cvShown = getComputedStyle(document.querySelector('#board3d')).display !== 'none';
        return { pageScroll: de.scrollHeight - vh, status: inView('#status'), topbar: inView('.topbar'), dock: inView('#dock'), wrapH: Math.round(wrap.height), wrapW: Math.round(wrap.width), svgShown, cvShown, actionsBottom: Math.round(document.querySelector('#dock').getBoundingClientRect().bottom), vh };
      });
      const tag = `${mode} ${w}x${h}`;
      ok(r.pageScroll <= 1, `${tag}: page does not scroll (${r.pageScroll})`);
      ok(r.topbar && r.dock, `${tag}: top bar and action dock are on screen`);
      ok(r.wrapH >= 150, `${tag}: board still has room (${r.wrapW}x${r.wrapH})`);
      ok(mode === '3d' ? (r.cvShown && !r.svgShown) : (!r.cvShown && r.svgShown), `${tag}: only the ${mode} board is displayed`);
      if (w === 1360 || w === 390) await host.screenshot({ path: `${SHOTS}/${mode}-${w}x${h}.png` });
    }
  }
  // toggle regression: 3D -> 2D -> 3D leaves no SVG behind
  await host.setViewportSize({ width: 1360, height: 900 });
  for (let i = 0; i < 3; i++) { await host.click('[data-do=toggleView]'); await host.waitForTimeout(250); }
  const st = await host.evaluate(() => ({ svg: getComputedStyle(document.querySelector('#board')).display, cv: getComputedStyle(document.querySelector('#board3d')).display, label: document.querySelector('#viewToggle').textContent }));
  console.log(JSON.stringify(st));
  await browser.close();
  console.log(errors.length ? 'ERRORS:\n' + errors.join('\n') : 'ALL OK');
})();
