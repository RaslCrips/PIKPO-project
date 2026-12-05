/* Мини-рендер 3D-сцены на 2D canvas: камеры (фрустумы), точки, лучи, пол, сетка. */

const SCENE = {
  yaw: 0.6,
  pitch: 0.32,
  dist: 7.2,
  auto: false,
  target: [0, 0, 0]
};

function scProject(p, w, h) {
  const cy = Math.cos(SCENE.yaw), sy = Math.sin(SCENE.yaw);
  const cp = Math.cos(SCENE.pitch), sp = Math.sin(SCENE.pitch);

  let x = p[0] - SCENE.target[0];
  let y = p[1] - SCENE.target[1];
  let z = p[2] - SCENE.target[2];

  let x1 = x * cy - z * sy;
  let z1 = x * sy + z * cy;
  let y2 = y * cp - z1 * sp;
  let z2 = y * sp + z1 * cp;

  const d = SCENE.dist;
  const f = Math.min(w, h) * 0.86;
  const k = f / (d + z2);
  if (k <= 0) return null;
  return {
    x: w / 2 + x1 * k,
    y: h / 2 - y2 * k,
    z: z2,
    k: k
  };
}

function drawGrid(ctx, w, h) {
  const R = 2.6;
  const lines = [];
  for (let i = -6; i <= 6; i++) {
    const t = i * 0.5;
    lines.push([[t, 0, -R], [t, 0, R]]);
    lines.push([[-R, 0, t], [R, 0, t]]);
  }
  ctx.lineWidth = 1;
  for (const [a, b] of lines) {
    const pa = scProject(a, w, h);
    const pb = scProject(b, w, h);
    if (!pa || !pb) continue;
    const d = Math.hypot(pa.x - pb.x, pa.y - pb.y);
    const near = Math.max(0.04, Math.min(0.22, 1 - d / (w * 0.9)));
    ctx.strokeStyle = 'rgba(120,140,170,' + near.toFixed(3) + ')';
    ctx.beginPath();
    ctx.moveTo(pa.x, pa.y);
    ctx.lineTo(pb.x, pb.y);
    ctx.stroke();
  }
  const ring = [];
  for (let i = 0; i <= 64; i++) {
    const a = (i / 64) * Math.PI * 2;
    ring.push([Math.cos(a) * R, 0, Math.sin(a) * R]);
  }
  ctx.strokeStyle = 'rgba(120,140,170,0.4)';
  ctx.beginPath();
  ring.forEach((p, i) => {
    const q = scProject(p, w, h);
    if (!q) return;
    i ? ctx.lineTo(q.x, q.y) : ctx.moveTo(q.x, q.y);
  });
  ctx.stroke();
}

function frustumCorners(pos, fwd, right, up, s) {
  const c = [
    mulv(pos, 1),
    addv(pos, addv(mulv(fwd, s), addv(mulv(right, s * 0.62), mulv(up, s * 0.44)))),
    addv(pos, addv(mulv(fwd, s), addv(mulv(right, -s * 0.62), mulv(up, s * 0.44)))),
    addv(pos, addv(mulv(fwd, s), addv(mulv(right, s * 0.62), mulv(up, -s * 0.44)))),
    addv(pos, addv(mulv(fwd, s), addv(mulv(right, -s * 0.62), mulv(up, -s * 0.44))))
  ];
  return c;
}

function mulv(a, s) { return [a[0] * s, a[1] * s, a[2] * s]; }
function addv(a, b) { return [a[0] + b[0], a[1] + b[1], a[2] + b[2]]; }
function dotv(a, b) { return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]; }

