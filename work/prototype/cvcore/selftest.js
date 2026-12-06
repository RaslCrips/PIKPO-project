'use strict';

// Самотест контракта JS ↔ cvcore. Запуск: node cvcore/selftest.js
const { CvCoreClient } = require('../cvcore-client');

function assert(cond, msg) {
  if (!cond) throw new Error('assert failed: ' + msg);
}

(async () => {
  const client = new CvCoreClient();
  if (!client.isAvailable()) {
    console.error('FAIL: cvcore.exe не найден:', client.exePath);
    process.exit(2);
  }

  const ping = await client.ping();
  assert(ping.status === 'ok', 'ping.status');
  assert(ping.pong === true, 'ping.pong');

  const cal = await client.calibrate({ width: 4000, height: 3000 });
  assert(cal.status === 'ok', 'calibrate.status');
  assert(Array.isArray(cal.K) && cal.K.length === 9, 'calibrate.K length');
  assert(cal.camera.fx > 0, 'calibrate.fx > 0');

  const comp = await client.compile({ photos: [{ photo_id: 'ph_1' }, { photo_id: 'ph_2' }], points: [] });
  assert(comp.status === 'ok', 'compile.status');
  assert(comp.stats.total === 2, 'compile.stats.total');
  assert(comp.stats.solved === 0, 'compile.stats.solved (phase1 stub)');

  const bad = await client.request({ cmd: 'does_not_exist' });
  assert(bad.status === 'error' && bad.code === 'UNKNOWN_COMMAND', 'unknown command handling');

  console.log('SELFTEST OK', JSON.stringify({
    core_version: ping.core_version, opencv: ping.opencv,
    fx: cal.camera.fx, total: comp.stats.total, solved: comp.stats.solved,
    unknown_cmd_code: bad.code
  }));
  client.close();
})().catch(err => {
  console.error('SELFTEST FAIL:', err.message);
  process.exit(1);
});
