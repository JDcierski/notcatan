// In-browser stand-in for PeerJS used only by tests: tabs in the same browser
// context talk through BroadcastChannel. API subset used by net.js.
(() => {
  const bc = new BroadcastChannel('mockpeer');
  const peers = new Map();
  const rid = () => Math.random().toString(36).slice(2);
  class Em {
    constructor() { this._h = {}; }
    on(e, f) { (this._h[e] = this._h[e] || []).push(f); return this; }
    emit(e, ...a) { (this._h[e] || []).slice().forEach((f) => f(...a)); }
  }
  class Conn extends Em {
    constructor(peer, remote, cid) { super(); this.peer = peer; this.remote = remote; this.cid = cid; this.open = false; this.closed = false; }
    send(d) { if (this.open) bc.postMessage({ k: 'data', to: this.remote, cid: this.cid, d: JSON.parse(JSON.stringify(d)) }); }
    _open() { this.open = true; setTimeout(() => this.emit('open'), 0); }
    close() {
      if (this.closed) return;
      this.closed = true; this.open = false;
      bc.postMessage({ k: 'close', to: this.remote, cid: this.cid });
      this.emit('close');
    }
  }
  const constructing = [];
  class Peer extends Em {
    constructor(id) {
      super();
      this.id = id || 'anon-' + rid();
      this.open = false; this.destroyed = false; this.conns = new Map(); this._pending = new Map();
      constructing.push(this);
      const finish = () => { peers.set(this.id, this); this.open = true; this.emit('open', this.id); };
      if (id) {
        const r = rid();
        this._pending.set(r, () => { this.destroyed = true; this.emit('error', { type: 'unavailable-id' }); });
        bc.postMessage({ k: 'ping', id, r });
        setTimeout(() => { if (this._pending.delete(r)) finish(); }, 150);
      } else setTimeout(finish, 10);
    }
    connect(target) {
      const cid = rid();
      const c = new Conn(this, target, cid);
      this.conns.set(cid, c);
      bc.postMessage({ k: 'conn', to: target, from: this.id, cid });
      c._t = setTimeout(() => { if (!c.open) { this.conns.delete(cid); this.emit('error', { type: 'peer-unavailable' }); } }, 700);
      return c;
    }
    reconnect() {}
    destroy() {
      if (this.destroyed) return; this.destroyed = true; this.open = false;
      this.conns.forEach((c) => c.close());
      peers.delete(this.id);
    }
  }
  bc.onmessage = ({ data: m }) => {
    if (m.k === 'ping') { const p = peers.get(m.id); if (p && p.open) bc.postMessage({ k: 'pong', r: m.r }); return; }
    if (m.k === 'pong') { for (const p of constructing) { const f = p._pending.get(m.r); if (f) { p._pending.delete(m.r); f(); } } return; }
    const p = peers.get(m.to);
    if (!p) return;
    if (m.k === 'conn') {
      const c = new Conn(p, m.from, m.cid);
      p.conns.set(m.cid, c); p.emit('connection', c); c._open();
      bc.postMessage({ k: 'connack', to: m.from, cid: m.cid });
    } else if (m.k === 'connack') { const c = p.conns.get(m.cid); if (c) { clearTimeout(c._t); c._open(); } }
    else if (m.k === 'data') { const c = p.conns.get(m.cid); if (c) c.emit('data', m.d); }
    else if (m.k === 'close') { const c = p.conns.get(m.cid); if (c && !c.closed) { c.closed = true; c.open = false; p.conns.delete(m.cid); c.emit('close'); } }
  };
  window.Peer = Peer;
  window.addEventListener('pagehide', () => peers.forEach((p) => p.destroy()));
})();
