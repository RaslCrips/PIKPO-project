/* Паттерн «Стратегия» (GoF): форматы экспорта как взаимозаменяемые стратегии.
   Каждая стратегия реализует build(ctx) и возвращает { text, name, excluded }.
   ctx = { solved: камеры, excluded: камеры без позы, points: 3D-точки, nameOf(id) }. */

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

/* ---------- ConcreteStrategy: COLMAP ---------- */
function ColmapExporter() {}
ColmapExporter.prototype.build = function (ctx) {
  const cams = ctx.solved;
  let out = '# COLMAP images.txt — сгенерировано приложением «Опорные точки»\n';
  out += '# позы рассчитаны CV-ядром (SfM, масштаб произвольный)\n\n';
  cams.forEach((c, i) => {
    const q = quatFromBasis(c.right, c.up, c.fwd);
    out += [i + 1,
      q[0].toFixed(9), q[1].toFixed(9), q[2].toFixed(9), q[3].toFixed(9),
      c.pos[0].toFixed(6), c.pos[1].toFixed(6), c.pos[2].toFixed(6),
      1, ctx.nameOf(c.photoId)
    ].join(' ') + '\n';
  });
  out += '\n# COLMAP points3D.txt\n';
  out += '# POINT3D_ID X Y Z R G B ERROR TRACK[]\n';
  ctx.points.forEach((p, i) => {
    const hex = p.color.slice(1);
    const r = parseInt(hex.substr(0, 2), 16);
    const g = parseInt(hex.substr(2, 2), 16);
    const b = parseInt(hex.substr(4, 2), 16);
    const track = p.observations.map(o => {
      const idx = cams.findIndex(c => c.photoId === o.photoId);
      return idx >= 0 ? idx + 1 + ' 0' : null;
    }).filter(Boolean).join(' ');
    const err = p.observations.reduce((a, o) => {
      const cam = cams.find(c => c.photoId === o.photoId);
      return a + (cam ? cam.err : 1);
    }, 0) / Math.max(1, p.observations.length);
    out += [i + 1, p.anchor3d[0].toFixed(6), p.anchor3d[1].toFixed(6), p.anchor3d[2].toFixed(6),
      r, g, b, err.toFixed(3), track].join(' ') + '\n';
  });
  return { text: out, name: 'images.txt', excluded: ctx.excluded };
};

/* ---------- ConcreteStrategy: 3ds Max (XML) ---------- */
function MaxExporter() {}
MaxExporter.prototype.build = function (ctx) {
  const cams = ctx.solved;
  let out = '<?xml version="1.0" encoding="utf-8"?>\n';
  out += '<!-- 3ds Max scene: камеры и точки раскладки. -->\n';
  out += '<Scene>\n  <Cameras count="' + cams.length + '">\n';
  cams.forEach(c => {
    out += '    <Camera name="' + ctx.nameOf(c.photoId) + '" reproj="' + c.err.toFixed(3) + '"' + (c.mock ? ' mock="true"' : '') + '>\n';
    out += '      <Position x="' + c.pos[0].toFixed(4) + '" y="' + c.pos[1].toFixed(4) + '" z="' + c.pos[2].toFixed(4) + '"/>\n';
    out += '      <Target x="' + (-c.fwd[0]).toFixed(4) + '" y="' + (-c.fwd[1]).toFixed(4) + '" z="' + (-c.fwd[2]).toFixed(4) + '"/>\n';
    out += '    </Camera>\n';
  });
  out += '  </Cameras>\n  <Points count="' + ctx.points.length + '">\n';
  ctx.points.forEach(p => {
    out += '    <Point id="' + p.num + '" x="' + p.anchor3d[0].toFixed(4) + '" y="' + p.anchor3d[1].toFixed(4) + '" z="' + p.anchor3d[2].toFixed(4) + '"/>\n';
  });
  out += '  </Points>\n</Scene>\n';
  return { text: out, name: 'scene.xml', excluded: ctx.excluded };
};

