/* Демо-генератор: синтетические «фотографии» объекта с известными ракурсами.
   Ракурсы камер сохраняются, чтобы подставленные в 3D-сцену позы были согласованы
   с картинками. */

const V = [
  [-1, -1, -1], [1, -1, -1], [1, 1, -1], [-1, 1, -1],
  [-1, -1, 1], [1, -1, 1], [1, 1, 1], [-1, 1, 1]
];

const FACES = [
  { idx: [4, 5, 6, 7], base: [176, 182, 190] },
  { idx: [1, 0, 3, 2], base: [150, 157, 167] },
  { idx: [0, 4, 7, 3], base: [138, 146, 157] },
  { idx: [5, 1, 2, 6], base: [163, 170, 179] },
  { idx: [3, 7, 6, 2], base: [186, 191, 198] },
  { idx: [0, 1, 5, 4], base: [126, 133, 143] }
];

const VIEWS = [
  { az: -35, el: 12 }, { az: 18, el: 22 }, { az: 72, el: 11 },
  { az: 128, el: 24 }, { az: 186, el: 9 }, { az: 238, el: 19 },
  { az: 292, el: 14 }, { az: 330, el: 26 }, { az: -78, el: 16 },
  { az: 96, el: 6 }, { az: 210, el: 28 }, { az: 310, el: 10 }
];

function sub(a, b) { return [a[0] - b[0], a[1] - b[1], a[2] - b[2]]; }
function cross(a, b) {
  return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
}
function dot(a, b) { return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]; }
function norm(a) {
  const l = Math.hypot(a[0], a[1], a[2]) || 1;
  return [a[0] / l, a[1] / l, a[2] / l];
}
function mul(a, s) { return [a[0] * s, a[1] * s, a[2] * s]; }

function rng(seed) {
  let s = seed >>> 0 || 1;
  return () => {
    s ^= s << 13; s >>>= 0;
    s ^= s >> 17;
    s ^= s << 5; s >>>= 0;
    return s / 4294967296;
  };
}

function makeView(v) {
  const ar = v.az * Math.PI / 180;
  const el = v.el * Math.PI / 180;
  const R = 6.4;
  const eye = [
    R * Math.cos(el) * Math.sin(ar),
    R * Math.sin(el) + 0.35,
    R * Math.cos(el) * Math.cos(ar)
  ];
  const fwd = norm(sub([0, 0.35, 0], eye));
  const right = norm(cross(fwd, [0, 1, 0]));
  const up = cross(right, fwd);
  return { eye, right, up, fwd, focal: 1.55 };
}

function project(v, cam, w, h, scale, cx, cy) {
  const rel = sub(v, cam.eye);
  const x = dot(rel, cam.right);
  const y = dot(rel, cam.up);
  const z = dot(rel, cam.fwd);
  if (z <= 0.05) return null;
  return {
    x: cx + (x * cam.focal / z) * scale,
    y: cy - (y * cam.focal / z) * scale,
    z
  };
}

function makeFacePts(idxs, cam, w, h, scale, cx, cy) {
  const pts = idxs.map(i => project(V[i], cam, w, h, scale, cx, cy));
  if (pts.some(p => p === null)) return null;
  return pts;
}

function centroid(pts) {
  const c = [0, 0, 0];
  for (const p of pts) { c[0] += p.x; c[1] += p.y; c[2] += p.z; }
  return [c[0] / pts.length, c[1] / pts.length, c[2] / pts.length];
}

