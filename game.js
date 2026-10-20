'use strict';
/*
 * Hexlands game engine (authoritative; runs in the host's browser or in Node).
 * Implements the standard 3-4 player rules, the 5-6 player extension
 * (bigger board, bigger decks/bank, special build phase) and keeps scaling
 * the board for 7+ players.
 */

const RES = ['wood', 'brick', 'sheep', 'wheat', 'ore'];
const COSTS = {
  road: { wood: 1, brick: 1 },
  settlement: { wood: 1, brick: 1, sheep: 1, wheat: 1 },
  city: { wheat: 2, ore: 3 },
  dev: { sheep: 1, wheat: 1, ore: 1 },
};
const LIMITS = { road: 15, settlement: 5, city: 4 };
const SQ3 = Math.sqrt(3);

class GameError extends Error {}
const bad = (m) => { throw new GameError(m); };
const shuffle = (a) => {
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
};
const emptyHand = () => ({ wood: 0, brick: 0, sheep: 0, wheat: 0, ore: 0 });
const handSize = (h) => RES.reduce((t, r) => t + (h[r] || 0), 0);
const die = () => 1 + Math.floor(Math.random() * 6);
const isRes = (r) => RES.includes(r);

/* ------------------------------------------------------------------ board */

// Rows of hexes for a given player count.
function rowsFor(n) {
  if (n <= 4) return [3, 4, 5, 4, 3]; // 19 hexes
  if (n <= 6) return [3, 4, 5, 6, 5, 4, 3]; // 30 hexes (5-6 player extension)
  let r = 3;
  while (3 * r * (r + 1) + 1 < 4.6 * n) r++;
  const rows = [];
  for (let i = -r; i <= r; i++) rows.push(2 * r + 1 - Math.abs(i));
  return rows;
}

const BASE_TOKENS = [2, 3, 3, 4, 4, 5, 5, 6, 6, 8, 8, 9, 9, 10, 10, 11, 11, 12];
const PACK = [2, 3, 4, 5, 6, 8, 9, 10, 11, 12];
const PACK_ORDER = [6, 8, 5, 9, 4, 10, 3, 11, 2, 12];
function tokensFor(k) {
  const t = BASE_TOKENS.slice();
  while (t.length + 10 <= k) t.push(...PACK);
  let i = 0;
  while (t.length < k) t.push(PACK_ORDER[i++ % 10]);
  return t.slice(0, k);
}

function resourcePool(total) {
  const deserts = Math.max(1, Math.round(total / 15));
  const rem = total - deserts;
  const base = Math.floor(rem / 5);
  const extra = rem % 5;
  const order = ['wood', 'sheep', 'wheat', 'brick', 'ore'];
  const pool = [];
  order.forEach((r, i) => {
    for (let k = 0; k < base + (i < extra ? 1 : 0); k++) pool.push(r);
  });
  for (let i = 0; i < deserts; i++) pool.push('desert');
  return pool;
}