/* ---------- ConcreteStrategy: Collada ---------- */
function ColladaExporter() {}
ColladaExporter.prototype.build = function (ctx) {
  const cams = ctx.solved;
  let out = '<?xml version="1.0" encoding="utf-8"?>\n<COLLADA>\n  <library_cameras count="' + cams.length + '">\n';
  cams.forEach((c, i) => {
    out += '    <camera id="cam' + (i + 1) + '" name="' + ctx.nameOf(c.photoId) + '"><optics><technique_common>\n';
    out += '      <xfov>45</xfov><aspect_ratio>1.3333</aspect_ratio>\n    </technique_common></optics></camera>\n';
  });
  out += '  </library_cameras>\n  <library_visual_scenes><visual_scene><node name="layout">\n';
  ctx.points.forEach(p => {
    out += '    <node id="pt' + p.num + '" name="point_' + p.num + '" type="LIGHT" translation="' +
      p.anchor3d.map(v => v.toFixed(4)).join(' ') + '"/>\n';
  });
  out += '  </node></visual_scene></library_visual_scenes>\n</COLLADA>\n';
  return { text: out, name: 'layout.dae', excluded: ctx.excluded };
};

/* ---------- ConcreteStrategy: Blender (Python) ---------- */
function BlenderExporter() {}
BlenderExporter.prototype.build = function (ctx) {
  const cams = ctx.solved;
  let out = 'import bpy, math\n\n# сгенерировано приложением «Опорные точки»\n';
  out += 'cams = [\n';
  cams.forEach(c => {
    out += '    (' + c.pos.map(v => v.toFixed(4)).join(', ') + ', "' + ctx.nameOf(c.photoId) + '"),  # ' + c.err.toFixed(2) + ' px\n';
  });
  out += ']\n\npts = [\n';
  ctx.points.forEach(p => {
    out += '    (' + p.anchor3d.map(v => v.toFixed(4)).join(', ') + '),  # точка ' + p.num + '\n';
  });
  out += ']\n\nfor loc, name in cams:\n    cam = bpy.data.cameras.new(name)\n    obj = bpy.data.objects.new(name, cam)\n    bpy.context.scene.collection.objects.link(obj)\n    obj.location = loc\n    obj.rotation_euler = (math.radians(90), 0, 0)\n';
  return { text: out, name: 'layout.py', excluded: ctx.excluded };
};

/* ---------- ConcreteStrategy: JSON ---------- */
function JsonExporter() {}
JsonExporter.prototype.build = function (ctx) {
  const data = {
    note: 'Позы камер и 3D-точки, рассчитанные CV-ядром (SfM, масштаб произвольный).',
    scale: 'произвольный (монокулярный SfM)',
    cameras: ctx.solved.map(c => ({
      image: ctx.nameOf(c.photoId),
      rotation: quatFromBasis(c.right, c.up, c.fwd),
      translation: c.pos,
      reprojectionErrorPx: +c.err.toFixed(3),
      mocked: !!c.mock,
      observes: c.sees.length
    })),
    points: ctx.points.map(p => ({
      id: p.num,
      xyz: p.anchor3d.map(v => +v.toFixed(5)),
      observations: p.observations.map(o => ({ image: ctx.nameOf(o.photoId), px: [o.x, o.y] }))
    })),
    notExported: ctx.excluded.map(c => ctx.nameOf(c.photoId))
  };
  return { text: JSON.stringify(data, null, 2), name: 'layout.json', excluded: ctx.excluded };
};

/* ---------- Фабрика стратегий ---------- */
function createExporter(fmt) {
  switch (fmt) {
    case 'colmap':  return new ColmapExporter();
    case 'max':     return new MaxExporter();
    case 'collada': return new ColladaExporter();
    case 'blender': return new BlenderExporter();
    case 'json':    return new JsonExporter();
    default: throw new Error('Неизвестный формат экспорта: ' + fmt);
  }
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    createExporter, quatFromBasis,
    ColmapExporter, MaxExporter, ColladaExporter, BlenderExporter, JsonExporter
  };
}
