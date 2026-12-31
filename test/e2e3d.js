// 3D board in real (software-GL) Chromium: renders, picks with real mouse clicks, toggles, camera.
const { chromium } = require('/opt/npm-tools/node_modules/playwright');
const path = require('path'); const fs = require('fs');
const ROOT = path.resolve(__dirname, '..');
const N = +process.argv[2] || 3;
const SHOTS = process.env.SHOTS || '/tmp/hex3d'; fs.mkdirSync(SHOTS, { recursive: true });
const errors = []; const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) errors.push(m); };
(async () => {
  const browser = await chromium.launch({ executablePath: '/opt/pw-browsers/chromium', args: ['--no-sandbox', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', '--enable-webgl'] });
  const ctx = await browser.newContext({ viewport: { width: 1360, height: 900 } });
  await ctx.addInitScript(fs.readFileSync(path.join(__dirname, 'mockpeer.js'), 'utf8'));
  const open = async (l) => { const p = await ctx.newPage(); p.on('pageerror', (e) => errors.push(l + ' pageerror: ' + e.message)); p.on('console', (m) => { if (['error', 'warning'].includes(m.type()) && !/GPU stall|ReadPixels|swiftshader|Automatic fallback/i.test(m.text())) errors.push(l + ' ' + m.type() + ': ' + m.text()); }); await p.goto('file://' + ROOT + '/index.html'); return p; };
  const host = await open('host');
  ok(await host.evaluate(() => !!(window.THREE && window.Board3D && window.Board3D.supported())), 'WebGL + Three.js available in this browser');
  await host.fill('#nameInput', 'Host'); await host.click('[data-do=create]');
  await host.waitForSelector('#lobby:not([hidden])');
  const code = await host.evaluate(() => window.__S.code);
  const pages = [host];
  for (let i = 1; i < N; i++) { const g = await open('g' + i); await g.fill('#nameInput', 'P' + i); await g.fill('#codeInput', code); await g.click('[data-do=join]'); await g.waitForFunction(() => window.__S.lobby && window.__S.lobby.members.length >= 2); pages.push(g); }
  await host.waitForFunction((n) => window.__S.lobby.members.length === n, N);
  await host.click('[data-do=start]');
  for (const p of pages) await p.waitForSelector('#game:not([hidden])', { timeout: 10000 });
  await host.waitForTimeout(800);
  ok(await host.evaluate(() => !!window.__S.b3d && !document.querySelector('#board3d').hidden && document.querySelector('#board').hasAttribute('hidden')), '3D board is the default view');
  const size = await host.evaluate(() => { const c = document.querySelector('#board3d'); return [c.clientWidth, c.clientHeight]; });
  ok(size[0] > 300 && size[1] > 300, `canvas has a real size ${size.join('x')}`);
  await host.screenshot({ path: `${SHOTS}/3d-start-${N}.png` });

  const byIdx = {}; for (const p of pages) byIdx[await p.evaluate(() => window.__S.view.you)] = p;
  // setup phase: click targets in 3D with the real mouse
  for (let step = 0; step < N * 4; step++) {
    const a = await host.evaluate(() => window.__S.view.active); const p = byIdx[a];
    const want = step % 2 === 0 ? 'vtx' : 'edge';
    await p.waitForFunction((w) => window.__S.b3d && window.__S.b3d.pickables.length > 0 && window.__S.b3d.pickables[0].userData.pick.type === w, want, { timeout: 5000 });
    const pick = await p.evaluate((s) => { const b = window.__S.b3d; const list = b.pickables.map((o) => o.userData.pick); const it = list[(s * 5) % list.length]; return { it, pos: b.screenPos(it.type, it.id) }; }, step);
    pick.pos.x += 2.5; pick.pos.y += 2;
    await p.mouse.move(pick.pos.x, pick.pos.y);
    const dbg = await p.evaluate((pp) => ({ el: (document.elementFromPoint(pp.x, pp.y) || {}).id, hover: !!window.__S.b3d.hover, n: window.__S.b3d.pickables.length, pts: window.__S.b3d._pts.size, cam: [window.__S.b3d.az, window.__S.b3d.pol, window.__S.b3d.dist], hits: (() => { const b = window.__S.b3d; const r = b.canvas.getBoundingClientRect(); b.raycaster.setFromCamera(new THREE.Vector2(((pp.x - r.left) / r.width) * 2 - 1, -((pp.y - r.top) / r.height) * 2 + 1), b.camera); return b.raycaster.intersectObjects(b.pickables, false).map((h) => h.object.userData.pick.id); })(), active: window.__S.view.active, you: window.__S.view.you }), pick.pos);
    await p.mouse.click(pick.pos.x, pick.pos.y);
    await host.waitForFunction((s) => { const v = window.__S.view; return v.setup.idx * 2 + (v.setup.step === 'road' ? 1 : 0) > s || v.phase === 'play'; }, step, { timeout: 5000 }).catch(() => { errors.push(`click at step ${step} (${pick.it.type} ${pick.it.id}) did not register ` + JSON.stringify({ dbg, pos: pick.pos })); });
    if (errors.length) {
      const diag = await p.evaluate((vid) => {
        const b = window.__S.b3d, THREE_ = window.THREE; const out = { selfFail: [], total: 0 };
        const r = b.canvas.getBoundingClientRect();
        b.pickables.forEach((o) => {
          const pk = o.userData.pick; const sp = b.screenPos(pk.type, pk.id);
          b.raycaster.setFromCamera(new THREE_.Vector2(((sp.x - r.left) / r.width) * 2 - 1, -((sp.y - r.top) / r.height) * 2 + 1), b.camera);
          const hits = b.raycaster.intersectObjects(b.pickables, false).map((h) => h.object.userData.pick.id);
          out.total++; if (!hits.includes(pk.id)) out.selfFail.push({ id: pk.id, sp, wp: o.position.toArray().map((x) => +x.toFixed(2)), mw: o.matrixWorld.elements.slice(12, 15).map((x) => +x.toFixed(2)), scale: o.scale.toArray() });
        });
        const o41 = b.pickables.find((o) => o.userData.pick.id === vid);
        out.o41 = { parent: !!o41.parent, visible: o41.visible, layers: o41.layers.mask, geo: o41.geometry.type, bs: o41.geometry.boundingSphere && o41.geometry.boundingSphere.radius };
        return out;
      }, pick.it.id);
      console.log('DIAG', JSON.stringify(diag));
      break;
    }
  }
  console.log('SETUP ERRORS:', JSON.stringify(errors), JSON.stringify(await host.evaluate(() => window.__S.view.setup)));
  ok(errors.length === 0 && (await host.evaluate(() => window.__S.view.phase)) === 'play', 'setup completed using only mouse clicks on the 3D board');
  await host.waitForTimeout(900);
  await host.screenshot({ path: `${SHOTS}/3d-play-${N}.png` });
  ok(await host.evaluate(() => window.__S.b3d.pieces.size) === N * 4, `3D scene shows ${N * 4} placed pieces`);

  // camera: drag to rotate, wheel to zoom, buttons
  await host.bringToFront(); await host.waitForTimeout(300);
  const box = await host.evaluate(() => { const r = document.querySelector('#board3d').getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; });
  const az0 = await host.evaluate(() => window.__S.b3d.az);
  await host.mouse.move(box.x, box.y); await host.mouse.down(); await host.mouse.move(box.x + 200, box.y + 40, { steps: 8 }); await host.mouse.up();
  ok(Math.abs((await host.evaluate(() => window.__S.b3d.az)) - az0) > 0.5, 'dragging rotates the camera');
  await host.waitForTimeout(300);
  await host.screenshot({ path: `${SHOTS}/3d-rotated-${N}.png` });
  const d0 = await host.evaluate(() => window.__S.b3d.distT);
  await host.mouse.wheel(0, -400); await host.waitForTimeout(200);
  ok((await host.evaluate(() => window.__S.b3d.distT)) < d0, 'scroll wheel zooms in');
  await host.click('[data-do=viewReset]'); await host.waitForTimeout(900);
  ok(Math.abs(await host.evaluate(() => window.__S.b3d.az)) < 0.01, 'reset view returns the camera');

  // toggle to 2D and back
  await host.click('#viewToggle');
  ok(await host.evaluate(() => document.querySelector('#board3d').hidden && !document.querySelector('#board').hidden && document.querySelectorAll('#board polygon.hex').length > 0), 'toggle to flat 2D board works');
  await host.click('#viewToggle'); await host.waitForTimeout(400);
  ok(await host.evaluate(() => !document.querySelector('#board3d').hidden), 'and back to 3D');

  // robber move + production flash path rendered without errors: force a 7 on the active player
  const a = await host.evaluate(() => window.__S.view.active); const P = byIdx[a];
  await host.evaluate(() => { const orig = Math.random; const q = [0.4, 0.5]; Math.random = () => (q.length ? q.shift() : orig()); });
  await P.click('[data-do=roll]');
  await host.waitForFunction(() => window.__S.view.pending, null, { timeout: 5000 });
  for (let k = 0; k < 4 && (await host.evaluate(() => window.__S.view.pending && window.__S.view.pending.type === 'discard')); k++) { await host.evaluate(() => { const g = window.__S.net.game; Object.keys(g.pending.need).forEach((i) => g.autoResolve(+i)); window.__S.net.sendAllState(); }); await host.waitForTimeout(200); }
  if (await host.evaluate(() => window.__S.view.pending && window.__S.view.pending.type === 'robber')) {
    await P.waitForFunction(() => window.__S.b3d.pickables.some((o) => o.userData.pick.type === 'hex'));
    const hp = await P.evaluate(() => { const b = window.__S.b3d; const h = b.pickables.map((o) => o.userData.pick).filter((x) => x.type === 'hex')[7]; const q = b.screenPos('hex', h.id); return { x: q.x + 3, y: q.y + 4 }; });
    await P.screenshot({ path: `${SHOTS}/3d-robber-pick.png` });
    await P.mouse.click(hp.x, hp.y);
    await host.waitForFunction(() => !window.__S.view.pending || window.__S.view.pending.type !== 'robber', null, { timeout: 5000 });
    ok(true, 'robber moved by clicking a 3D tile');
    await host.waitForTimeout(400);
    const sb = await P.$('.modal [data-do=steal]'); if (sb) await sb.click();
    await host.waitForTimeout(900);
    await P.screenshot({ path: `${SHOTS}/3d-after-robber.png` });
  }
  console.log(errors.length ? 'ERRORS:\n' + errors.join('\n') : 'NO BROWSER ERRORS');
  await browser.close(); process.exit(errors.length ? 1 : 0);
})().catch((e) => { console.error('FAILED', e.message); process.exit(1); });
