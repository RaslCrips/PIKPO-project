/* Интерактивный прототип: загрузка снимков, расстановка опорных точек,
   имитация компиляции и просмотр 3D-сцены.

   Настоящего PnP здесь нет. Позы камер:
     — в демо-режиме берутся из истинных ракурсов генератора (сцена согласована);
     — для загруженных файлов — имитируются по индексу снимка.
   Такие камеры помечаются как «мок» в интерфейсе. */

(function () {
  'use strict';

  const STORAGE = 'prototip.opornye.tochki.v1';

  /* Хранилище черновика: в Electron (доступен Node) — JSON-файл проекта,
     в браузере — localStorage. Изображения не сериализуются (только ссылки). */
  let nodeDraft = null;
  try {
    if (typeof require === 'function') {
      const fs = require('fs');
      const path = require('path');
      const os = require('os');
      const dir = path.join(process.env.APPDATA || os.homedir(), 'opornye-tochki');
      fs.mkdirSync(dir, { recursive: true });
      nodeDraft = { fs: fs, file: path.join(dir, 'project.json') };
    }
  } catch (e) { nodeDraft = null; }
  const THRESHOLD = 6;
  const PALETTE = [
    '#1f6feb', '#d1453b', '#1c8a5a', '#a8551f', '#7c3aed',
    '#0e7c8a', '#b83280', '#5b7083', '#8a6a00', '#2f7d32'
  ];

  const $ = id => document.getElementById(id);

  const S = {
    photos: [],
    points: new Map(),
    cameras: new Map(),
    nextNum: 1,
    activeId: null,
    selectedPointId: null,
    selObs: null,
    mode: 'new',
    view: { zoom: 1, panX: 0, panY: 0 },
    rev: 0,
    log: [],
    tab: 'points',
    sceneSelected: null,
    hoverPhotoId: null
  };

  /* ---------------- утилиты ---------------- */

  let idc = 1;
  const uid = p => p + '_' + (idc++).toString(36);

  function hash(str) {
    let h = 2166136261;
    for (let i = 0; i < str.length; i++) {
      h ^= str.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return (h >>> 0) / 4294967296;
  }

  function fmtTime() {
    const d = new Date();
    const p = n => String(n).padStart(2, '0');
    return p(d.getHours()) + ':' + p(d.getMinutes()) + ':' + p(d.getSeconds());
  }

  function toast(msg, ms) {
    const t = $('toast');
    t.textContent = msg;
    t.hidden = false;
    clearTimeout(toast._t);
    toast._t = setTimeout(() => { t.hidden = true; }, ms || 2600);
  }

  function progress(v) {
    $('progress').firstElementChild.style.width = Math.round(v * 100) + '%';
    if (v >= 1) setTimeout(() => { $('progress').firstElementChild.style.width = '0%'; }, 320);
  }

  function pushLog(text, rev) {
    S.log.push({ t: fmtTime(), text: text, rev: rev || 0 });
    renderLog();
  }

  function colorOf(num) {
    return PALETTE[(num - 1) % PALETTE.length];
  }

  function getPhoto(id) {
    return S.photos.find(p => p.id === id) || null;
  }

  function usablePhotos() {
    return S.photos.filter(p => p.img && !p.bad);
  }

  function obsOf(photoId) {
    const out = [];
    S.points.forEach(pt => {
      pt.observations.forEach(o => { if (o.photoId === photoId) out.push({ pt: pt, obs: o }); });
    });
    return out;
  }

  /* ---------------- геометрия снимка ---------------- */

  function obsStats(photo) {
    const list = obsOf(photo.id).map(x => x.obs);
    const n = list.length;
    const res = { n: n, ok: false, reason: '', fix: '', level: 'none' };
    if (n === 0) {
      res.reason = 'Точки не расставлены';
      res.fix = 'Отметьте минимум 4 точки, видимые на других снимках';
      return res;
    }
    if (n < 3) {
      res.reason = 'Мало точек для оценки геометрии';
      res.fix = 'Добавьте точки до ' + THRESHOLD + ' на этом кадре';
      res.level = 'err';
      return res;
    }

    const c = list.map(o => [o.x / photo.width, o.y / photo.height]);
    const mx = c.reduce((a, p) => a + p[0], 0) / n;
    const my = c.reduce((a, p) => a + p[1], 0) / n;

    let sxx = 0, syy = 0, sxy = 0;
    for (const p of c) {
      const dx = p[0] - mx, dy = p[1] - my;
      sxx += dx * dx; syy += dy * dy; sxy += dx * dy;
    }
    sxx /= n; syy /= n; sxy /= n;
    const tr = sxx + syy, det = sxx * syy - sxy * sxy;
    const l1 = tr / 2 + Math.sqrt(Math.max(0, tr * tr / 4 - det));
    const l2 = tr - l1;
    const rms = Math.sqrt(Math.max(0, l2));
    res.elong = l1 > 0 ? Math.sqrt(l1 / Math.max(1e-9, l2)) : 99;

    const hull = convexArea(c);
    res.hull = hull;

    if (n < THRESHOLD) {
      res.reason = 'Мало точек: ' + n + ' из ' + THRESHOLD + ' необходимых';
      res.fix = 'Добавьте ' + (THRESHOLD - n) + ' ' + plural(THRESHOLD - n, 'точку', 'точки', 'точек') + ' на этом снимке';
      res.level = 'err';
      return res;
    }
    if (rms < 0.035 || res.elong > 14) {
      res.reason = 'Точки вырождены — лежат почти на одной прямой';
      res.fix = 'Разнесите точки по площади кадра: нужны точки и вблизи, и вдали от центра';
      res.level = 'err';
      return res;
    }
    if (hull < 0.006) {
      res.reason = 'Точки сжаты в небольшую область кадра';
      res.fix = 'Расширьте охват: добавьте точки у краёв кадра';
      res.level = 'err';
      return res;
    }
    res.ok = true;
    res.level = 'ok';
    return res;
  }

  function plural(n, one, few, many) {
    const a = Math.abs(n) % 100;
    const b = a % 10;
    if (a > 10 && a < 20) return many;
    if (b > 1 && b < 5) return few;
    if (b === 1) return one;
    return many;
  }

  function convexArea(pts) {
    const p = pts.slice().sort((a, b) => a[0] - b[0] || a[1] - b[1]);
    if (p.length < 3) return 0;
    const cross = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
    const lower = [], upper = [];
    for (const q of p) {
      while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], q) <= 0) lower.pop();
      lower.push(q);
    }
    for (let i = p.length - 1; i >= 0; i--) {
      const q = p[i];
      while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], q) <= 0) upper.pop();
      upper.push(q);
    }
    const hull = lower.slice(0, -1).concat(upper.slice(0, -1));
    let a = 0;
    for (let i = 0; i < hull.length; i++) {
      const j = (i + 1) % hull.length;
      a += hull[i][0] * hull[j][1] - hull[j][0] * hull[i][1];
    }
    return Math.abs(a) / 2;
  }

  /* ---------------- импорт снимков ---------------- */

  function loadFiles(files) {
    const list = Array.prototype.slice.call(files)
      .filter(f => /^image\//.test(f.type) || /\.(jpe?g|png|tiff?|webp)$/i.test(f.name));
    if (!list.length) {
      toast('Из выбранных файлов не найдено изображений');
      return;
    }
    let done = 0;
    list.forEach(f => {
      const fr = new FileReader();
      fr.onload = () => {
        const img = new Image();
        img.onload = () => {
          addPhoto({ name: f.name, dataUrl: fr.result, width: img.naturalWidth, height: img.naturalHeight, img: img });
          done++;
          progress(done / list.length);
          if (done === list.length) {
            afterPhotosAdded();
            toast('Загружено снимков: ' + list.length);
          }
        };
        img.onerror = () => {
          done++;
          if (done === list.length) { afterPhotosAdded(); toast('Загружено снимков: ' + done); }
        };
        img.src = fr.result;
      };
      fr.onerror = () => { done++; };
      fr.readAsDataURL(f);
    });
  }

  function addPhoto(rec) {
    const same = S.photos.find(p => p.name === rec.name);
    if (same) {
      if (rec.img) same.img = rec.img;
      same.missing = !rec.img;
      return same;
    }
    const ph = {
      id: uid('ph'),
      name: rec.name,
      width: rec.width,
      height: rec.height,
      img: rec.img || null,
      missing: false,
      synthetic: !!rec.synthetic,
      pose: rec.pose || null,
      anchor: rec.anchor || null,
      thumb: rec.dataUrl || null,
      bad: false
    };
    ph.bad = ph.width < 1024 || ph.height < 1024;
    S.photos.push(ph);
    return ph;
  }

  function loadDemo() {
    if (S.photos.length && !confirm('Демо-объект заменит текущие снимки и точки. Продолжить?')) return;
    resetProject();
    const n = 12, w = 1280, h = 1024;
    const photos = buildDemo(n, w, h, p => progress(p * 0.8));
    photos.forEach(rec => {
      const img = new Image();
      const ph = addPhoto({ name: rec.name, width: rec.width, height: rec.height, dataUrl: rec.dataUrl, synthetic: true });
      ph.pose = rec.pose;
      ph.anchor = rec.anchor;
      img.onload = () => { ph.img = img; renderPhotos(); renderViewer(); };
      img.src = rec.dataUrl;
    });
    const ok = S.photos.filter(p => !p.bad);
    S.activeId = ok[0] ? ok[0].id : S.photos[0].id;

    setTimeout(() => {
      seedDemoPoints();
      afterPhotosAdded();
      progress(1);
      toast('Демо-объект: 12 ракурсов, часть снимков низкого разрешения');
    }, 60);
  }

  function seedDemoPoints() {
    const good = S.photos.filter(p => !p.bad && p.pose);
    if (good.length < 3) return;

    /* Опорные точки = точки кубоида (вершины + середины рёбер + центры граней).
       Одна точка имеет наблюдения на нескольких снимках — это даёт SfM общие
       соответствия между кадрами. */
    const V = [
      [-1, -1, -1], [1, -1, -1], [1, 1, -1], [-1, 1, -1],
      [-1, -1, 1], [1, -1, 1], [1, 1, 1], [-1, 1, 1]
    ];
    const edges = [[0,1],[1,2],[2,3],[3,0],[4,5],[5,6],[6,7],[7,4],[0,4],[1,5],[2,6],[3,7]];
    const faces = [[0,1,2,3],[4,5,6,7],[0,1,5,4],[1,2,6,5],[2,3,7,6],[3,0,4,7]];
    const obj = V.map(v => v.slice());
    edges.forEach(([a, b]) => obj.push([
      (V[a][0] + V[b][0]) / 2, (V[a][1] + V[b][1]) / 2, (V[a][2] + V[b][2]) / 2
    ]));
    faces.forEach(f => {
      const c = [0, 0, 0];
      f.forEach(i => { c[0] += V[i][0]; c[1] += V[i][1]; c[2] += V[i][2]; });
      obj.push([c[0] / 4, c[1] / 4, c[2] / 4]);
    });

    const byObj = new Map();
    good.forEach(ph => {
      const pose = ph.pose;
      const scale = Math.min(ph.width, ph.height) * 0.29;
      const cx = ph.width / 2;
      const cy = ph.height / 2 + ph.height * 0.03;
      obj.forEach((v, oi) => {
        const rel = [v[0] - pose.pos[0], v[1] - pose.pos[1], v[2] - pose.pos[2]];
        const x = rel[0] * pose.right[0] + rel[1] * pose.right[1] + rel[2] * pose.right[2];
        const y = rel[0] * pose.up[0] + rel[1] * pose.up[1] + rel[2] * pose.up[2];
        const z = rel[0] * pose.fwd[0] + rel[1] * pose.fwd[1] + rel[2] * pose.fwd[2];
        if (z <= 0.05) return;
        const px = cx + (x * pose.focal / z) * scale;
        const py = cy - (y * pose.focal / z) * scale;
        if (px < 0 || py < 0 || px >= ph.width || py >= ph.height) return;
        if (!byObj.has(oi)) byObj.set(oi, []);
        byObj.get(oi).push({ photoId: ph.id, x: Math.round(px), y: Math.round(py) });
      });
    });

    byObj.forEach(list => {
      if (list.length < 2) return;
      const pt = createPoint();
      list.forEach(o => pt.observations.push({ id: uid('ob'), photoId: o.photoId, x: o.x, y: o.y }));
    });

    selectPoint(firstPointId());
    pushLog('Загружен демо-объект: ' + good.length + ' снимков, опорных точек — ' + S.points.size);
  }

  function resetProject() {
    S.photos.length = 0;
    S.points.clear();
    S.cameras.clear();
    S.nextNum = 1;
    S.activeId = null;
    S.selectedPointId = null;
    S.selObs = null;
    S.rev = 0;
    S.log = [];
    try { localStorage.removeItem(STORAGE); } catch (e) {}
    try { if (nodeDraft && nodeDraft.fs.existsSync(nodeDraft.file)) nodeDraft.fs.unlinkSync(nodeDraft.file); } catch (e) {}
  }

  function afterPhotosAdded() {
    if (!S.activeId) {
      const first = S.photos.find(p => !p.bad && p.img) || S.photos.find(p => p.img);
      S.activeId = first ? first.id : null;
    }
    renderAll();
    save();
  }

  /* ---------------- точки ---------------- */

  function createPoint() {
    const id = uid('pt');
    const pt = { id: id, num: S.nextNum++, color: colorOf(S.nextNum - 1), observations: [] };
    S.points.set(id, pt);
    return pt;
  }

  function firstPointId() {
    for (const id of S.points.keys()) return id;
    return null;
  }

  function selectPoint(id) {
    S.selectedPointId = id;
    if (id) S.selObs = null;
    renderPoints();
    renderViewer();
    renderSceneList();
  }

  function addObservation(pt, photo, x, y) {
    pt.observations.push({ id: uid('ob'), photoId: photo.id, x: x, y: y });
  }

  function removeObservation(pt, obsId) {
    pt.observations = pt.observations.filter(o => o.id !== obsId);
    if (S.selObs && S.selObs.obsId === obsId) S.selObs = null;
  }

  function deletePoint(pt) {
    S.points.delete(pt.id);
    if (S.selectedPointId === pt.id) S.selectedPointId = firstPointId();
    pushLog('Удалена точка ' + pt.num + ' вместе с ' + 'её наблюдениями');
  }

  function obsAt(photo, x, y, radius) {
    const r = radius || 14;
    let best = null, bestD = r;
    obsOf(photo.id).forEach(({ pt, obs }) => {
      const d = Math.hypot(obs.x - x, obs.y - y);
      if (d < bestD) { bestD = d; best = { pt: pt, obs: obs }; }
    });
    return best;
  }

  /* ---------------- мок-компиляция ---------------- */

  function computeCompile() {
    const photos = usablePhotos();
    const stats = new Map();
    photos.forEach(p => stats.set(p.id, obsStats(p)));

    const shared = (a, b) => {
      const setA = new Set(obsOf(a.id).map(x => x.pt.id));
      let n = 0;
      obsOf(b.id).forEach(x => { if (setA.has(x.pt.id)) n++; });
      return n;
    };

    const solved = new Set();
    const layers = [];
    const pending = photos.slice();
    let guard = 0;

    while (pending.length && guard++ < 60) {
      let pick = null, pickScore = -1, pickShared = 0;
      for (const p of pending) {
        let sh = 0;
        for (const s of solved) sh = Math.max(sh, shared(p, getPhoto(s)));
        const st = stats.get(p.id);
        const score = sh * 10 + st.n;
        if (score > pickScore) { pickScore = score; pick = p; pickShared = sh; }
      }
      const st = stats.get(pick.id);
      const canSolve = st.ok && pickShared >= 3;
      pending = pending.filter(p => p !== pick);
      if (canSolve) {
        solved.add(pick.id);
        layers.push({ photo: pick, shared: pickShared });
      }
    }

    S.cameras = new Map();
    photos.forEach(p => {
      const st = stats.get(p.id);
      const cam = {
        photoId: p.id,
        solved: false,
        err: 0,
        reason: st.reason || 'Не во всех слоях набралось пересечений',
        fix: st.fix || 'Добавьте точки, которые видны на уже решённых снимках',
        mock: !p.pose,
        pos: [0, 0, 0],
        fwd: [0, 0, -1],
        right: [1, 0, 0],
        up: [0, 1, 0],
        sees: []
      };

      if (solved.has(p.id)) {
        cam.solved = true;
        const h = hash(p.id + '#' + S.rev);
        const sh = layers.filter(l => l.photo === p).map(l => l.shared)[0] || 4;
        cam.err = Math.min(3.1, 0.32 + h * 1.35 + (sh <= 3 ? 0.7 : 0) + (st.n < 8 ? 0.35 : 0));
        if (cam.err > 2) {
          cam.reason = 'Ошибка репроекции выше порога';
          cam.fix = 'Добавьте точки на этот снимок или перефотографируйте его';
        }
      } else if (!st.ok) {
        cam.reason = st.reason;
        cam.fix = st.fix;
      } else {
        cam.reason = 'Мало общих точек с решёнными снимками';
        cam.fix = 'Отметьте на нём точки, уже размеченные на других кадрах';
      }

      if (p.pose) {
        cam.pos = p.pose.pos;
        cam.fwd = p.pose.fwd;
        cam.right = p.pose.right;
        cam.up = p.pose.up;
      } else {
        const i = S.photos.indexOf(p);
        const n = Math.max(1, usablePhotos().length);
        const a = (i / n) * Math.PI * 2 + 0.35;
        const el = 0.22 + 0.2 * Math.sin(i * 2.1);
        const r = 6.2;
        cam.pos = [r * Math.cos(el) * Math.sin(a), r * Math.sin(el), r * Math.cos(el) * Math.cos(a)];
        const f = norm3([-cam.pos[0], -cam.pos[1] * 0.4, -cam.pos[2]]);
        cam.fwd = f;
        cam.right = norm3(cross3(f, [0, 1, 0]));
        cam.up = cross3(cam.right, f);
      }

      obsOf(p.id).forEach(x => { if (cam.sees.indexOf(x.pt.id) < 0) cam.sees.push(x.pt.id); });
      S.cameras.set(p.id, cam);
    });

    /* 3D-координаты точек */
    S.points.forEach(pt => {
      const verts = new Set();
      let allHave = true;
      pt.observations.forEach(o => {
        const p = getPhoto(o.photoId);
        if (p && p.anchor && !p.bad) verts.add(p.anchor.vertex);
        else allHave = false;
      });
      if (allHave && verts.size === 1 && ptsConsistent(pt)) {
        const i = [...verts][0];
        pt.anchor3d = V[i].map(v => v * 0.62);
        pt.anchorMode = 'true';
      } else {
        const h1 = hash(pt.id + 'x');
        const h2 = hash(pt.id + 'y');
        const h3 = hash(pt.id + 'z');
        pt.anchor3d = [
          (h1 * 2 - 1) * 0.9,
          (h2 * 2 - 1) * 0.55 + 0.1,
          (h3 * 2 - 1) * 0.9
        ];
        pt.anchorMode = 'mock';
      }
    });

    return {
      solved: solved.size,
      total: photos.length,
      layers: layers,
      pending: pending.length
    };
  }

  function ptsConsistent(pt) {
    if (pt.observations.length < 3) return false;
    for (let i = 0; i < pt.observations.length; i++) {
      for (let j = i + 1; j < pt.observations.length; j++) {
        const a = pt.observations[i], b = pt.observations[j];
        const pa = getPhoto(a.photoId), pb = getPhoto(b.photoId);
        if (!pa || !pb) return false;
        const dx = Math.abs(a.x / pa.width - b.x / pb.width);
        const dy = Math.abs(a.y / pa.height - b.y / pb.height);
        if (dx > 0.22 || dy > 0.22) return false;
      }
    }
    return true;
  }

  function norm3(a) {
    const l = Math.hypot(a[0], a[1], a[2]) || 1;
    return [a[0] / l, a[1] / l, a[2] / l];
  }
  function cross3(a, b) {
    return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  }

  /* ---------------- реальная компиляция через cvcore ---------------- */

  function callCvCore(payload) {
    return new Promise(resolve => {
      try {
        if (typeof require !== 'function') { resolve(null); return; }
        const { ipcRenderer } = require('electron');
        ipcRenderer.invoke('cvcore:call', payload).then(resolve).catch(() => resolve(null));
      } catch (e) { resolve(null); }
    });
  }

  function buildCompileRequest() {
    const photos = usablePhotos();
    const photoReq = photos.map(p => {
      const r = { photo_id: p.id, width: p.width, height: p.height };
      if (p.pose && p.pose.focal) {
        const scale = Math.min(p.width, p.height) * 0.29;
        r.focal_px = p.pose.focal * scale;
        r.cx = p.width / 2;
        r.cy = p.height / 2 + p.height * 0.03;
      }
      return r;
    });
    const pointReq = [];
    S.points.forEach(pt => {
      const obs = pt.observations.filter(o => { const ph = getPhoto(o.photoId); return ph && !ph.bad; });
      if (obs.length >= 2) pointReq.push({
        point_id: pt.id,
        observations: obs.map(o => ({ photo_id: o.photoId, x: o.x, y: o.y }))
      });
    });
    return {
      cmd: 'compile',
      config: { ransac_threshold_px: 3.0, min_inliers: 6 },
      photos: photoReq,
      points: pointReq
    };
  }

  function reasonText(code) {
    switch (code) {
      case 'initialization_failed': return 'Не удалось инициализировать раскладку (мало общих точек)';
      case 'not_enough_observations': return 'Недостаточно наблюдений на снимке';
      case 'insufficient_shared_points': return 'Мало общих точек с решёнными снимками';
      case 'pnp_failed': return 'Точки противоречивы или вырождены';
      default: return 'Снимок не решён';
    }
  }

  function applyCompileResult(res, photos) {
    S.cameras = new Map();
    const poseById = {};
    (res.poses || []).forEach(p => { poseById[p.photo_id] = p; });
    const unsById = {};
    (res.unsolved || []).forEach(u => { unsById[u.photo_id] = u; });

    photos.forEach(p => {
      const pr = poseById[p.id];
      const cam = {
        photoId: p.id, solved: !!pr, err: pr ? pr.reproj_error_px : 0,
        reason: '', fix: '', mock: false,
        pos: [0, 0, 0], fwd: [0, 0, -1], right: [1, 0, 0], up: [0, 1, 0], sees: []
      };
      if (pr) {
        const fwd = norm3(pr.forward || [0, 0, 1]);
        cam.pos = pr.position || [0, 0, 0];
        cam.fwd = fwd;
        cam.right = norm3(cross3(fwd, [0, 1, 0]));
        cam.up = cross3(cam.right, fwd);
        if (cam.err > 2) {
          cam.reason = 'Ошибка репроекции выше порога';
          cam.fix = 'Добавьте точки на этот снимок или перефотографируйте его';
        }
      } else {
        const u = unsById[p.id] || {};
        cam.reason = reasonText(u.reason);
        cam.fix = u.suggest || 'Добавьте точки, общие с решёнными снимками';
      }
      obsOf(p.id).forEach(x => { if (cam.sees.indexOf(x.pt.id) < 0) cam.sees.push(x.pt.id); });
      S.cameras.set(p.id, cam);
    });

    S.points.forEach(pt => { pt.anchor3d = null; pt.anchorMode = null; });
    (res.points3d || []).forEach(pd => {
      const pt = S.points.get(pd.point_id);
      if (pt) { pt.anchor3d = [pd.x, pd.y, pd.z]; pt.anchorMode = 'real'; }
    });
  }

  async function computeCompileReal() {
    const photos = usablePhotos();
    const res = await callCvCore(buildCompileRequest());
    if (!res || res.status !== 'ok') return null;
    applyCompileResult(res, photos);
    return res;
  }

  async function runCompile() {
    if (!usablePhotos().length) {
      toast('Сначала загрузите снимки');
      return;
    }
    if (!S.points.size) {
      toast('Расставьте хотя бы одну точку');
      return;
    }
    S.rev++;
    progress(0.15);

    const real = await computeCompileReal();
    if (real) {
      const st = real.stats || {};
      const solved = st.solved || 0;
      const total = st.total || usablePhotos().length;
      progress(0.85);
      pushLog('Компиляция (CV-ядро), ревизия ' + S.rev + ': решено ' + solved + ' из ' + total +
        ' ракурсов, точек 3D — ' + (st.points3d || 0), S.rev);
      renderAll();
      setTimeout(() => {
        progress(1);
        const pend = total - solved;
        if (pend > 0) {
          toast('Решено ' + solved + ' из ' + total + '. Осталось ' + pend + ' — вкладка «Диагностика»', 4200);
        } else {
          toast('Решены все ' + solved + ' ракурсов', 3200);
        }
        save();
      }, 160);
      return;
    }

    // резерв: демо-режим без C++-ядра (например, при запуске в браузере)
    toast('CV-ядро недоступно — демо-режим (имитация)', 3200);
    setTimeout(() => {
      const res = computeCompile();
      progress(0.7);
      pushLog('Компиляция (демо), ревизия ' + S.rev + ': решено ' + res.solved + ' из ' + res.total + ' ракурсов', S.rev);
      renderAll();
      setTimeout(() => {
        progress(1);
        if (res.pending > 0) {
          toast('Решено ' + res.solved + ' из ' + res.total + '. Осталось ' + res.pending + ' — «Диагностика»', 4200);
        } else {
          toast('Решены все ' + res.solved + ' ракурсов', 3200);
        }
        save();
      }, 180);
    }, 120);
  }

  /* ---------------- покрытие по направлениям ---------------- */

  function coverage() {
    const AZ = 24, EL = 6;
    const elMin = -0.10, elMax = 0.85;
    const grid = [];
    for (let i = 0; i < AZ; i++) grid.push(new Array(EL).fill(0));

    S.cameras.forEach(cam => {
      if (!cam.solved) return;
      const seen = cam.sees.map(id => S.points.get(id)).filter(p => p && p.anchor3d);
      if (!seen.length) return;
      const c = [0, 0, 0];
      seen.forEach(p => { c[0] += p.anchor3d[0]; c[1] += p.anchor3d[1]; c[2] += p.anchor3d[2]; });
      c[0] /= seen.length; c[1] /= seen.length; c[2] /= seen.length;
      const d = norm3([c[0] - cam.pos[0], c[1] - cam.pos[1], c[2] - cam.pos[2]]);
      const az = Math.atan2(d[0], d[2]);
      const el = Math.asin(Math.max(-1, Math.min(1, d[1])));
      if (el < elMin || el > elMax) return;
      let ai = Math.floor((az + Math.PI) / (2 * Math.PI) * AZ) % AZ;
      let ei = Math.floor((el - elMin) / (elMax - elMin) * EL);
      ai = (ai + AZ) % AZ;
      ei = Math.max(0, Math.min(EL - 1, ei));
      grid[ai][ei]++;
    });

    let gaps = 0, filled = 0, total = 0;
    grid.forEach(col => col.forEach(v => {
      total++;
      if (v > 0) filled++; else gaps++;
    }));

    return { AZ: AZ, EL: EL, grid: grid, gaps: gaps, filled: filled, total: total, elMin: elMin, elMax: elMax };
  }

  function drawCoverage() {
    const cv = $('cov');
    if (!cv) return;
    const dpr = window.devicePixelRatio || 1;
    const w = cv.clientWidth, h = cv.clientHeight;
    if (w <= 0 || h <= 0) return;
    cv.width = Math.round(w * dpr);
    cv.height = Math.round(h * dpr);
    const ctx = cv.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);

    const cov = coverage();
    const cx = w / 2, cy = h - 26;
    const rMax = Math.max(1, Math.min(w, h) - 40);

    ctx.strokeStyle = '#dfe4ec';
    ctx.lineWidth = 1;
    for (let i = 1; i <= 3; i++) {
      ctx.beginPath();
      ctx.arc(cx, cy, rMax * i / 3, Math.PI, 2 * Math.PI);
      ctx.stroke();
    }
    for (let i = 0; i < cov.AZ; i += 4) {
      const a = Math.PI + (i + 0.5) / cov.AZ * Math.PI;
      ctx.beginPath();
      ctx.moveTo(cx, cy);
      ctx.lineTo(cx + Math.cos(a) * rMax, cy + Math.sin(a) * rMax);
      ctx.stroke();
    }

    const rw = (Math.PI * rMax) / cov.AZ;
    const rh = rMax / cov.EL;
    for (let ai = 0; ai < cov.AZ; ai++) {
      for (let ei = 0; ei < cov.EL; ei++) {
        const v = cov.grid[ai][ei];
        const a0 = Math.PI + ai / cov.AZ * Math.PI;
        const a1 = Math.PI + (ai + 1) / cov.AZ * Math.PI;
        const r1 = rMax - ei * rh;
        const r0 = rMax - (ei + 1) * rh;
        ctx.beginPath();
        ctx.moveTo(cx + Math.cos(a0) * r0, cy + Math.sin(a0) * r0);
        ctx.arc(cx, cy, r0, a0, a1);
        ctx.arc(cx, cy, r1, a1, a0, true);
        ctx.closePath();
        if (v > 0) {
          const k = Math.min(1, 0.35 + v * 0.25);
          ctx.fillStyle = 'rgba(31,111,235,' + k.toFixed(2) + ')';
          ctx.fill();
          ctx.strokeStyle = 'rgba(31,111,235,0.5)';
        } else {
          ctx.fillStyle = 'rgba(209,69,59,0.13)';
          ctx.fill();
          ctx.strokeStyle = 'rgba(209,69,59,0.45)';
          ctx.setLineDash([3, 3]);
        }
        ctx.stroke();
        ctx.setLineDash([]);
      }
    }

    ctx.fillStyle = '#8b93a1';
    ctx.font = '10px "Segoe UI", sans-serif';
    ctx.textAlign = 'center';
    const marks = [['С', -90], ['В', 0], ['Ю', 90], ['З', 180], ['С', -180]];
    marks.forEach(m => {
      const a = m[1] * Math.PI / 180;
      ctx.fillText(m[0], cx + Math.sin(a) * (rMax + 13), cy - Math.cos(a) * (rMax + 13) + 3);
    });
    ctx.textAlign = 'left';
    ctx.fillText('пробелов: ' + cov.gaps + ' из ' + cov.total, 8, 14);
  }

  /* ---------------- рендер: список снимков ---------------- */

  function renderPhotos() {
    const list = $('photo-list');
    list.innerHTML = '';
    S.photos.forEach(p => {
      const st = p.missing ? { level: 'none', n: 0, reason: 'Файл не найден', fix: 'Перезагрузите папку — точки восстановятся' }
        : obsStats(p);
      const cam = S.cameras.get(p.id);
      const el = document.createElement('div');
      el.className = 'photo' + (p.id === S.activeId ? ' active' : '');

      const th = document.createElement('canvas');
      th.width = 88; th.height = 66;
      const tctx = th.getContext('2d');
      if (p.img) {
        const s = Math.max(88 / p.width, 66 / p.height);
        const dw = p.width * s, dh = p.height * s;
        tctx.drawImage(p.img, (88 - dw) / 2, (66 - dh) / 2, dw, dh);
      } else {
        tctx.fillStyle = '#e6e9ee';
        tctx.fillRect(0, 0, 88, 66);
        tctx.fillStyle = '#98a1b0';
        tctx.font = '18px sans-serif';
        tctx.textAlign = 'center';
        tctx.fillText('?', 44, 42);
      }
      el.appendChild(th);

      const meta = document.createElement('div');
      meta.className = 'meta';
      const nm = document.createElement('div');
      nm.className = 'nm';
      nm.textContent = p.name;
      meta.appendChild(nm);

      const info = document.createElement('div');
      info.className = 'info';

      let badge, badgeTxt;
      if (p.bad) { badge = 'solved'; badgeTxt = 'низкое разрешение'; }
      else if (!cam) { badge = 'solve-none'; badgeTxt = st.n + ' т. · не компилировалось'; }
      else if (cam.solved && cam.err <= 2) { badge = 'solved'; badgeTxt = cam.err.toFixed(2) + ' px'; }
      else if (cam.solved) { badge = 'solve-warn'; badgeTxt = cam.err.toFixed(2) + ' px'; }
      else { badge = 'solve-err'; badgeTxt = 'без позы'; }

      const b = document.createElement('span');
      b.className = 'badge ' + badge;
      b.textContent = badgeTxt;
      info.appendChild(b);

      const cnt = document.createElement('span');
      cnt.textContent = p.bad ? '—' : st.n + ' т.';
      info.appendChild(cnt);

      meta.appendChild(info);
      el.appendChild(meta);

      el.addEventListener('click', () => setActive(p.id));
      list.appendChild(el);
    });

    $('photos-count').textContent = S.photos.length;
    const good = S.photos.filter(p => !p.bad).length;
    const bad = S.photos.length - good;
    $('photos-summary').textContent = S.photos.length
      ? 'пригодных: ' + good + (bad ? ', низкое разрешение: ' + bad : '') + ' · всего точек: ' + S.points.size
      : '—';

    const solved = [...S.cameras.values()].filter(c => c.solved).length;
    if (S.photos.length) {
      $('status').textContent = S.rev
        ? 'Ревизия ' + S.rev + ': ракурсов решено ' + solved + ' из ' + S.cameras.size + ' · точек ' + S.points.size
        : 'Снимков: ' + S.photos.length + ' · точек: ' + S.points.size + ' · компиляция не запускалась';
    } else {
      $('status').textContent = 'Проект пуст — загрузите фотографии или демо-объект';
    }
  }

  /* ---------------- рендер: список точек ---------------- */

  function renderPoints() {
    const sel = $('point-select');
    const prev = S.selectedPointId || '';
    sel.innerHTML = '<option value="">— выберите точку —</option>';
    const nums = [...S.points.values()].sort((a, b) => a.num - b.num);
    nums.forEach(pt => {
      const o = document.createElement('option');
      o.value = pt.id;
      o.textContent = 'Точка ' + pt.num + '  ·  наблюдений: ' + pt.observations.length;
      sel.appendChild(o);
    });
    sel.value = prev;

    const list = $('point-list');
    list.innerHTML = '';
    if (!nums.length) {
      list.innerHTML = '<div class="empty-note">Точек пока нет.<br>Выберите инструмент «Новая точка» и кликайте по деталям объекта на снимке. Один и тот же номер на разных снимках связывает отметки в одну точку.</div>';
      return;
    }

    nums.forEach(pt => {
      const el = document.createElement('div');
      el.className = 'point' + (pt.id === S.selectedPointId ? ' active' : '');

      const n = document.createElement('div');
      n.className = 'num';
      n.style.background = pt.color;
      n.textContent = pt.num;
      el.appendChild(n);

      const meta = document.createElement('div');
      meta.className = 'meta';
      const t = document.createElement('div');
      t.className = 't';
      t.textContent = pt.observations.length
        ? 'на ' + pt.observations.length + ' ' + plural(pt.observations.length, 'снимке', 'снимках', 'снимках')
        : 'нет наблюдений';
      meta.appendChild(t);

      const s = document.createElement('div');
      s.className = 's';
      const solved = pt.observations.filter(o => { const c = S.cameras.get(o.photoId); return c && c.solved; }).length;
      s.textContent = 'решено камер: ' + solved + ' / ' + pt.observations.length + (pt.anchor3d ? ' · 3D: мок' : '');
      meta.appendChild(s);
      el.appendChild(meta);

      const dots = document.createElement('div');
      dots.className = 'obs-dots';
      S.photos.forEach(p => {
        const has = pt.observations.some(o => o.photoId === p.id);
        if (!has) return;
        const i = document.createElement('i');
        const cam = S.cameras.get(p.id);
        if (p.id === S.activeId) i.className = 'sel';
        else if (cam && cam.solved) i.className = 'on';
        dots.appendChild(i);
      });
      el.appendChild(dots);

      el.addEventListener('click', () => {
        selectPoint(pt.id);
        if (S.mode === 'link') {
          setMode('link');
          toast('Кликните на снимке, где видна точка ' + pt.num);
        }
      });
      list.appendChild(el);
    });
  }

  /* ---------------- рендер: диагностика ---------------- */

  function renderDiagnostics() {
    const list = $('diag-list');
    list.innerHTML = '';

    const wrap = document.createElement('div');
    wrap.id = 'cov-wrap';
    wrap.innerHTML = '<canvas id="cov"></canvas>' +
      '<div class="cov-legend">' +
      '<span><i style="background:rgba(31,111,235,0.6)"></i>есть ракурс</span>' +
      '<span><i style="background:rgba(209,69,59,0.25)"></i>пробел</span>' +
      '<span>вокруг объекта, вид сверху</span></div>';
    list.appendChild(wrap);

    if (!S.rev) {
      const n = document.createElement('div');
      n.className = 'empty-note';
      n.innerHTML = 'Компиляция ещё не запускалась.<br>Расставьте точки на 2–3 снимках с обзором с разных сторон и нажмите «Компиляция».';
      list.appendChild(n);
      drawCoverage();
      return;
    }

    const bad = [...S.cameras.values()].filter(c => !c.solved);
    const hi = [...S.cameras.values()].filter(c => c.solved && c.err > 2);

    const h1 = document.createElement('div');
    h1.className = 'diag';
    h1.innerHTML = '<h3>Без позы <span>' + bad.length + ' из ' + S.cameras.size + '</span></h3>' +
      '<p>Эти снимки не вошли ни в один слой решения. Пока они не решены, сцена неполна.</p>';
    list.appendChild(h1);

    if (!bad.length) {
      const n = document.createElement('div');
      n.className = 'empty-note';
      n.textContent = 'Все ракурсы решены.';
      list.appendChild(n);
    }

    bad.forEach(c => {
      const el = document.createElement('div');
      el.className = 'diag-item';
      const p = getPhoto(c.photoId);
      const mock = '<span class="mock">причина: мок</span>';
      el.innerHTML = '<div>' +
        '<div><code>' + (p ? p.name : '') + '</code></div>' +
        '<div class="why">' + c.reason + ' ' + mock + '</div>' +
        '<div class="fix">→ ' + c.fix + '</div></div>';
      el.addEventListener('click', () => setActive(c.photoId));
      list.appendChild(el);
    });

    if (hi.length) {
      const h2 = document.createElement('div');
      h2.className = 'diag';
      h2.innerHTML = '<h3>Ошибка выше 2 px <span>' + hi.length + '</span></h3>' +
        '<p>Ракурс решен, но наблюдения противоречат друг другу. Обычно виновата одна грубая точка.</p>';
      list.appendChild(h2);
      hi.forEach(c => {
        const el = document.createElement('div');
        el.className = 'diag-item';
        const p = getPhoto(c.photoId);
        el.innerHTML = '<div><div><code>' + (p ? p.name : '') + '</code> · ' + c.err.toFixed(2) + ' px</div>' +
          '<div class="fix">→ ' + c.fix + '</div></div>';
        el.addEventListener('click', () => setActive(c.photoId));
        list.appendChild(el);
      });
    }

    drawCoverage();
  }

  /* ---------------- рендер: журнал ---------------- */

  function renderLog() {
    const list = $('log-list');
    list.innerHTML = '';
    if (!S.log.length) {
      list.innerHTML = '<div class="empty-note">Журнал пуст.</div>';
      return;
    }
    S.log.forEach(l => {
      const el = document.createElement('div');
      el.className = 'log';
      el.innerHTML = '<time>' + l.t + '</time>' + (l.rev ? '<span class="rev">р' + l.rev + '</span> ' : '') + escapeHtml(l.text);
      list.appendChild(el);
    });
    list.scrollTop = list.scrollHeight;
  }

  function escapeHtml(s) {
    return String(s).replace(/[&<>]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]));
  }

  /* ---------------- просмотр снимка ---------------- */

  const viewer = $('viewer');
  const vctx = viewer.getContext('2d');
  let fitScale = 1;

  function setActive(id) {
    S.activeId = id;
    S.selObs = null;
    S.view.zoom = 1;
    S.view.panX = 0;
    S.view.panY = 0;
    renderPhotos();
    renderPoints();
    renderViewer();
    setTab(S.tab);
  }

  function currentPhoto() {
    return getPhoto(S.activeId);
  }

  function renderViewer() {
    const wrap = $('canvas-wrap');
    const p = currentPhoto();
    const dpr = window.devicePixelRatio || 1;
    const w = wrap.clientWidth, h = wrap.clientHeight;
    viewer.width = Math.max(1, Math.round(w * dpr));
    viewer.height = Math.max(1, Math.round(h * dpr));
    vctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    vctx.clearRect(0, 0, w, h);
    $('viewer-empty').hidden = !!(p && p.img);
    if (!p || !p.img) {
      $('photo-name').textContent = p ? p.name + (p.missing ? ' — файл не найден' : '') : 'снимок не выбран';
      return;
    }

    fitScale = Math.min(w / p.width, h / p.height) * 0.94;
    const sc = fitScale * S.view.zoom;
    const dw = p.width * sc, dh = p.height * sc;
    const ox = (w - dw) / 2 + S.view.panX;
    const oy = (h - dh) / 2 + S.view.panY;

    vctx.imageSmoothingQuality = 'high';
    vctx.drawImage(p.img, ox, oy, dw, dh);
    vctx.strokeStyle = 'rgba(255,255,255,0.14)';
    vctx.lineWidth = 1;
    vctx.strokeRect(ox + 0.5, oy + 0.5, dw - 1, dh - 1);

    if (p.anchor && !p.bad) {
      const ax = ox + p.anchor.x * sc, ay = oy + p.anchor.y * sc;
      vctx.save();
      vctx.strokeStyle = 'rgba(220,90,80,0.5)';
      vctx.setLineDash([3, 4]);
      vctx.lineWidth = 1;
      vctx.beginPath();
      vctx.arc(ax, ay, 15, 0, Math.PI * 2);
      vctx.stroke();
      vctx.restore();
    }

    obsOf(p.id).forEach(({ pt, obs }) => {
      const x = ox + obs.x * sc, y = oy + obs.y * sc;
      const isSel = pt.id === S.selectedPointId;
      const r = isSel ? 11 : 8;
      vctx.beginPath();
      vctx.arc(x, y, r, 0, Math.PI * 2);
      vctx.fillStyle = isSel ? pt.color : 'rgba(255,255,255,0.9)';
      vctx.fill();
      vctx.lineWidth = isSel ? 2.5 : 1.5;
      vctx.strokeStyle = isSel ? '#fff' : pt.color;
      vctx.stroke();

      vctx.font = (isSel ? '700 ' : '600 ') + (10 + sc * 1.4).toFixed(1) + 'px "Segoe UI", sans-serif';
      vctx.textAlign = 'center';
      vctx.textBaseline = 'middle';
      vctx.fillStyle = isSel ? '#fff' : pt.color;
      vctx.fillText(String(pt.num), x, y);

      if (S.selObs && S.selObs.obsId === obs.id) {
        vctx.beginPath();
        vctx.arc(x, y, r + 4, 0, Math.PI * 2);
        vctx.strokeStyle = '#ffb020';
        vctx.lineWidth = 2;
        vctx.stroke();
      }
    });

    vctx.textAlign = 'left';
    vctx.textBaseline = 'alphabetic';
    $('photo-name').textContent = p.name + '  ·  ' + p.width + '×' + p.height;
    $('zoom-label').textContent = Math.round(S.view.zoom * 100) + '%';
  }

  function imageCoords(ev) {
    const wrap = $('canvas-wrap');
    const r = wrap.getBoundingClientRect();
    const x = ev.clientX - r.left, y = ev.clientY - r.top;
    const p = currentPhoto();
    if (!p || !p.img) return null;
    const sc = fitScale * S.view.zoom;
    const ox = (r.width - p.width * sc) / 2 + S.view.panX;
    const oy = (r.height - p.height * sc) / 2 + S.view.panY;
    const ix = (x - ox) / sc, iy = (y - oy) / sc;
    if (ix < 0 || iy < 0 || ix > p.width || iy > p.height) return null;
    return { x: Math.round(ix), y: Math.round(iy), inside: true };
  }

  function bindViewer() {
    const wrap = $('canvas-wrap');
    let down = null, dragging = false;

    wrap.addEventListener('pointerdown', ev => {
      if (ev.button !== 0) return;
      down = { x: ev.clientX, y: ev.clientY, px: S.view.panX, py: S.view.panY };
      dragging = false;
      wrap.setPointerCapture(ev.pointerId);
    });

    wrap.addEventListener('pointermove', ev => {
      const c = imageCoords(ev);
      $('cursor-pos').textContent = c ? (c.x + ', ' + c.y + ' px') : '—';
      if (!down) return;
      const dx = ev.clientX - down.x, dy = ev.clientY - down.y;
      if (!dragging && Math.hypot(dx, dy) > 4) {
        dragging = true;
        wrap.classList.add('panning');
      }
      if (dragging) {
        S.view.panX = down.px + dx;
        S.view.panY = down.py + dy;
        renderViewer();
      }
    });

    wrap.addEventListener('pointerup', ev => {
      wrap.classList.remove('panning');
      if (!down) return;
      const wasDrag = dragging;
      down = null;
      dragging = false;
      if (wasDrag) return;
      handleClick(ev);
    });

    wrap.addEventListener('pointercancel', () => { down = null; dragging = false; wrap.classList.remove('panning'); });

    wrap.addEventListener('wheel', ev => {
      ev.preventDefault();
      const factor = ev.deltaY < 0 ? 1.12 : 1 / 1.12;
      const before = imageCoords(ev);
      S.view.zoom = Math.max(0.2, Math.min(14, S.view.zoom * factor));
      if (before) {
        const r = wrap.getBoundingClientRect();
        const sc = fitScale * S.view.zoom;
        const p = currentPhoto();
        const ox = (r.width - p.width * sc) / 2 + S.view.panX;
        const oy = (r.height - p.height * sc) / 2 + S.view.panY;
        const nx = before.x * sc + ox, ny = before.y * sc + oy;
        S.view.panX += (ev.clientX - r.left) - nx;
        S.view.panY += (ev.clientY - r.top) - ny;
      }
      renderViewer();
    }, { passive: false });

    viewer.addEventListener('dblclick', ev => {
      const c = imageCoords(ev);
      if (!c) return;
      S.view.zoom = Math.min(14, S.view.zoom * 2);
      renderViewer();
    });
  }

  function handleClick(ev) {
    const p = currentPhoto();
    if (!p || !p.img || p.bad) {
      if (p && p.bad) toast('Снимок помечен как непригодный: разрешение ' + p.width + '×' + p.height);
      return;
    }
    const c = imageCoords(ev);
    if (!c) return;

    const hit = obsAt(p, c.x, c.y, 13 * S.view.zoom);

    if (S.mode === 'delete') {
      if (hit) {
        removeObservation(hit.pt, hit.obs.id);
        toast('Наблюдение точки ' + hit.pt.num + ' удалено');
      } else {
        const st = obsStats(p);
        toast('На этом снимке нет точек — удалять нечего. ' + st.n + ' шт.');
      }
      afterEdit();
      return;
    }

    if (hit && (S.mode === 'link' || hit.pt.id === S.selectedPointId)) {
      S.selObs = { photoId: p.id, obsId: hit.obs.id };
      selectPoint(hit.pt.id);
      renderViewer();
      return;
    }

    if (S.mode === 'link') {
      if (!S.selectedPointId) {
        toast('Сначала выберите точку в списке или в выпадающем поле');
        setMode('new');
        return;
      }
      const pt = S.points.get(S.selectedPointId);
      if (pt.observations.some(o => o.photoId === p.id)) {
        toast('Точка ' + pt.num + ' уже отмечена на этом снимке');
        return;
      }
      addObservation(pt, p, c.x, c.y);
      afterEdit('Добавлено наблюдение точки ' + pt.num + ' на ' + p.name);
      return;
    }

    if (hit) {
      selectPoint(hit.pt.id);
      S.selObs = { photoId: p.id, obsId: hit.obs.id };
      renderViewer();
      return;
    }

    const pt = createPoint();
    addObservation(pt, p, c.x, c.y);
    selectPoint(pt.id);
    afterEdit('Создана точка ' + pt.num + ' на ' + p.name);
  }

  function afterEdit(msg) {
    if (msg) pushLog(msg);
    S.cameras.clear();
    renderAll();
    save();
  }

  /* ---------------- панели и режимы ---------------- */

  function setMode(m) {
    S.mode = m;
    document.querySelectorAll('.tool[data-tool]').forEach(b => {
      b.classList.toggle('active', b.dataset.tool === m);
    });
    const wrap = $('canvas-wrap');
    wrap.classList.toggle('tool-delete', m === 'delete');
    const banner = $('link-banner');
    if (m === 'link') {
      const pt = S.points.get(S.selectedPointId);
      $('link-banner-text').textContent = pt
        ? 'Ставим наблюдение точки ' + pt.num + ' — кликните по нужному месту'
        : 'Выберите точку в списке, затем кликайте по снимкам';
      banner.hidden = false;
    } else {
      banner.hidden = true;
    }
    renderViewer();
  }

  function setTab(name) {
    S.tab = name;
    document.querySelectorAll('.tab').forEach(b => b.classList.toggle('active', b.dataset.tab === name));
    document.querySelectorAll('.tab-body').forEach(b => b.classList.toggle('active', b.dataset.body === name));
    if (name === 'diag') renderDiagnostics();
    if (name === 'log') renderLog();
  }

  function stepPhoto(delta) {
    const list = usablePhotos().concat(S.photos.filter(p => p.bad));
    if (!list.length) return;
    let i = list.findIndex(p => p.id === S.activeId);
    if (i < 0) i = 0;
    else i = (i + delta + list.length) % list.length;
    setActive(list[i].id);
  }

  function zoomBy(f) {
    S.view.zoom = Math.max(0.2, Math.min(14, S.view.zoom * f));
    renderViewer();
  }

  function fit() {
    S.view.zoom = 1;
    S.view.panX = 0;
    S.view.panY = 0;
    renderViewer();
  }

  function deleteSelected() {
    if (S.selObs) {
      const pt = [...S.points.values()].find(p => p.observations.some(o => o.id === S.selObs.obsId));
      if (pt) {
        removeObservation(pt, S.selObs.obsId);
        afterEdit('Удалено наблюдение точки ' + pt.num);
        return;
      }
    }
    const pt = S.points.get(S.selectedPointId);
    if (pt && pt.observations.length) {
      const n = pt.observations.length;
      deletePoint(pt);
      afterEdit('Удалена точка ' + pt.num + ' (' + n + ' наблюдений)');
    }
  }

  /* ---------------- 3D сцена ---------------- */

  const sceneCv = $('scene');
  const sctx = sceneCv.getContext('2d');

  function sceneState() {
    const cameras = [];
    S.cameras.forEach(cam => {
      const p = getPhoto(cam.photoId);
      cameras.push({
        id: cam.photoId,
        name: p ? p.name : '',
        solved: cam.solved,
        err: cam.err,
        mock: cam.mock,
        pos: cam.pos,
        fwd: cam.fwd,
        right: cam.right,
        up: cam.up,
        sees: cam.sees
      });
    });
    const points = new Map();
    S.points.forEach(pt => {
      if (!pt.anchor3d) return;
      points.set(pt.id, { num: pt.num, pos: pt.anchor3d, known: !!(pt.constraint || pt.known) });
    });
    return {
      cameras: cameras,
      points: points,
      selected: S.sceneSelected,
      showRays: $('scene-rays').checked,
      showLabels: $('scene-labels').checked,
      showGrid: $('scene-grid').checked
    };
  }

  function renderScene() {
    const dpr = window.devicePixelRatio || 1;
    const w = sceneCv.clientWidth, h = sceneCv.clientHeight;
    if (!w || !h) return;
    sceneCv.width = Math.round(w * dpr);
    sceneCv.height = Math.round(h * dpr);
    sctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    if (SCENE.auto) SCENE.yaw += 0.0035;
    renderScene(sctx, w, h, sceneState());
  }

  function renderSceneList() {
    const list = $('scene-list');
    list.innerHTML = '';
    const st = sceneState();
    if (!st.cameras.length) {
      list.innerHTML = '<div class="empty-note">Сцена пуста.<br>Загрузите снимки, расставьте точки и запустите компиляцию.</div>';
      return;
    }
    st.cameras.forEach(c => {
      const el = document.createElement('div');
      el.className = 'cv' + (c.id === S.sceneSelected ? ' sel' : '');
      const dot = document.createElement('span');
      dot.style.cssText = 'width:8px;height:8px;border-radius:2px;background:' +
        (c.solved ? (c.err <= 2 ? '#4ea1ff' : '#e0a33a') : '#7c848f');
      el.appendChild(dot);
      const nm = document.createElement('span');
      nm.className = 'nm';
      nm.textContent = c.name;
      el.appendChild(nm);
      const er = document.createElement('span');
      er.className = 'er' + (c.solved ? (c.err > 2 ? ' bad' : c.err > 1.2 ? ' mid' : '') : '');
      er.textContent = c.solved ? c.err.toFixed(2) + ' px' + (c.mock ? ' мок' : '') : 'без позы';
      el.appendChild(er);
      el.addEventListener('click', () => {
        S.sceneSelected = c.id;
        setActive(c.id);
        renderSceneList();
        renderScene();
      });
      list.appendChild(el);
    });
  }

  function bindScene() {
    let drag = false, last = null;
    sceneCv.addEventListener('pointerdown', ev => {
      drag = true; last = { x: ev.clientX, y: ev.clientY };
      sceneCv.setPointerCapture(ev.pointerId);
    });
    sceneCv.addEventListener('pointermove', ev => {
      if (!drag) return;
      SCENE.yaw -= (ev.clientX - last.x) * 0.008;
      SCENE.pitch = Math.max(-1.2, Math.min(1.2, SCENE.pitch + (ev.clientY - last.y) * 0.006));
      last = { x: ev.clientX, y: ev.clientY };
      renderScene();
    });
    sceneCv.addEventListener('pointerup', () => { drag = false; });
    sceneCv.addEventListener('wheel', ev => {
      ev.preventDefault();
      SCENE.dist = Math.max(3.2, Math.min(16, SCENE.dist * (ev.deltaY > 0 ? 1.1 : 0.9)));
      renderScene();
    }, { passive: false });
  }

  function openScene() {
    $('scene-overlay').hidden = false;
    renderSceneList();
    requestAnimationFrame(renderScene);
  }

  /* ---------------- экспорт ---------------- */

  function quatFromBasis(right, up, fwd) {
    const r = right, u = up, f = [-fwd[0], -fwd[1], -fwd[2]];
    const m = [r[0], r[1], r[2], u[0], u[1], u[2], f[0], f[1], f[2]];
    const tr = m[0] + m[4] + m[8];
    let q;
    if (tr > 0) {
      const s = Math.sqrt(tr + 1) * 2;
      q = [(m[5] - m[7]) / s, (m[6] - m[2]) / s, (m[7] - m[1]) / s, 0.25 * s];
    } else if (m[0] > m[4] && m[0] > m[8]) {
      const s = Math.sqrt(1 + m[0] - m[4] - m[8]) * 2;
      q = [0.25 * s, (m[1] + m[3]) / s, (m[6] + m[2]) / s, (m[5] - m[7]) / s];
    } else if (m[4] > m[8]) {
      const s = Math.sqrt(1 + m[4] - m[0] - m[8]) * 2;
      q = [(m[1] + m[3]) / s, 0.25 * s, (m[5] + m[7]) / s, (m[6] - m[2]) / s];
    } else {
      const s = Math.sqrt(1 + m[8] - m[0] - m[4]) * 2;
      q = [(m[6] + m[2]) / s, (m[5] + m[7]) / s, 0.25 * s, (m[1] - m[3]) / s];
    }
    const l = Math.hypot(q[0], q[1], q[2], q[3]) || 1;
    return [q[0] / l, q[1] / l, q[2] / l, q[3] / l];
  }

  function buildExport(fmt) {
    const cams = [...S.cameras.values()].filter(c => c.solved);
    const excluded = [...S.cameras.values()].filter(c => !c.solved);
    const pts = [...S.points.values()].filter(p => p.anchor3d);

    if (fmt === 'colmap') {
      let out = '# COLMAP images.txt — сгенерировано прототипом\n';
      out += '# позы камер имитированы' + (cams.some(c => c.mock) ? ' (для загруженных файлов)' : ' (демо-режим: истинные ракурсы)') + '\n\n';
      cams.forEach((c, i) => {
        const p = getPhoto(c.photoId);
        const q = quatFromBasis(c.right, c.up, c.fwd);
        out += [i + 1,
          q[0].toFixed(9), q[1].toFixed(9), q[2].toFixed(9), q[3].toFixed(9),
          c.pos[0].toFixed(6), c.pos[1].toFixed(6), c.pos[2].toFixed(6),
          1, p ? p.name : 'img'
        ].join(' ') + '\n';
      });
      out += '\n# COLMAP points3D.txt\n';
      out += '# POINT3D_ID X Y Z R G B ERROR TRACK[]\n';
      pts.forEach((p, i) => {
        const hex = p.color.slice(1);
        const r = parseInt(hex.substr(0, 2), 16), g = parseInt(hex.substr(2, 2), 16), b = parseInt(hex.substr(4, 2), 16);
        const track = p.observations.map(o => {
          const cam = [...S.cameras.values()].find(c => c.photoId === o.photoId);
          const idx = cam ? cams.indexOf(cam) : -1;
          return idx >= 0 ? idx + 1 + ' 0' : null;
        }).filter(Boolean).join(' ');
        const err = p.observations.reduce((a, o) => {
          const cam = S.cameras.get(o.photoId);
          return a + (cam ? cam.err : 1);
        }, 0) / Math.max(1, p.observations.length);
        out += [i + 1, p.anchor3d[0].toFixed(6), p.anchor3d[1].toFixed(6), p.anchor3d[2].toFixed(6),
          r, g, b, err.toFixed(3), track].join(' ') + '\n';
      });
      return { text: out, name: 'images.txt', excluded: excluded };
    }

    if (fmt === 'max') {
      let out = '<?xml version="1.0" encoding="utf-8"?>\n';
      out += '<!-- 3ds Max scene: камеры и точки раскладки. Сгенерировано прототипом. -->\n';
      out += '<Scene>\n  <Cameras count="' + cams.length + '">\n';
      cams.forEach(c => {
        const p = getPhoto(c.photoId);
        out += '    <Camera name="' + (p ? p.name : '') + '" reproj="' + c.err.toFixed(3) + '"' + (c.mock ? ' mock="true"' : '') + '>\n';
        out += '      <Position x="' + c.pos[0].toFixed(4) + '" y="' + c.pos[1].toFixed(4) + '" z="' + c.pos[2].toFixed(4) + '"/>\n';
        out += '      <Target x="' + (-c.fwd[0]).toFixed(4) + '" y="' + (-c.fwd[1]).toFixed(4) + '" z="' + (-c.fwd[2]).toFixed(4) + '"/>\n';
        out += '    </Camera>\n';
      });
      out += '  </Cameras>\n  <Points count="' + pts.length + '">\n';
      pts.forEach(p => {
        out += '    <Point id="' + p.num + '" x="' + p.anchor3d[0].toFixed(4) + '" y="' + p.anchor3d[1].toFixed(4) + '" z="' + p.anchor3d[2].toFixed(4) + '"/>\n';
      });
      out += '  </Points>\n</Scene>\n';
      return { text: out, name: 'scene.xml', excluded: excluded };
    }

    if (fmt === 'collada') {
      let out = '<?xml version="1.0" encoding="utf-8"?>\n<COLLADA>\n  <library_cameras count="' + cams.length + '">\n';
      cams.forEach((c, i) => {
        const p = getPhoto(c.photoId);
        out += '    <camera id="cam' + (i + 1) + '" name="' + (p ? p.name : '') + '"><optics><technique_common>\n';
        out += '      <xfov>45</xfov><aspect_ratio>1.3333</aspect_ratio>\n    </technique_common></optics></camera>\n';
      });
      out += '  </library_cameras>\n  <library_visual_scenes><visual_scene><node name="layout">\n';
      pts.forEach(p => {
        out += '    <node id="pt' + p.num + '" name="point_' + p.num + '" type="LIGHT" translation="' +
          p.anchor3d.map(v => v.toFixed(4)).join(' ') + '"/>\n';
      });
      out += '  </node></visual_scene></library_visual_scenes>\n</COLLADA>\n';
      return { text: out, name: 'layout.dae', excluded: excluded };
    }

    if (fmt === 'blender') {
      let out = 'import bpy, math\n\n# сгенерировано прототипом: раскладка камер и опорных точек\n';
      out += 'cams = [\n';
      cams.forEach((c, i) => {
        const p = getPhoto(c.photoId);
        out += '    (' + c.pos.map(v => v.toFixed(4)).join(', ') + ', ' + (p ? '"' + p.name + '"' : '""') + '),  # ' + c.err.toFixed(2) + ' px\n';
      });
      out += ']\n\npts = [\n';
      pts.forEach(p => {
        out += '    (' + p.anchor3d.map(v => v.toFixed(4)).join(', ') + '),  # точка ' + p.num + '\n';
      });
      out += ']\n\nfor loc, name in cams:\n    cam = bpy.data.cameras.new(name)\n    obj = bpy.data.objects.new(name, cam)\n    bpy.context.scene.collection.objects.link(obj)\n    obj.location = loc\n    obj.rotation_euler = (math.radians(90), 0, 0)\n';
      return { text: out, name: 'layout.py', excluded: excluded };
    }

    const data = {
      note: 'Прототип. Позы камер и 3D-точки имитированы.',
      scale: 'метры',
      cameras: cams.map(c => ({
        image: (getPhoto(c.photoId) || {}).name,
        rotation: quatFromBasis(c.right, c.up, c.fwd),
        translation: c.pos,
        reprojectionErrorPx: +c.err.toFixed(3),
        mocked: c.mock,
        observes: c.sees.length
      })),
      points: pts.map(p => ({
        id: p.num,
        xyz: p.anchor3d.map(v => +v.toFixed(5)),
        observations: p.observations.map(o => ({ image: (getPhoto(o.photoId) || {}).name, px: [o.x, o.y] }))
      })),
      notExported: excluded.map(c => (getPhoto(c.photoId) || {}).name)
    };
    return { text: JSON.stringify(data, null, 2), name: 'layout.json', excluded: excluded };
  }

  function refreshExport() {
    const r = buildExport($('export-format').value);
    $('export-text').textContent = r.text;
    const n = $('export-note');
    if (!S.cameras.size) {
      n.textContent = 'Сцена пуста: сначала загрузите снимки, расставьте точки и запустите компиляцию.';
    } else if (r.excluded.length) {
      n.textContent = 'Будет выгружено ' + (S.cameras.size - r.excluded.length) + ' из ' + S.cameras.size +
        ' ракурсов. Не попадут в экспорт: ' + r.excluded.map(c => (getPhoto(c.photoId) || {}).name).join(', ') + '.';
    } else {
      n.textContent = 'Выгружаются все ' + S.cameras.size + ' ракурсов и ' + S.points.size + ' точек.';
    }
    return r;
  }

  /* ---------------- сохранение ---------------- */

  function save() {
    try {
      const data = {
        v: 1,
        photos: S.photos.map(p => ({
          id: p.id, name: p.name, width: p.width, height: p.height,
          bad: p.bad, synthetic: p.synthetic, missing: p.missing, anchor: p.anchor
        })),
        points: [...S.points.values()].map(p => ({
          id: p.id, num: p.num, color: p.color,
          observations: p.observations.map(o => ({ id: o.id, photoId: o.photoId, x: o.x, y: o.y }))
        })),
        nextNum: S.nextNum,
        rev: S.rev,
        log: S.log.slice(-80),
        cameras: [...S.cameras.entries()].map(([k, c]) => ({
          photoId: k, solved: c.solved, err: c.err, reason: c.reason, fix: c.fix, mock: c.mock
        }))
      };
      const raw = JSON.stringify(data);
      if (nodeDraft) nodeDraft.fs.writeFileSync(nodeDraft.file, raw, 'utf-8');
      else localStorage.setItem(STORAGE, raw);
    } catch (e) {
      toast('Не удалось сохранить черновик: ' + e.message);
    }
  }

  function restore() {
    let raw = null;
    try {
      if (nodeDraft && nodeDraft.fs.existsSync(nodeDraft.file)) {
        raw = nodeDraft.fs.readFileSync(nodeDraft.file, 'utf-8');
      } else {
        raw = localStorage.getItem(STORAGE);
      }
    } catch (e) { return false; }
    if (!raw) return false;
    let data;
    try { data = JSON.parse(raw); } catch (e) { return false; }
    if (!data || data.v !== 1) return false;

    S.photos = (data.photos || []).map(p => Object.assign({}, p, { img: null, thumb: null, missing: true }));
    S.points = new Map();
    (data.points || []).forEach(p => S.points.set(p.id, p));
    S.nextNum = data.nextNum || 1;
    S.rev = data.rev || 0;
    S.log = data.log || [];
    S.cameras = new Map();
    (data.cameras || []).forEach(c => S.cameras.set(c.photoId, c));
    const first = S.photos.find(p => !p.bad) || S.photos[0];
    S.activeId = first ? first.id : null;
    S.selectedPointId = firstPointId();
    return true;
  }

  /* ---------------- общее ---------------- */

  function renderAll() {
    renderPhotos();
    renderPoints();
    renderDiagnostics();
    renderLog();
    renderViewer();
  }

  function bindUI() {
    $('file-input').addEventListener('change', e => { loadFiles(e.target.files); e.target.value = ''; });
    $('file-input-single').addEventListener('change', e => { loadFiles(e.target.files); e.target.value = ''; });
    $('btn-demo').addEventListener('click', loadDemo);
    $('btn-compile').addEventListener('click', runCompile);

    document.querySelectorAll('.tool[data-tool]').forEach(b => {
      b.addEventListener('click', () => setMode(b.dataset.tool));
    });

    $('btn-zoom-in').addEventListener('click', () => zoomBy(1.25));
    $('btn-zoom-out').addEventListener('click', () => zoomBy(1 / 1.25));
    $('btn-fit').addEventListener('click', fit);
    $('btn-prev').addEventListener('click', () => stepPhoto(-1));
    $('btn-next').addEventListener('click', () => stepPhoto(1));
    $('btn-cancel-link').addEventListener('click', () => setMode('new'));

    $('point-select').addEventListener('change', e => {
      if (e.target.value) selectPoint(e.target.value);
    });

    document.querySelectorAll('.tab').forEach(b => {
      b.addEventListener('click', () => setTab(b.dataset.tab));
    });

    $('btn-scene').addEventListener('click', openScene);
    $('btn-scene-close').addEventListener('click', () => { $('scene-overlay').hidden = true; SCENE.auto = false; $('btn-rotate').textContent = 'Авто-поворот'; });
    $('btn-rotate').addEventListener('click', e => {
      SCENE.auto = !SCENE.auto;
      e.target.textContent = SCENE.auto ? 'Стоп-поворот' : 'Авто-поворот';
      renderScene();
    });
    $('btn-scene-reset').addEventListener('click', () => {
      SCENE.yaw = 0.6; SCENE.pitch = 0.32; SCENE.dist = 7.2;
      renderScene();
    });
    ['scene-rays', 'scene-labels', 'scene-grid'].forEach(id => {
      $(id).addEventListener('change', renderScene);
    });

    $('btn-export').addEventListener('click', () => {
      $('export-overlay').hidden = false;
      refreshExport();
    });
    $('export-format').addEventListener('change', refreshExport);
    $('btn-export-close').addEventListener('click', () => { $('export-overlay').hidden = true; });
    $('btn-export-copy').addEventListener('click', () => {
      const txt = $('export-text').textContent;
      if (navigator.clipboard) {
        navigator.clipboard.writeText(txt).then(() => toast('Скопировано в буфер'), () => toast('Не удалось скопировать'));
      } else {
        toast('Буфер обмена недоступен');
      }
    });
    $('btn-export-save').addEventListener('click', () => {
      const r = refreshExport();
      const blob = new Blob([r.text], { type: 'text/plain;charset=utf-8' });
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = r.name;
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 2000);
      toast('Файл ' + r.name + ' сохранён');
    });

    const panel = document.querySelector('.photos');
    ['dragenter', 'dragover'].forEach(t => panel.addEventListener(t, e => {
      e.preventDefault();
      panel.classList.add('over');
    }));
    ['dragleave', 'drop'].forEach(t => panel.addEventListener(t, e => {
      e.preventDefault();
      if (t === 'dragleave' && panel.contains(e.relatedTarget)) return;
      panel.classList.remove('over');
    }));
    panel.addEventListener('drop', e => {
      if (e.dataTransfer && e.dataTransfer.files) loadFiles(e.dataTransfer.files);
    });
    const wrap = $('canvas-wrap');
    ['dragover', 'drop'].forEach(t => wrap.addEventListener(t, e => e.preventDefault()));
    wrap.addEventListener('drop', e => {
      if (e.dataTransfer && e.dataTransfer.files) loadFiles(e.dataTransfer.files);
    });

    document.addEventListener('keydown', e => {
      if (e.target.tagName === 'INPUT' || e.target.tagName === 'SELECT') return;
      if (e.key === '1') setMode('new');
      else if (e.key === '2') setMode('link');
      else if (e.key === '3') setMode('delete');
      else if (e.key === '0') fit();
      else if (e.key === 'ArrowLeft') stepPhoto(-1);
      else if (e.key === 'ArrowRight') stepPhoto(1);
      else if (e.key === 'Delete' || e.key === 'Backspace') { e.preventDefault(); deleteSelected(); }
      else if (e.key === 'Escape') {
        $('scene-overlay').hidden = true;
        $('export-overlay').hidden = true;
        S.selObs = null;
        setMode('new');
        renderViewer();
      }
    });

    let rt = null;
    window.addEventListener('resize', () => {
      clearTimeout(rt);
      rt = setTimeout(() => {
        renderViewer();
        if (!$('scene-overlay').hidden) renderScene();
        if (S.tab === 'diag') drawCoverage();
      }, 80);
    });

    if (SCENE.auto) requestAnimationFrame(function loop() {
      if (!SCENE.auto) return;
      renderScene();
      requestAnimationFrame(loop);
    });
  }

  /* ---------------- старт ---------------- */

  bindUI();
  bindViewer();
  bindScene();

  const restored = restore();
  if (restored) {
    renderAll();
    setMode(S.mode);
    setTab(S.tab);
    pushLog('Восстановлен черновик проекта: снимков ' + S.photos.length + ', точек ' + S.points.size +
      '. Изображения не сохраняются — перетащите папку, чтобы вернуть файлы.');
    toast('Восстановлен черновик. Перетащите папку с фотографиями, чтобы вернуть изображения.', 5200);
  } else {
    renderAll();
    setMode('new');
    setTab('points');
  }
})();