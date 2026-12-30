// Bot-played games: checks rules engine invariants at many player counts.
const { Game, RES, LIMITS } = require('../game.js');
const pick = (a) => a[Math.floor(Math.random() * a.length)];
const COLORS = ['red','blue','orange','white','green','brown','purple','teal','pink','gray','gold','black'];

function totalCards(g) {
  let t = 0;
  RES.forEach((r) => { t += g.bank[r]; g.players.forEach((p) => (t += p.hand[r])); });
  return t;
}
function check(g, expectTotal) {
  if (totalCards(g) !== expectTotal) throw new Error('card conservation broken ' + totalCards(g) + ' vs ' + expectTotal);
  g.players.forEach((p, i) => {
    RES.forEach((r) => { if (p.hand[r] < 0 || g.bank[r] < 0) throw new Error('negative cards'); });
    if (p.roads.length > LIMITS.road || p.settlements.length > LIMITS.settlement || p.cities.length > LIMITS.city) throw new Error('piece limit');
    p.roads.forEach((e) => { if (g.er[e] !== i) throw new Error('road owner mismatch'); });
    [...p.settlements, ...p.cities].forEach((v) => { if (!g.vb[v] || g.vb[v].o !== i) throw new Error('building mismatch'); });
  });
  g.board.vertices.forEach((V) => { if (g.vb[V.id]) V.adj.forEach((w) => { if (g.vb[w]) throw new Error('distance rule violated'); }); });
}

function play(n, opts) {
  const infos = Array.from({ length: n }, (_, i) => ({ id: 'p' + i, name: 'P' + i, color: COLORS[i % COLORS.length] }));
  const g = new Game(infos, opts);
  const expect = totalCards(g);
  let steps = 0, rejected = 0;
  const A = (pi, a, p) => { const r = g.act(pi, a, p); if (r.error) rejected++; check(g, expect); return r; };
  while (g.phase !== 'over' && steps++ < 60000) {
    if (g.pending && g.pending.type === 'discard') {
      for (const k of Object.keys(g.pending.need)) {
        const i = +k; const need = g.pending.need[k]; const cards = {};
        let left = need; const h = { ...g.players[i].hand };
        while (left > 0) { const r = pick(RES.filter((x) => h[x] > 0)); h[r]--; cards[r] = (cards[r] || 0) + 1; left--; }
        const r = A(i, 'discard', { cards }); if (r.error) throw new Error('discard rejected: ' + r.error);
      }
      continue;
    }
    const pi = g.active, P = g.players[pi], hint = g.hints(pi) || {};
    if (g.phase === 'setup') {
      let r;
      if (g.setupStep === 'settlement') r = A(pi, 'placeSettlement', { v: pick(hint.settlements) });
      else r = A(pi, 'placeRoad', { e: pick(hint.roads) });
      if (r.error) throw new Error('setup move rejected: ' + r.error);
      continue;
    }
    if (g.pending) {
      let r;
      if (g.pending.type === 'robber') r = A(pi, 'moveRobber', { hex: pick(hint.hexes) });
      else if (g.pending.type === 'steal') r = A(pi, 'steal', { target: pick(g.pending.candidates) });
      else if (g.pending.type === 'freeroad') r = hint.roads.length ? A(pi, 'placeRoad', { e: pick(hint.roads) }) : A(pi, 'skipRoad');
      if (r && r.error) throw new Error('pending move rejected: ' + r.error);
      continue;
    }
    if (g.mode === 'play' && !g.rolled) {
      if (P.dev.some((d) => d.type === 'knight' && d.bought < g.turnNumber) && Math.random() < 0.3 && !g.devPlayed) { A(pi, 'playKnight'); continue; }
      const r = A(pi, 'roll'); if (r.error) throw new Error(r.error); continue;
    }
    for (let t = 0; t < 6 && g.phase !== 'over' && !g.pending; t++) {
      const roll = Math.random();
      if (roll < 0.25 && hint.cities && hint.cities.length) A(pi, 'upgradeCity', { v: pick(g.hints(pi).cities || [0]) });
      else if (roll < 0.5) { const h = g.hints(pi); if (h.settlements && h.settlements.length) A(pi, 'placeSettlement', { v: pick(h.settlements) }); }
      else if (roll < 0.7) { const h = g.hints(pi); if (h.roads && h.roads.length) A(pi, 'placeRoad', { e: pick(h.roads) }); }
      else if (roll < 0.8) A(pi, 'buyDev');
      else if (roll < 0.85) { const types = ['playKnight','playRoadBuilding']; A(pi, pick(types)); }
      else if (roll < 0.9) A(pi, 'playPlenty', { r1: pick(RES), r2: pick(RES) });
      else if (roll < 0.93) A(pi, 'playMonopoly', { res: pick(RES) });
      else if (roll < 0.97) { const give = pick(RES), get = pick(RES); A(pi, 'bankTrade', { give, get }); }
      else {
        const o = (pi + 1) % n; const give = {}, get = {};
        const gr = pick(RES), rr = pick(RES.filter((x) => x !== gr)); give[gr] = 1; get[rr] = 1;
        const r = A(pi, 'proposeTrade', { give, get });
        if (!r.error) { A(o, 'respondTrade', { accept: true }); A(pi, 'confirmTrade', { with: o }); A(pi, 'cancelTrade'); }
      }
      if (g.pending && g.pending.type === 'freeroad') break;
    }
    if (g.pending || g.phase === 'over') continue;
    const r = A(pi, 'endTurn'); if (r.error) throw new Error('endTurn rejected: ' + r.error);
  }
  if (g.phase !== 'over') { const v = g.view(0); if (v.players[1].hand !== undefined && n > 1) throw new Error('hand leaked'); }
  const g3 = new Game(infos, opts);
  for (let k = 0; k < 400 && g3.phase !== 'over'; k++) {
    const who = g3.pending && g3.pending.type === 'discard' ? +Object.keys(g3.pending.need)[0] : g3.active;
    if (!g3.autoResolve(who)) throw new Error('autoResolve failed');
  }
  if (g3.turnNumber < 2 && g3.phase !== 'over') throw new Error('autoResolve made no progress');
  const g2 = Game.restore(JSON.parse(JSON.stringify(g)));
  if (JSON.stringify(g2.view(0)) !== JSON.stringify(g.view(0))) throw new Error('restore mismatch');
  return { over: g.phase === 'over', turns: g.turnNumber, hexes: g.board.hexes.length, ports: g.board.ports.length, rejected, steps };
}

const counts = process.argv[2] ? [+process.argv[2]] : [2, 3, 4, 5, 6, 7, 8, 10, 12];
for (const n of counts) {
  const out = [];
  for (let k = 0; k < 6; k++) out.push(play(n, k % 2 ? { vp: 10 } : { vp: 8, sbp: n >= 5 }));
  const fin = out.filter((o) => o.over).length;
  console.log(`n=${n} hexes=${out[0].hexes} ports=${out[0].ports} finished=${fin}/6 avgTurns=${Math.round(out.reduce((a, o) => a + o.turns, 0) / out.length)}`);
}
console.log('ALL OK');
