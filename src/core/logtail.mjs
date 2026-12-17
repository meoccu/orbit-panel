import fs from 'node:fs';
import { EventEmitter } from 'node:events';

/**
 * Incremental follower for the core log file. We cannot reliably pipe the
 * child's stdout on every platform (and the sandbox forbids named pipes), so
 * the core writes straight to a file and this tailer feeds the WebUI.
 */
export class LogTail extends EventEmitter {
  constructor(file, { maxLines = 800, interval = 700 } = {}) {
    super();
    this.file = file;
    this.maxLines = maxLines;
    this.interval = interval;
    this.lines = [];
    this.pos = 0;
    this.partial = '';
    this.timer = null;
    this.inode = null;
  }

  start() {
    if (this.timer) return;
    this.loadTail();
    this.timer = setInterval(() => this.poll(), this.interval);
    this.timer.unref?.();
  }

  stop() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  loadTail() {
    try {
      const st = fs.statSync(this.file);
      const start = Math.max(0, st.size - 96 * 1024);
      const fd = fs.openSync(this.file, 'r');
      try {
        const buf = Buffer.alloc(st.size - start);
        fs.readSync(fd, buf, 0, buf.length, start);
        const text = buf.toString('utf8');
        const complete = start === 0 ? text : text.slice(text.indexOf('\n') + 1);
        const arr = complete.split('\n').filter(Boolean);
        this.lines = arr.slice(-this.maxLines).map((text) => ({ text, level: detectLevel(text), at: Date.now() }));
        this.pos = st.size;
        this.partial = '';
      } finally {
        fs.closeSync(fd);
      }
    } catch {
      this.lines = [];
      this.pos = 0;
    }
  }

  poll() {
    try {
      const st = fs.statSync(this.file);
      if (st.size < this.pos) {
        // file rotated / truncated
        this.pos = 0;
        this.lines = [];
        this.partial = '';
        this.emit('reset');
      }
      if (st.size === this.pos) return;
      const fd = fs.openSync(this.file, 'r');
      try {
        const buf = Buffer.alloc(st.size - this.pos);
        fs.readSync(fd, buf, 0, buf.length, this.pos);
        this.pos = st.size;
        const text = this.partial + buf.toString('utf8');
        const parts = text.split('\n');
        this.partial = parts.pop() ?? '';
        for (const line of parts) this.push(line);
      } finally {
        fs.closeSync(fd);
      }
    } catch {
      /* file may not exist yet */
    }
  }

  push(text) {
    const line = { text, level: detectLevel(text), at: Date.now() };
    this.lines.push(line);
    if (this.lines.length > this.maxLines) this.lines.splice(0, this.lines.length - this.maxLines);
    this.emit('line', line);
  }

  recent(limit = 300) {
    return this.lines.slice(-limit);
  }

  clear() {
    this.lines = [];
    try {
      fs.truncateSync(this.file, 0);
    } catch { /* ignore */ }
    this.pos = 0;
    this.partial = '';
    this.emit('reset');
  }
}

export function detectLevel(text) {
  const m = String(text).match(/\b(TRACE|DEBUG|INFO|WARN|WARNING|ERROR|FATAL|PANIC)\b/);
  if (!m) return 'info';
  const l = m[1].toLowerCase();
  if (l === 'warning') return 'warn';
  if (l === 'panic') return 'fatal';
  return l;
}
