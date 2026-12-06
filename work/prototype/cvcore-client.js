'use strict';

// CvCoreClient — Adapter (паттерн «Адаптер») над sidecar-процессом cvcore.
// Протокол: line-delimited JSON по stdin/stdout. Ответы приходят строго в порядке
// запросов, поэтому используется FIFO-очередь ожиданий.

const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');

class CvCoreClient {
  constructor(opts = {}) {
    this.exePath = opts.exePath || path.join(__dirname, 'cvcore', 'bin', 'cvcore.exe');
    this.timeoutMs = opts.timeoutMs || 15000;
    this.proc = null;
    this.queue = [];
    this.buf = '';
    this.closed = false;
  }

  isAvailable() {
    try { return fs.existsSync(this.exePath); } catch (e) { return false; }
  }

  _spawn() {
    if (this.proc) return;
    if (!this.isAvailable()) {
      throw new Error('cvcore.exe не найден: ' + this.exePath + ' (соберите cvcore: cmake --build cvcore/build --config Release)');
    }
    this.proc = spawn(this.exePath, [], { stdio: ['pipe', 'pipe', 'pipe'] });
    this.proc.stdout.setEncoding('utf8');
    this.proc.stdout.on('data', d => this._onData(d));
    this.proc.stderr.on('data', d => { if (process.env.CVCORE_DEBUG) process.stderr.write('[cvcore] ' + d); });
    this.proc.on('error', err => this._failAll(err));
    this.proc.on('exit', code => {
      this.proc = null;
      if (!this.closed) this._failAll(new Error('cvcore завершился с кодом ' + code));
    });
  }

  _onData(chunk) {
    this.buf += chunk;
    let idx;
    while ((idx = this.buf.indexOf('\n')) >= 0) {
      const line = this.buf.slice(0, idx).trim();
      this.buf = this.buf.slice(idx + 1);
      if (!line) continue;
      let resp;
      try { resp = JSON.parse(line); } catch (e) { continue; }
      const pending = this.queue.shift();
      if (pending) {
        clearTimeout(pending.timer);
        pending.resolve(resp);
      }
    }
  }

  _failAll(err) {
    while (this.queue.length) {
      const p = this.queue.shift();
      clearTimeout(p.timer);
      p.reject(err);
    }
  }

  request(payload) {
    return new Promise((resolve, reject) => {
      try { this._spawn(); } catch (e) { return reject(e); }
      const entry = { resolve: resolve, reject: reject, timer: null };
      entry.timer = setTimeout(() => {
        const i = this.queue.indexOf(entry);
        if (i >= 0) this.queue.splice(i, 1);
        reject(new Error('cvcore: таймаут ответа (' + this.timeoutMs + ' мс)'));
      }, this.timeoutMs);
      this.queue.push(entry);
      try {
        this.proc.stdin.write(JSON.stringify(payload) + '\n');
      } catch (e) {
        const i = this.queue.indexOf(entry);
        if (i >= 0) this.queue.splice(i, 1);
        clearTimeout(entry.timer);
        reject(e);
      }
    });
  }

  ping() { return this.request({ cmd: 'ping' }); }
  calibrate(spec) { return this.request(Object.assign({ cmd: 'calibrate' }, spec)); }
  compile(req) { return this.request(Object.assign({ cmd: 'compile' }, req)); }

  close() {
    this.closed = true;
    if (!this.proc) return;
    const p = this.proc;
    try { p.stdin.end(); } catch (e) {}
    setTimeout(() => { try { p.kill(); } catch (e) {} }, 1000);
    this.proc = null;
  }
}

module.exports = { CvCoreClient };
