// End-to-end: 3 real browser tabs (host + 2 guests) play through the actual UI.
const { chromium } = require('/opt/npm-tools/node_modules/playwright');
const path = require('path');
const fs = require('fs');
const ROOT = path.resolve(__dirname, '..');
const SHOTS = process.env.SHOTS || '/tmp/hexshots';
fs.mkdirSync(SHOTS, { recursive: true });

(async () => {
  const browser = await chromium.launch({ executablePath: '/opt/pw-browsers/chromium', args: ['--no-sandbox'] });
  const ctx = await browser.newContext({ viewport: { width: 1360, height: 900 } });
  const mock = fs.readFileSync(path.join(__dirname, 'mockpeer.js'), 'utf8');
  await ctx.addInitScript(mock);
  const errors = [];
  const open = async (label) => {
    const p = await ctx.newPage();
    p.on('pageerror', (e) => errors.push(label + ' pageerror: ' + e.message));
    p.on('console', (m) => { if (m.type() === 'error') errors.push(label + ' console: ' + m.text()); });
    await p.goto('file://' + ROOT + '/index.html');
    return p;
  };
  const host = await open('host');
  await host.fill('#nameInput', 'Hosty');
  await host.click('[data-do=create]');
  await host.waitForSelector('#lobby:not([hidden])');
  const code = await host.evaluate(() => window.__S.code);
  console.log('room code', code);
  const guests = [];
  for (const n of ['Bea', 'Cal']) {
    const g = await open(n);
    await g.fill('#nameInput', n);
    await g.fill('#codeInput', code);
    await g.click('[data-do=join]');
    await g.waitForFunction(() => window.__S.lobby && window.__S.lobby.members.length >= 2, null, { timeout: 8000 });
    guests.push(g);
  }
  await host.waitForFunction(() => window.__S.lobby.members.length === 3);
  console.log('lobby has 3 members');
  await host.screenshot({ path: SHOTS + '/1-lobby.png' });
  // a guest changes name & colour via UI
  await guests[0].fill('#myName', 'Beatrice');
  await guests[0].press('#myName', 'Enter');
  await host.waitForFunction(() => window.__S.lobby.members.some((m) => m.name === 'Beatrice'));
  await host.click('[data-do=start]');
  for (const p of [host, ...guests]) await p.waitForSelector('#game:not([hidden])', { timeout: 8000 });
  console.log('game started on all tabs');

  const pages = [host, ...guests];
  const state = (p) => p.evaluate(() => { const v = window.__S.view; return { you: v.you, active: v.active, phase: v.phase, mode: v.mode, rolled: v.rolled, pending: v.pending && v.pending.type, hints: v.hints && { s: (v.hints.settlements||[]).length, r: (v.hints.roads||[]).length } }; });
  const byIdx = {};
  for (const p of pages) byIdx[(await state(p)).you] = p;

  // setup phase through the real UI: click on highlighted spots
  for (let step = 0; step < 3 * 4; step++) {
    const any = await state(host);
    const p = byIdx[any.active];
    await p.waitForSelector('#board [data-do=vtx], #board [data-do=edge]', { timeout: 5000, state: 'attached' });
    const sel = (await p.$('#board [data-do=vtx]')) ? '#board [data-do=vtx]' : '#board [data-do=edge]';
    const els = await p.$$(sel);
    await els[Math.floor(els.length / 2)].dispatchEvent('click');
    await host.waitForFunction((s) => { const v = window.__S.view; return v.setup.idx * 2 + (v.setup.step === 'road' ? 1 : 0) > s || v.phase === 'play'; }, step, { timeout: 5000 });
    if (step === 3) await byIdx[0].screenshot({ path: SHOTS + '/2-setup.png' });
  }
  await host.waitForFunction(() => window.__S.view.phase === 'play');
  console.log('setup finished through the UI, now in play');

  // roll, build via UI buttons where possible, trade, end turn - for a few rounds
  let rollsSeen = 0;
  for (let t = 0; t < 8; t++) {
    const s = await state(host);
    const p = byIdx[s.active];
    await p.click('[data-do=roll]');
    await host.waitForFunction(() => window.__S.view.rolled);
    const st = await state(host);
    if (st.pending === 'discard') {
      // everyone with >7 discards through the modal
      for (const pg of pages) {
        if (await pg.$('[data-do=discard]')) {
          for (let k = 0; k < 20; k++) {
            if (await pg.$('[data-do=discard]:not([disabled])')) break;
            const plus = await pg.$$('.modal [data-do=step]:not([disabled])[data-d="1"]');
            if (!plus.length) break; await plus[0].click();
          }
          await pg.click('[data-do=discard]');
        }
      }
    }
    if ((await state(host)).pending === 'robber') {
      const hx = await p.$$('#board [data-do=hex]');
      await hx[3].dispatchEvent('click');
      await host.waitForFunction(() => !window.__S.view.pending || window.__S.view.pending.type !== 'robber');
      const sb = await p.$('[data-do=steal]'); if (sb) await sb.click();
    }
    rollsSeen++;
    await p.click('[data-do=endTurn]');
    await host.waitForFunction((a) => window.__S.view.active !== a || window.__S.view.phase === 'over', s.active, { timeout: 5000 });
  }
  console.log('played', rollsSeen, 'turns through the UI');
  await byIdx[0].screenshot({ path: SHOTS + '/3-game.png' });

  // chat from a guest shows up for host
  await guests[1].evaluate(() => document.querySelector('[data-do=tab][data-tab=chat]').click());
  await guests[1].fill('#chatFormGame input', 'hello from Cal');
  await guests[1].press('#chatFormGame input', 'Enter');
  await host.waitForFunction(() => window.__S.chat.some((c) => c.text === 'hello from Cal'));
  console.log('chat works');

  // guest refreshes and is put back in his seat with his hand intact
  const calIdx = (await state(guests[1])).you;
  const handBefore = await guests[1].evaluate(() => JSON.stringify(window.__S.view.hand));
  await guests[1].reload();
  await guests[1].waitForSelector('#game:not([hidden])', { timeout: 10000 });
  const after = await guests[1].evaluate(() => ({ you: window.__S.view.you, hand: JSON.stringify(window.__S.view.hand) }));
  console.log('guest reload -> same seat:', after.you === calIdx, 'same hand:', after.hand === handBefore);
  if (after.you !== calIdx || after.hand !== handBefore) errors.push('rejoin failed');

  // host refreshes: game must resume from saved state and guests reattach
  const snap = await host.evaluate(() => JSON.stringify({ t: window.__S.view.turnNumber, v: window.__S.view.vb }));
  await host.reload();
  await host.waitForSelector('#game:not([hidden])', { timeout: 15000 });
  await host.waitForFunction(() => window.__S.view && window.__S.view.conn && window.__S.view.conn.every(Boolean), null, { timeout: 15000 });
  const snap2 = await host.evaluate(() => JSON.stringify({ t: window.__S.view.turnNumber, v: window.__S.view.vb }));
  console.log('host reload -> game resumed identically:', snap === snap2, '| all players reconnected');
  if (snap !== snap2) errors.push('host resume mismatch');

  // a late joiner is refused once the game has started
  const late = await open('late');
  await late.fill('#nameInput', 'Late'); await late.fill('#codeInput', code); await late.click('[data-do=join]');
  await late.waitForFunction(() => /already started/.test(document.querySelector('#homeMsg').textContent), null, { timeout: 8000 });
  console.log('late joiner refused');

  console.log(errors.length ? 'ERRORS:\n' + errors.join('\n') : 'NO BROWSER ERRORS');
  await browser.close();
  process.exit(errors.length ? 1 : 0);
})().catch((e) => { console.error('E2E FAILED', e); process.exit(1); });