function buildBoard(n) {
  const rows = rowsFor(n);
  const hexes = [];
  const vmap = new Map();
  const vertices = [];
  const emap = new Map();
  const edges = [];

  rows.forEach((len, ri) => {
    for (let c = 0; c < len; c++) {
      const cx = (c - (len - 1) / 2) * SQ3;
      const cy = (ri - (rows.length - 1) / 2) * 1.5;
      const hex = { id: hexes.length, x: cx, y: cy, res: null, num: null, verts: [], nb: [] };
      for (let i = 0; i < 6; i++) {
        const ang = ((60 * i - 30) * Math.PI) / 180;
        const x = cx + Math.cos(ang);
        const y = cy + Math.sin(ang);
        const key = Math.round(x * 100) + ',' + Math.round(y * 100);
        let vid = vmap.get(key);
        if (vid === undefined) {
          vid = vertices.length;
          vmap.set(key, vid);
          vertices.push({ id: vid, x, y, hexes: [], edges: [], adj: [], port: null });
        }
        hex.verts.push(vid);
        vertices[vid].hexes.push(hex.id);
      }
      for (let i = 0; i < 6; i++) {
        const a = hex.verts[i];
        const b = hex.verts[(i + 1) % 6];
        const k = a < b ? a + '-' + b : b + '-' + a;
        let e = emap.get(k);
        if (!e) {
          e = { id: edges.length, a, b, hexes: [] };
          emap.set(k, e);
          edges.push(e);
          vertices[a].edges.push(e.id);
          vertices[b].edges.push(e.id);
          vertices[a].adj.push(b);
          vertices[b].adj.push(a);
        }
        e.hexes.push(hex.id);
      }
      hexes.push(hex);
    }
  });
  for (const e of edges) {
    if (e.hexes.length === 2) {
      hexes[e.hexes[0]].nb.push(e.hexes[1]);
      hexes[e.hexes[1]].nb.push(e.hexes[0]);
    }
  }

  // resources + number tokens (no adjacent red numbers when possible)
  const pool = resourcePool(hexes.length);
  const toks = tokensFor(pool.filter((r) => r !== 'desert').length);
  const red = (h) => h.num === 6 || h.num === 8;
  for (let attempt = 0; attempt < 500; attempt++) {
    shuffle(pool);
    shuffle(toks);
    let ti = 0;
    hexes.forEach((h, i) => {
      h.res = pool[i];
      h.num = h.res === 'desert' ? null : toks[ti++];
    });
    if (!hexes.some((h) => red(h) && h.nb.some((j) => red(hexes[j])))) break;
  }

  // harbours: walk the coastline and space them evenly
  const coast = edges.filter((e) => e.hexes.length === 1);
  const byV = new Map();
  coast.forEach((e) => {
    for (const v of [e.a, e.b]) {
      if (!byV.has(v)) byV.set(v, []);
      byV.get(v).push(e);
    }
  });
  const ring = [];
  const seen = new Set();
  let cur = coast[0];
  let v = cur.b;
  while (cur && !seen.has(cur.id)) {
    seen.add(cur.id);
    ring.push(cur);
    const next = (byV.get(v) || []).find((e) => e !== cur && !seen.has(e.id));
    if (!next) break;
    v = next.a === v ? next.b : next.a;
    cur = next;
  }
  const pc = Math.max(3, Math.round(ring.length / 3.4));
  const generic = Math.round((pc * 4) / 9);
  const types = [];
  for (let i = 0; i < generic; i++) types.push('any');
  const resOrder = shuffle(RES.slice());
  for (let i = 0; i < pc - generic; i++) types.push(resOrder[i % 5]);
  shuffle(types);
  const ports = [];
  for (let i = 0; i < pc; i++) {
    const e = ring[Math.floor((i * ring.length) / pc)];
    vertices[e.a].port = types[i];
    vertices[e.b].port = types[i];
    ports.push({ edge: e.id, a: e.a, b: e.b, type: types[i] });
  }
  return { rows, hexes, vertices, edges, ports };
}

function makeDeck(hexCount) {
  const total = 25 + Math.round(((hexCount - 19) * 9) / 11);
  const k = 2 + Math.round((hexCount - 19) / 11);
  const vp = 5;
  const knights = total - vp - 3 * k;
  const deck = [];
  const add = (t, n) => { for (let i = 0; i < n; i++) deck.push(t); };
  add('knight', knights);
  add('vp', vp);
  add('roadbuilding', k);
  add('plenty', k);
  add('monopoly', k);
  return shuffle(deck);
}

/* ------------------------------------------------------------------- game */

class Game {
  constructor(infos, opts = {}) {
    this.n = infos.length;
    this.opts = {
      vp: Math.max(3, Math.min(30, opts.vp || 10)),
      sbp: opts.sbp === null || opts.sbp === undefined ? this.n >= 5 : !!opts.sbp,
    };
    this.board = buildBoard(this.n);
    const B = this.board;
    this.vb = B.vertices.map(() => null); // {o: owner, t: 's'|'c'}
    this.er = B.edges.map(() => -1); // owner of road or -1
    this.robber = B.hexes.findIndex((h) => h.res === 'desert');
    this.players = infos.map((p, i) => ({
      idx: i, id: p.id, name: p.name, color: p.color,
      hand: emptyHand(), dev: [], knights: 0,
      roads: [], settlements: [], cities: [], roadLen: 0,
    }));
    const bankEach = Math.round(19 + ((B.hexes.length - 19) * 5) / 11);
    this.bank = {};
    RES.forEach((r) => (this.bank[r] = bankEach));
    this.initialBank = bankEach;
    this.deck = makeDeck(B.hexes.length);
    this.deckTotal = this.deck.length;

    this.phase = 'setup';
    this.mode = 'setup';
    this.setupSeq = [];
    for (let i = 0; i < this.n; i++) this.setupSeq.push(i);
    for (let i = this.n - 1; i >= 0; i--) this.setupSeq.push(i);
    this.setupIdx = 0;
    this.setupStep = 'settlement';
    this.lastSettlement = null;
    this.current = this.setupSeq[0];
    this.active = this.current;
    this.turnNumber = 0;
    this.dice = null;
    this.rolled = false;
    this.devPlayed = false;
    this.pending = null;
    this.trade = null;
    this.sbp = null;
    this.longestHolder = -1;
    this.armyHolder = -1;
    this.winner = -1;
    this.logs = [];
    this.log(`Game started: ${this.n} players, ${B.hexes.length} hexes, first to ${this.opts.vp} points.`);
    this.log(`${this.players[this.current].name} places first.`, this.current);
  }

