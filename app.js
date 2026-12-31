'use strict';
(() => {
  const { RES, COSTS, rowsFor } = window.HexGame;
  const Net = window.HexNet;
  const $ = (s, r = document) => r.querySelector(s);
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const safe = (fn, d) => { try { return fn(); } catch (e) { return d; } };

  const ICON = { wood: '🌲', brick: '🧱', sheep: '🐑', wheat: '🌾', ore: '⛰️', desert: '🏜️' };
  const RNAME = { wood: 'Lumber', brick: 'Brick', sheep: 'Wool', wheat: 'Grain', ore: 'Ore' };
  const TERRAIN = { wood: '#3f7d3a', brick: '#b9602f', sheep: '#9ccc65', wheat: '#e9c545', ore: '#8896a3', desert: '#e6d6a4' };
  const DEV = {
    knight: ['Knight', 'Move the robber and steal a card'],
    roadbuilding: ['Road Building', 'Build 2 roads for free'],
    plenty: ['Year of Plenty', 'Take any 2 resources from the bank'],
    monopoly: ['Monopoly', 'Take all of one resource from everyone'],
    vp: ['Victory Point', 'Worth 1 point - keep it secret'],
  };
  const GUEST_KEY = 'hexlands.guest';
  const NAME_KEY = 'hexlands.name';
  const AUTO_KEY = 'hexlands.auto';

  const S = {
    net: null, role: null, code: '', lobby: null, board: null, boardSig: '', view: null,
    chat: [], chatInit: false, mode: null, tradeOpen: false, draft: { give: {}, get: {} },
    bank: { give: 'wood', get: 'brick' }, tab: 'log', modal: null, disc: {}, palette: false,
    dismissOver: false, netState: '', netDetail: '', flashNum: null, diceKey: '', screen: 'home', sidebar: false,
    can3d: false, pref3d: true, b3d: null, b3dSig: '',
  };
  window.__S = S; // handy for debugging / tests

  /* ------------------------------------------------------------- helpers */
  const chip = (r, n) => `<span class="chip ${r}" title="${RNAME[r]}">${n}${ICON[r]}</span>`;
  const chips = (o) => Object.keys(o).filter((r) => o[r] > 0).map((r) => chip(r, o[r])).join('') || '<i>nothing</i>';
  const costStr = (c) => Object.keys(c).map((r) => (c[r] > 1 ? c[r] : '') + ICON[r]).join('');
  const pname = (i) => {
    const p = S.view.players[i];
    return `<b style="color:${p.color}" class="pn">${esc(p.name)}</b>`;
  };
  const afford = (cost) => S.view.hand && Object.keys(cost).every((r) => S.view.hand[r] >= cost[r]);
  const toast = (msg, kind) => {
    const t = document.createElement('div');
    t.className = 'toast ' + (kind || '');
    t.textContent = msg;
    $('#toasts').appendChild(t);
    setTimeout(() => t.remove(), kind === 'info' ? 2600 : 4200);
  };
  const showScreen = (id) => {
    S.screen = id;
    ['home', 'lobby', 'game'].forEach((s) => ($('#' + s).hidden = s !== id));
    if (S.b3d) S.b3d.setActive(id === 'game' && use3d());
    window.scrollTo(0, 0);
  };

  /* ---------------------------------------------------------------- home */
  function renderHome() {
    const box = $('#resumeBox');
    const parts = [];
    const sh = Net.savedHost();
    if (sh && !sh.over && Date.now() - sh.savedAt < 36e5 * 24) {
      parts.push(`<div class="resume"><div>You were hosting <b>${esc(sh.code)}</b> (${sh.started ? 'game in progress' : 'lobby'}, ${sh.members.length} players)</div>
        <div><button class="btn primary small" data-do="resumeHost">Resume</button> <button class="btn small ghost" data-do="forgetHost">Discard</button></div></div>`);
    }
    const sg = Net.store.get(GUEST_KEY);
    if (sg && Date.now() - sg.at < 36e5 * 24) {
      parts.push(`<div class="resume"><div>You were playing in room <b>${esc(sg.code)}</b> as ${esc(sg.name)}</div>
        <div><button class="btn primary small" data-do="rejoin">Rejoin</button> <button class="btn small ghost" data-do="forgetGuest">Forget</button></div></div>`);
    }
    box.innerHTML = parts.join('');
  }
  const homeMsg = (t, err) => { const m = $('#homeMsg'); m.textContent = t || ''; m.className = 'msg' + (err ? ' err' : ''); };
  const myName = () => {
    const v = $('#nameInput').value.trim();
    if (v) Net.store.set(NAME_KEY, v);
    return v;
  };

  function resetSession() {
    if (S.net) safe(() => S.net.close());
    Object.assign(S, {
      net: null, role: null, code: '', lobby: null, board: null, boardSig: '', view: null, chat: [], chatInit: false, mode: null,
      tradeOpen: false, draft: { give: {}, get: {} }, modal: null, disc: {}, palette: false, dismissOver: false, netState: '', netDetail: '', diceKey: '', flashNum: null, b3dSig: '',
    });
    safe(() => sessionStorage.removeItem(AUTO_KEY));
  }

  async function startHost(saved) {
    const name = saved ? saved.name : myName();
    if (!saved && !name) { homeMsg('Please enter your name first.', true); $('#nameInput').focus(); return; }
    resetSession();
    S.role = 'host';
    homeMsg('Creating room...');
    try {
      S.net = await Net.host({ name, token: saved ? saved.token : Net.randToken(), saved }, { onMsg, onStatus });
    } catch (e) { homeMsg(e.message, true); S.role = null; return; }
    S.code = S.net.code;
    safe(() => sessionStorage.setItem(AUTO_KEY, 'host'));
    homeMsg('');
    showScreen('lobby');
    S.net.broadcast();
    renderAll();
  }

  async function startGuest(code, name, token) {
    resetSession();
    S.role = 'guest';
    S.code = code.toUpperCase();
    homeMsg('Connecting...');
    showScreen('lobby');
    renderAll();
    S.pendingGuest = { code: S.code, name, token };
    safe(() => sessionStorage.setItem(AUTO_KEY, 'guest'));
    try {
      S.net = await Net.join({ code: S.code, name, token }, { onMsg, onStatus });
    } catch (e) { goHome(e.message, true); }
  }

  function goHome(msg, isErr) {
    resetSession();
    showScreen('home');
    renderHome();
    homeMsg(msg || '', isErr);
  }

  /* ------------------------------------------------------------- network */
  function onStatus(s, detail) {
    S.netState = s;
    S.netDetail = detail || '';
    if (s === 'error' && S.role === 'guest') return goHome(detail, true);
    renderNet();
  }

  function onMsg(msg) {
    switch (msg.t) {
      case 'lobby':
        S.lobby = msg;
        if (S.role === 'guest' && S.pendingGuest) { Net.store.set(GUEST_KEY, Object.assign({ at: Date.now() }, S.pendingGuest)); S.pendingGuest = null; }
        if (!S.chatInit) { S.chat = (msg.chat || []).slice(); S.chatInit = true; }
        if (!msg.started && S.screen !== 'lobby') showScreen('lobby');
        break;
      case 'game': {
        const sig = msg.board.hexes.map((h) => h.res[0] + (h.num || '')).join('');
        if (sig !== S.boardSig) { S.boardSig = sig; S.board = msg.board; }
        const prev = S.view;
        S.view = msg.view;
        if (prev && prev.active !== msg.view.active) S.mode = null;
        if (msg.view.phase === 'over' && (!prev || prev.phase !== 'over')) S.dismissOver = false;
        const v = msg.view;
        if (v.trade && v.trade.from === v.you) { S.tradeOpen = false; S.draft = { give: {}, get: {} }; }
        const key = v.dice ? `${v.turnNumber}:${v.mode}:${v.dice.join()}` : '';
        if (key !== S.diceKey) {
          S.diceKey = key;
          if (key && v.dice[0] + v.dice[1] !== 7) {
            S.flashNum = v.dice[0] + v.dice[1];
            setTimeout(() => { S.flashNum = null; if (S.screen === 'game') renderBoard(); }, 2200);
          }
          S.rolled = !!key;
        }
        if (S.screen !== 'game') showScreen('game');
        break;
      }
      case 'chat':
        S.chat.push(msg.line);
        if (S.chat.length > 150) S.chat.shift();
        if (S.screen === 'game' && S.tab !== 'chat') $('#chatDot').hidden = false;
        break;
      case 'err': toast(msg.msg); return;
      case 'reject': Net.store.del(GUEST_KEY); return goHome(msg.reason, true);
      case 'kicked': Net.store.del(GUEST_KEY); return goHome('The host removed you from the room.', true);
      default: return;
    }
    renderAll();
  }

  const send = (m) => S.net && S.net.send(m);
  function act(a, p) {
    if (/^place|^upgrade|^buyDev/.test(a)) S.mode = null;
    send({ t: 'act', a, p });
  }

  /* --------------------------------------------------------------- render */
  function renderAll() {
    if (S.screen === 'lobby') renderLobby();
    if (S.screen === 'game' && S.view) renderGame();
    renderChat();
    renderNet();
  }

  function renderNet() {
    const lost = S.netState === 'lost';
    const connecting = S.netState === 'connecting';
    let text = '';
    if (lost) text = S.role === 'guest' ? 'Connection to the host lost - reconnecting...' : (S.netDetail || 'Matchmaking connection lost - reconnecting...');
    else if (connecting) text = S.role === 'guest' ? `Connecting to room ${S.code}...` : 'Opening room...';
    else if (S.netState === 'error') text = S.netDetail;
    const ns = $('#netStatus');
    ns.textContent = text;
    ns.classList.toggle('bad', lost || S.netState === 'error');
    const nb = $('#netBadge');
    nb.textContent = lost ? '⚠ reconnecting...' : (S.role === 'host' ? '● hosting' : '');
    nb.classList.toggle('bad', lost);
    $('#roomCode').textContent = S.code || '-----';
  }

  /* ---- lobby ---- */
  function renderLobby() {
    const L = S.lobby;
    $('#roomCode').textContent = S.code || '-----';
    if (!L) { $('#memberList').innerHTML = ''; $('#hostOpts').innerHTML = ''; return; }
    const focusIn = (sel) => { const a = document.activeElement; const el = $(sel); return a && el && el.contains(a) && /INPUT|SELECT/.test(a.tagName); };
    $('#playerCount').textContent = L.members.length;
    const n = L.members.length;
    const hexes = rowsFor(Math.max(n, 2)).reduce((a, b) => a + b, 0);
    const kind = n <= 4 ? 'classic board' : n <= 6 ? '5-6 player extension board' : 'extra-large island';
    $('#boardNote').innerHTML = `With <b>${n}</b> player${n === 1 ? '' : 's'} the island will have <b>${hexes}</b> hexes (${kind}). The board resizes as people join.`;

    if (!focusIn('#memberList')) {
      const taken = new Set(L.members.map((m) => m.color));
      $('#memberList').innerHTML = L.members.map((m, i) => {
        const me = i === L.you;
        const pal = me && S.palette
          ? `<div class="palette">${Net.PALETTE.map((c) => `<span class="swatch ${taken.has(c) && c !== m.color ? 'taken' : ''}" style="background:${c}" data-do="pickColor" data-c="${c}" title="${c}"></span>`).join('')}</div>` : '';
        return `<div><div class="member">
          <span class="swatch ${me ? 'btn-like' : ''}" style="background:${m.color}" ${me ? 'data-do="togglePalette" title="Change colour"' : ''}></span>
          ${me ? `<input class="name" id="myName" maxlength="16" value="${esc(m.name)}" aria-label="Your name" style="flex:1">`
            : `<span class="name">${esc(m.name)}</span>`}
          ${m.host ? '<span class="tagc">host</span>' : ''}${me ? '<span class="tagc">you</span>' : ''}
          <span class="cdot ${m.connected ? '' : 'off'}" title="${m.connected ? 'connected' : 'offline'}"></span>
          ${S.role === 'host' && !m.host ? `<button class="btn small danger" data-do="kick" data-i="${i}" title="Remove player">✕</button>` : ''}
        </div>${pal}</div>`;
      }).join('');
    }

    if (!focusIn('#hostOpts')) {
      const o = L.opts;
      const sbpTxt = { auto: 'Automatic (on for 5+ players)', on: 'Always on', off: 'Off' };
      if (S.role === 'host') {
        $('#hostOpts').innerHTML = `<h3>Game settings</h3>
          <div class="opts-row">
            <label>Victory points to win<input id="optVp" type="number" min="3" max="30" value="${o.vp}"></label>
            <label>Special Building Phase<select id="optSbp">${['auto', 'on', 'off'].map((k) => `<option value="${k}" ${o.sbp === k ? 'selected' : ''}>${sbpTxt[k]}</option>`).join('')}</select></label>
          </div>
          <button class="btn primary big" style="width:100%" data-do="start" ${n < 2 ? 'disabled' : ''}>${n < 2 ? 'Waiting for players...' : `Start game with ${n} players`}</button>
          <p class="note">Share the room code or invite link. Seating order is randomised at the start. Keep this tab open while you play - you're the host.</p>`;
      } else {
        $('#hostOpts').innerHTML = `<h3>Game settings</h3><p class="note">First to <b>${o.vp}</b> victory points · Special Building Phase: ${sbpTxt[o.sbp]}</p>
          <p class="note"><b>Waiting for the host to start...</b></p>`;
      }
    }
  }

  /* ---- chat ---- */
  function renderChat() {
    const html = S.chat.map((c) => c.n
      ? `<div class="chatline"><span class="who" style="color:${esc(c.c)}">${esc(c.n)}:</span>${esc(c.text)}</div>`
      : `<div class="chatline sys">${esc(c.text)}</div>`).join('');
    ['chatLobby', 'chatBox'].forEach((id) => {
      const el = $('#' + id);
      if (el.dataset.h === html) return;
      const atBottom = el.scrollTop + el.clientHeight >= el.scrollHeight - 30;
      el.innerHTML = html;
      el.dataset.h = html;
      if (atBottom || !el.dataset.init) { el.scrollTop = el.scrollHeight; el.dataset.init = 1; }
    });
  }

  /* ---- game ---- */
  function renderGame() {
    renderStatus();
    renderDice();
    renderBoard();
    renderOffer();
    renderHand();
    renderActions();
    renderTrade();
    renderPlayers();
    renderLog();
    renderModal();
  }

  function renderStatus() {
    const v = S.view, me = v.you;
    const youTag = '<span class="you">Your turn</span> ';
    let t = '';
    const p = v.pending;
    if (v.phase === 'over') t = `${pname(v.winner)} wins the game! 🏆`;
    else if (v.phase === 'setup') {
      const round = v.setup.idx < v.players.length ? 1 : 2;
      const what = v.setup.step === 'settlement' ? 'a settlement' : 'a road next to it';
      t = v.active === me ? `${youTag}Setup round ${round}/2: place ${what}.` : `Setup round ${round}/2: ${pname(v.active)} is placing ${what}...`;
    } else if (p && p.type === 'discard') {
      const waiting = Object.keys(p.need).map(Number);
      t = p.need[me] ? `A 7 was rolled! <b>You must discard ${p.need[me]} cards.</b>` : `A 7 was rolled - waiting for ${waiting.map(pname).join(', ')} to discard...`;
    } else if (p && p.type === 'robber') {
      t = p.by === me ? `${youTag}Move the robber: click a tile.` : `${pname(p.by)} is moving the robber...`;
    } else if (p && p.type === 'steal') {
      t = p.by === me ? 'Choose who to steal from.' : `${pname(p.by)} is choosing who to steal from...`;
    } else if (p && p.type === 'freeroad') {
      t = v.active === me ? `${youTag}Road Building: place a free road (${p.left} left).` : `${pname(v.active)} is placing free roads...`;
    } else if (v.mode === 'sbp') {
      t = v.active === me ? `${youTag}Special Building Phase: build if you like, then end your turn.` : `Special Building Phase - ${pname(v.active)} may build.`;
    } else if (!v.rolled) {
      t = v.active === me ? `${youTag}Roll the dice!` : `${pname(v.active)} is about to roll...`;
    } else {
      t = v.active === me ? `${youTag}Build, trade, or end your turn.` : `${pname(v.active)} is playing their turn.`;
    }
    $('#status').innerHTML = t;
  }

  function renderDice() {
    const v = S.view;
    const PIPS = { 1: [4], 2: [0, 8], 3: [0, 4, 8], 4: [0, 2, 6, 8], 5: [0, 2, 4, 6, 8], 6: [0, 2, 3, 5, 6, 8] };
    const die = (n, red) => `<div class="die roll ${red ? 'red' : ''}">${Array.from({ length: 9 }, (_, i) => `<i class="${PIPS[n].includes(i) ? 'p' : ''}"></i>`).join('')}</div>`;
    const el = $('#diceBox');
    let key = v.dice ? v.dice.join('') + v.turnNumber + v.mode : '';
    if (el.dataset.k === key) return;
    el.dataset.k = key;
    if (!v.dice || v.phase === 'setup') { el.innerHTML = `<span class="small">First to ${v.opts.vp} VP</span>`; return; }
    const t = v.dice[0] + v.dice[1];
    el.innerHTML = die(v.dice[0], t === 7) + die(v.dice[1], t === 7) + `<span class="dtotal">${t}</span>`;
  }

  /* ---- board ---- */
  const use3d = () => S.can3d && S.pref3d;

  function renderBoard() {
    const B = S.board, v = S.view;
    if (!B || !v) return;
    const want3d = use3d();
    $('#board3d').hidden = !want3d;
    $('#board').toggleAttribute('hidden', want3d); // SVG elements have no .hidden property
    $('#viewBtns').hidden = !S.can3d;
    $('#hint3d').hidden = !want3d;
    document.querySelectorAll('.only3d').forEach((b) => { b.hidden = !want3d; });
    $('#viewToggle').textContent = want3d ? '2D' : '3D';
    $('#viewToggle').title = want3d ? 'Switch to the flat 2D board' : 'Switch to the 3D board';
    if (want3d) {
      if (!S.b3d) {
        try { S.b3d = new window.Board3D($('#boardWrap'), $('#board3d'), onPick3d); }
        catch (e) { console.warn('3D unavailable, using the flat board:', e); S.can3d = false; return renderBoard(); }
      }
      if (S.b3dSig !== S.boardSig) { S.b3d.setBoard(B); S.b3dSig = S.boardSig; }
      S.b3d.setActive(S.screen === 'game');
      S.b3d.update(v, targets(), S.flashNum);
      return;
    }
    if (S.b3d) S.b3d.setActive(false);
    renderBoard2d();
  }

  function onPick3d(p) {
    const el = { dataset: { id: p.id } };
    if (p.type === 'vtx') Do.vtx(el); else if (p.type === 'edge') Do.edge(el); else if (p.type === 'hex') Do.hex(el);
  }

  function renderBoard2d() {
    const B = S.board, v = S.view;
    const V = B.vertices;
    let x0 = 1e9, y0 = 1e9, x1 = -1e9, y1 = -1e9;
    V.forEach((p) => { x0 = Math.min(x0, p.x); y0 = Math.min(y0, p.y); x1 = Math.max(x1, p.x); y1 = Math.max(y1, p.y); });
    const pad = 1.7;
    const svg = $('#board');
    svg.setAttribute('viewBox', `${(x0 - pad).toFixed(2)} ${(y0 - pad).toFixed(2)} ${(x1 - x0 + 2 * pad).toFixed(2)} ${(y1 - y0 + 2 * pad).toFixed(2)}`);
    const o = [];
    const P = (id) => `${V[id].x.toFixed(3)},${V[id].y.toFixed(3)}`;

    // tiles
    B.hexes.forEach((h) => {
      const flash = S.flashNum && h.num === S.flashNum && h.id !== v.robber ? ' flash' : '';
      o.push(`<polygon class="hex${flash}" points="${h.verts.map(P).join(' ')}" fill="${TERRAIN[h.res]}"/>`);
      o.push(`<text x="${h.x}" y="${(h.y - 0.34).toFixed(3)}" font-size=".62" text-anchor="middle" dominant-baseline="central" style="pointer-events:none">${ICON[h.res]}</text>`);
      if (h.num) {
        const red = h.num === 6 || h.num === 8;
        const pips = 6 - Math.abs(7 - h.num);
        let pp = '';
        for (let i = 0; i < pips; i++) pp += `<circle cx="${((i - (pips - 1) / 2) * 0.085).toFixed(3)}" cy=".2" r=".027" fill="${red ? '#b3261e' : '#4a3b22'}"/>`;
        o.push(`<g class="tok" transform="translate(${h.x} ${(h.y + 0.2).toFixed(3)})" style="pointer-events:none"><circle r=".34" fill="#f6ecd0" stroke="#6b5a35" stroke-width=".03"/>
          <text y="-.04" font-size=".4" font-weight="700" text-anchor="middle" dominant-baseline="central" font-family="Georgia,serif" fill="${red ? '#b3261e' : '#2b2415'}">${h.num}</text>
          <g transform="translate(0 -.02)">${pp}</g></g>`);
      }
    });

    // harbours
    B.ports.forEach((pt) => {
      const a = V[pt.a], b = V[pt.b];
      const hex = B.hexes.find((h) => h.verts.includes(pt.a) && h.verts.includes(pt.b));
      const mx = (a.x + b.x) / 2, my = (a.y + b.y) / 2;
      let dx = mx - hex.x, dy = my - hex.y;
      const l = Math.hypot(dx, dy) || 1; dx /= l; dy /= l;
      const px = mx + dx * 1.0, py = my + dy * 1.0;
      o.push(`<g style="pointer-events:none"><line x1="${a.x}" y1="${a.y}" x2="${px}" y2="${py}" stroke="#d8b878" stroke-width=".06" stroke-dasharray=".1 .08"/>
        <line x1="${b.x}" y1="${b.y}" x2="${px}" y2="${py}" stroke="#d8b878" stroke-width=".06" stroke-dasharray=".1 .08"/>
        <circle cx="${px}" cy="${py}" r=".4" fill="#f4e6c3" stroke="#8a6a3a" stroke-width=".04"/>
        <text x="${px}" y="${py - 0.07}" font-size=".21" font-weight="700" text-anchor="middle" dominant-baseline="central" fill="#3b2a10">${pt.type === 'any' ? '3:1' : '2:1'}</text>
        <text x="${px}" y="${py + 0.15}" font-size=".25" text-anchor="middle" dominant-baseline="central" fill="#3b2a10">${pt.type === 'any' ? '?' : ICON[pt.type]}</text></g>`);
    });

    // roads
    B.edges.forEach((e) => {
      const ow = v.er[e.id];
      if (ow < 0) return;
      const a = V[e.a], b = V[e.b];
      const k = 0.14;
      const x1_ = a.x + (b.x - a.x) * k, y1_ = a.y + (b.y - a.y) * k, x2_ = b.x + (a.x - b.x) * k, y2_ = b.y + (a.y - b.y) * k;
      o.push(`<line x1="${x1_}" y1="${y1_}" x2="${x2_}" y2="${y2_}" stroke="#14110c" stroke-width=".25" stroke-linecap="round" style="pointer-events:none"/>
        <line x1="${x1_}" y1="${y1_}" x2="${x2_}" y2="${y2_}" stroke="${v.players[ow].color}" stroke-width=".15" stroke-linecap="round" style="pointer-events:none"/>`);
    });

    // buildings
    V.forEach((p) => {
      const b = v.vb[p.id];
      if (!b) return;
      const c = v.players[b.o].color;
      const d = b.t === 'c'
        ? 'M-.27 .15 L-.27 -.04 L-.08 -.04 L-.08 -.2 L.05 -.31 L.18 -.2 L.18 -.04 L.27 -.04 L.27 .15 Z'
        : 'M-.18 .13 L-.18 -.06 L0 -.21 L.18 -.06 L.18 .13 Z';
      o.push(`<path d="${d}" transform="translate(${p.x} ${p.y})" fill="${c}" stroke="#14110c" stroke-width=".06" stroke-linejoin="round" style="pointer-events:none"/>`);
    });

    // robber
    const rh = B.hexes[v.robber];
    o.push(`<g transform="translate(${(rh.x - 0.52).toFixed(3)} ${(rh.y + 0.1).toFixed(3)})" style="pointer-events:none"><ellipse cy=".28" rx=".2" ry=".07" fill="#0004"/>
      <path d="M-.17 .26 Q-.17 -.02 -.06 -.08 A.11 .11 0 1 1 .06 -.08 Q.17 -.02 .17 .26 Z" fill="#2a2a2e" stroke="#000" stroke-width=".03"/></g>`);

    // interactive hints
    const T = targets();
    (T.hexes || []).forEach((id) => {
      const h = B.hexes[id];
      o.push(`<polygon class="hexpick" points="${h.verts.map(P).join(' ')}" data-do="hex" data-id="${id}"/>`);
    });
    (T.roads || []).forEach((id) => {
      const e = B.edges[id], a = V[e.a], b = V[e.b];
      o.push(`<line class="espot hit" x1="${a.x}" y1="${a.y}" x2="${b.x}" y2="${b.y}" data-do="edge" data-id="${id}"/>
        <line class="espot vis" x1="${a.x}" y1="${a.y}" x2="${b.x}" y2="${b.y}" data-do="edge" data-id="${id}"/>`);
    });
    (T.settle || []).forEach((id) => o.push(`<circle class="spot" cx="${V[id].x}" cy="${V[id].y}" r=".2" data-do="vtx" data-id="${id}"/>`));
    (T.city || []).forEach((id) => o.push(`<circle class="spot" cx="${V[id].x}" cy="${V[id].y}" r=".36" data-do="vtx" data-id="${id}"/>`));

    svg.innerHTML = o.join('');
  }

  function targets() {
    const v = S.view, h = v.hints;
    if (!h || v.phase === 'over') return {};
    if (v.phase === 'setup') return { settle: h.settlements, roads: h.roads };
    if (v.pending) return { hexes: h.hexes, roads: h.roads };
    if (S.mode === 'road') return { roads: h.roads };
    if (S.mode === 'settlement') return { settle: h.settlements };
    if (S.mode === 'city') return { city: h.cities };
    return {};
  }

  /* ---- trade offers ---- */
  function renderOffer() {
    const v = S.view, t = v.trade, el = $('#offer');
    if (!t) { el.innerHTML = ''; return; }
    const mine = t.from === v.you;
    let h = `<div class="offer"><div>${pname(t.from)} offers ${chips(t.give)} <b>for</b> ${chips(t.get)}</div>`;
    if (mine) {
      h += '<div class="resp">';
      v.players.forEach((p, i) => {
        if (i === t.from) return;
        const r = t.resp[i];
        if (r === 'yes') h += `<button class="btn small primary" data-do="confirm" data-i="${i}">Trade with ${esc(p.name)} ✔</button>`;
        else h += `<span class="small ${r === 'no' ? 'tag-no' : 'tag-wait'}">${esc(p.name)}: ${r === 'no' ? 'declined' : 'thinking...'}</span>`;
      });
      h += `<button class="btn small danger" data-do="cancelOffer">Cancel offer</button></div>`;
    } else if (v.you >= 0) {
      const r = t.resp[v.you];
      const can = Object.keys(t.get).every((k) => v.hand[k] >= t.get[k]);
      h += `<div class="resp">
        <button class="btn small primary" data-do="respond" data-yes="1" ${can ? '' : 'disabled title="You lack the cards"'}>${r === 'yes' ? 'Accepted ✔' : 'Accept'}</button>
        <button class="btn small" data-do="respond" data-yes="0">${r === 'no' ? 'Declined ✔' : 'Decline'}</button>
        ${r === 'yes' ? '<span class="small tag-yes">waiting for them to confirm...</span>' : ''}</div>`;
    }
    el.innerHTML = h + '</div>';
  }

  /* ---- hand & actions ---- */
  function renderHand() {
    const v = S.view;
    if (!v.hand) { $('#hand').innerHTML = ''; return; }
    let h = RES.map((r) => `<div class="rescard ${r} ${v.hand[r] ? '' : 'zero'}"><div class="ic">${ICON[r]}</div><div class="n">${v.hand[r]}</div><div class="rn">${RNAME[r]}</div></div>`).join('');
    if (v.dev.length) {
      const counts = {};
      v.dev.forEach((d) => { const k = d.type + (d.playable ? '+' : '-'); counts[k] = (counts[k] || 0) + 1; });
      h += '<div class="devs">' + Object.keys(counts).map((k) => {
        const type = k.slice(0, -1), playable = k.endsWith('+'), n = counts[k];
        const [nm, desc] = DEV[type];
        return `<div class="devcard ${type === 'vp' ? 'vp' : ''}" title="${esc(desc)}"><span class="nm">${n > 1 ? n + '× ' : ''}${nm}</span>
          ${type === 'vp' ? '<span class="new">+1 VP (hidden)</span>'
            : playable ? `<button class="btn small primary" data-do="playDev" data-type="${type}">Play</button>`
              : `<span class="new">${S.view.active === v.you && !v.devPlayed ? 'bought this turn' : v.devPlayed && v.active === v.you ? 'one per turn' : 'on your turn'}</span>`}</div>`;
      }).join('') + '</div>';
    }
    $('#hand').innerHTML = h;
  }

  function renderActions() {
    const v = S.view, el = $('#actions');
    const my = v.active === v.you && v.phase === 'play' && !v.pending;
    const canRoll = my && v.mode === 'play' && !v.rolled;
    const canBuild = my && (v.mode === 'sbp' || v.rolled);
    const hs = v.hints || {};
    const me = v.players[v.you];
    const b = (key, label, cost, ok, tip) => `<button class="btn ${S.mode === key ? 'on' : ''}" data-do="mode" data-m="${key}" ${ok ? '' : 'disabled'} title="${esc(tip)}">${label}<span class="cost">${cost}</span></button>`;
    let h = '';
    if (canRoll) h += `<button class="btn primary rollbtn" data-do="roll">🎲 Roll dice</button>`;
    h += b('road', 'Road', costStr(COSTS.road), canBuild && afford(COSTS.road) && (hs.roads || []).length > 0, me.pieces.roads ? `Build a road (${me.pieces.roads} left)` : 'No roads left');
    h += b('settlement', 'Settlement', costStr(COSTS.settlement), canBuild && afford(COSTS.settlement) && (hs.settlements || []).length > 0, `Build a settlement (${me.pieces.settlements} left)`);
    h += b('city', 'City', costStr(COSTS.city), canBuild && afford(COSTS.city) && (hs.cities || []).length > 0, `Upgrade a settlement (${me.pieces.cities} left)`);
    h += `<button class="btn" data-do="buyDev" ${canBuild && afford(COSTS.dev) && v.deckCount > 0 ? '' : 'disabled'} title="Buy a development card (${v.deckCount} left)">Dev card<span class="cost">${costStr(COSTS.dev)}</span></button>`;
    h += `<button class="btn ${S.tradeOpen ? 'on' : ''}" data-do="toggleTrade" ${canBuild && v.mode === 'play' ? '' : 'disabled'}>Trade<span class="cost">players &amp; bank</span></button>`;
    h += '<span class="spacer"></span>';
    if (S.role === 'host' && v.phase !== 'over') {
      const away = awayBlocker();
      if (away) h += `<button class="btn danger" data-do="skip" title="${esc(away)} is offline">Skip ${esc(away)}</button>`;
    }
    h += `<button class="btn primary" data-do="endTurn" ${my && (v.mode === 'sbp' || v.rolled) ? '' : 'disabled'}>${v.mode === 'sbp' ? 'Done building' : 'End turn'}</button>`;
    el.innerHTML = h;
    if (S.mode && !(canBuild && !v.pending)) { S.mode = null; }
  }

  function awayBlocker() {
    const v = S.view, c = v.conn || [];
    if (v.pending && v.pending.type === 'discard') {
      const i = Object.keys(v.pending.need).map(Number).find((k) => c[k] === false);
      if (i !== undefined) return v.players[i].name;
    }
    if (c[v.active] === false) return v.players[v.active].name;
    return '';
  }

  function stepper(side, r, val, max) {
    return `<div class="stepper"><span>${ICON[r]}</span><span>${RNAME[r]}</span>
      <button data-do="step" data-side="${side}" data-r="${r}" data-d="-1" ${val <= 0 ? 'disabled' : ''} aria-label="less ${RNAME[r]}">−</button>
      <span class="v">${val}</span>
      <button data-do="step" data-side="${side}" data-r="${r}" data-d="1" ${val >= max ? 'disabled' : ''} aria-label="more ${RNAME[r]}">+</button></div>`;
  }

  function renderTrade() {
    const v = S.view, el = $('#tradePanel');
    const ok = S.tradeOpen && v.active === v.you && v.mode === 'play' && v.rolled && !v.pending && v.phase === 'play';
    if (!ok) { el.innerHTML = ''; return; }
    const D = S.draft;
    const hasOffer = !!v.trade;
    const gs = RES.reduce((t, r) => t + (D.give[r] || 0), 0), gt = RES.reduce((t, r) => t + (D.get[r] || 0), 0);
    const bk = S.bank, ratio = v.ratios[bk.give];
    const bankOk = bk.give !== bk.get && v.hand[bk.give] >= ratio && v.bank[bk.get] >= 1;
    const sel = (key) => `<select data-sel="${key}">${RES.map((r) => `<option value="${r}" ${bk[key] === r ? 'selected' : ''}>${ICON[r]} ${RNAME[r]}</option>`).join('')}</select>`;
    el.innerHTML = `<div class="tradebox"><div class="tradegrid">
      <div class="tradecol"><h4>You give</h4>${RES.map((r) => stepper('give', r, D.give[r] || 0, v.hand[r])).join('')}</div>
      <div class="tradecol"><h4>You get</h4>${RES.map((r) => stepper('get', r, D.get[r] || 0, 19)).join('')}</div>
      </div>
      <div class="banktrade" style="margin-top:10px"><button class="btn primary" data-do="sendOffer" ${gs && gt && !hasOffer ? '' : 'disabled'}>Offer to all players</button>
        ${hasOffer ? '<span class="small">Finish your current offer first.</span>' : ''}</div>
      <hr style="border:0;border-top:1px solid var(--line);margin:12px 0">
      <h4 style="margin:0 0 6px;font-size:13px;color:var(--gold2);text-transform:uppercase;letter-spacing:.08em">Bank / harbour</h4>
      <div class="banktrade">Give ${sel('give')} <b>${ratio}</b> for 1 ${sel('get')}
        <button class="btn" data-do="bankTrade" ${bankOk ? '' : 'disabled'}>Trade ${ratio}:1</button></div>
      <div class="ratios">Your rates: ${RES.map((r) => `${ICON[r]} ${v.ratios[r]}:1`).join(' · ')}</div></div>`;
  }

  /* ---- players / log ---- */
  function renderPlayers() {
    const v = S.view;
    const html = v.players.map((p, i) => {
      const off = v.conn && v.conn[i] === false;
      const vp = p.vp !== undefined ? p.vp : p.publicVp;
      const badges = (v.longestHolder === i ? '<span class="badge">Longest Road</span>' : '') + (v.armyHolder === i ? '<span class="badge">Largest Army</span>' : '');
      return `<div class="pl ${v.active === i && v.phase !== 'over' ? 'active' : ''} ${off ? 'away' : ''}">
        <div class="bar" style="background:${p.color}"></div>
        <div><div class="nm">${v.active === i && v.phase !== 'over' ? '▶' : ''} ${esc(p.name)}${i === v.you ? ' <span class="small">(you)</span>' : ''}${off ? ' <span class="small">· offline</span>' : ''} ${badges}</div>
          <div class="meta"><span title="Resource cards">🂠 ${p.cards}</span><span title="Development cards">🎴 ${p.devCount}</span><span title="Knights played">⚔ ${p.knights}</span><span title="Longest road">🛣 ${p.roadLen}</span></div></div>
        <div class="vp">${vp}<small>${i === v.you && p.vp !== p.publicVp ? 'INCL. HIDDEN' : 'POINTS'}</small></div></div>`;
    }).join('');
    const bank = RES.map((r) => `${ICON[r]}${v.bank[r]}`).join(' ');
    $('#players').innerHTML = html + `<div class="bankline">Bank: ${bank} · Dev cards left: ${v.deckCount}</div>`;
  }

  function renderLog() {
    const v = S.view, el = $('#logBox');
    const html = v.log.map((l) => `<div class="logline" style="border-left-color:${l.p >= 0 && v.players[l.p] ? esc(v.players[l.p].color) : 'transparent'}">${esc(l.t)}</div>`).join('');
    if (el.dataset.h === html) return;
    el.innerHTML = html;
    el.dataset.h = html;
    el.scrollTop = el.scrollHeight;
  }

  /* ---- modals ---- */
  let lastModalKey = '';
  function renderModal() {
    const v = S.view, root = $('#modalRoot');
    let m = null;
    if (v.phase === 'over' && !S.dismissOver) m = { type: 'over' };
    else if (v.pending && v.pending.type === 'discard' && v.pending.need[v.you]) m = { type: 'discard', need: v.pending.need[v.you] };
    else if (v.pending && v.pending.type === 'steal' && v.pending.by === v.you) m = { type: 'steal' };
    else if (S.modal) m = S.modal;
    if (!m) { root.innerHTML = ''; lastModalKey = ''; S.disc = {}; return; }
    let body = '';
    if (m.type === 'discard') {
      const sum = RES.reduce((t, r) => t + (S.disc[r] || 0), 0);
      body = `<h2>Discard ${m.need} cards</h2><p>A 7 was rolled and you hold more than 7 cards. Choose exactly <b>${m.need}</b> to give back.</p>
        ${RES.map((r) => stepper('disc', r, S.disc[r] || 0, v.hand[r])).join('')}
        <div class="row"><span class="small" style="align-self:center">${sum}/${m.need} selected</span><button class="btn primary" data-do="discard" ${sum === m.need ? '' : 'disabled'}>Discard</button></div>`;
    } else if (m.type === 'steal') {
      body = `<h2>Steal a card</h2><p>Who do you want to steal from?</p><div class="pickrow">${v.pending.candidates.map((i) => `<button class="btn" data-do="steal" data-i="${i}"><span class="swatch" style="background:${v.players[i].color};display:inline-block;vertical-align:middle"></span> ${esc(v.players[i].name)} (${v.players[i].cards} cards)</button>`).join('')}</div>`;
    } else if (m.type === 'plenty') {
      body = `<h2>Year of Plenty</h2><p>Pick two resources to take from the bank (${m.picks.length}/2).</p>
        <div class="pickrow">${RES.map((r) => `<div class="rescard ${r}" data-do="pick" data-r="${r}"><div class="ic">${ICON[r]}</div><div class="rn">${RNAME[r]}</div></div>`).join('')}</div>
        <div>${m.picks.map((r) => chip(r, 1)).join('') || '<i class="small">nothing yet</i>'}</div>
        <div class="row"><button class="btn" data-do="closeModal">Cancel</button><button class="btn" data-do="clearPicks">Clear</button><button class="btn primary" data-do="confirmPlenty" ${m.picks.length === 2 ? '' : 'disabled'}>Take cards</button></div>`;
    } else if (m.type === 'monopoly') {
      body = `<h2>Monopoly</h2><p>Name a resource: every other player hands you all of theirs.</p>
        <div class="pickrow">${RES.map((r) => `<div class="rescard ${r} ${m.pick === r ? 'sel' : ''}" data-do="pickOne" data-r="${r}"><div class="ic">${ICON[r]}</div><div class="rn">${RNAME[r]}</div></div>`).join('')}</div>
        <div class="row"><button class="btn" data-do="closeModal">Cancel</button><button class="btn primary" data-do="confirmMonopoly" ${m.pick ? '' : 'disabled'}>Take them all</button></div>`;
    } else if (m.type === 'confirm') {
      body = `<h2>${esc(m.title)}</h2><p>${esc(m.text)}</p><div class="row">${m.buttons.map((b) => `<button class="btn ${b.cls || ''}" data-do="${b.do}">${esc(b.label)}</button>`).join('')}</div>`;
    } else if (m.type === 'over') {
      const order = v.players.map((p, i) => ({ p, i })).sort((a, b) => (b.p.vp || 0) - (a.p.vp || 0) || (a.i === v.winner ? -1 : 1));
      body = `<div class="confetti">🏆</div><h2 style="text-align:center">${esc(v.players[v.winner].name)} wins!</h2>
        <div class="podium">${order.map(({ p, i }) => `<div class="pl ${i === v.winner ? 'active' : ''}"><div class="bar" style="background:${p.color}"></div>
          <div><div class="nm">${esc(p.name)}${i === v.you ? ' <span class="small">(you)</span>' : ''}</div><div class="meta"><span>⚔ ${p.knights} knights</span><span>🛣 ${p.roadLen} road</span>
          ${v.longestHolder === i ? '<span class="badge">Longest Road</span>' : ''}${v.armyHolder === i ? '<span class="badge">Largest Army</span>' : ''}</div></div><div class="vp">${p.vp}<small>POINTS</small></div></div>`).join('')}</div>
        <div class="row"><button class="btn" data-do="dismissOver">Look at the board</button><button class="btn primary" data-do="endForGood">Back to menu</button></div>`;
    }
    const key = JSON.stringify([m, S.disc, v.hand]);
    if (key === lastModalKey) return;
    lastModalKey = key;
    root.innerHTML = `<div class="overlay"><div class="modal" role="dialog" aria-modal="true">${body}</div></div>`;
  }

  /* --------------------------------------------------------------- events */
  const Do = {
    create: () => startHost(null),
    join: () => {
      const name = myName(), code = $('#codeInput').value.trim().toUpperCase();
      if (!name) { homeMsg('Please enter your name first.', true); return $('#nameInput').focus(); }
      if (code.length !== 5) { homeMsg('Room codes are 5 characters.', true); return $('#codeInput').focus(); }
      startGuest(code, name, Net.randToken());
    },
    resumeHost: () => { const s = Net.savedHost(); if (s) startHost(s); },
    forgetHost: () => { Net.forgetHost(); renderHome(); },
    rejoin: () => { const g = Net.store.get(GUEST_KEY); if (g) startGuest(g.code, g.name, g.token); },
    forgetGuest: () => { Net.store.del(GUEST_KEY); renderHome(); },
    copyLink: () => {
      const url = `${location.origin}${location.pathname}?room=${S.code}`;
      const done = () => toast('Invite link copied!', 'info');
      if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(url).then(done, () => window.prompt('Copy this link:', url));
      else window.prompt('Copy this link:', url);
    },
    leave: () => {
      if (S.role === 'host') {
        S.modal = {
          type: 'confirm', title: 'Leave the room?',
          text: 'You are the host: if you close this, other players are disconnected. You can pause and resume this exact game later from the home page (players will rejoin automatically while their tabs are open).',
          buttons: [{ label: 'Keep playing', do: 'closeModal' }, { label: 'Pause & leave', do: 'pauseLeave', cls: 'primary' }, { label: 'End for good', do: 'endForGood', cls: 'danger' }],
        };
      } else {
        S.modal = {
          type: 'confirm', title: 'Leave the game?', text: 'You can rejoin later from the home page as long as the host keeps the game open.',
          buttons: [{ label: 'Stay', do: 'closeModal' }, { label: 'Leave', do: 'guestLeave', cls: 'danger' }],
        };
      }
      if (S.screen === 'game') renderModal(); else showLobbyModal();
    },
    pauseLeave: () => { if (S.net) S.net.close(false); S.modal = null; lastModalKey = ''; $('#modalRoot').innerHTML = ''; goHome('Game paused. Use Resume to continue.'); },
    endForGood: () => { Net.forgetHost(); Net.store.del(GUEST_KEY); S.modal = null; lastModalKey = ''; $('#modalRoot').innerHTML = ''; goHome(); },
    guestLeave: () => { Net.store.del(GUEST_KEY); S.modal = null; lastModalKey = ''; $('#modalRoot').innerHTML = ''; goHome(); },
    closeModal: () => { S.modal = null; lastModalKey = ''; if (S.screen === 'game') renderModal(); else $('#modalRoot').innerHTML = ''; },
    dismissOver: () => { S.dismissOver = true; renderModal(); },
    togglePalette: () => { S.palette = !S.palette; renderLobby(); },
    pickColor: (el) => { send({ t: 'profile', color: el.dataset.c }); S.palette = false; },
    kick: (el) => send({ t: 'kick', idx: +el.dataset.i }),
    start: () => send({ t: 'startGame' }),
    toggleSide: () => { document.body.classList.toggle('side-open'); },
    toggleView: () => {
      S.pref3d = !S.pref3d;
      Net.store.set('hexlands.view', S.pref3d ? '3d' : '2d');
      if (S.view) renderBoard();
    },
    viewReset: () => { if (S.b3d) S.b3d.resetView(); },
    viewRot: (el) => { if (S.b3d) S.b3d.rotate(+el.dataset.d); },
    tab: (el) => {
      S.tab = el.dataset.tab;
      document.querySelectorAll('.tab').forEach((t) => t.classList.toggle('active', t === el));
      $('#logBox').hidden = S.tab !== 'log';
      $('#chatBox').hidden = S.tab !== 'chat';
      $('#chatFormGame').hidden = S.tab !== 'chat';
      if (S.tab === 'chat') { $('#chatDot').hidden = true; const b = $('#chatBox'); b.scrollTop = b.scrollHeight; }
    },
    roll: () => act('roll'),
    endTurn: () => { S.tradeOpen = false; act('endTurn'); },
    mode: (el) => { const m = el.dataset.m; S.mode = S.mode === m ? null : m; S.tradeOpen = false; renderGame(); },
    buyDev: () => act('buyDev'),
    toggleTrade: () => { S.tradeOpen = !S.tradeOpen; S.mode = null; renderGame(); },
    skip: () => send({ t: 'skip' }),
    vtx: (el) => {
      const id = +el.dataset.id;
      if (S.view.phase === 'setup' || S.mode === 'settlement') act('placeSettlement', { v: id });
      else if (S.mode === 'city') act('upgradeCity', { v: id });
    },
    edge: (el) => act('placeRoad', { e: +el.dataset.id }),
    hex: (el) => act('moveRobber', { hex: +el.dataset.id }),
    steal: (el) => act('steal', { target: +el.dataset.i }),
    step: (el) => {
      const { side, r } = el.dataset, d = +el.dataset.d;
      if (side === 'disc') {
        S.disc[r] = Math.max(0, Math.min(S.view.hand[r], (S.disc[r] || 0) + d));
        return renderModal();
      }
      const other = side === 'give' ? 'get' : 'give';
      const cur = S.draft[side][r] || 0;
      const max = side === 'give' ? S.view.hand[r] : 19;
      const nv = Math.max(0, Math.min(max, cur + d));
      S.draft[side][r] = nv;
      if (nv > 0) S.draft[other][r] = 0;
      renderTrade();
    },
    sendOffer: () => act('proposeTrade', { give: S.draft.give, get: S.draft.get }),
    bankTrade: () => act('bankTrade', { give: S.bank.give, get: S.bank.get }),
    respond: (el) => act('respondTrade', { accept: el.dataset.yes === '1' }),
    confirm: (el) => act('confirmTrade', { with: +el.dataset.i }),
    cancelOffer: () => act('cancelTrade'),
    discard: () => { const c = {}; RES.forEach((r) => { if (S.disc[r]) c[r] = S.disc[r]; }); act('discard', { cards: c }); S.disc = {}; },
    playDev: (el) => {
      const t = el.dataset.type;
      if (t === 'knight') act('playKnight');
      else if (t === 'roadbuilding') act('playRoadBuilding');
      else if (t === 'plenty') { S.modal = { type: 'plenty', picks: [] }; renderModal(); }
      else if (t === 'monopoly') { S.modal = { type: 'monopoly', pick: null }; renderModal(); }
    },
    pick: (el) => { if (S.modal && S.modal.picks.length < 2) S.modal.picks.push(el.dataset.r); renderModal(); },
    clearPicks: () => { if (S.modal) S.modal.picks = []; renderModal(); },
    confirmPlenty: () => { const p = S.modal.picks; S.modal = null; act('playPlenty', { r1: p[0], r2: p[1] }); renderModal(); },
    pickOne: (el) => { if (S.modal) S.modal.pick = el.dataset.r; renderModal(); },
    confirmMonopoly: () => { const r = S.modal.pick; S.modal = null; act('playMonopoly', { res: r }); renderModal(); },
  };

  function showLobbyModal() {
    const m = S.modal;
    if (!m) { $('#modalRoot').innerHTML = ''; return; }
    lastModalKey = '';
    $('#modalRoot').innerHTML = `<div class="overlay"><div class="modal"><h2>${esc(m.title)}</h2><p>${esc(m.text)}</p><div class="row">${m.buttons.map((b) => `<button class="btn ${b.cls || ''}" data-do="${b.do}">${esc(b.label)}</button>`).join('')}</div></div></div>`;
  }

  document.addEventListener('click', (e) => {
    const el = e.target.closest('[data-do]');
    if (!el || el.disabled) return;
    const f = Do[el.dataset.do];
    if (f) f(el);
  });
  document.addEventListener('change', (e) => {
    const t = e.target;
    if (t.dataset.sel) { S.bank[t.dataset.sel] = t.value; renderTrade(); }
    else if (t.id === 'myName') send({ t: 'profile', name: t.value });
    else if (t.id === 'optVp' || t.id === 'optSbp') send({ t: 'opts', vp: $('#optVp').value, sbp: $('#optSbp').value });
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      if (S.modal && S.modal.type !== 'over') Do.closeModal();
      else if (S.mode) { S.mode = null; renderGame(); }
    }
    if (e.key === 'Enter' && e.target.id === 'myName') e.target.blur();
    if (e.key === 'Enter' && (e.target.id === 'nameInput' || e.target.id === 'codeInput')) {
      if ($('#codeInput').value.trim()) Do.join(); else Do.create();
    }
  });
  document.addEventListener('submit', (e) => {
    const f = e.target.closest('[data-chat]');
    if (!f) return;
    e.preventDefault();
    const i = f.querySelector('input');
    const text = i.value.trim();
    if (text) send({ t: 'chat', text });
    i.value = '';
  });

  /* ----------------------------------------------------------------- init */
  function init() {
    S.can3d = !!(window.Board3D && window.Board3D.supported());
    S.pref3d = Net.store.get('hexlands.view') !== '2d';
    const name = Net.store.get(NAME_KEY);
    if (name) $('#nameInput').value = name;
    const room = new URLSearchParams(location.search).get('room');
    if (room) { $('#codeInput').value = room.toUpperCase().slice(0, 5); }
    renderHome();
    // survive an accidental refresh: pick the same seat back up automatically
    const auto = safe(() => sessionStorage.getItem(AUTO_KEY));
    if (auto === 'host') { const s = Net.savedHost(); if (s) return startHost(s); }
    if (auto === 'guest') { const g = Net.store.get(GUEST_KEY); if (g) return startGuest(g.code, g.name, g.token); }
    if (room && name) $('#codeInput').focus();
    else if (!name) $('#nameInput').focus();
  }
  init();
})();
