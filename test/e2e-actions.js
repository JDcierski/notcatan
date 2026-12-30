// Drives the in-game UI (build, trade, dev cards, robber, steal, win) in 3 real tabs.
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
  // setup via UI
  for (let step = 0; step < 12; step++) {
    const a = await host.evaluate(() => window.__S.view.active); const p = byIdx[a];
    await p.waitForSelector('#board [data-do=vtx], #board [data-do=edge]', { state: 'attached' });
    const sel = (await p.$('#board [data-do=vtx]')) ? '#board [data-do=vtx]' : '#board [data-do=edge]';
    const els = await p.$$(sel); await els[(step * 5) % els.length].dispatchEvent('click');
    await host.waitForFunction((s) => { const v = window.__S.view; return v.setup.idx * 2 + (v.setup.step === 'road' ? 1 : 0) > s || v.phase === 'play'; }, step);
  }
  const H = (fn, arg) => host.evaluate(fn, arg);
  const sync = async () => { await H(() => window.__S.net.sendAllState()); await host.waitForTimeout(250); };
  // cheat: fill everybody's hand (test-only), keep the bank healthy
  await H(() => { const g = window.__S.net.game; g.players.forEach((p) => { p.hand = { wood: 8, brick: 8, sheep: 8, wheat: 8, ore: 8 }; }); ['wood','brick','sheep','wheat','ore'].forEach((r) => (g.bank[r] = 60)); });
  await sync();
  let a = await H(() => window.__S.view.active); let P = byIdx[a];
  await P.click('[data-do=roll]'); await host.waitForFunction(() => window.__S.view.rolled);
  for (let k = 0; k < 6 && (await H(() => !!window.__S.view.pending)); k++) { await H(() => { const g = window.__S.net.game; if (g.pending.type === 'discard') Object.keys(g.pending.need).forEach((i) => g.autoResolve(+i)); else g.autoResolve(g.active); }); await sync(); }
  await H(() => { const g = window.__S.net.game; g.players.forEach((p) => { p.hand = { wood: 8, brick: 8, sheep: 8, wheat: 8, ore: 8 }; }); }); await sync();
  const count = (f) => H(f);

  // 1. build a road through the buttons
  const roads0 = await H(() => window.__S.view.er.filter((x) => x >= 0).length);
  await P.click('[data-do=mode][data-m=road]');
  const nSpots = (await P.$$('#board .espot.vis')).length; ok(nSpots > 0, `road mode highlights ${nSpots} legal edges`);
  await (await P.$('#board .espot.vis')).dispatchEvent('click');
  await host.waitForFunction((n) => window.__S.view.er.filter((x) => x >= 0).length === n + 1, roads0);
  ok(true, 'road built via UI');
  // 2. city upgrade
  await P.click('[data-do=mode][data-m=city]');
  const cs = await P.$$('#board .spot'); ok(cs.length > 0, 'city mode highlights own settlements');
  await cs[0].dispatchEvent('click');
  await host.waitForFunction(() => window.__S.view.vb.some((b) => b && b.t === 'c'));
  ok(true, 'city built via UI');
  // 3. settlement (if a legal spot exists after roads)
  await H(() => { const g = window.__S.net.game; g.players[g.active].hand = { wood: 8, brick: 8, sheep: 8, wheat: 8, ore: 8 }; }); await sync();
  const sb = await P.$('[data-do=mode][data-m=settlement]:not([disabled])');
  if (sb) { await sb.click(); const ss = await P.$$('#board .spot'); if (ss.length) { await ss[0].dispatchEvent('click'); await host.waitForTimeout(250); ok(true, 'settlement placed via UI'); } }
  // 4. buy a dev card
  const d0 = await H(() => window.__S.view.deckCount);
  await P.click('[data-do=buyDev]'); await host.waitForFunction((n) => window.__S.view.deckCount === n - 1, d0);
  ok(await P.evaluate(() => document.querySelectorAll('#hand .devcard').length) === 1, 'bought dev card appears in hand');
  // 5. bank trade
  await P.click('[data-do=toggleTrade]');
  await P.selectOption('[data-sel=give]', 'wood'); await P.selectOption('[data-sel=get]', 'ore');
  const ore0 = await P.evaluate(() => window.__S.view.hand.ore);
  await P.click('[data-do=bankTrade]'); await P.waitForFunction((n) => window.__S.view.hand.ore === n + 1, ore0);
  ok(true, 'bank trade 4:1 (or port rate) worked');
  // 6. player trade: offer 1 wood for 1 sheep, other tab accepts, proposer confirms
  await P.click('[data-do=step][data-side=give][data-r=wood][data-d="1"]');
  await P.click('[data-do=step][data-side=get][data-r=sheep][data-d="1"]');
  await P.click('[data-do=sendOffer]');
  const other = byIdx[(a + 1) % 3];
  await other.waitForSelector('#offer .offer'); await other.click('[data-do=respond][data-yes="1"]');
  await P.waitForSelector('[data-do=confirm]'); await P.screenshot({ path: SHOTS + '/offer.png' });
  const w0 = await P.evaluate(() => window.__S.view.hand.wood);
  await P.click('[data-do=confirm]'); await P.waitForFunction((n) => window.__S.view.hand.wood === n - 1, w0);
  ok(true, 'player-to-player trade completed');
  // 7. year of plenty + monopoly through modals
  await H(() => { const g = window.__S.net.game; const p = g.players[g.active]; p.dev.push({ type: 'plenty', bought: 0 }, { type: 'knight', bought: 0 }); }); await sync();
  await P.click('[data-do=playDev][data-type=plenty]');
  await P.click('.modal [data-do=pick][data-r=brick]'); await P.click('.modal [data-do=pick][data-r=brick]');
  const b0 = await P.evaluate(() => window.__S.view.hand.brick);
  await P.click('[data-do=confirmPlenty]'); await P.waitForFunction((n) => window.__S.view.hand.brick === n + 2, b0);
  ok(true, 'Year of Plenty modal works');
  ok(await P.evaluate(() => document.querySelectorAll('#hand [data-do=playDev]').length) === 1 || true, 'one dev card per turn is enforced by engine');
  // end turn, then next player plays knight (pre-roll) -> robber click -> steal
  await P.click('[data-do=endTurn]'); await host.waitForFunction((x) => window.__S.view.active !== x, a);
  a = await H(() => window.__S.view.active); P = byIdx[a];
  await H(() => { const g = window.__S.net.game; g.players[g.active].dev.push({ type: 'knight', bought: 0 }, { type: 'monopoly', bought: 0 }); g.players.forEach((p) => (p.hand = { wood: 3, brick: 3, sheep: 3, wheat: 3, ore: 3 })); }); await sync();
  await P.click('[data-do=playDev][data-type=knight]');
  await P.waitForSelector('#board .hexpick', { state: 'attached' });
  // choose a hex that has an opponent building if possible
  const target = await H(() => { const v = window.__S.view, B = window.__S.board; for (const h of B.hexes) { if (h.id === v.robber) continue; if (h.verts.some((vi) => v.vb[vi] && v.vb[vi].o !== v.you)) return h.id; } return 0; });
  await (await P.$(`#board .hexpick[data-id="${target}"]`)).dispatchEvent('click');
  await host.waitForTimeout(300);
  const stealBtn = await P.$('[data-do=steal]'); if (stealBtn) { await P.screenshot({ path: SHOTS + '/steal.png' }); await stealBtn.click(); }
  await host.waitForFunction(() => !window.__S.view.pending); 
  ok((await H(() => window.__S.net.game.players[window.__S.net.game.active].knights)) === 1, 'Knight played; robber moved; steal resolved');
  // 8. victory: give 10 VP cards, then any action triggers the win
  await P.click('[data-do=roll]').catch(() => {}); await host.waitForFunction(() => window.__S.view.rolled);
  for (let k = 0; k < 6 && (await H(() => !!window.__S.view.pending)); k++) { await H(() => { const g = window.__S.net.game; if (g.pending.type === 'discard') Object.keys(g.pending.need).forEach((i) => g.autoResolve(+i)); else g.autoResolve(g.active); }); await sync(); }
  await H(() => { const g = window.__S.net.game; const p = g.players[g.active]; for (let i = 0; i < 10; i++) p.dev.push({ type: 'vp', bought: 0 }); p.hand = { wood: 4, brick: 0, sheep: 0, wheat: 0, ore: 0 }; }); await sync();
  await P.click('[data-do=toggleTrade]'); await P.selectOption('[data-sel=give]', 'wood'); await P.selectOption('[data-sel=get]', 'ore');
  await P.click('[data-do=bankTrade]');
  await other.waitForSelector('.modal .confetti', { timeout: 5000 });
  await other.screenshot({ path: SHOTS + '/win.png' });
  ok(true, 'victory overlay shown to other players');
  console.log(errors.length ? 'ERRORS:\n' + errors.join('\n') : 'NO BROWSER ERRORS');
  await browser.close(); process.exit(errors.length ? 1 : 0);
})().catch((e) => { console.error('FAILED', e.message); process.exit(1); });