  log(text, p = -1, extra = null) {
    const e = { t: text, p };
    if (extra) Object.assign(e, extra);
    this.logs.push(e);
    if (this.logs.length > 300) this.logs.shift();
  }

  /* ---- helpers ---- */
  vp(i, hidden = true) {
    const p = this.players[i];
    let v = p.settlements.length + 2 * p.cities.length;
    if (this.longestHolder === i) v += 2;
    if (this.armyHolder === i) v += 2;
    if (hidden) v += p.dev.filter((d) => d.type === 'vp').length;
    return v;
  }

  ratios(i) {
    const r = {};
    RES.forEach((x) => (r[x] = 4));
    const P = this.players[i];
    for (const v of [...P.settlements, ...P.cities]) {
      const port = this.board.vertices[v].port;
      if (!port) continue;
      if (port === 'any') RES.forEach((x) => (r[x] = Math.min(r[x], 3)));
      else r[port] = 2;
    }
    return r;
  }

  canPay(P, cost) {
    return Object.keys(cost).every((r) => P.hand[r] >= cost[r]);
  }
  pay(P, cost) {
    for (const r of Object.keys(cost)) { P.hand[r] -= cost[r]; this.bank[r] += cost[r]; }
  }

  settlementLegal(pi, v, setup) {
    if (this.vb[v]) return false;
    const V = this.board.vertices[v];
    for (const w of V.adj) if (this.vb[w]) return false;
    if (setup) return true;
    return V.edges.some((e) => this.er[e] === pi);
  }

  roadLegal(pi, e, setupV = null) {
    if (this.er[e] !== -1) return false;
    const E = this.board.edges[e];
    if (setupV !== null) return E.a === setupV || E.b === setupV;
    for (const v of [E.a, E.b]) {
      const b = this.vb[v];
      if (b) { if (b.o === pi) return true; continue; }
      if (this.board.vertices[v].edges.some((x) => x !== e && this.er[x] === pi)) return true;
    }
    return false;
  }

  legalSettlements(pi, setup) {
    const out = [];
    for (const V of this.board.vertices) if (this.settlementLegal(pi, V.id, setup)) out.push(V.id);
    return out;
  }
  legalRoads(pi, setupV = null) {
    const out = [];
    for (const E of this.board.edges) if (this.roadLegal(pi, E.id, setupV)) out.push(E.id);
    return out;
  }

  calcRoad(pi) {
    const mine = new Set(this.players[pi].roads);
    if (!mine.size) return 0;
    const B = this.board;
    let best = 0;
    const used = new Set();
    const dfs = (v, len) => {
      if (len > best) best = len;
      for (const eid of B.vertices[v].edges) {
        if (!mine.has(eid) || used.has(eid)) continue;
        const E = B.edges[eid];
        const w = E.a === v ? E.b : E.a;
        used.add(eid);
        const wb = this.vb[w];
        if (wb && wb.o !== pi) { if (len + 1 > best) best = len + 1; }
        else dfs(w, len + 1);
        used.delete(eid);
      }
    };
    const starts = new Set();
    for (const eid of mine) { starts.add(B.edges[eid].a); starts.add(B.edges[eid].b); }
    for (const s of starts) dfs(s, 0);
    return best;
  }

  updateLongest() {
    const lens = this.players.map((p, i) => (p.roadLen = this.calcRoad(i)));
    const max = Math.max(...lens);
    const h = this.longestHolder;
    if (max < 5) {
      if (h !== -1) this.log('Longest Road is no longer held by anyone.');
      this.longestHolder = -1;
      return;
    }
    const top = [];
    lens.forEach((l, i) => { if (l === max) top.push(i); });
    if (h !== -1 && top.includes(h)) return;
    if (top.length === 1) {
      this.longestHolder = top[0];
      this.log(`${this.players[top[0]].name} takes Longest Road (${max})!`, top[0]);
    } else {
      this.longestHolder = -1;
      if (h !== -1) this.log('Longest Road is tied - nobody holds it.');
    }
  }

  checkWin() {
    if (this.phase !== 'play') return;
    const w = this.active; // only the player whose (special) turn it is can win
    if (this.vp(w, true) >= this.opts.vp) {
      this.phase = 'over';
      this.winner = w;
      this.pending = null;
      this.trade = null;
      this.log(`${this.players[w].name} wins the game with ${this.vp(w, true)} points!`, w);
    }
  }

  /* ---- actions ---- */
  act(pi, a, p = {}) {
    try {
      this._act(pi, a, p || {});
      this.checkWin();
      return { ok: true };
    } catch (e) {
      if (e instanceof GameError) return { error: e.message };
      throw e;
    }
  }

  requireBuild() {
    if (this.phase !== 'play') bad('Not available right now');
    if (this.pending) bad('Finish the current action first');
    if (this.mode === 'play' && !this.rolled) bad('Roll the dice first');
  }

