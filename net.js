'use strict';
/*
 * Peer-to-peer networking for Hexlands (WebRTC via PeerJS).
 *
 * One player's browser is the HOST: it owns the authoritative Game object,
 * validates every action and sends each player their own private view.
 * Everyone else is a GUEST that connects straight to the host with a room code.
 * No game server is needed; PeerJS's free public broker is only used for the
 * initial handshake (it never sees game traffic).
 *
 * UI contract (same for host and guests):
 *   const net = Net.host({...}, cb)  or  Net.join({...}, cb)
 *   net.send(msg)                      -> talk to the host
 *   cb.onMsg(msg), cb.onStatus(status) -> things coming back
 */
(function (root) {
  const PEER_PREFIX = 'hexlands-v1-';
  const CDNS = [
    'https://cdn.jsdelivr.net/npm/peerjs@1.5.4/dist/peerjs.min.js',
    'https://unpkg.com/peerjs@1.5.4/dist/peerjs.min.js',
  ];
  const PALETTE = ['#e0463c', '#3b82d6', '#f0a02c', '#f2efe6', '#3fae5a', '#8a5a2b', '#9b59b6', '#17a99a', '#ff7eb6', '#7f8c8d', '#e8d33a', '#2b3a4a'];
  const CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const HOST_KEY = 'hexlands.host';

  const randCode = () => Array.from({ length: 5 }, () => CODE_CHARS[Math.floor(Math.random() * CODE_CHARS.length)]).join('');
  const randToken = () => Math.random().toString(36).slice(2) + Date.now().toString(36);
  const colorAt = (i) => (i < PALETTE.length ? PALETTE[i] : `hsl(${(i * 137.5) % 360} 62% 52%)`);
  const safe = (fn) => { try { return fn(); } catch (e) { return undefined; } };
  const store = {
    get: (k) => safe(() => JSON.parse(localStorage.getItem(k))),
    set: (k, v) => safe(() => localStorage.setItem(k, JSON.stringify(v))),
    del: (k) => safe(() => localStorage.removeItem(k)),
  };

  function loadPeerJS() {
    if (root.Peer) return Promise.resolve();
    return new Promise((resolve, reject) => {
      let i = 0;
      const next = () => {
        if (i >= CDNS.length) return reject(new Error('Could not load the PeerJS library (are you offline?)'));
        const s = document.createElement('script');
        s.src = CDNS[i++];
        s.onload = () => (root.Peer ? resolve() : next());
        s.onerror = next;
        document.head.appendChild(s);
      };
      next();
    });
  }

  const ICE = {
    iceServers: [
      { urls: 'stun:stun.l.google.com:19302' },
      { urls: 'stun:stun1.l.google.com:19302' },
      { urls: 'stun:global.stun.twilio.com:3478' },
    ],
  };
  const peerOpts = () => {
    const cfg = root.HEXLANDS_CONFIG || {};
    const ice = (cfg.iceServers || []).concat(ICE.iceServers);
    return Object.assign({ debug: 0, config: { iceServers: ice } }, cfg.peer || {});
  };

  /* ======================================================================== */
  /*                                   HOST                                   */
  /* ======================================================================== */
  class HostRoom {
    constructor(init, cb) {
      this.cb = cb;
      const saved = init.saved || null;
      this.code = saved ? saved.code : randCode();
      this.token = init.token;
      this.members = saved
        ? saved.members.map((m) => ({ token: m.token, name: m.name, color: m.color, conn: null, connected: false, host: m.token === init.token }))
        : [{ token: init.token, name: init.name, color: colorAt(0), conn: null, connected: true, host: true }];
      this.opts = saved ? saved.opts : { vp: 10, sbp: 'auto' };
      this.game = saved && saved.game ? root.HexGame.Game.restore(saved.game) : null;
      this.chat = saved ? saved.chat || [] : [];
      this.closed = false;
      this.peer = null;
      this.saveTimer = null;
      this.retries = 0;
      this.status = 'connecting';
      const me = this.members.find((m) => m.host);
      if (me) { me.connected = true; if (init.name) me.name = init.name; }
    }

    async start() {
      this.cb.onStatus && this.cb.onStatus('connecting');
      await loadPeerJS();
      this.openPeer();
    }

    openPeer() {
      if (this.closed) return;
      const peer = new root.Peer(PEER_PREFIX + this.code, peerOpts());
      this.peer = peer;
      peer.on('open', () => {
        this.retries = 0;
        this.setStatus('ready');
        this.sendAllState();
        this.persist();
      });
      peer.on('connection', (conn) => this.onConnection(conn));
      peer.on('disconnected', () => { if (!this.closed) safe(() => peer.reconnect()); });
      peer.on('error', (err) => {
        if (this.closed) return;
        if (err.type === 'unavailable-id') {
          if (this.game || this.resumed) {
            // resuming: the broker may still think the old session is alive
            if (this.retries++ < 12) return setTimeout(() => { safe(() => peer.destroy()); this.openPeer(); }, 2500);
            return this.setStatus('error', 'That room code is still in use. Wait a few seconds and try resuming again.');
          }
          this.code = randCode();
          safe(() => peer.destroy());
          return this.openPeer();
        }
        if (err.type === 'peer-unavailable') return;
        if (err.type === 'network' || err.type === 'server-error' || err.type === 'socket-error' || err.type === 'socket-closed') {
          this.setStatus('lost', 'Lost connection to the matchmaking service. Players already connected stay connected; new players can\'t join until it returns.');
          if (this.retries++ < 30) setTimeout(() => { if (!this.closed) safe(() => peer.reconnect()); }, 3000);
          return;
        }
        this.setStatus('error', 'Network error: ' + err.type);
      });
    }

    setStatus(s, detail) { this.status = s; this.cb.onStatus && this.cb.onStatus(s, detail); }

    onConnection(conn) {
      conn.on('data', (msg) => this.onData(conn, msg));
      conn.on('close', () => this.onClose(conn));
      conn.on('error', () => this.onClose(conn));
    }

    memberOf(conn) { return this.members.find((m) => m.conn === conn); }

    onClose(conn) {
      const m = this.memberOf(conn);
      if (!m) return;
      m.conn = null;
      m.connected = false;
      this.sysChat(`${m.name} disconnected`);
      this.broadcast();
    }

    onData(conn, msg) {
      if (!msg || typeof msg !== 'object') return;
      if (msg.t === 'join') return this.onJoin(conn, msg);
      const m = this.memberOf(conn);
      if (!m) return;
      this.handle(m, msg);
    }

    onJoin(conn, msg) {
      const name = String(msg.name || 'Player').trim().slice(0, 16) || 'Player';
      const token = String(msg.token || '');
      let m = this.members.find((x) => x.token === token);
      if (m) {
        if (m.conn && m.conn !== conn) safe(() => m.conn.close());
        m.conn = conn;
        m.connected = true;
        if (!this.game) m.name = name;
        this.sysChat(`${m.name} reconnected`);
      } else {
        if (this.game) return this.reject(conn, 'This game has already started.');
        if (this.members.length >= 24) return this.reject(conn, 'The room is full (24 players).');
        const used = new Set(this.members.map((x) => x.color));
        let ci = 0;
        while (used.has(colorAt(ci))) ci++;
        m = { token, name: this.uniqueName(name), color: colorAt(ci), conn, connected: true, host: false };
        this.members.push(m);
        this.sysChat(`${m.name} joined`);
      }
      this.broadcast();
      this.persist();
    }

    uniqueName(n) {
      let name = n, k = 2;
      while (this.members.some((x) => x.name === name)) name = n.slice(0, 13) + ' ' + k++;
      return name;
    }

    reject(conn, reason) {
      safe(() => conn.send({ t: 'reject', reason }));
      setTimeout(() => safe(() => conn.close()), 300);
    }

    /* ---- message handling (also used by the host's own UI) ---- */
    handle(m, msg) {
      const idx = this.members.indexOf(m);
      const err = (text) => this.sendTo(m, { t: 'err', msg: text });
      switch (msg.t) {
        case 'profile': {
          if (this.game) return;
          if (typeof msg.name === 'string') {
            const n = msg.name.trim().slice(0, 16);
            if (n && !this.members.some((x) => x !== m && x.name === n)) m.name = n;
          }
          if (typeof msg.color === 'string' && !this.members.some((x) => x !== m && x.color === msg.color)) m.color = msg.color;
          break;
        }
        case 'opts': {
          if (!m.host || this.game) return;
          const vp = Math.max(3, Math.min(30, parseInt(msg.vp, 10) || 10));
          const sbp = ['auto', 'on', 'off'].includes(msg.sbp) ? msg.sbp : 'auto';
          this.opts = { vp, sbp };
          break;
        }
        case 'kick': {
          if (!m.host || this.game) return;
          const t = this.members[msg.idx];
          if (!t || t.host) return;
          this.members.splice(msg.idx, 1);
          if (t.conn) { safe(() => t.conn.send({ t: 'kicked' })); setTimeout(() => safe(() => t.conn.close()), 300); }
          this.sysChat(`${t.name} was removed`);
          break;
        }
        case 'startGame': {
          if (!m.host || this.game) return;
          if (this.members.length < 2) return err('You need at least 2 players.');
          this.startGame();
          return;
        }
        case 'act': {
          if (!this.game) return;
          const r = this.game.act(idx, String(msg.a), msg.p || {});
          if (r.error) return err(r.error);
          this.sendAllState();
          this.persist();
          return;
        }
        case 'skip': {
          if (!m.host || !this.game || this.game.phase === 'over') return;
          const g = this.game;
          let who = -1;
          if (g.pending && g.pending.type === 'discard') {
            who = Object.keys(g.pending.need).map(Number).find((i) => !this.members[i].connected);
          }
          if (who === undefined || who === -1) who = this.members[g.active] && !this.members[g.active].connected ? g.active : -1;
          if (who === -1) return err('Everyone who needs to act is connected.');
          g.autoResolve(who);
          g.log(`${g.players[who].name} is away - the host skipped for them.`);
          this.sendAllState();
          this.persist();
          return;
        }
        case 'chat': {
          const text = String(msg.text || '').trim().slice(0, 300);
          if (!text) return;
          this.chat.push({ n: m.name, c: m.color, text });
          if (this.chat.length > 100) this.chat.shift();
          this.pushAll({ t: 'chat', line: this.chat[this.chat.length - 1] });
          this.persist();
          return;
        }
        case 'ping': return;
        default: return;
      }
      this.broadcast();
      this.persist();
    }

    startGame() {
      const order = this.members.slice();
      for (let i = order.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [order[i], order[j]] = [order[j], order[i]];
      }
      this.members = order;
      const sbp = this.opts.sbp === 'auto' ? null : this.opts.sbp === 'on';
      this.game = new root.HexGame.Game(order.map((m) => ({ id: m.token, name: m.name, color: m.color })), { vp: this.opts.vp, sbp });
      this.sendAllState();
      this.persist();
    }

    /* ---- outbound ---- */
    sendTo(m, msg) {
      if (m.host) { const copy = JSON.parse(JSON.stringify(msg)); return this.cb.onMsg && Promise.resolve().then(() => this.cb.onMsg(copy)); }
      if (m.conn && m.conn.open) safe(() => m.conn.send(msg));
    }
    pushAll(msg) { this.members.forEach((m) => this.sendTo(m, msg)); }

    lobbyMsg(i) {
      return {
        t: 'lobby', code: this.code, you: i, started: !!this.game, opts: this.opts,
        members: this.members.map((x) => ({ name: x.name, color: x.color, connected: x.connected, host: x.host })),
        chat: this.chat,
        status: this.status,
      };
    }
    broadcast() {
      this.members.forEach((m, i) => this.sendTo(m, this.lobbyMsg(i)));
      if (this.game) this.sendAllState();
    }
    sendAllState() {
      if (!this.game) return this.broadcast();
      const conn = this.members.map((m) => !!m.connected);
      const board = this.game.boardForClient();
      this.members.forEach((m, i) => {
        this.sendTo(m, this.lobbyMsg(i));
        this.sendTo(m, { t: 'game', board, view: this.game.view(i, conn) });
      });
    }
    sysChat(text) {
      this.chat.push({ n: '', c: '', text });
      if (this.chat.length > 100) this.chat.shift();
      this.pushAll({ t: 'chat', line: this.chat[this.chat.length - 1] });
    }

    persist() {
      clearTimeout(this.saveTimer);
      this.saveTimer = setTimeout(() => {
        store.set(HOST_KEY, {
          code: this.code, token: this.token, name: (this.members.find((m) => m.host) || {}).name,
          members: this.members.map((m) => ({ token: m.token, name: m.name, color: m.color })),
          opts: this.opts, game: this.game ? JSON.parse(JSON.stringify(this.game)) : null, chat: this.chat.slice(-40),
          started: !!this.game, over: this.game ? this.game.phase === 'over' : false, savedAt: Date.now(),
        });
      }, 150);
    }

    send(msg) {
      const m = this.members.find((x) => x.host);
      if (m) this.handle(m, msg);
    }

    close(forget) {
      this.closed = true;
      clearTimeout(this.saveTimer);
      this.members.forEach((m) => { if (m.conn) safe(() => m.conn.close()); });
      if (this.peer) safe(() => this.peer.destroy());
      if (forget) store.del(HOST_KEY);
    }
  }

  /* ======================================================================== */
  /*                                  GUEST                                   */
  /* ======================================================================== */
  class Guest {
    constructor(init, cb) {
      this.cb = cb;
      this.code = init.code.toUpperCase().trim();
      this.name = init.name;
      this.token = init.token;
      this.closed = false;
      this.conn = null;
      this.peer = null;
      this.everJoined = false;
      this.attempts = 0;
      this.timer = null;
    }

    async start() {
      this.cb.onStatus && this.cb.onStatus('connecting');
      await loadPeerJS();
      this.peer = new root.Peer(undefined, peerOpts());
      this.peer.on('open', () => this.connect());
      this.peer.on('disconnected', () => { if (!this.closed) safe(() => this.peer.reconnect()); });
      this.peer.on('error', (err) => {
        if (this.closed) return;
        if (err.type === 'peer-unavailable') {
          this.attempts++;
          if (!this.everJoined && this.attempts >= 3) {
            this.cb.onStatus && this.cb.onStatus('error', `No room found with code ${this.code}. Check the code, and make sure the host still has the game open.`);
            return;
          }
          return this.retryLater();
        }
        if (err.type === 'network' || err.type === 'server-error' || err.type === 'socket-error' || err.type === 'socket-closed') return this.retryLater();
        this.cb.onStatus && this.cb.onStatus('error', 'Network error: ' + err.type);
      });
    }

    connect() {
      if (this.closed) return;
      clearTimeout(this.timer);
      if (this.conn) safe(() => this.conn.close());
      const conn = this.peer.connect(PEER_PREFIX + this.code, { reliable: true, serialization: 'json' });
      this.conn = conn;
      let opened = false;
      const giveUp = setTimeout(() => { if (!opened && !this.closed) { safe(() => conn.close()); this.retryLater(); } }, 12000);
      conn.on('open', () => {
        opened = true;
        clearTimeout(giveUp);
        this.attempts = 0;
        conn.send({ t: 'join', name: this.name, token: this.token });
      });
      conn.on('data', (msg) => {
        if (!msg) return;
        if (msg.t === 'lobby') { this.everJoined = true; this.cb.onStatus && this.cb.onStatus('ready'); }
        if (msg.t === 'reject' || msg.t === 'kicked') { this.closed = true; }
        this.cb.onMsg && this.cb.onMsg(msg);
      });
      const lost = () => {
        clearTimeout(giveUp);
        if (this.closed || this.conn !== conn) return;
        this.cb.onStatus && this.cb.onStatus('lost');
        this.retryLater();
      };
      conn.on('close', lost);
      conn.on('error', lost);
    }

    retryLater() {
      if (this.closed) return;
      clearTimeout(this.timer);
      this.timer = setTimeout(() => {
        if (this.closed) return;
        if (this.peer && this.peer.open) this.connect();
        else if (this.peer && this.peer.disconnected) safe(() => this.peer.reconnect());
      }, 3000);
    }

    send(msg) { if (this.conn && this.conn.open) safe(() => this.conn.send(msg)); }

    close() {
      this.closed = true;
      clearTimeout(this.timer);
      if (this.conn) safe(() => this.conn.close());
      if (this.peer) safe(() => this.peer.destroy());
    }
  }

  const Net = {
    PALETTE,
    colorAt,
    randToken,
    savedHost: () => store.get(HOST_KEY),
    forgetHost: () => store.del(HOST_KEY),
    store,
    async host(init, cb) {
      const h = new HostRoom(init, cb);
      h.resumed = !!init.saved;
      await h.start();
      return h;
    },
    async join(init, cb) {
      const g = new Guest(init, cb);
      await g.start();
      return g;
    },
  };
  root.HexNet = Net;
})(typeof window !== 'undefined' ? window : globalThis);
