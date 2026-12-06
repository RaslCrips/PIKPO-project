'use strict';

// Модульные тесты стратегий экспорта (паттерн Strategy).
// Запуск: node --test tests
const test = require('node:test');
const assert = require('node:assert');
const { createExporter, quatFromBasis } = require('../exporters.js');

const ctx = {
  solved: [
    { photoId: 'ph_1', pos: [0, 0, 2], right: [1, 0, 0], up: [0, 1, 0],
      fwd: [0, 0, -1], err: 0.5, mock: false, sees: ['p1'] }
  ],
  excluded: [{ photoId: 'ph_2' }],
  points: [
    { num: 1, color: '#1f6feb', anchor3d: [0.1, 0.2, 0.3],
      observations: [{ photoId: 'ph_1', x: 10, y: 20 }] }
  ],
  nameOf: id => (id === 'ph_1' ? 'a.jpg' : 'b.jpg')
};

test('createExporter возвращает стратегию для каждого формата', () => {
  for (const f of ['colmap', 'max', 'collada', 'blender', 'json']) {
    assert.strictEqual(typeof createExporter(f).build, 'function');
  }
});

test('createExporter бросает исключение на неизвестном формате', () => {
  assert.throws(() => createExporter('nope'));
});

test('COLMAP: содержит заголовок, имя кадра и список исключённых', () => {
  const r = createExporter('colmap').build(ctx);
  assert.match(r.text, /images\.txt/);
  assert.match(r.text, /a\.jpg/);
  assert.strictEqual(r.excluded.length, 1);
});

test('JSON: камеры и точки на месте', () => {
  const r = createExporter('json').build(ctx);
  const data = JSON.parse(r.text);
  assert.strictEqual(data.cameras.length, 1);
  assert.strictEqual(data.points.length, 1);
  assert.deepStrictEqual(data.points[0].xyz, [0.1, 0.2, 0.3]);
  assert.strictEqual(data.notExported[0], 'b.jpg');
});

test('quatFromBasis возвращает единичный кватернион', () => {
  const q = quatFromBasis([1, 0, 0], [0, 1, 0], [0, 0, -1]);
  const n = Math.hypot(q[0], q[1], q[2], q[3]);
  assert.ok(Math.abs(n - 1) < 1e-9);
});