  _act(pi, a, p) {
    if (this.phase === 'over') bad('The game is over');
    if (a === 'discard') return this._discard(pi, p);
    if (a === 'respondTrade') return this._respondTrade(pi, p);
    if (pi !== this.active) bad("It's not your turn");
    switch (a) {
      case 'roll': return this._roll(pi);
      case 'moveRobber': return this._moveRobber(pi, p);
      case 'steal': return this._steal(pi, p);
      case 'placeSettlement': return this._placeSettlement(pi, p.v);
      case 'placeRoad': return this._placeRoad(pi, p.e);
      case 'skipRoad':
        if (!this.pending || this.pending.type !== 'freeroad') bad('Nothing to skip');
        this.pending = null;
        return;
      case 'upgradeCity': return this._city(pi, p.v);
      case 'buyDev': return this._buyDev(pi);
      case 'playKnight': return this._playKnight(pi);
      case 'playRoadBuilding': return this._playRoadBuilding(pi);
      case 'playPlenty': return this._playPlenty(pi, p);
      case 'playMonopoly': return this._playMonopoly(pi, p);
      case 'bankTrade': return this._bankTrade(pi, p);
      case 'proposeTrade': return this._proposeTrade(pi, p);
      case 'confirmTrade': return this._confirmTrade(pi, p);
      case 'cancelTrade':
        if (!this.trade) bad('No open trade');
        this.trade = null;
        return;
      case 'endTurn': return this._endTurn(pi);
      default: bad('Unknown action');
    }
  }

  _roll(pi) {
    if (this.phase !== 'play' || this.mode !== 'play') bad('You cannot roll now');
    if (this.rolled) bad('You already rolled');
    if (this.pending) bad('Finish the current action first');
    const d1 = die(), d2 = die(), total = d1 + d2;
    this.dice = [d1, d2];
    this.rolled = true;
    this.log(`${this.players[pi].name} rolled ${d1} + ${d2} = ${total}`, pi);
    if (total === 7) {
      const need = {};
      this.players.forEach((P, i) => {
        const s = handSize(P.hand);
        if (s > 7) need[i] = Math.floor(s / 2);
      });
      if (Object.keys(need).length) {
        this.pending = { type: 'discard', need };
        this.log('Players with more than 7 cards must discard half.');
      } else this.pending = { type: 'robber', by: pi };
    } else this._produce(total);
  }

  _produce(total) {
    const demand = {};
    for (const h of this.board.hexes) {
      if (h.num !== total || h.id === this.robber || h.res === 'desert') continue;
      for (const v of h.verts) {
        const b = this.vb[v];
        if (!b) continue;
        if (!demand[h.res]) demand[h.res] = {};
        demand[h.res][b.o] = (demand[h.res][b.o] || 0) + (b.t === 'c' ? 2 : 1);
      }
    }
    const gains = {};
    for (const r of Object.keys(demand)) {
      const who = Object.keys(demand[r]);
      const tot = who.reduce((t, i) => t + demand[r][i], 0);
      let give = null;
      if (this.bank[r] >= tot) give = demand[r];
      else if (who.length === 1 && this.bank[r] > 0) give = { [who[0]]: this.bank[r] };
      else this.log(`Not enough ${r} in the bank - nobody receives it.`);
      if (give) {
        for (const i of Object.keys(give)) {
          this.players[i].hand[r] += give[i];
          this.bank[r] -= give[i];
          if (!gains[i]) gains[i] = [];
          gains[i].push(`${give[i]} ${r}`);
        }
      }
    }
    const ks = Object.keys(gains);
    if (!ks.length) this.log('Nobody receives any resources.');
    for (const i of ks) this.log(`${this.players[i].name} receives ${gains[i].join(', ')}`, +i);
  }

  _discard(pi, p) {
    if (!this.pending || this.pending.type !== 'discard') bad('No discard needed');
    const need = this.pending.need[pi];
    if (!need) bad('You do not need to discard');
    const cards = p.cards || {};
    let total = 0;
    for (const r of Object.keys(cards)) {
      if (!isRes(r)) bad('Bad resource');
      const n = cards[r];
      if (!Number.isInteger(n) || n < 0) bad('Bad amount');
      if (n > this.players[pi].hand[r]) bad("You don't have those cards");
      total += n;
    }
    if (total !== need) bad(`You must discard exactly ${need} cards`);
    for (const r of Object.keys(cards)) {
      this.players[pi].hand[r] -= cards[r];
      this.bank[r] += cards[r];
    }
    delete this.pending.need[pi];
    this.log(`${this.players[pi].name} discarded ${need} cards`, pi);
    if (!Object.keys(this.pending.need).length) this.pending = { type: 'robber', by: this.current };
  }