function renderView(viewIndex, w, h, seedOffset) {
  const v = VIEWS[viewIndex % VIEWS.length];
  const cam = makeView(v);
  const rand = rng(9173 + viewIndex * 733 + seedOffset);
  const cv = document.createElement('canvas');
  cv.width = w;
  cv.height = h;
  const ctx = cv.getContext('2d');
  const cx = w / 2;
  const cy = h / 2 + h * 0.03;
  const scale = Math.min(w, h) * 0.29;

  const bg = ctx.createLinearGradient(0, 0, 0, h);
  bg.addColorStop(0, '#e9edf2');
  bg.addColorStop(1, '#cfd5dd');
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, w, h);

  const faces = [];
  for (const f of FACES) {
    const pts = makeFacePts(f.idx, cam, w, h, scale, cx, cy);
    if (!pts) continue;
    const c = centroid(pts);
    const n = norm(cross(
      sub(pts[1], pts[0]),
      sub(pts[2], pts[0])
    ));
    const mid = mul(f.idx.reduce((a, i) => [a[0] + V[i][0], a[1] + V[i][1], a[2] + V[i][2]], [0, 0, 0]), 0.25);
    if (dot(n, sub(cam.eye, mid)) <= 0) continue;
    const light = Math.max(0.18, dot(n, norm([-0.45, 0.75, 0.55])));
    const k = 0.42 + light * 0.72;
    faces.push({ pts, color: f.base.map(c2 => Math.min(255, Math.round(c2 * k))), z: c[2] });
  }
  faces.sort((a, b) => b.z - a.z);

  for (const f of faces) {
    ctx.beginPath();
    f.pts.forEach((p, i) => i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y));
    ctx.closePath();
    ctx.fillStyle = 'rgb(' + f.color.join(',') + ')';
    ctx.fill();
    ctx.strokeStyle = 'rgba(40,48,58,0.35)';
    ctx.lineWidth = Math.max(1, w / 900);
    ctx.stroke();
  }

  /* деталь-«якорь»: видимая вершина, ближайшая к камере (как уголок фары) */
  const vis = [];
  V.forEach((v3, i) => {
    const p = project(v3, cam, w, h, scale, cx, cy);
    if (!p) return;
    const outward = norm(v3);
    const toCam = norm(sub(cam.eye, v3));
    if (dot(outward, toCam) > 0.18) vis.push({ i, p, score: dot(outward, toCam) });
  });
  let anchor = null;
  if (vis.length) {
    vis.sort((a, b) => b.score - a.score);
    anchor = vis[0];
  }

  if (anchor) {
    ctx.beginPath();
    ctx.arc(anchor.p.x, anchor.p.y, Math.max(5, w * 0.011), 0, Math.PI * 2);
    ctx.fillStyle = '#c9433a';
    ctx.fill();
    ctx.lineWidth = Math.max(1.5, w / 500);
    ctx.strokeStyle = '#ffffff';
    ctx.stroke();
  }

  /* фактура */
  ctx.save();
  ctx.globalAlpha = 0.05;
  ctx.fillStyle = '#33404d';
  for (let i = 0; i < 520; i++) {
    ctx.fillRect(rand() * w, rand() * h, 1 + rand() * 2.2, 1 + rand() * 1.6);
  }
  ctx.restore();

  ctx.save();
  ctx.globalAlpha = 0.07;
  ctx.fillStyle = '#1d2733';
  for (let i = 0; i < 26; i++) {
    ctx.fillRect(rand() * w, rand() * h * 0.55, 12 + rand() * 46, 1 + rand() * 2);
  }
  ctx.restore();

  const vg = ctx.createRadialGradient(cx, cy * 0.94, Math.min(w, h) * 0.24, cx, cy, Math.max(w, h) * 0.72);
  vg.addColorStop(0, 'rgba(0,0,0,0)');
  vg.addColorStop(1, 'rgba(0,0,0,0.24)');
  ctx.fillStyle = vg;
  ctx.fillRect(0, 0, w, h);

  const iso = [100, 125, 160, 200, 320, 400][viewIndex % 6];
  const shut = ['1/125', '1/200', '1/60', '1/320', '1/160', '1/250'][viewIndex % 6];
  const fnum = ['f/5.6', 'f/8', 'f/4', 'f/6.3', 'f/9', 'f/5.6'][viewIndex % 6];
  const fs = Math.max(9, Math.round(w * 0.013));
  ctx.font = fs + 'px Consolas, monospace';
  ctx.fillStyle = 'rgba(255,255,255,0.88)';
  ctx.shadowColor = 'rgba(0,0,0,0.55)';
  ctx.shadowBlur = 4;
  ctx.fillText('IMG_' + String(1031 + viewIndex * 7) + '  ' + fnum + '  ' + shut + '  ISO ' + iso, w * 0.028, h - w * 0.028);
  ctx.shadowBlur = 0;
  ctx.fillStyle = 'rgba(255,255,255,0.62)';
  ctx.fillText('24.0 MP  ' + w + 'x' + h, w * 0.028, h - w * 0.062);

  return {
    dataUrl: cv.toDataURL('image/jpeg', 0.86),
    pose: { pos: cam.eye, right: cam.right, up: cam.up, fwd: cam.fwd, focal: cam.focal },
    anchor: anchor ? { x: anchor.p.x, y: anchor.p.y, vertex: anchor.i } : null
  };
}

