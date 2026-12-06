'use strict';

// Интеграционный тест геометрии: генерируем синтетическую сцену с известными
// камерами, проецируем 3D-точки, отдаём в cvcore.compile и проверяем результат.
// Запуск: node cvcore/tests/integration_sfm.js

const { CvCoreClient } = require('../../cvcore-client');

const sub = (a, b) => [a[0]-b[0], a[1]-b[1], a[2]-b[2]];
const dot = (a, b) => a[0]*b[0] + a[1]*b[1] + a[2]*b[2];
const cross = (a, b) => [a[1]*b[2]-a[2]*b[1], a[2]*b[0]-a[0]*b[2], a[0]*b[1]-a[1]*b[0]];
const norm = a => { const l = Math.hypot(a[0],a[1],a[2]) || 1; return [a[0]/l,a[1]/l,a[2]/l]; };

function objectPoints() {
  const V = [
    [-1,-1,-1],[1,-1,-1],[1,1,-1],[-1,1,-1],
    [-1,-1,1],[1,-1,1],[1,1,1],[-1,1,1]
  ].map(v => [v[0]*0.9, v[1]*0.9 + 0.3, v[2]*0.9]);
  const edges = [[0,1],[1,2],[2,3],[3,0],[4,5],[5,6],[6,7],[7,4],[0,4],[1,5],[2,6],[3,7]];
  const faces = [[0,1,2,3],[4,5,6,7],[0,1,5,4],[1,2,6,5],[2,3,7,6],[3,0,4,7]];
  const pts = V.slice();
  for (const [a,b] of edges) pts.push([(V[a][0]+V[b][0])/2,(V[a][1]+V[b][1])/2,(V[a][2]+V[b][2])/2]);
  for (const f of faces) {
    const c = [0,0,0];
    for (const i of f) { c[0]+=V[i][0]; c[1]+=V[i][1]; c[2]+=V[i][2]; }
    pts.push([c[0]/4,c[1]/4,c[2]/4]);
  }
  return pts;
}

function makeCamera(eye, target, up) {
  const z = norm(sub(target, eye));
  const x = norm(cross(up, z));
  const y = cross(z, x);
  const R = [x, y, z];                       // world -> camera (строки)
  const t = [-dot(x, eye), -dot(y, eye), -dot(z, eye)];
  return { eye, R, t };
}

function project(cam, X, K, w, h) {
  const rel = sub(X, cam.eye);
  const Xc = [dot(cam.R[0], rel), dot(cam.R[1], rel), dot(cam.R[2], rel)];
  if (Xc[2] <= 0.1) return null;
  const u = K.fx * Xc[0] / Xc[2] + K.cx;
  const v = K.fy * Xc[1] / Xc[2] + K.cy;
  if (u < 0 || v < 0 || u >= w || v >= h) return null;
  return { x: u, y: v };
}

(async () => {
  const W = 1000, H = 750;
  const K = { fx: 800, fy: 800, cx: W/2, cy: H/2 };
  const views = [
    { az: -35, el: 12 }, { az: 18, el: 22 }, { az: 72, el: 11 },
    { az: 128, el: 24 }, { az: 186, el: 9 }, { az: 238, el: 19 },
    { az: 292, el: 14 }, { az: 330, el: 26 }, { az: -78, el: 16 },
    { az: 96, el: 6 }
  ];
  const R0 = 6.4;
  const cams = views.map(v => {
    const ar = v.az * Math.PI/180, el = v.el * Math.PI/180;
    const eye = [R0*Math.cos(el)*Math.sin(ar), R0*Math.sin(el), R0*Math.cos(el)*Math.cos(ar)];
    return makeCamera(eye, [0, 0.3, 0], [0,1,0]);
  });

  const objs = objectPoints();
  const photos = cams.map((c, i) => ({
    photo_id: 'ph_' + i, width: W, height: H,
    focal_px: K.fx, cx: K.cx, cy: K.cy
  }));

  const points = [];
  objs.forEach((X, k) => {
    const observations = [];
    cams.forEach((c, i) => {
      const p = project(c, X, K, W, H);
      if (p) observations.push({ photo_id: 'ph_' + i, x: p.x, y: p.y });
    });
    if (observations.length >= 2) points.push({ point_id: 'pt_' + k, observations });
  });

  const client = new CvCoreClient();
  if (!client.isAvailable()) { console.error('FAIL: cvcore.exe не найден'); process.exit(2); }

  const res = await client.compile({
    config: { ransac_threshold_px: 3.0, min_inliers: 6 },
    photos, points
  });

  if (!res || res.status !== 'ok') {
    client.close();
    console.error('FAIL: compile status', res && res.status, res && res.message);
    process.exit(1);
  }

  // warm-start: повторная компиляция с предыдущими позами как начальным приближением
  const prev = res.poses.map(p => ({
    photo_id: p.photo_id, rotation: p.rotation, translation: p.translation
  }));
  const res2 = await client.compile({
    config: { ransac_threshold_px: 3.0, min_inliers: 6 },
    photos, points, previous_poses: prev
  });
  client.close();

  const warmSolved = (res2 && res2.status === 'ok') ? res2.stats.solved : -1;
  const warmErrs = (res2 && res2.poses) ? res2.poses.map(p => p.reproj_error_px) : [];
  const warmMaxErr = warmErrs.length ? Math.max(...warmErrs) : Infinity;
  console.log('warm-start: solved=' + warmSolved + ' max reproj=' + warmMaxErr.toFixed(3));


  const errs = res.poses.map(p => p.reproj_error_px);
  const maxErr = errs.length ? Math.max(...errs) : Infinity;
  const meanErr = errs.length ? errs.reduce((a,b)=>a+b,0)/errs.length : Infinity;

  console.log('compile stats:', JSON.stringify(res.stats));
  console.log('repr err: max=' + maxErr.toFixed(3) + ' mean=' + meanErr.toFixed(3));
  console.log('input points with >=2 obs:', points.length);

  const checks = [
    ['solved >= 6', res.stats.solved >= 6],
    ['points3d >= 12', res.stats.points3d >= 12],
    ['max reproj < 2px', maxErr < 2.0],
    ['mean reproj < 1px', meanErr < 1.0],
    ['warm-start solved >= 6', warmSolved >= 6],
    ['warm-start max reproj < 2px', warmMaxErr < 2.0]
  ];
  let okAll = true;
  for (const [name, cond] of checks) {
    console.log((cond ? 'PASS ' : 'FAIL ') + name);
    if (!cond) okAll = false;
  }
  process.exit(okAll ? 0 : 1);
})().catch(e => { console.error('FAIL:', e.message); process.exit(1); });