  _moveRobber(pi, p) {
    if (!this.pending || this.pending.type !== 'robber' || this.pending.by !== pi) bad('You cannot move the robber now');
    const h = p.hex;
    if (!Number.isInteger(h) || h < 0 || h >= this.board.hexes.length) bad('Invalid hex');
    if (h === this.robber) bad('The robber must move to a different hex');
    this.robber = h;
    this.log(`${this.players[pi].name} moved the robber`, pi);
    const cands = [];
    for (const v of this.board.hexes[h].verts) {
      const b = this.vb[v];
      if (b && b.o !== pi && !cands.includes(b.o) && handSize(this.players[b.o].hand) > 0) cands.push(b.o);
    }
    if (!cands.length) this.pending = null;
    else if (cands.length === 1) { this.pending = null; this._stealFrom(pi, cands[0]); }
    else this.pending = { type: 'steal', by: pi, candidates: cands };
  }

  _steal(pi, p) {
    if (!this.pending || this.pending.type !== 'steal' || this.pending.by !== pi) bad('Nothing to steal');
    if (!this.pending.candidates.includes(p.target)) bad('You cannot steal from that player');
    this.pending = null;
    this._stealFrom(pi, p.target);
  }

  _stealFrom(thief, victim) {
    const V = this.players[victim];
    const cards = [];
    RES.forEach((r) => { for (let i = 0; i < V.hand[r]; i++) cards.push(r); });
    if (!cards.length) return;
    const r = cards[Math.floor(Math.random() * cards.length)];
    V.hand[r]--;
    this.players[thief].hand[r]++;
    this.log(`${this.players[thief].name} stole a card from ${V.name}`, thief, {
      only: [thief, victim],
      alt: `${this.players[thief].name} stole a card from ${V.name}`,
      t: `${this.players[thief].name} stole 1 ${r} from ${V.name}`,
    });
  }

  _placeSettlement(pi, v) {
    const B = this.board;
    if (!Number.isInteger(v) || v < 0 || v >= B.vertices.length) bad('Invalid spot');
    const P = this.players[pi];
    if (this.phase === 'setup') {
      if (this.setupStep !== 'settlement') bad('Place a road next');
      if (!this.settlementLegal(pi, v, true)) bad('You cannot build a settlement there');
      this.vb[v] = { o: pi, t: 's' };
      P.settlements.push(v);
      this.lastSettlement = v;
      this.setupStep = 'road';
      if (this.setupIdx >= this.n) {
        const got = [];
        for (const hid of B.vertices[v].hexes) {
          const h = B.hexes[hid];
          if (h.res !== 'desert' && this.bank[h.res] > 0) {
            P.hand[h.res]++;
            this.bank[h.res]--;
            got.push(h.res);
          }
        }
        this.log(`${P.name} placed a settlement and receives ${got.join(', ') || 'nothing'}`, pi);
      } else this.log(`${P.name} placed a settlement`, pi);
      return;
    }
    this.requireBuild();
    if (P.settlements.length >= LIMITS.settlement) bad('You have no settlements left - upgrade some to cities');
    if (!this.canPay(P, COSTS.settlement)) bad('Not enough resources');
    if (!this.settlementLegal(pi, v, false)) bad('You cannot build a settlement there');
    this.pay(P, COSTS.settlement);
    this.vb[v] = { o: pi, t: 's' };
    P.settlements.push(v);
    this.log(`${P.name} built a settlement`, pi);
    this.updateLongest();
  }

  _placeRoad(pi, e) {
    const B = this.board;
    if (!Number.isInteger(e) || e < 0 || e >= B.edges.length) bad('Invalid spot');
    const P = this.players[pi];
    if (this.phase === 'setup') {
      if (this.setupStep !== 'road') bad('Place a settlement first');
      if (!this.roadLegal(pi, e, this.lastSettlement)) bad('The road must touch your new settlement');
      this.er[e] = pi;
      P.roads.push(e);
      this.log(`${P.name} placed a road`, pi);
      this._advanceSetup();
      return;
    }
    const free = this.pending && this.pending.type === 'freeroad';
    if (!free) {
      this.requireBuild();
      if (!this.canPay(P, COSTS.road)) bad('Not enough resources');
    }
    if (P.roads.length >= LIMITS.road) bad('You have no roads left');
    if (!this.roadLegal(pi, e)) bad('You cannot build a road there');
    if (!free) this.pay(P, COSTS.road);
    this.er[e] = pi;
    P.roads.push(e);
    this.log(`${P.name} built a road`, pi);
    this.updateLongest();
    if (free) {
      this.pending.left--;
      if (this.pending.left <= 0 || P.roads.length >= LIMITS.road || !this.legalRoads(pi).length) this.pending = null;
    }
  }