function makeBroken(w, h, seed) {
  const rand = rng(seed);
  const cv = document.createElement('canvas');
  cv.width = w;
  cv.height = h;
  const ctx = cv.getContext('2d');
  const g = ctx.createLinearGradient(0, 0, w, h);
  g.addColorStop(0, '#d7dbe0');
  g.addColorStop(1, '#b9bec6');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, w, h);
  ctx.fillStyle = 'rgba(70,80,92,0.35)';
  for (let i = 0; i < 40; i++) {
    ctx.fillRect(rand() * w, rand() * h, 30 + rand() * 120, 2 + rand() * 5);
  }
  return { dataUrl: cv.toDataURL('image/jpeg', 0.8), pose: null, anchor: null };
}

function buildDemo(count, w, h, onProgress) {
  const photos = [];
  const bad = count >= 6 ? 2 : count >= 3 ? 1 : 0;
  const good = count - bad;
  for (let i = 0; i < good; i++) {
    const r = renderView(i, w, h, 0);
    photos.push({
      name: 'IMG_' + String(1031 + i * 7) + '.jpg',
      dataUrl: r.dataUrl,
      width: w,
      height: h,
      pose: r.pose,
      anchor: r.anchor,
      synthetic: true
    });
    if (onProgress) onProgress((i + 1) / count);
  }
  for (let i = 0; i < bad; i++) {
    const r = makeBroken(800, 600, 4242 + i * 97);
    photos.push({
      name: 'IMG_' + String(1102 + i * 3) + '_lowres.jpg',
      dataUrl: r.dataUrl,
      width: 800,
      height: 600,
      pose: null,
      anchor: null,
      synthetic: true
    });
  }
  return photos;
}

function buildSeedPoints(photos, pointsPerPhoto, seed) {
  const rand = rng(seed);
  const layout = [];

  if (pointsPerPhoto >= 7) {
    layout.push({
      photoId: photos[0].id,
      coords: [[0.50, 0.50], [0.26, 0.31], [0.75, 0.34], [0.22, 0.70], [0.78, 0.68], [0.50, 0.83], [0.34, 0.14]]
    }, {
      photoId: photos[1].id,
      coords: [[0.52, 0.47], [0.28, 0.33], [0.74, 0.30], [0.24, 0.68], [0.79, 0.66], [0.50, 0.80], [0.33, 0.17]]
    }, {
      photoId: photos[2].id,
      coords: [[0.48, 0.52], [0.30, 0.29], [0.71, 0.36], [0.26, 0.72], [0.75, 0.70], [0.48, 0.85], [0.38, 0.12]]
    });
    for (let i = 3; i < photos.length; i++) {
      const ph = photos[i];
      if (!ph.anchor) continue;
      const ax = ph.anchor.x / ph.width;
      const ay = ph.anchor.y / ph.height;
      const n = 5 + Math.floor(rand() * 3);
      const coords = [];
      for (let k = 0; k < n; k++) {
        coords.push([
          Math.min(0.94, Math.max(0.06, ax + (rand() - 0.5) * 0.62)),
          Math.min(0.92, Math.max(0.08, ay + (rand() - 0.5) * 0.58))
        ]);
      }
      layout.push({ photoId: ph.id, coords });
    }
    return layout;
  }

  if (pointsPerPhoto >= 4) {
    layout.push({ photoId: photos[0].id, coords: [[0.50, 0.48], [0.28, 0.32], [0.73, 0.33], [0.30, 0.72]] });
    layout.push({ photoId: photos[1].id, coords: [[0.51, 0.49], [0.29, 0.34], [0.72, 0.35], [0.32, 0.70]] });
    return layout;
  }

  layout.push({ photoId: photos[0].id, coords: [[0.50, 0.48], [0.30, 0.33]] });
  layout.push({ photoId: photos[1].id, coords: [[0.52, 0.47], [0.31, 0.35]] });
  return layout;
}