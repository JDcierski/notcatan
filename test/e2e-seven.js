// Forces a 7: everybody with >7 cards must discard via the modal, then robber + steal modal, then play continues.
const { chromium } = require('/opt/npm-tools/node_modules/playwright');
const path = require('path'); const fs = require('fs');
const ROOT = path.resolve(__dirname, '..');
const SHOTS = process.env.SHOTS || '/tmp/hexshots'; fs.mkdirSync(SHOTS, { recursive: true });
const errors = []; const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) errors.push(m); };
(async () => {
  const browser = await chromium.launch({ executablePath: '/opt/pw-browsers/chromium', args: ['--no-sandbox'] });
  const ctx = await browser.newContext({ viewport: { width: 1360, height: 900 } });
  await ctx.addInitScript(fs.readFileSync(path.join(__dirname, 'mockpeer.js'), 'utf8'));
  const open = async (l) => { const p = await ctx.newPage(); p.on('pageerror', (e) => errors.push(l + ': ' + e.message)); p.on('console', (m) => m.type() === 'error' && errors.push(l + ' console: ' + m.text())); await p.goto('file://' + ROOT + '/index.html'); return p; };
  const host = await open('host');
  await host.fill('#nameInput', 'Host'); await host.click('[data-do=create]');
  await host.waitForSelector('#lobby:not([hidden])');
  const code = await host.evaluate(() => window.__S.code);
  const pages = [host];
  for (const n of ['A', 'B']) { const g = await open(n); await g.fill('#nameInput', n); await g.fill('#codeInput', code); await g.click('[data-do=join]'); await g.waitForFunction(() => window.__S.lobby && window.__S.lobby.members.length >= 2); pages.push(g); }
  await host.waitForFunction(() => window.__S.lobby.members.length === 3);
  await host.click('[data-do=start]');
  for (const p of pages) await p.waitForSelector('#game:not([hidden])');
  const byIdx = {}; for (const p of pages) byIdx[await p.evaluate(() => window.__S.view.you)] = p;
  for (let step = 0; step < 12; step++) {
    const a = await host.evaluate(() => window.__S.view.active); const p = byIdx[a];
    await p.waitForSelector('#board [data-do=vtx], #board [data-do=edge]', { state: 'attached' });
    const sel = (await p.$('#board [data-do=vtx]')) ? '#board [data-do=vtx]' : '#board [data-do=edge]';
    const els = await p.$$(sel); await els[(step * 3) % els.length].dispatchEvent('click');
    await host.waitForFunction((s) => { const v = window.__S.view; return v.setup.idx * 2 + (v.setup.step === 'road' ? 1 : 0) > s || v.phase === 'play'; }, step);
  }
  // 8 cards each (wait: 40 total each) so everyone must discard; force the dice to 3+4
  await host.evaluate(() => {
    const g = window.__S.net.game;
    g.players.forEach((p) => { p.hand = { wood: 8, brick: 8, sheep: 8, wheat: 8, ore: 8 }; });
    ['wood','brick','sheep','wheat','ore'].forEach((r) => (g.bank[r] = 40));
    const orig = Math.random; const q = [0.4, 0.5]; Math.random = () => (q.length ? q.shift() : orig());
    window.__total = () => g.players.reduce((t, p) => t + Object.values(p.hand).reduce((a, b) => a + b, 0), 0) + Object.values(g.bank).reduce((a, b) => a + b, 0);
    window.__t0 = window.__total();
    window.__S.net.sendAllState();
  });
  await host.waitForTimeout(300);
  const a = await host.evaluate(() => window.__S.view.active); const P = byIdx[a];
  await P.click('[data-do=roll]');
  await host.waitForFunction(() => window.__S.view.pending && window.__S.view.pending.type === 'discard');
  ok(true, 'a 7 was rolled and everyone is asked to discard');
  for (const pg of pages) {
    await pg.waitForSelector('.modal [data-do=discard]', { timeout: 5000 });
    const need = await pg.evaluate(() => window.__S.view.pending.need[window.__S.view.you]);
    ok(need === 20, `player must discard ${need} (half of 40)`);
    ok(await pg.$eval('[data-do=discard]', (b) => b.disabled), 'discard button disabled until exactly N chosen');
    for (let i = 0; i < need; i++) { const plus = await pg.$$('.modal [data-do=step]:not([disabled])[data-d="1"]'); await plus[i % plus.length].click(); }
    if (pg === P) await pg.screenshot({ path: SHOTS + '/discard.png' });
    await pg.click('[data-do=discard]');
  }
  await host.waitForFunction(() => window.__S.view.pending && window.__S.view.pending.type === 'robber');
  ok(true, 'after all discards the robber phase starts');
  const target = await host.evaluate((me) => { const v = window.__S.view, B = window.__S.board; for (const h of B.hexes) { if (h.id === v.robber) continue; const owners = new Set(h.verts.filter((vi) => v.vb[vi] && v.vb[vi].o !== me).map((vi) => v.vb[vi].o)); if (owners.size >= 1) return h.id; } return 0; }, a);
  await (await P.$(`#board .hexpick[data-id="${target}"]`)).dispatchEvent('click');
  await host.waitForTimeout(300);
  const sb = await P.$('.modal [data-do=steal]'); if (sb) { await sb.click(); }
  await host.waitForFunction(() => !window.__S.view.pending);
  const myHand = await P.evaluate(() => Object.values(window.__S.view.hand).reduce((a, b) => a + b, 0));
  ok(myHand === 21, `thief holds 21 cards after stealing (got ${myHand})`);
  const same = await host.evaluate(() => window.__total() === window.__t0);
  ok(same, 'card total (hands + bank) conserved through discard & steal');
  await P.waitForSelector('[data-do=endTurn]:not([disabled])'); ok(true, 'turn continues normally afterwards');
  console.log(errors.length ? 'ERRORS:\n' + errors.join('\n') : 'NO BROWSER ERRORS');
  await browser.close(); process.exit(errors.length ? 1 : 0);
})().catch((e) => { console.error('FAILED', e.message); process.exit(1); });