  _advanceSetup() {
    this.setupIdx++;
    this.setupStep = 'settlement';
    this.lastSettlement = null;
    if (this.setupIdx >= this.setupSeq.length) {
      this.phase = 'play';
      this.mode = 'play';
      this.current = 0;
      this.active = 0;
      this.turnNumber = 1;
      this.log('Setup complete! Let the game begin.');
      this.log(`${this.players[0].name}'s turn`, 0);
    } else {
      this.current = this.setupSeq[this.setupIdx];
      this.active = this.current;
    }
  }

  _city(pi, v) {
    this.requireBuild();
    const P = this.players[pi];
    if (!Number.isInteger(v) || !P.settlements.includes(v)) bad('Pick one of your settlements');
    if (P.cities.length >= LIMITS.city) bad('You have no cities left');
    if (!this.canPay(P, COSTS.city)) bad('Not enough resources');
    this.pay(P, COSTS.city);
    P.settlements.splice(P.settlements.indexOf(v), 1);
    P.cities.push(v);
    this.vb[v] = { o: pi, t: 'c' };
    this.log(`${P.name} upgraded to a city`, pi);
  }

  _buyDev(pi) {
    this.requireBuild();
    const P = this.players[pi];
    if (!this.deck.length) bad('The development card deck is empty');
    if (!this.canPay(P, COSTS.dev)) bad('Not enough resources');
    this.pay(P, COSTS.dev);
    const type = this.deck.pop();
    P.dev.push({ type, bought: this.turnNumber });
    this.log(`${P.name} bought a development card`, pi, { only: [pi], alt: `${P.name} bought a development card`, t: `${P.name} bought a development card (${type})` });
  }

  _takeDev(pi, type) {
    if (this.phase !== 'play' || this.mode !== 'play') bad('You can only play cards during your own turn');
    if (this.pending) bad('Finish the current action first');
    if (this.devPlayed) bad('You already played a development card this turn');
    const P = this.players[pi];
    const i = P.dev.findIndex((d) => d.type === type && d.bought < this.turnNumber);
    if (i < 0) bad("You don't have a playable card of that type (cards can't be played the turn they're bought)");
    P.dev.splice(i, 1);
    this.devPlayed = true;
  }

  _playKnight(pi) {
    this._takeDev(pi, 'knight');
    const P = this.players[pi];
    P.knights++;
    this.log(`${P.name} played a Knight`, pi);
    if (P.knights >= 3 && this.armyHolder !== pi && (this.armyHolder === -1 || P.knights > this.players[this.armyHolder].knights)) {
      this.armyHolder = pi;
      this.log(`${P.name} takes Largest Army!`, pi);
    }
    this.pending = { type: 'robber', by: pi };
  }

  _playRoadBuilding(pi) {
    const P = this.players[pi];
    if (P.roads.length >= LIMITS.road) bad('You have no roads left');
    if (!this.legalRoads(pi).length) bad('There is nowhere to build a road');
    this._takeDev(pi, 'roadbuilding');
    this.log(`${P.name} played Road Building`, pi);
    this.pending = { type: 'freeroad', left: Math.min(2, LIMITS.road - P.roads.length) };
  }

  _playPlenty(pi, p) {
    const { r1, r2 } = p;
    if (!isRes(r1) || !isRes(r2)) bad('Pick two resources');
    const need = {};
    need[r1] = (need[r1] || 0) + 1;
    need[r2] = (need[r2] || 0) + 1;
    for (const r of Object.keys(need)) if (this.bank[r] < need[r]) bad(`The bank is out of ${r}`);
    this._takeDev(pi, 'plenty');
    const P = this.players[pi];
    for (const r of Object.keys(need)) { P.hand[r] += need[r]; this.bank[r] -= need[r]; }
    this.log(`${P.name} played Year of Plenty and took ${r1} + ${r2}`, pi);
  }

  _playMonopoly(pi, p) {
    const r = p.res;
    if (!isRes(r)) bad('Pick a resource');
    this._takeDev(pi, 'monopoly');
    const P = this.players[pi];
    let total = 0;
    this.players.forEach((O, i) => {
      if (i === pi) return;
      total += O.hand[r];
      P.hand[r] += O.hand[r];
      O.hand[r] = 0;
    });
    this.log(`${P.name} played Monopoly on ${r} and took ${total}`, pi);
  }

  _bankTrade(pi, p) {
    this.requireBuild();
    if (this.mode === 'sbp') bad('No trading during the special building phase');
    const { give, get } = p;
    if (!isRes(give) || !isRes(get) || give === get) bad('Pick two different resources');
    const P = this.players[pi];
    const ratio = this.ratios(pi)[give];
    if (P.hand[give] < ratio) bad(`You need ${ratio} ${give} for that trade`);
    if (this.bank[get] < 1) bad(`The bank has no ${get}`);
    P.hand[give] -= ratio;
    this.bank[give] += ratio;
    P.hand[get]++;
    this.bank[get]--;
    this.log(`${P.name} traded ${ratio} ${give} for 1 ${get} with the bank`, pi);
  }

