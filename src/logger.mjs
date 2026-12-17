import fs from 'node:fs';
import path from 'node:path';
import { EventEmitter } from 'node:events';

const LEVELS = { debug: 10, info: 20, warn: 30, error: 40 };
const MAX_LOG_BYTES = 5 * 1024 * 1024;

/**
 * Panel logger: console + rotating file + in-memory ring buffer used by the
 * WebUI (SSE / polling). Never throws on IO errors — logging must never take
 * the panel down.
 */
export class Logger extends EventEmitter {
  constructor({ file, level = 'info', echo = true, maxEntries = 1000 }) {
    super();
    this.file = file;
    this.level = LEVELS[level] ? level : 'info';
    this.echo = echo;
    this.ring = [];
    this.maxEntries = maxEntries;
    this.bytes = 0;
    this.fd = null;
    this.open();
  }

  open() {
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      if (fs.existsSync(this.file)) this.bytes = fs.statSync(this.file).size;
      this.fd = fs.openSync(this.file, 'a');
    } catch {
      this.fd = null;
    }
  }

  rotateIfNeeded() {
    if (this.bytes < MAX_LOG_BYTES) return;
    try {
      if (this.fd !== null) fs.closeSync(this.fd);
      fs.renameSync(this.file, `${this.file}.1`);
    } catch {
      /* ignore */
    }
    this.bytes = 0;
    this.open();
  }

  log(level, msg, extra) {
    const lv = LEVELS[level] || 20;
    if (lv < LEVELS[this.level]) return;
    const ts = new Date().toISOString();
    let line = `${ts} ${level.toUpperCase().padEnd(5)} ${msg}`;
    if (extra !== undefined) {
      let tail;
      try {
        tail = typeof extra === 'string' ? extra : JSON.stringify(extra);
      } catch {
        tail = String(extra);
      }
      if (tail) line += ` ${tail}`;
    }
    if (this.echo) {
      const out = lv >= 30 ? process.stderr : process.stdout;
      out.write(line + '\n');
    }
    const entry = { ts, level, msg: line };
    this.ring.push(entry);
    if (this.ring.length > this.maxEntries) this.ring.splice(0, this.ring.length - this.maxEntries);
    this.emit('log', entry);
    try {
      if (this.fd !== null) {
        this.bytes += Buffer.byteLength(line) + 1;
        fs.writeSync(this.fd, line + '\n');
        this.rotateIfNeeded();
      }
    } catch {
      /* ignore */
    }
  }

  debug(msg, extra) { this.log('debug', msg, extra); }
  info(msg, extra) { this.log('info', msg, extra); }
  warn(msg, extra) { this.log('warn', msg, extra); }
  error(msg, extra) { this.log('error', msg, extra); }

  recent(limit = 200) {
    return this.ring.slice(-limit);
  }

  close() {
    if (this.fd !== null) {
      try { fs.closeSync(this.fd); } catch { /* ignore */ }
      this.fd = null;
    }
  }
}
