(() => {
  // lib/orb.ts
  var FRAME_MS = 1e3 / 60;
  var ORB_FPS = 30;
  var ORB_MAX_DPR = 1.5;
  function fadeAlpha(state, dtFrames) {
    return 1 - Math.pow(persistence(state), dtFrames);
  }
  function easeFor(dtFrames, ease = EASE) {
    return 1 - Math.pow(1 - ease, dtFrames);
  }
  var EASE = 0.075;
  var CORNER = { dx: 92, y: 130, r: 54 };
  var DOCK_W = 468;
  var GAP = 24;
  var HOME_COMPACT_BELOW = 1180;
  function homeInset(w) {
    return 26 + (w < HOME_COMPACT_BELOW ? 272 : 304) + 24;
  }
  function target(w, h, engaged, dashboard = false) {
    if (engaged) return { x: w - CORNER.dx, y: CORNER.y, r: CORNER.r };
    if (dashboard) {
      const inset = homeInset(w);
      const free2 = w - DOCK_W - inset;
      return { x: inset + free2 / 2, y: h * 0.42, r: Math.max(40, Math.min(h * 0.22, free2 * 0.36)) };
    }
    const free = Math.max(w - DOCK_W, w * 0.5);
    const r = Math.min(Math.min(w, h) * 0.26, free * 0.42);
    return { x: Math.min(w * 0.5, Math.max(free - r - GAP, r + GAP)), y: h * 0.47, r };
  }
  function step(pos, to, ease = EASE) {
    return {
      x: pos.x + (to.x - pos.x) * ease,
      y: pos.y + (to.y - pos.y) * ease,
      r: pos.r + (to.r - pos.r) * ease
    };
  }
  function sphere(n) {
    const out = [];
    const ga = Math.PI * (3 - Math.sqrt(5));
    for (let i = 0; i < n; i++) {
      const y = n === 1 ? 0 : 1 - i / (n - 1) * 2;
      const r = Math.sqrt(Math.max(0, 1 - y * y));
      const th = ga * i;
      out.push([Math.cos(th) * r, y, Math.sin(th) * r]);
    }
    return out;
  }
  var ORB_HUE = "#f0bd78";
  var ORB_HUE_THINKING = "#86a4ee";
  var ORB_HUE_SPEAKING = "#ff8f66";
  var ORB_HUE_WAITING = "#ffb281";
  var ORB_HUE_MUTED = "#9a9186";
  function look(state, t, amp = 0) {
    const a = Number.isFinite(amp) ? Math.max(0, Math.min(1, amp)) : 0;
    const still = { shape: "sphere", deform: 0 };
    if (state === "waiting") {
      const pulse = Math.sin(t * 0.045);
      return {
        ...still,
        hue: ORB_HUE_WAITING,
        alpha: 0.82 + pulse * 0.18,
        spin: 28e-4,
        scale: 1 + pulse * 0.035
      };
    }
    if (state === "speaking") {
      return {
        hue: ORB_HUE_SPEAKING,
        shape: "blob",
        // Floored, so a quiet passage does not make her vanish mid-sentence.
        alpha: 0.86 + a * 0.14,
        spin: 5e-3,
        scale: 1 + a * 0.08,
        // Floored too: even between words the surface keeps a slow heave, so
        // she still reads as mid-sentence rather than as a ball that froze.
        deform: 0.03 + a * 0.07
      };
    }
    if (state === "listening") {
      return {
        ...still,
        hue: ORB_HUE,
        alpha: 0.8 + a * 0.2,
        spin: 4e-3,
        // Contracts where speaking swells — the opposite gesture, so the two can
        // never be mistaken for each other.
        scale: 1 - a * 0.07
      };
    }
    if (state === "working") {
      return { ...still, hue: ORB_HUE_THINKING, shape: "ribbons", alpha: 1, spin: 6e-3, scale: 1 };
    }
    return {
      ...still,
      hue: ORB_HUE,
      alpha: 0.7,
      spin: 28e-4,
      scale: 1 + Math.sin(t * 0.016) * 0.02
    };
  }
  function rng(seed) {
    let a = seed >>> 0;
    return () => {
      a = a + 1831565813 >>> 0;
      let r = Math.imul(a ^ a >>> 15, 1 | a);
      r = r + Math.imul(r ^ r >>> 7, 61 | r) ^ r;
      return ((r ^ r >>> 14) >>> 0) / 4294967296;
    };
  }
  var RIBBONS = [
    { f: [1, 2, 1], p: [0, 1.1, 0.4], w: [42e-4, 31e-4, 37e-4] },
    { f: [2, 1, 3], p: [1.7, 0.3, 2.2], w: [33e-4, 47e-4, 26e-4] },
    { f: [1, 3, 2], p: [3.1, 2.4, 1], w: [39e-4, 24e-4, 44e-4] },
    { f: [3, 2, 1], p: [0.6, 4, 3.3], w: [28e-4, 36e-4, 49e-4] }
  ];
  var RIBBON_WIDTH = 0.075;
  var RIBBON_FLOW = 11e-4;
  function seeds(n, seed = 1500869225) {
    const r = rng(seed);
    const j = 1.6 * Math.sqrt(4 * Math.PI / Math.max(1, n));
    return sphere(n).map(([x, y, z]) => {
      const nx = x + (r() - 0.5) * j, ny = y + (r() - 0.5) * j, nz = z + (r() - 0.5) * j;
      const nl = Math.hypot(nx, ny, nz) || 1;
      const dx = nx / nl, dy = ny / nl, dz = nz / nl;
      const q = r();
      const fuzz = -0.2 * q * q + 0.03 * r();
      const across = r() * 2 - 1;
      return {
        dx,
        dy,
        dz,
        fuzz,
        rib: Math.floor(r() * RIBBONS.length) % RIBBONS.length,
        u: r(),
        // Pushed toward the edges: a ribbon whose edges are denser than its
        // middle reads as a surface with a twist, not as a fat line.
        v: Math.sign(across) * Math.pow(Math.abs(across), 0.6),
        s: r()
      };
    });
  }
  function shapePoint(shape, p, t, deform, out, o = 0) {
    if (shape === "ribbons") {
      const R = RIBBONS[p.rib];
      const th = (p.u + t * RIBBON_FLOW) * Math.PI * 2;
      const ax = R.f[0] * th + R.p[0] + t * R.w[0];
      const ay = R.f[1] * th + R.p[1] + t * R.w[1];
      const az = R.f[2] * th + R.p[2] + t * R.w[2];
      const cx = Math.sin(ax), cy = Math.sin(ay), cz = Math.cos(az);
      let tx = R.f[0] * Math.cos(ax), ty = R.f[1] * Math.cos(ay), tz = -R.f[2] * Math.sin(az);
      const tl = Math.hypot(tx, ty, tz) || 1;
      tx /= tl;
      ty /= tl;
      tz /= tl;
      let wx = -tz, wy = 0, wz = tx;
      const wl = Math.hypot(wx, wz);
      if (wl < 1e-3) {
        wx = 1;
        wz = 0;
      } else {
        wx /= wl;
        wz /= wl;
      }
      const bx = ty * wz - tz * wy, by = tz * wx - tx * wz, bz = tx * wy - ty * wx;
      const tw = th * 1.5 + t * 6e-3 + p.rib;
      const c = Math.cos(tw) * p.v * RIBBON_WIDTH, s = Math.sin(tw) * p.v * RIBBON_WIDTH;
      out[o] = cx * 0.85 + wx * c + bx * s;
      out[o + 1] = cy * 0.52 + wy * c + by * s;
      out[o + 2] = cz * 0.7 + wz * c + bz * s;
      return;
    }
    let rad;
    if (shape === "blob") {
      const n = Math.sin(3 * p.dx + t * 0.045) * Math.cos(2 * p.dy - t * 0.037) + 0.6 * Math.sin(2 * p.dz + 3 * p.dy + t * 0.061);
      rad = 1 + p.fuzz * 0.2 + n * deform;
    } else {
      rad = 1 + p.fuzz + Math.sin(t * 0.05 + p.s * 40) * 0.012;
    }
    out[o] = p.dx * rad;
    out[o + 1] = p.dy * rad;
    out[o + 2] = p.dz * rad;
  }
  function orbState(display, busyTools, hasError) {
    if (hasError) return "waiting";
    if (display === "speaking") return "speaking";
    if (busyTools > 0) return "working";
    if (display === "connecting") return "working";
    if (display === "listening" || display === "watching") return "listening";
    return "idle";
  }
  function pointCount(reducedMotion, cores) {
    if (reducedMotion) return 900;
    return cores <= 4 ? 2400 : 6e3;
  }
  function drift(t, radius) {
    const a = radius * 0.028;
    return {
      dx: (Math.sin(t * 43e-4) + Math.sin(t * 11e-4) * 0.6) * a,
      dy: (Math.cos(t * 37e-4) + Math.sin(t * 9e-4) * 0.6) * a
    };
  }
  function persistence(state) {
    if (state === "speaking") return 0.55;
    if (state === "waiting") return 0.15;
    if (state === "working") return 0.45;
    return 0.35;
  }

  // lib/orb-render.ts
  function rgb(hex) {
    return [
      parseInt(hex.slice(1, 3), 16),
      parseInt(hex.slice(3, 5), 16),
      parseInt(hex.slice(5, 7), 16)
    ];
  }
  var MORPH = 0.06;
  var LEVELS = 10;
  function createOrbRenderer(n) {
    const sd = seeds(n);
    const cur = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) shapePoint("sphere", sd[i], 0, 0, cur, i * 3);
    const tgt = new Float32Array(3);
    const bx = Array.from({ length: LEVELS }, () => new Float32Array(n * 3));
    const bn = new Int32Array(LEVELS);
    const col = rgb(ORB_HUE);
    let rim = 1;
    let rot = 0;
    let shape = "sphere";
    let settle = 1;
    function draw(cx, f) {
      const l = look(f.state, f.t, f.amp);
      const e = easeFor(f.dtFrames, MORPH);
      if (l.shape !== shape) {
        shape = l.shape;
        settle = 0;
      }
      settle = Math.min(1, settle + f.dtFrames / 75);
      const ep = e + (1 - e) * settle * settle * 0.85;
      const [hr, hg, hb] = rgb(l.hue);
      const [mr, mg, mb] = rgb(ORB_HUE_MUTED);
      const k = f.muted ? 0.72 : 0;
      col[0] += (hr + (mr - hr) * k - col[0]) * e;
      col[1] += (hg + (mg - hg) * k - col[1]) * e;
      col[2] += (hb + (mb - hb) * k - col[2]) * e;
      rim += ((l.shape === "ribbons" ? 0 : 1) - rim) * e;
      rot += l.spin * f.dtFrames;
      const alpha = f.muted ? l.alpha * 0.62 : l.alpha;
      const R = f.r * l.scale;
      const r0 = Math.round(col[0]), g0 = Math.round(col[1]), b0 = Math.round(col[2]);
      const halo = cx.createRadialGradient(f.x, f.y, f.r * 0.2, f.x, f.y, f.r * 1.9);
      halo.addColorStop(0, `rgba(${r0},${g0},${b0},${(0.07 + f.amp * 0.06).toFixed(3)})`);
      halo.addColorStop(0.55, `rgba(${r0},${g0},${b0},0.025)`);
      halo.addColorStop(1, `rgba(${r0},${g0},${b0},0)`);
      cx.fillStyle = halo;
      cx.beginPath();
      cx.arc(f.x, f.y, f.r * 1.9, 0, Math.PI * 2);
      cx.fill();
      const ca = Math.cos(rot), sa = Math.sin(rot);
      const ct = Math.cos(0.42), stl = Math.sin(0.42);
      bn.fill(0);
      for (let i = 0; i < n; i++) {
        const p = sd[i];
        const o = i * 3;
        shapePoint(l.shape, p, f.t, l.deform, tgt, 0);
        cur[o] += (tgt[0] - cur[o]) * ep;
        cur[o + 1] += (tgt[1] - cur[o + 1]) * ep;
        cur[o + 2] += (tgt[2] - cur[o + 2]) * ep;
        const x = cur[o], y = cur[o + 1], z = cur[o + 2];
        const x1 = x * ca - z * sa;
        const z1 = x * sa + z * ca;
        const y1 = y * ct - z1 * stl;
        const z2 = y * stl + z1 * ct;
        const kp = 1.9 / (1.9 - z2 * 0.55);
        const sx = f.x + x1 * R * kp;
        const sy = f.y + y1 * R * kp;
        const depth = (z2 + 1) / 2;
        let a = 0.5 + depth * 0.7;
        const edge = 1 - Math.abs(z2) / (Math.hypot(x1, y1, z2) || 1);
        a *= 1 - rim + rim * (0.3 + 1.5 * edge * edge * edge);
        const px = 1 + depth * 1.1;
        a *= alpha;
        if (a <= 0.02) continue;
        const lv = Math.min(LEVELS - 1, Math.floor(Math.min(1, a) * LEVELS));
        const b = bx[lv];
        const j = bn[lv]++ * 3;
        b[j] = sx;
        b[j + 1] = sy;
        b[j + 2] = px;
      }
      const prevOp = cx.globalCompositeOperation;
      cx.globalCompositeOperation = "lighter";
      for (let lv = 0; lv < LEVELS; lv++) {
        const c = bn[lv];
        if (!c) continue;
        const b = bx[lv];
        cx.fillStyle = `rgba(${r0},${g0},${b0},${((lv + 0.5) / LEVELS).toFixed(3)})`;
        cx.beginPath();
        for (let j = 0; j < c * 3; j += 3) cx.rect(b[j], b[j + 1], b[j + 2], b[j + 2]);
        cx.fill();
      }
      cx.globalCompositeOperation = prevOp;
    }
    return { draw };
  }

  // ../../../../../../../../private/tmp/claude-501/-Users-ankur--claude-spares-spare-LlsseL/04d53745-e476-4c86-872f-8db0d83af2ce/scratchpad/proto/orb-entry.ts
  function mountOrb(cv, opts) {
    const cx = cv.getContext("2d");
    const mode = opts.mode ?? "stage";
    const reduced = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;
    const bg = (getComputedStyle(document.documentElement).getPropertyValue("--bg") || "#1a1917").trim();
    const orb = createOrbRenderer(opts.points ?? pointCount(reduced, navigator.hardwareConcurrency || 8));
    let w = 0, h = 0;
    const size = () => {
      const dpr = Math.min(window.devicePixelRatio || 1, ORB_MAX_DPR);
      w = cv.clientWidth;
      h = cv.clientHeight;
      cv.width = Math.max(1, Math.round(w * dpr));
      cv.height = Math.max(1, Math.round(h * dpr));
      cx.setTransform(dpr, 0, 0, dpr, 0, 0);
    };
    size();
    window.addEventListener("resize", size);
    const ro = new ResizeObserver(size);
    ro.observe(cv);
    const home = (engaged) => mode === "mini" ? { x: w / 2, y: h / 2, r: Math.min(w, h) * 0.36 } : target(w, h, engaged, true);
    let pos = null;
    let t = 0, raf = 0, origin = 0, last = 0;
    const fps = ORB_FPS;
    const frame = (now) => {
      raf = requestAnimationFrame(frame);
      if (!origin) {
        origin = now;
        last = now - FRAME_MS;
      }
      if (now - last < 1e3 / fps - 1) return;
      const dtFrames = Math.min((now - last) / FRAME_MS, 4);
      last = now;
      t = (now - origin) / FRAME_MS;
      const inp = opts.inputs();
      const engaged = mode === "mini" ? false : inp.engaged;
      const to = home(engaged);
      pos = pos ? step(pos, to, easeFor(dtFrames)) : to;
      if (opts.onFrame) opts.onFrame(pos, w, h, engaged, t);
      const st = orbState(inp.display ?? "listening", inp.busy, false);
      if (reduced) cx.clearRect(0, 0, w, h);
      else {
        cx.globalAlpha = fadeAlpha(st, dtFrames);
        cx.fillStyle = bg;
        cx.fillRect(0, 0, w, h);
        cx.globalAlpha = 1;
      }
      const dr = reduced ? { dx: 0, dy: 0 } : drift(t, pos.r);
      orb.draw(cx, { x: pos.x + dr.dx, y: pos.y + dr.dy, r: pos.r, state: st, amp: 0, t, dtFrames, muted: false });
    };
    raf = requestAnimationFrame(frame);
    return {
      stop() {
        cancelAnimationFrame(raf);
        window.removeEventListener("resize", size);
        ro.disconnect();
      }
    };
  }
  window.YuriOrb = { mountOrb, target, CORNER_TARGET: target };
})();