  _cleanCounts(o) {
    const out = {};
    for (const r of Object.keys(o || {})) {
      const n = o[r];
      if (!isRes(r) || !Number.isInteger(n) || n < 0 || n > 99) bad('Bad trade');
      if (n > 0) out[r] = n;
    }
    return out;
  }

  _proposeTrade(pi, p) {
    this.requireBuild();
    if (this.mode === 'sbp') bad('No trading during the special building phase');
    if (this.trade) bad('Finish or cancel your open offer first');
    const give = this._cleanCounts(p.give);
    const get = this._cleanCounts(p.get);
    if (!Object.keys(give).length || !Object.keys(get).length) bad('A trade needs both something to give and something to get');
    for (const r of Object.keys(give)) {
      if (get[r]) bad('You cannot trade a resource for the same resource');
      if (this.players[pi].hand[r] < give[r]) bad("You don't have those cards");
    }
    this.trade = { from: pi, give, get, resp: {} };
    const f = (o) => Object.keys(o).map((r) => `${o[r]} ${r}`).join(', ');
    this.log(`${this.players[pi].name} offers ${f(give)} for ${f(get)}`, pi);
  }

  _respondTrade(pi, p) {
    const t = this.trade;
    if (!t || t.from === pi) bad('No offer to answer');
    if (p.accept) {
      for (const r of Object.keys(t.get)) if (this.players[pi].hand[r] < t.get[r]) bad("You don't have the cards for this offer");
      t.resp[pi] = 'yes';
    } else t.resp[pi] = 'no';
  }

  _confirmTrade(pi, p) {
    const t = this.trade;
    if (!t || t.from !== pi) bad('No open offer');
    const w = p.with;
    if (!Number.isInteger(w) || t.resp[w] !== 'yes') bad('That player has not accepted');
    const A = this.players[pi], Bp = this.players[w];
    for (const r of Object.keys(t.give)) if (A.hand[r] < t.give[r]) bad("You don't have the cards anymore");
    for (const r of Object.keys(t.get)) if (Bp.hand[r] < t.get[r]) bad(`${Bp.name} no longer has the cards`);
    for (const r of Object.keys(t.give)) { A.hand[r] -= t.give[r]; Bp.hand[r] += t.give[r]; }
    for (const r of Object.keys(t.get)) { Bp.hand[r] -= t.get[r]; A.hand[r] += t.get[r]; }
    this.log(`${A.name} and ${Bp.name} completed a trade`, pi);
    this.trade = null;
  }

  _endTurn(pi) {
    if (this.phase !== 'play') bad('Not available right now');
    if (this.pending) bad('Finish the current action first');
    if (this.mode === 'play' && !this.rolled) bad('Roll the dice first');
    this.trade = null;
    if (this.mode === 'play') {
      if (this.opts.sbp && this.n >= 3) {
        const queue = [];
        for (let k = 1; k < this.n; k++) queue.push((this.current + k) % this.n);
        this.mode = 'sbp';
        this.sbp = { queue, i: 0 };
        this.active = queue[0];
        this.log('Special build phase begins.');
      } else this._nextTurn();
    } else {
      this.sbp.i++;
      if (this.sbp.i >= this.sbp.queue.length) this._nextTurn();
      else this.active = this.sbp.queue[this.sbp.i];
    }
  }

  _nextTurn() {
    this.sbp = null;
    this.current = (this.current + 1) % this.n;
    this.active = this.current;
    this.mode = 'play';
    this.turnNumber++;
    this.rolled = false;
    this.devPlayed = false;
    this.dice = null;
    this.log(`${this.players[this.current].name}'s turn`, this.current);
  }

  /* ---- host tool: resolve whatever is blocking on a missing player ---- */
  autoResolve(pi) {
    const pick = (a) => a[Math.floor(Math.random() * a.length)];
    for (let guard = 0; guard < 50 && this.phase !== 'over'; guard++) {
      if (this.pending && this.pending.type === 'discard') {
        const need = this.pending.need[pi];
        if (!need) return true;
        const cards = {};
        const h = Object.assign({}, this.players[pi].hand);
        for (let k = 0; k < need; k++) { const r = pick(RES.filter((x) => h[x] > 0)); h[r]--; cards[r] = (cards[r] || 0) + 1; }
        this.act(pi, 'discard', { cards });
        continue;
      }
      if (this.active !== pi) return true;
      const hint = this.hints(pi) || {};
      let r;
      if (this.phase === 'setup') {
        r = this.setupStep === 'settlement'
          ? this.act(pi, 'placeSettlement', { v: pick(hint.settlements) })
          : this.act(pi, 'placeRoad', { e: pick(hint.roads) });
      } else if (this.pending) {
        const t = this.pending.type;
        if (t === 'robber') r = this.act(pi, 'moveRobber', { hex: pick(hint.hexes) });
        else if (t === 'steal') r = this.act(pi, 'steal', { target: pick(this.pending.candidates) });
        else if (t === 'freeroad') r = this.act(pi, 'skipRoad');
        else return false;
      } else if (this.mode === 'play' && !this.rolled) r = this.act(pi, 'roll');
      else r = this.act(pi, 'endTurn');
      if (r && r.error) return false;
    }
    return true;
  }

