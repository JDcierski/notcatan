// Parametrised: N real tabs. Plays setup through the UI, then checks board size, SBP and renders screenshots.
const { chromium } = require('/opt/npm-tools/node_modules/playwright');
const path = require('path'); const fs = require('fs');
const ROOT = path.resolve(__dirname, '..');
const N = +process.argv[2] || 5;
const SHOTS = process.env.SHOTS || '/tmp/hexshots'; fs.mkdirSync(SHOTS, { recursive: true });
(async () => {
  const browser = await chromium.launch({ executablePath: '/opt/pw-browsers/chromium', args: ['--no-sandbox'] });
  const ctx = await browser.newContext({ viewport: { width: 1360, height: 900 } });
  await ctx.addInitScript(fs.readFileSync(path.join(__dirname, 'mockpeer.js'), 'utf8'));
  const errors = [];
  const open = async (l) => { const p = await ctx.newPage(); p.on('pageerror', (e) => errors.push(l + ': ' + e.message)); p.on('console', (m) => m.type() === 'error' && errors.push(l + ' console: ' + m.text())); await p.goto('file://' + ROOT + '/index.html'); return p; };
  const host = await open('host');
  await host.fill('#nameInput', 'Host'); await host.click('[data-do=create]');
  await host.waitForSelector('#lobby:not([hidden])');
  const code = await host.evaluate(() => window.__S.code);
  const pages = [host];
  for (let i = 1; i < N; i++) {
    const g = await open('g' + i);
    await g.fill('#nameInput', 'P' + i); await g.fill('#codeInput', code); await g.click('[data-do=join]');
    await g.waitForFunction(() => window.__S.lobby && window.__S.lobby.members.length >= 2, null, { timeout: 8000 });
    pages.push(g);
  }
  await host.waitForFunction((n) => window.__S.lobby.members.length === n, N);
  const note = await host.textContent('#boardNote');
  console.log('lobby note:', note.replace(/\s+/g, ' ').trim());
  await host.screenshot({ path: `${SHOTS}/lobby-${N}.png` });
  await host.click('[data-do=start]');
  for (const p of pages) await p.waitForSelector('#game:not([hidden])', { timeout: 10000 });
  const hexes = await host.evaluate(() => window.__S.board.hexes.length);
  const ports = await host.evaluate(() => window.__S.board.ports.length);
  console.log(`N=${N}: ${hexes} hexes, ${ports} harbours, SBP=${await host.evaluate(() => window.__S.view.opts.sbp)}`);
  const byIdx = {}; for (const p of pages) byIdx[await p.evaluate(() => window.__S.view.you)] = p;
  const total = N * 4;
  for (let step = 0; step < total; step++) {
    const a = await host.evaluate(() => window.__S.view.active);
    const p = byIdx[a];
    await p.waitForSelector('#board [data-do=vtx], #board [data-do=edge]', { state: 'attached', timeout: 5000 });
    const sel = (await p.$('#board [data-do=vtx]')) ? '#board [data-do=vtx]' : '#board [data-do=edge]';
    const els = await p.$$(sel);
    await els[(step * 7) % els.length].dispatchEvent('click');
    await host.waitForFunction((s) => { const v = window.__S.view; return v.setup.idx * 2 + (v.setup.step === 'road' ? 1 : 0) > s || v.phase === 'play'; }, step, { timeout: 5000 });
  }
  await host.waitForFunction(() => window.__S.view.phase === 'play');
  console.log('setup complete via UI');
  await host.screenshot({ path: `${SHOTS}/game-${N}.png` });
  // one full round: check the Special Building Phase for 5+ players
  const first = await host.evaluate(() => window.__S.view.active);
  await byIdx[first].click('[data-do=roll]');
  await host.waitForFunction(() => window.__S.view.rolled);
  // clear any 7 consequences quickly by letting the host skip logic handle: use bot-style resolution
  for (let k = 0; k < 6; k++) {
    const pend = await host.evaluate(() => window.__S.view.pending && window.__S.view.pending.type);
    if (!pend) break;
    await host.evaluate(() => window.__S.net.game.autoResolve(window.__S.net.game.active)); // test shortcut only
    await host.evaluate(() => window.__S.net.sendAllState());
    await host.waitForTimeout(150);
  }
  const pend2 = await host.evaluate(() => window.__S.view.pending && window.__S.view.pending.type);
  if (pend2 === 'discard') { console.log('(a 7 with discards happened; skipping SBP check this run)'); }
  else {
    await byIdx[first].click('[data-do=endTurn]');
    await host.waitForFunction(() => true);
    await host.waitForTimeout(300);
    const m = await host.evaluate(() => ({ mode: window.__S.view.mode, active: window.__S.view.active, status: document.querySelector('#status').textContent }));
    console.log('after end turn ->', m.mode, '|', m.status);
    if (N >= 5 && m.mode !== 'sbp') errors.push('expected special build phase');
    if (N < 5 && m.mode !== 'play') errors.push('unexpected special build phase');
    if (N >= 5) {
      // everyone else gets exactly one SBP turn and then the next player rolls
      let seen = 0;
      while ((await host.evaluate(() => window.__S.view.mode)) === 'sbp') {
        const a = await host.evaluate(() => window.__S.view.active);
        await byIdx[a].click('[data-do=endTurn]'); seen++;
        await host.waitForTimeout(120);
        if (seen > N) { errors.push('SBP did not terminate'); break; }
      }
      console.log('special build phase turns:', seen, '(expected', N - 1 + ')');
      if (seen !== N - 1) errors.push('wrong SBP count');
    }
  }
  if (N === 5) {
    // trade panel + mobile snapshots
    const a = await host.evaluate(() => window.__S.view.active);
    const p = byIdx[a];
    await p.click('[data-do=roll]');
    await p.waitForFunction(() => window.__S.view.rolled);
    const pend = await p.evaluate(() => window.__S.view.pending);
    if (!pend) {
      await p.click('[data-do=toggleTrade]');
      await p.screenshot({ path: `${SHOTS}/trade-${N}.png` });
    }
    await p.setViewportSize({ width: 390, height: 844 });
    await p.waitForTimeout(200);
    await p.screenshot({ path: `${SHOTS}/mobile-${N}.png`, fullPage: true });
  }
  console.log(errors.length ? 'ERRORS:\n' + errors.join('\n') : 'NO BROWSER ERRORS');
  await browser.close(); process.exit(errors.length ? 1 : 0);
})().catch((e) => { console.error('FAILED', e); process.exit(1); });