function renderScene(ctx, w, h, scene) {
  ctx.clearRect(0, 0, w, h);
  const bg = ctx.createLinearGradient(0, 0, 0, h);
  bg.addColorStop(0, '#1e222a');
  bg.addColorStop(1, '#14171c');
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, w, h);

  if (scene.showGrid) drawGrid(ctx, w, h);

  const items = [];

  /* лучи камера -> наблюдаемая точка */
  if (scene.showRays) {
    for (const cam of scene.cameras) {
      if (!cam.solved) continue;
      const pa = scProject(cam.pos, w, h);
      if (!pa) continue;
      for (const pid of cam.sees) {
        const pt = scene.points.get(pid);
        if (!pt) continue;
        const pb = scProject(pt.pos, w, h);
        if (!pb) continue;
        items.push({ kind: 'ray', a: pa, b: pb, sel: scene.selected === cam.id });
      }
    }
  }

  for (const cam of scene.cameras) {
    const p = scProject(cam.pos, w, h);
    if (p) items.push({ kind: 'cam', p, cam, z: p.z });
  }
  for (const pt of scene.points.values()) {
    const p = scProject(pt.pos, w, h);
    if (p) items.push({ kind: 'pt', p, pt, z: p.z });
  }

  items.sort((a, b) => b.z - a.z);

  for (const it of items) {
    if (it.kind === 'ray') {
      ctx.strokeStyle = it.sel ? 'rgba(110,170,255,0.75)' : 'rgba(110,170,255,0.2)';
      ctx.lineWidth = it.sel ? 1.4 : 1;
      ctx.setLineDash(it.sel ? [] : [4, 4]);
      ctx.beginPath();
      ctx.moveTo(it.a.x, it.a.y);
      ctx.lineTo(it.b.x, it.b.y);
      ctx.stroke();
      ctx.setLineDash([]);
    }
  }

  const sBase = Math.min(w, h) * 0.052;
  for (const it of items) {
    if (it.kind === 'cam') {
      const cam = it.cam;
      const s = sBase * (cam.solved ? 1 : 0.8);
      const corners = frustumCorners(cam.pos, cam.fwd, cam.right, cam.up, s);
      const proj = corners.map(c => scProject(c, w, h));
      if (proj.some(p => !p)) continue;

      const sel = scene.selected === cam.id;
      const col = cam.solved ? (cam.err <= 2 ? '#4ea1ff' : '#e0a33a') : '#7c848f';

      ctx.strokeStyle = col;
      ctx.lineWidth = sel ? 2 : 1.3;
      ctx.beginPath();
      ctx.moveTo(proj[0].x, proj[0].y);
      for (let i = 1; i < proj.length; i++) ctx.lineTo(proj[i].x, proj[i].y);
      ctx.closePath();
      ctx.stroke();

      ctx.fillStyle = sel ? 'rgba(78,161,255,0.2)' : 'rgba(78,161,255,0.08)';
      ctx.fill();

      ctx.beginPath();
      ctx.arc(proj[0].x, proj[0].y, sel ? 3.4 : 2.4, 0, Math.PI * 2);
      ctx.fillStyle = col;
      ctx.fill();

      if (scene.showLabels && (sel || cam.solved)) {
        ctx.font = (sel ? '600 ' : '') + '10.5px "Segoe UI", sans-serif';
        ctx.fillStyle = sel ? '#dceaff' : 'rgba(190,205,225,0.72)';
        ctx.fillText(cam.name, proj[0].x + 7, proj[0].y - 5);
      }
    } else if (it.kind === 'pt') {
      const r = 4.2 + (it.pt.known ? 1.6 : 0);
      ctx.beginPath();
      ctx.arc(it.p.x, it.p.y, r, 0, Math.PI * 2);
      ctx.fillStyle = it.pt.known ? '#f0a92e' : '#43b581';
      ctx.fill();
      ctx.strokeStyle = 'rgba(12,16,20,0.65)';
      ctx.lineWidth = 1;
      ctx.stroke();
      if (scene.showLabels) {
        ctx.font = '10.5px "Segoe UI", sans-serif';
        ctx.fillStyle = 'rgba(200,220,205,0.8)';
        ctx.fillText(String(it.pt.num), it.p.x + 7, it.p.y + 4);
      }
    }
  }

  ctx.font = '11px "Segoe UI", sans-serif';
  ctx.fillStyle = 'rgba(150,165,185,0.7)';
  ctx.fillText(
    scene.cameras.filter(c => c.solved).length + ' из ' + scene.cameras.length + ' ракурсов решено · '
    + scene.points.size + ' точек',
    12, h - 12
  );
}