  /* ---- persistence ---- */
  toJSON() {
    const o = Object.assign({}, this);
    return o;
  }
  static restore(data) {
    const g = Object.create(Game.prototype);
    Object.assign(g, typeof data === 'string' ? JSON.parse(data) : data);
    return g;
  }

  /* ---- views ---- */
  hints(v) {
    if (v !== this.active || this.phase === 'over') return null;
    const h = {};
    if (this.phase === 'setup') {
      if (this.setupStep === 'settlement') h.settlements = this.legalSettlements(v, true);
      else h.roads = this.legalRoads(v, this.lastSettlement);
      return h;
    }
    if (this.pending) {
      if (this.pending.type === 'robber' && this.pending.by === v) {
        h.hexes = this.board.hexes.filter((x) => x.id !== this.robber).map((x) => x.id);
      } else if (this.pending.type === 'freeroad') h.roads = this.legalRoads(v);
      return h;
    }
    if (this.mode === 'sbp' || this.rolled) {
      const P = this.players[v];
      h.roads = P.roads.length < LIMITS.road ? this.legalRoads(v) : [];
      h.settlements = P.settlements.length < LIMITS.settlement ? this.legalSettlements(v, false) : [];
      h.cities = P.cities.length < LIMITS.city ? P.settlements.slice() : [];
    }
    return h;
  }

  boardForClient() {
    const B = this.board;
    return {
      rows: B.rows,
      hexes: B.hexes.map((h) => ({ id: h.id, x: h.x, y: h.y, res: h.res, num: h.num, verts: h.verts })),
      vertices: B.vertices.map((v) => ({ id: v.id, x: v.x, y: v.y })),
      edges: B.edges.map((e) => ({ id: e.id, a: e.a, b: e.b })),
      ports: B.ports,
    };
  }

  view(viewer, conn = []) {
    const over = this.phase === 'over';
    const me = viewer >= 0 ? this.players[viewer] : null;
    let pending = null;
    if (this.pending) {
      pending = { ...this.pending };
    }
    const canPlayNow = viewer === this.active && this.phase === 'play' && this.mode === 'play' && !this.pending && !this.devPlayed;
    return {
      you: viewer,
      phase: this.phase,
      mode: this.mode,
      current: this.current,
      active: this.active,
      turnNumber: this.turnNumber,
      dice: this.dice,
      rolled: this.rolled,
      devPlayed: this.devPlayed,
      pending,
      trade: this.trade,
      robber: this.robber,
      vb: this.vb,
      er: this.er,
      bank: this.bank,
      deckCount: this.deck.length,
      longestHolder: this.longestHolder,
      armyHolder: this.armyHolder,
      winner: this.winner,
      opts: this.opts,
      setup: { step: this.setupStep, idx: this.setupIdx, total: this.setupSeq.length },
      conn,
      players: this.players.map((P, i) => ({
        idx: i, name: P.name, color: P.color,
        cards: handSize(P.hand),
        devCount: P.dev.length,
        knights: P.knights,
        roadLen: P.roadLen,
        pieces: { roads: LIMITS.road - P.roads.length, settlements: LIMITS.settlement - P.settlements.length, cities: LIMITS.city - P.cities.length },
        publicVp: this.vp(i, false),
        vp: i === viewer || over ? this.vp(i, true) : undefined,
        hand: over ? P.hand : undefined,
        dev: over ? P.dev.map((d) => d.type) : undefined,
      })),
      hand: me ? me.hand : null,
      dev: me ? me.dev.map((d) => ({ type: d.type, playable: canPlayNow && d.type !== 'vp' && d.bought < this.turnNumber })) : [],
      ratios: me ? this.ratios(viewer) : null,
      hints: viewer >= 0 ? this.hints(viewer) : null,
      log: this.logs.slice(-80).map((e) => {
        if (e.only && !e.only.includes(viewer)) return { t: e.alt, p: e.p };
        return { t: e.t, p: e.p };
      }),
    };
  }
}

const API = { Game, RES, COSTS, LIMITS, rowsFor, buildBoard, handSize };
if (typeof module !== 'undefined' && module.exports) module.exports = API;
else if (typeof window !== 'undefined') window.HexGame = API;
