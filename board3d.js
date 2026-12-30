'use strict';
/*
 * 3D board renderer for Hexlands (Three.js, vendored in vendor/three.min.js).
 *
 *   const b = new Board3D(wrapElement, canvasElement, onPick);
 *   b.setBoard(board);                    // when a new island is dealt
 *   b.update(view, targets, flashNum);    // after every state change
 *   b.setActive(true/false);              // pause rendering when hidden
 *
 * Coordinates: the engine's board is 2D (x right, y down); here x -> X, y -> Z, Y is up.
 * Everything static (tiles, trees, hills...) is merged into a handful of meshes so the
 * whole island costs only a few dozen draw calls, even for 60+ hex boards.
 */
(function (root) {
  const T = root.THREE;
  if (!T) return;

  if (T.ColorManagement) T.ColorManagement.legacyMode = false; // hex colours are sRGB, lighting is linear

  const TOP = 0.36, SLAB = 0.07, SEA_Y = 0.13;
  const SAND = 0xd9c58c;
  const TERRAIN = { wood: 0x3d7a3a, brick: 0xb86533, sheep: 0x93c957, wheat: 0xe3be45, ore: 0x8793a0, desert: 0xe7d6a2 };
  const PORT_BG = { wood: '#4f8f45', brick: '#c26a38', sheep: '#a6d46c', wheat: '#ecc84e', ore: '#9aa6b2', any: '#efe4c8' };
  const ICON = { wood: '🌲', brick: '🧱', sheep: '🐑', wheat: '🌾', ore: '⛰️' };

  /* ------------------------------------------------------------- helpers */
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
  const easeOutBack = (t) => { const c1 = 1.70158, c3 = c1 + 1; return 1 + c3 * Math.pow(t - 1, 3) + c1 * Math.pow(t - 1, 2); };
  const easeOutCubic = (t) => 1 - Math.pow(1 - t, 3);

  function toColor(c) {
    if (typeof c === 'number') return new T.Color(c);
    const m = /^hsl\(\s*([\d.]+)[\s,]+([\d.]+)%[\s,]+([\d.]+)%/.exec(c || '');
    if (m) return new T.Color().setHSL(m[1] / 360, m[2] / 100, m[3] / 100).convertSRGBToLinear();
    return new T.Color(c || '#888');
  }
  function rng(seed) {
    let a = seed >>> 0;
    return () => {
      a = (a + 0x6D2B79F5) >>> 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }
  const jitter = (hex, rnd, amt) => {
    const c = new T.Color(hex);
    const k = 1 + (rnd() - 0.5) * amt;
    return c.multiplyScalar(k);
  };

  // merges many transformed primitives into one vertex-coloured geometry
  class Builder {
    constructor() { this.pos = []; this.nor = []; this.col = []; this.m = new T.Matrix4(); this.q = new T.Quaternion(); this.e = new T.Euler(); this.p = new T.Vector3(); this.s = new T.Vector3(); }
    add(geom, x, y, z, sx, sy, sz, ry, color, rx, rz) {
      const g = geom.index ? geom.toNonIndexed() : geom.clone();
      this.e.set(rx || 0, ry || 0, rz || 0);
      this.q.setFromEuler(this.e);
      this.p.set(x, y, z);
      this.s.set(sx, sy, sz);
      this.m.compose(this.p, this.q, this.s);
      g.applyMatrix4(this.m);
      const pa = g.attributes.position.array, na = g.attributes.normal.array;
      const c = color instanceof T.Color ? color : new T.Color(color);
      for (let i = 0; i < pa.length; i++) { this.pos.push(pa[i]); this.nor.push(na[i]); }
      for (let i = 0; i < pa.length / 3; i++) this.col.push(c.r, c.g, c.b);
      g.dispose();
    }
    build() {
      const g = new T.BufferGeometry();
      g.setAttribute('position', new T.Float32BufferAttribute(this.pos, 3));
      g.setAttribute('normal', new T.Float32BufferAttribute(this.nor, 3));
      g.setAttribute('color', new T.Float32BufferAttribute(this.col, 3));
      g.computeBoundingSphere();
      return g;
    }
  }

  // unit primitives (scaled when added)
  const G = {
    cone8: new T.ConeGeometry(1, 1, 8), cone5: new T.ConeGeometry(1, 1, 5), cone4: new T.ConeGeometry(1, 1, 4),
    cyl6: new T.CylinderGeometry(1, 1, 1, 6), cyl8: new T.CylinderGeometry(1, 1, 1, 8),
    sph: new T.SphereGeometry(1, 9, 6), ico: new T.IcosahedronGeometry(1, 0), box: new T.BoxGeometry(1, 1, 1),
    tileBase: new T.CylinderGeometry(0.985, 0.985, TOP - SLAB, 6), tileSlab: new T.CylinderGeometry(0.915, 0.95, SLAB, 6),
  };

  function numberTexture(n) {
    const c = document.createElement('canvas'); c.width = c.height = 128;
    const x = c.getContext('2d');
    const red = n === 6 || n === 8;
    x.fillStyle = '#f5ead0'; x.beginPath(); x.arc(64, 64, 60, 0, 7); x.fill();
    x.lineWidth = 4; x.strokeStyle = '#7a6638'; x.stroke();
    x.fillStyle = red ? '#b3261e' : '#2b2415';
    x.font = 'bold 62px Georgia, "Times New Roman", serif'; x.textAlign = 'center'; x.textBaseline = 'middle';
    x.fillText(String(n), 64, 56);
    const pips = 6 - Math.abs(7 - n);
    for (let i = 0; i < pips; i++) { x.beginPath(); x.arc(64 + (i - (pips - 1) / 2) * 11, 100, 3.6, 0, 7); x.fill(); }
    const t = new T.CanvasTexture(c); t.anisotropy = 4; t.encoding = T.sRGBEncoding; return t;
  }
  function portTexture(type) {
    const c = document.createElement('canvas'); c.width = c.height = 128;
    const x = c.getContext('2d');
    x.fillStyle = PORT_BG[type]; x.beginPath(); x.arc(64, 64, 60, 0, 7); x.fill();
    x.lineWidth = 6; x.strokeStyle = '#6b4a22'; x.stroke();
    x.fillStyle = '#2d200c'; x.textAlign = 'center'; x.textBaseline = 'middle';
    x.font = 'bold 40px Georgia, serif';
    x.fillText(type === 'any' ? '3:1' : '2:1', 64, type === 'any' ? 50 : 40);
    x.font = type === 'any' ? 'bold 44px Georgia, serif' : '46px "Apple Color Emoji","Segoe UI Emoji","Noto Color Emoji",sans-serif';
    x.fillText(type === 'any' ? '?' : ICON[type], 64, type === 'any' ? 92 : 88);
    const t = new T.CanvasTexture(c); t.anisotropy = 4; t.encoding = T.sRGBEncoding; return t;
  }

  /* ------------------------------------------------------------- terrain */
  function scatter(n, rnd, rmin, rmax, minD) {
    const out = [];
    for (let tries = 0; out.length < n && tries < 200; tries++) {
      const a = rnd() * Math.PI * 2, r = rmin + rnd() * (rmax - rmin);
      const p = { x: Math.cos(a) * r, z: Math.sin(a) * r };
      if (out.every((q) => Math.hypot(q.x - p.x, q.z - p.z) >= minD)) out.push(p);
    }
    return out;
  }

  function addProps(b, h, rnd) {
    const X = h.x, Z = h.y, Y = TOP;
    switch (h.res) {
      case 'wood':
        scatter(7, rnd, 0.42, 0.74, 0.26).forEach((p) => {
          const s = 0.8 + rnd() * 0.55;
          const g = jitter(0x2f6e30, rnd, 0.35);
          b.add(G.cyl6, X + p.x, Y + 0.06 * s, Z + p.z, 0.035 * s, 0.12 * s, 0.035 * s, 0, 0x6b4a2b);
          b.add(G.cone8, X + p.x, Y + 0.08 * s + 0.13 * s, Z + p.z, 0.17 * s, 0.26 * s, 0.17 * s, rnd() * 3, g);
          b.add(G.cone8, X + p.x, Y + 0.23 * s + 0.11 * s, Z + p.z, 0.125 * s, 0.22 * s, 0.125 * s, rnd() * 3, jitter(0x387a38, rnd, 0.3));
        });
        break;
      case 'brick':
        scatter(4, rnd, 0.42, 0.72, 0.3).forEach((p) => {
          const s = 0.8 + rnd() * 0.5;
          b.add(G.sph, X + p.x, Y - 0.01, Z + p.z, 0.19 * s, 0.12 * s, 0.19 * s, 0, jitter(0x9a4a25, rnd, 0.25));
        });
        scatter(3, rnd, 0.46, 0.74, 0.3).forEach((p) => {
          const yaw = rnd() * 3;
          for (let i = 0; i < 3; i++) b.add(G.box, X + p.x, Y + 0.02 + i * 0.04, Z + p.z, 0.13, 0.04, 0.065, yaw + i * 0.15, jitter(0xd77b3c, rnd, 0.3));
        });
        break;
      case 'sheep':
        scatter(3, rnd, 0.42, 0.7, 0.34).forEach((p) => {
          const yaw = rnd() * 6.28, cx = Math.cos(yaw), sz = Math.sin(yaw);
          b.add(G.sph, X + p.x, Y + 0.105, Z + p.z, 0.105, 0.08, 0.08, -yaw, 0xf3f1e8);
          b.add(G.sph, X + p.x + cx * 0.115, Y + 0.115, Z + p.z + sz * 0.115, 0.045, 0.045, 0.045, 0, 0x36302a);
          [[-0.05, -0.035], [-0.05, 0.035], [0.05, -0.035], [0.05, 0.035]].forEach(([lx, lz]) => {
            b.add(G.box, X + p.x + cx * lx - sz * lz, Y + 0.03, Z + p.z + sz * lx + cx * lz, 0.02, 0.06, 0.02, 0, 0x3a332c);
          });
        });
        break;
      case 'wheat':
        scatter(3, rnd, 0.5, 0.64, 0.5).forEach((p) => {
          const yaw = rnd() * 3.14;
          for (let i = -1; i <= 1; i++) for (let j = -1; j <= 2; j++) {
            const lx = i * 0.065, lz = (j - 0.5) * 0.065;
            const sx = X + p.x + Math.cos(yaw) * lx - Math.sin(yaw) * lz, sz = Z + p.z + Math.sin(yaw) * lx + Math.cos(yaw) * lz;
            const hgt = 0.17 + rnd() * 0.06;
            b.add(G.cone4, sx, Y + hgt / 2, sz, 0.016, hgt, 0.016, 0, jitter(0xc99a1c, rnd, 0.2));
            b.add(G.sph, sx, Y + hgt + 0.01, sz, 0.028, 0.06, 0.028, 0, jitter(0xf2c94a, rnd, 0.2));
          }
        });
        break;
      case 'ore':
        scatter(3, rnd, 0.44, 0.68, 0.38).forEach((p) => {
          const s = 0.85 + rnd() * 0.5;
          b.add(G.cone5, X + p.x, Y + 0.2 * s, Z + p.z, 0.2 * s, 0.4 * s, 0.2 * s, rnd() * 3, jitter(0x6c7783, rnd, 0.25));
          b.add(G.cone5, X + p.x, Y + 0.4 * s - 0.07 * s, Z + p.z, 0.085 * s, 0.145 * s, 0.085 * s, 0, 0xf2f5f8);
        });
        scatter(3, rnd, 0.45, 0.78, 0.2).forEach((p) => b.add(G.ico, X + p.x, Y + 0.03, Z + p.z, 0.07 + rnd() * 0.04, 0.05, 0.07, rnd() * 3, jitter(0x59626c, rnd, 0.3)));
        break;
      default: { // desert
        scatter(2, rnd, 0.4, 0.6, 0.4).forEach((p) => b.add(G.sph, X + p.x, Y - 0.005, Z + p.z, 0.3, 0.07, 0.2, rnd() * 3, jitter(0xd3bd84, rnd, 0.15)));
        const cx = X + 0.2, cz = Z - 0.28;
        b.add(G.cyl8, cx, Y + 0.11, cz, 0.04, 0.22, 0.04, 0, 0x4f8f4a);
        b.add(G.cyl8, cx - 0.07, Y + 0.12, cz, 0.026, 0.1, 0.026, 0, 0x4f8f4a);
        b.add(G.cyl8, cx - 0.045, Y + 0.075, cz, 0.026, 0.07, 0.026, 0, 0x4f8f4a, 0, Math.PI / 2);
        b.add(G.cyl8, cx + 0.07, Y + 0.15, cz, 0.026, 0.09, 0.026, 0, 0x4f8f4a);
        b.add(G.cyl8, cx + 0.045, Y + 0.11, cz, 0.026, 0.07, 0.026, 0, 0x4f8f4a, 0, Math.PI / 2);
      }
    }
  }

  /* ---------------------------------------------------------------- class */
  class Board3D {
    constructor(wrap, canvas, onPick) {
      this.wrap = wrap; this.canvas = canvas; this.onPick = onPick || (() => {});
      const r = this.renderer = new T.WebGLRenderer({ canvas, antialias: true, alpha: true, powerPreference: 'high-performance' });
      r.setPixelRatio(Math.min(root.devicePixelRatio || 1, 2));
      r.shadowMap.enabled = true; r.shadowMap.type = T.PCFSoftShadowMap; r.shadowMap.autoUpdate = false;
      r.outputEncoding = T.sRGBEncoding;
      r.setClearColor(0x000000, 0);
      this.scene = new T.Scene();
      this.camera = new T.PerspectiveCamera(36, 1, 0.1, 300);
      this.scene.add(new T.HemisphereLight(0xe3f1ff, 0x6b6448, 0.85));
      const sun = this.sun = new T.DirectionalLight(0xfff1d6, 1.25);
      sun.position.set(-7, 13, 8); sun.castShadow = true;
      sun.shadow.mapSize.set(2048, 2048); sun.shadow.bias = -0.0005; sun.shadow.normalBias = 0.02;
      this.scene.add(sun, sun.target);
      this.gStatic = new T.Group(); this.gPieces = new T.Group(); this.gHints = new T.Group(); this.gFx = new T.Group();
      this.scene.add(this.gStatic, this.gPieces, this.gHints, this.gFx);

      this.R = 5; this.w = 1; this.h = 1;
      this.az = this.azT = 0; this.pol = this.polT = 0.95; this.dist = this.distT = 14; this.fitDist = 14;
      this.target = new T.Vector3();
      this.userZoomed = false;
      this.pieces = new Map(); this.anims = []; this.pickables = []; this.hintSig = ''; this.hover = null;
      this.tokens = []; this.glows = []; this.flashNum = null; this.flashUntil = 0;
      this.robber = null; this.robberHex = -1; this.robberAnim = null;
      this.dirty = true; this.shadowDirty = true; this.active = false; this.raf = null; this.board = null;
      this.raycaster = new T.Raycaster();
      this.matCache = new Map(); this.texCache = new Map();
      this.loop = this.loop.bind(this);
      this.bind();
      if (root.ResizeObserver) { this.ro = new ResizeObserver(() => this.resize()); this.ro.observe(canvas); }
      root.addEventListener('resize', () => this.resize());
      this.resize();
    }

    static supported() {
      try {
        const c = document.createElement('canvas');
        const gl = c.getContext('webgl2') || c.getContext('webgl') || c.getContext('experimental-webgl');
        if (!gl) return false;
        const ext = gl.getExtension('WEBGL_lose_context'); if (ext) ext.loseContext();
        return true;
      } catch (e) { return false; }
    }

    /* ---- materials ---- */
    mat(color) {
      const k = color.getHexString ? color.getHexString() : String(color);
      let m = this.matCache.get(k);
      if (!m) { m = new T.MeshStandardMaterial({ color, roughness: 0.55, metalness: 0.05 }); this.matCache.set(k, m); }
      return m;
    }
    numTex(n) { let t = this.texCache.get('n' + n); if (!t) { t = numberTexture(n); this.texCache.set('n' + n, t); } return t; }
    portTex(k) { let t = this.texCache.get('p' + k); if (!t) { t = portTexture(k); this.texCache.set('p' + k, t); } return t; }

    /* ---- building the island ---- */
    setBoard(board) {
      this.clearGroup(this.gStatic); this.clearGroup(this.gPieces); this.clearGroup(this.gHints); this.clearGroup(this.gFx);
      this.pieces.clear(); this.anims = []; this.pickables = []; this.hintSig = ''; this.hover = null; this.tokens = []; this.glows = [];
      this.robber = null; this.robberHex = -1; this.robberAnim = null; this.piecesReady = false;
      this.board = board;
      const V = board.vertices;
      let R = 0;
      V.forEach((v) => { R = Math.max(R, Math.hypot(v.x, v.y)); });
      this.R = R;

      // sea, frame
      const sea = new T.Mesh(new T.CylinderGeometry(R + 2.3, R + 2.3, 0.6, 80), new T.MeshStandardMaterial({ color: 0x2b86a3, roughness: 0.45, metalness: 0.1 }));
      sea.position.y = SEA_Y - 0.3; sea.receiveShadow = true;
      const prof = [[R + 2.3, SEA_Y - 0.6], [R + 2.3, SEA_Y + 0.09], [R + 2.45, SEA_Y + 0.17], [R + 2.7, SEA_Y + 0.12], [R + 2.82, SEA_Y - 0.1], [R + 2.82, SEA_Y - 0.6]].map(([x, y]) => new T.Vector2(x, y));
      const frame = new T.Mesh(new T.LatheGeometry(prof, 80), new T.MeshStandardMaterial({ color: 0x7a5230, roughness: 0.7, side: T.DoubleSide }));
      frame.receiveShadow = true; frame.castShadow = true;
      const under = new T.Mesh(new T.CylinderGeometry(R + 2.82, R + 2.82, 0.12, 80), new T.MeshStandardMaterial({ color: 0x5a3b21, roughness: 0.8 }));
      under.position.y = SEA_Y - 0.6 - 0.06;
      this.gStatic.add(sea, frame, under);

      // tiles + props (merged)
      const tiles = new Builder(), props = new Builder();
      board.hexes.forEach((h) => {
        const rnd = rng(h.id * 7919 + 17);
        tiles.add(G.tileBase, h.x, (TOP - SLAB) / 2, h.y, 1, 1, 1, 0, SAND);
        tiles.add(G.tileSlab, h.x, TOP - SLAB / 2, h.y, 1, 1, 1, 0, jitter(TERRAIN[h.res], rnd, 0.1));
        addProps(props, h, rnd);
      });
      const tm = new T.Mesh(tiles.build(), new T.MeshStandardMaterial({ vertexColors: true, roughness: 0.8 }));
      tm.castShadow = true; tm.receiveShadow = true;
      const pm = new T.Mesh(props.build(), new T.MeshStandardMaterial({ vertexColors: true, roughness: 0.85, flatShading: true }));
      pm.castShadow = true; pm.receiveShadow = true;
      this.gStatic.add(tm, pm);

      // number tokens
      const tokBase = new T.CylinderGeometry(0.27, 0.285, 0.05, 28);
      const tokMat = new T.MeshStandardMaterial({ color: 0xf0e2bd, roughness: 0.6 });
      const glowGeo = new T.CylinderGeometry(0.93, 0.93, 0.012, 6);
      board.hexes.forEach((h) => {
        if (!h.num) return;
        const g = new T.Group(); g.position.set(h.x, TOP, h.y);
        const base = new T.Mesh(tokBase, tokMat); base.position.y = 0.025; base.castShadow = true; base.receiveShadow = true;
        const face = new T.Mesh(new T.PlaneGeometry(0.5, 0.5), new T.MeshBasicMaterial({ map: this.numTex(h.num), transparent: true, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 }));
        face.rotation.x = -Math.PI / 2; face.position.y = 0.0515;
        g.add(base, face); g.userData.num = h.num; g.userData.hex = h.id;
        this.gStatic.add(g); this.tokens.push(g);
        const glow = new T.Mesh(glowGeo, new T.MeshBasicMaterial({ color: 0xffe27a, transparent: true, opacity: 0.0, depthWrite: false, blending: T.AdditiveBlending }));
        glow.position.set(h.x, TOP + 0.01, h.y); glow.visible = false; glow.userData.num = h.num; glow.userData.hex = h.id;
        this.gFx.add(glow); this.glows.push(glow);
      });

      // harbours
      board.ports.forEach((pt) => {
        const a = V[pt.a], b = V[pt.b];
        const hex = board.hexes.find((hh) => hh.verts.includes(pt.a) && hh.verts.includes(pt.b));
        const mx = (a.x + b.x) / 2, my = (a.y + b.y) / 2;
        let dx = mx - hex.x, dy = my - hex.y; const l = Math.hypot(dx, dy) || 1; dx /= l; dy /= l;
        const px = mx + dx * 1.0, pz = my + dy * 1.0, py = SEA_Y;
        const wood = this.mat(new T.Color(0x9b6b3a));
        [a, b].forEach((v) => {
          const dxv = px - v.x, dzv = pz - v.y, len = Math.hypot(dxv, dzv), plen = Math.max(0.2, len - 0.3);
          const ux = dxv / len, uz = dzv / len;
          const plank = new T.Mesh(new T.BoxGeometry(plen, 0.05, 0.1), wood);
          plank.position.set(v.x + (ux * plen) / 2, py + 0.035, v.y + (uz * plen) / 2);
          plank.rotation.y = -Math.atan2(uz, ux);
          plank.castShadow = true; plank.receiveShadow = true;
          const post = new T.Mesh(new T.CylinderGeometry(0.045, 0.05, 0.2, 8), wood);
          post.position.set(v.x + ux * 0.02, TOP - 0.02, v.y + uz * 0.02); post.castShadow = true;
          this.gStatic.add(plank, post);
        });
        const plat = new T.Mesh(new T.CylinderGeometry(0.36, 0.38, 0.08, 24), wood); plat.position.set(px, py + 0.03, pz); plat.castShadow = true; plat.receiveShadow = true;
        const sign = new T.Mesh(new T.PlaneGeometry(0.58, 0.58), new T.MeshBasicMaterial({ map: this.portTex(pt.type), transparent: true, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 }));
        sign.rotation.x = -Math.PI / 2; sign.position.set(px, py + 0.0715, pz);
        // little flag pole so harbours read from afar
        const pole = new T.Mesh(new T.CylinderGeometry(0.014, 0.014, 0.5, 6), wood); pole.position.set(px + dx * 0.3, py + 0.3, pz + dy * 0.3);
        const flag = new T.Mesh(new T.PlaneGeometry(0.22, 0.13), new T.MeshBasicMaterial({ color: pt.type === 'any' ? 0xf4ede0 : TERRAIN[pt.type], side: T.DoubleSide }));
        flag.position.set(px + dx * 0.3 - dy * 0.11, py + 0.46, pz + dy * 0.3 + dx * 0.11); flag.rotation.y = -Math.atan2(dy, dx);
        pole.castShadow = true;
        this.gStatic.add(plat, sign, pole, flag);
      });

      // light & camera framing
      const e = R + 3.4;
      Object.assign(this.sun.shadow.camera, { left: -e, right: e, top: e, bottom: -e, near: 1, far: 60 });
      this.sun.shadow.camera.updateProjectionMatrix();
      this.sun.position.set(-0.45 * R - 3, 1.3 * R + 7, 0.75 * R + 5);
      this.sun.target.position.set(0, 0, 0);
      this.target.set(0, 0, 0);
      this.userZoomed = false;
      this.resize(true);
      this.resetView(true);
      this.shadowDirty = true; this.dirty = true;
    }

    clearGroup(g) {
      const cached = new Set(this.matCache.values());
      const shared = new Set(Object.values(G));
      for (let i = g.children.length - 1; i >= 0; i--) {
        const c = g.children[i]; g.remove(c);
        c.traverse((o) => {
          if (o.geometry && !shared.has(o.geometry)) o.geometry.dispose();
          if (o.material && !cached.has(o.material) && !o.userData.keepMat) o.material.dispose();
        });
      }
    }

    /* ---- dynamic state ---- */
    update(view, targets, flashNum) {
      if (!this.board) return;
      this.syncPieces(view);
      this.syncRobber(view);
      this.syncHints(targets || {});
      this.setFlash(flashNum);
      this.dirty = true; this.shadowDirty = true;
    }

    playerColor(view, i) { return toColor(view.players[i].color); }

    syncPieces(view) {
      const B = this.board, V = B.vertices;
      const want = new Map();
      B.edges.forEach((e) => { const o = view.er[e.id]; if (o >= 0) want.set('r' + e.id + ':' + o, { t: 'r', id: e.id, o }); });
      V.forEach((v) => { const b = view.vb[v.id]; if (b) want.set(b.t + v.id + ':' + b.o, { t: b.t, id: v.id, o: b.o }); });
      for (const [k, obj] of this.pieces) {
        if (!want.has(k)) { this.gPieces.remove(obj); this.pieces.delete(k); }
      }
      let order = 0;
      want.forEach((w, k) => {
        if (this.pieces.has(k)) return;
        const col = this.playerColor(view, w.o);
        const obj = w.t === 'r' ? this.makeRoad(w.id, col) : this.makeHouse(w.id, col, w.t === 'c');
        // a settlement that became a city replaces the old mesh; first sync does not animate
        if (this.piecesReady) { obj.userData.baseY = obj.position.y; this.anims.push({ obj, t0: performance.now() + order++ * 60, dur: 420 }); obj.scale.setScalar(0.001); }
        this.gPieces.add(obj); this.pieces.set(k, obj);
      });
      this.piecesReady = true;
    }

    makeRoad(id, col) {
      const e = this.board.edges[id], a = this.board.vertices[e.a], b = this.board.vertices[e.b];
      const g = new T.Group();
      const len = Math.hypot(b.x - a.x, b.y - a.y);
      const body = new T.Mesh(new T.BoxGeometry(len * 0.74, 0.085, 0.16), this.mat(col.clone()));
      const edge = new T.Mesh(new T.BoxGeometry(len * 0.78, 0.05, 0.2), this.mat(new T.Color(0x1d1812)));
      edge.position.y = -0.02;
      body.castShadow = edge.castShadow = true; body.receiveShadow = true;
      g.add(edge, body);
      g.position.set((a.x + b.x) / 2, TOP + 0.05, (a.y + b.y) / 2);
      g.rotation.y = -Math.atan2(b.y - a.y, b.x - a.x);
      return g;
    }

    makeHouse(id, col, city) {
      const v = this.board.vertices[id];
      const g = new T.Group();
      const wall = this.mat(col.clone());
      const roofCol = col.clone().multiplyScalar(0.55);
      const roof = this.mat(roofCol);
      const dark = this.mat(new T.Color(0x1d1812));
      const add = (geo, m, x, y, z, rotY) => { const me = new T.Mesh(geo, m); me.position.set(x, y, z); if (rotY) me.rotation.y = rotY; me.castShadow = true; me.receiveShadow = true; g.add(me); return me; };
      if (!city) {
        add(new T.BoxGeometry(0.25, 0.17, 0.21), wall, 0, 0.085, 0);
        add(new T.ConeGeometry(0.2, 0.17, 4), roof, 0, 0.255, 0, Math.PI / 4).scale.set(1, 1, 0.86);
        add(new T.BoxGeometry(0.05, 0.09, 0.05), dark, 0.07, 0.28, 0.03);
      } else {
        add(new T.BoxGeometry(0.4, 0.17, 0.25), wall, -0.03, 0.085, 0);
        add(new T.ConeGeometry(0.25, 0.14, 4), roof, -0.03, 0.24, 0, Math.PI / 4).scale.set(1.1, 1, 0.75);
        add(new T.BoxGeometry(0.18, 0.34, 0.18), wall, 0.12, 0.17, 0.0);
        add(new T.ConeGeometry(0.15, 0.17, 4), roof, 0.12, 0.425, 0.0, Math.PI / 4);
        add(new T.BoxGeometry(0.06, 0.05, 0.02), dark, 0.12, 0.27, 0.095);
        add(new T.BoxGeometry(0.06, 0.05, 0.02), dark, -0.08, 0.1, 0.13);
      }
      g.position.set(v.x, TOP, v.y);
      g.rotation.y = ((id * 37) % 7) * 0.1 - 0.3;
      return g;
    }

    syncRobber(view) {
      const h = this.board.hexes[view.robber];
      const pos = new T.Vector3(h.x - 0.5, TOP, h.y + 0.16);
      if (!this.robber) {
        const g = new T.Group();
        const m = new T.MeshStandardMaterial({ color: 0x2a2a31, roughness: 0.35, metalness: 0.3 });
        const prof = [[0, 0], [0.14, 0], [0.14, 0.03], [0.09, 0.07], [0.065, 0.2], [0.09, 0.26], [0.05, 0.28], [0, 0.28]].map(([x, y]) => new T.Vector2(x, y));
        const body = new T.Mesh(new T.LatheGeometry(prof, 16), m);
        const head = new T.Mesh(new T.SphereGeometry(0.075, 14, 10), m); head.position.y = 0.34;
        body.castShadow = head.castShadow = true;
        g.add(body, head);
        g.position.copy(pos); this.gPieces.add(g); this.robber = g; this.robberHex = view.robber;
        return;
      }
      if (this.robberHex !== view.robber) {
        this.robberAnim = { from: this.robber.position.clone(), to: pos, t0: performance.now(), dur: 650 };
        this.robberHex = view.robber;
      }
    }

    syncHints(t) {
      const sig = JSON.stringify([t.hexes, t.roads, t.settle, t.city]);
      if (sig === this.hintSig) return;
      this.hintSig = sig;
      this.clearGroup(this.gHints);
      this.pickables = []; this.hover = null;
      const B = this.board, V = B.vertices;
      const vis = (c, o) => new T.MeshBasicMaterial({ color: c, transparent: true, opacity: o, depthWrite: false });
      const ghost = () => new T.MeshBasicMaterial({ transparent: true, opacity: 0, depthWrite: false });
      const discG = new T.CylinderGeometry(0.2, 0.2, 0.05, 20), hitG = new T.CylinderGeometry(0.34, 0.34, 0.3, 14), ringG = new T.TorusGeometry(0.3, 0.04, 8, 28);
      hitG.rotateY(0.11); // keep mesh seams off the default camera plane so centre-line clicks always hit
      const addPick = (m, type, id) => { m.userData.pick = { type, id }; this.pickables.push(m); this.gHints.add(m); };
      (t.settle || []).forEach((id) => {
        const v = V[id];
        const d = new T.Mesh(discG, vis(0xffffff, 0.6)); d.position.set(v.x, TOP + 0.04, v.y); d.userData = { pulse: true }; this.gHints.add(d);
        const hit = new T.Mesh(hitG, ghost()); hit.position.set(v.x, TOP + 0.1, v.y); hit.userData.vis = d; addPick(hit, 'vtx', id);
      });
      (t.city || []).forEach((id) => {
        const v = V[id];
        const d = new T.Mesh(ringG, vis(0xffffff, 0.75)); d.rotation.x = Math.PI / 2; d.position.set(v.x, TOP + 0.06, v.y); d.userData = { pulse: true }; this.gHints.add(d);
        const hit = new T.Mesh(hitG, ghost()); hit.position.set(v.x, TOP + 0.15, v.y); hit.userData.vis = d; addPick(hit, 'vtx', id);
      });
      (t.roads || []).forEach((id) => {
        const e = B.edges[id], a = V[e.a], b = V[e.b];
        const len = Math.hypot(b.x - a.x, b.y - a.y), ry = -Math.atan2(b.y - a.y, b.x - a.x);
        const d = new T.Mesh(new T.BoxGeometry(len * 0.7, 0.05, 0.13), vis(0xffffff, 0.6));
        d.position.set((a.x + b.x) / 2, TOP + 0.05, (a.y + b.y) / 2); d.rotation.y = ry; d.userData = { pulse: true };
        this.gHints.add(d);
        const hit = new T.Mesh(new T.BoxGeometry(len * 0.9, 0.25, 0.36), ghost());
        hit.position.set((a.x + b.x) / 2, TOP + 0.1, (a.y + b.y) / 2); hit.rotation.y = ry; hit.userData.vis = d; addPick(hit, 'edge', id);
      });
      (t.hexes || []).forEach((id) => {
        const h = B.hexes[id];
        const m = new T.Mesh(new T.CylinderGeometry(0.93, 0.93, 0.03, 6), vis(0xffffff, 0.0));
        m.position.set(h.x, TOP + 0.03, h.y); m.userData.hexPick = true; addPick(m, 'hex', id);
      });
      this.gHints.updateMatrixWorld(true); // so a click can land before the next frame is drawn
    }

    setFlash(n) {
      if (n && n !== this.flashNum) this.flashUntil = performance.now() + 2200;
      this.flashNum = n || null;
      if (!n) this.glows.forEach((g) => { g.visible = false; });
    }

    /* ---- camera ---- */
    computeFit() {
      const aspect = this.w / Math.max(1, this.h);
      const vf = (this.camera.fov * Math.PI) / 180;
      const hf = 2 * Math.atan(Math.tan(vf / 2) * aspect);
      const Rb = this.R + 2.7;
      return Math.max(Rb / Math.sin(hf / 2), (Rb * 0.8) / Math.sin(vf / 2)) * 0.97;
    }
    resize(force) {
      const w = this.canvas.clientWidth, h = this.canvas.clientHeight;
      if (!w || !h) return;
      if (!force && w === this.w && h === this.h) return;
      this.w = w; this.h = h;
      this.renderer.setSize(w, h, false);
      this.camera.aspect = w / h; this.camera.updateProjectionMatrix();
      this.fitDist = this.computeFit();
      if (!this.userZoomed) this.dist = this.distT = this.fitDist;
      this.dirty = true;
    }
    resetView(instant) {
      this.azT = 0; this.polT = 0.95; this.distT = this.fitDist; this.userZoomed = false;
      this.target.set(0, 0, 0);
      if (instant) { this.az = 0; this.pol = 0.95; this.dist = this.fitDist; }
      this.dirty = true;
    }
    rotate(deg) { this.azT += (deg * Math.PI) / 180; this.dirty = true; }
    applyCamera() {
      const sp = Math.sin(this.pol);
      this.camera.position.set(this.target.x + this.dist * sp * Math.sin(this.az), this.target.y + this.dist * Math.cos(this.pol), this.target.z + this.dist * sp * Math.cos(this.az));
      this.camera.lookAt(this.target);
      this.camera.updateMatrixWorld();
    }

    /* ---- input ---- */
    bind() {
      const c = this.canvas, pts = this._pts = new Map();
      let down = null, pinch = null;
      c.style.touchAction = 'none';
      c.addEventListener('contextmenu', (e) => e.preventDefault());
      c.addEventListener('pointerdown', (e) => {
        try { c.setPointerCapture(e.pointerId); } catch (err) { /* ignore */ }
        pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
        if (pts.size === 1) down = { x: e.clientX, y: e.clientY, t: performance.now(), moved: false, btn: e.button };
        else if (down) down.moved = true;
        pinch = null; c.style.cursor = 'grabbing';
      });
      c.addEventListener('pointermove', (e) => {
        const prev = pts.get(e.pointerId);
        if (!prev) { this.hoverAt(e); return; }
        if (pts.size === 1) {
          const dx = e.clientX - prev.x, dy = e.clientY - prev.y;
          pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
          if (down && !down.moved && Math.hypot(e.clientX - down.x, e.clientY - down.y) > 6) down.moved = true;
          if (down && down.moved) {
            if (down.btn === 2 || down.btn === 1 || e.shiftKey) this.pan(dx, dy);
            else { this.az = this.azT = this.az - dx * 0.0065; this.pol = this.polT = clamp(this.pol - dy * 0.005, 0.2, 1.42); }
            this.dirty = true;
          }
        } else if (pts.size === 2) {
          pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
          const [p, q] = [...pts.values()];
          const d = Math.hypot(p.x - q.x, p.y - q.y), cx = (p.x + q.x) / 2, cy = (p.y + q.y) / 2;
          if (pinch) {
            this.distT = this.dist = clamp(this.dist * (pinch.d / Math.max(10, d)), this.R * 0.7, this.fitDist * 1.7);
            this.userZoomed = true;
            this.pan(cx - pinch.cx, cy - pinch.cy);
            this.dirty = true;
          }
          pinch = { d, cx, cy };
        }
      });
      const end = (e) => {
        const wasClick = down && !down.moved && pts.size === 1 && e.type === 'pointerup' && down.btn === 0 && performance.now() - down.t < 700;
        pts.delete(e.pointerId);
        if (pts.size === 0) { down = null; c.style.cursor = this.pickables.length ? 'default' : 'grab'; }
        pinch = null;
        if (wasClick) this.clickAt(e);
      };
      c.addEventListener('pointerup', end);
      c.addEventListener('pointercancel', end);
      c.addEventListener('pointerleave', () => { if (this.hover) { this.setHover(null); } });
      c.addEventListener('wheel', (e) => {
        e.preventDefault();
        this.distT = clamp(this.distT * Math.exp(e.deltaY * 0.0012), this.R * 0.7, this.fitDist * 1.7);
        this.userZoomed = true; this.dirty = true;
      }, { passive: false });
      c.style.cursor = 'grab';
    }
    pan(dx, dy) {
      const k = this.dist * 0.0017;
      const rx = Math.cos(this.az), rz = -Math.sin(this.az), fx = -Math.sin(this.az), fz = -Math.cos(this.az);
      this.target.x += -rx * dx * k + fx * dy * k;
      this.target.z += -rz * dx * k + fz * dy * k;
      const m = this.R * 0.8, l = Math.hypot(this.target.x, this.target.z);
      if (l > m) { this.target.x *= m / l; this.target.z *= m / l; }
    }
    pickAt(e) {
      if (!this.pickables.length) return null;
      const r = this.canvas.getBoundingClientRect();
      this.applyCamera();
      this.raycaster.setFromCamera(new T.Vector2(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1), this.camera);
      const hits = this.raycaster.intersectObjects(this.pickables, false);
      return hits.length ? hits[0].object : null;
    }
    hoverAt(e) {
      const o = this.pickAt(e);
      if (o !== this.hover) this.setHover(o);
    }
    setHover(o) {
      const paint = (m, on) => {
        if (!m) return;
        if (m.userData.hexPick) m.material.opacity = on ? 0.38 : 0;
        else if (m.userData.vis) { m.userData.vis.material.opacity = on ? 1 : (m.userData.vis.geometry.type === 'TorusGeometry' ? 0.75 : 0.6); }
      };
      paint(this.hover, false); this.hover = o; paint(o, true);
      this.canvas.style.cursor = o ? 'pointer' : (this.pickables.length ? 'default' : 'grab');
      this.dirty = true;
    }
    clickAt(e) {
      const o = this.pickAt(e);
      if (o && o.userData.pick) this.onPick(o.userData.pick);
    }

    /* handy for tests and accessibility: where on screen is a pick target */
    screenPos(type, id) {
      const B = this.board; let p;
      if (type === 'vtx') { const v = B.vertices[id]; p = new T.Vector3(v.x, TOP + 0.08, v.y); }
      else if (type === 'edge') { const e = B.edges[id], a = B.vertices[e.a], b = B.vertices[e.b]; p = new T.Vector3((a.x + b.x) / 2, TOP + 0.08, (a.y + b.y) / 2); }
      else { const h = B.hexes[id]; p = new T.Vector3(h.x, TOP + 0.05, h.y); }
      this.applyCamera();
      p.project(this.camera);
      const r = this.canvas.getBoundingClientRect();
      return { x: r.left + ((p.x + 1) / 2) * r.width, y: r.top + ((1 - p.y) / 2) * r.height };
    }

    /* ---- loop ---- */
    setActive(on) {
      on = !!on;
      if (on === this.active) return;
      this.active = on;
      if (on) { this.resize(); this.dirty = true; this.shadowDirty = true; if (!this.raf) this.raf = requestAnimationFrame(this.loop); }
    }
    loop(now) {
      this.raf = null;
      if (!this.active) return;
      this.raf = requestAnimationFrame(this.loop);
      now = performance.now();
      const dt = Math.min(0.3, (now - (this.lastFrame || now)) / 1000); this.lastFrame = now;
      const ease = 1 - Math.exp(-dt * 12); // time-based so the camera feels the same at any frame rate
      let busy = false;
      for (const k of ['az', 'pol', 'dist']) {
        const d = this[k + 'T'] - this[k];
        if (Math.abs(d) > 1e-4) { this[k] += d * Math.max(ease, 0.02); busy = true; } else this[k] = this[k + 'T'];
      }
      if (this.anims.length) {
        busy = true; this.shadowDirty = true;
        this.anims = this.anims.filter((a) => {
          const t = clamp((now - a.t0) / a.dur, 0, 1);
          if (now < a.t0) { a.obj.scale.setScalar(0.001); return true; }
          a.obj.scale.setScalar(Math.max(0.001, easeOutBack(t)));
          a.obj.position.y = a.obj.userData.baseY + (1 - easeOutCubic(t)) * 0.55;
          if (t >= 1) { a.obj.scale.setScalar(1); a.obj.position.y = a.obj.userData.baseY; return false; }
          return true;
        });
      }
      if (this.robberAnim) {
        busy = true; this.shadowDirty = true;
        const a = this.robberAnim, t = clamp((now - a.t0) / a.dur, 0, 1), e = easeOutCubic(t);
        this.robber.position.lerpVectors(a.from, a.to, e);
        this.robber.position.y = TOP + Math.sin(Math.PI * t) * 0.6;
        if (t >= 1) { this.robber.position.copy(a.to); this.robberAnim = null; }
      }
      if (this.pickables.length) {
        busy = true;
        const s = 1 + 0.1 * Math.sin(now / 220);
        this.gHints.children.forEach((c) => {
          if (c.userData.pulse) { if (c.geometry.type === 'BoxGeometry') c.scale.set(1, 1, 1 + 0.25 * Math.sin(now / 220)); else c.scale.setScalar(s); }
        });
      }
      if (this.flashNum && now < this.flashUntil) {
        busy = true;
        const pulse = 0.5 + 0.5 * Math.sin(now / 130);
        this.glows.forEach((g) => { const on = g.userData.num === this.flashNum && g.userData.hex !== (this.robberHex); g.visible = on; if (on) g.material.opacity = 0.18 + 0.32 * pulse; });
        this.tokens.forEach((t) => { const on = t.userData.num === this.flashNum && t.userData.hex !== this.robberHex; t.position.y = TOP + (on ? 0.12 * Math.abs(Math.sin(now / 160)) : 0); });
      } else if (this.flashNum) {
        this.flashNum = null; this.dirty = true;
        this.glows.forEach((g) => { g.visible = false; });
        this.tokens.forEach((t) => { t.position.y = TOP; });
      }
      if (busy || this.dirty) {
        this.applyCamera();
        if (this.shadowDirty) { this.renderer.shadowMap.needsUpdate = true; this.shadowDirty = false; }
        this.renderer.render(this.scene, this.camera);
        this.dirty = false;
      }
    }
  }

  root.Board3D = Board3D;
})(typeof window !== 'undefined' ? window : globalThis);
