import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { atomicWriteJson, now, sleep } from '../util.mjs';
import { configHash } from '../agent/protocol.mjs';

const MAX_RESTARTS = 12;

export class CoreManager extends EventEmitter {
  constructor({ config, settings, logger, store }) {
    super();
    this.config = config;
    this.settings = settings;
    this.logger = logger;
    this.store = store;
    this.child = null;
    this.state = 'stopped';
    this.pid = null;
    this.startedAt = null;
    this.restarts = 0;
    this.lastError = null;
    this.lastExit = null;
    this.stopping = false;
    this.restartTimer = null;
    this.applyRestartTimer = null;
    this.queue = Promise.resolve();
    this.logFd = null;
    this.versionCache = null;
    this.lastConfig = null;
    this.lastConfigHash = null;
    this.configUpdatedAt = null;
    this.consecutiveFailures = 0;
    this.features = null;
  }

  enqueue(fn) {
    const run = this.queue.then(fn, fn);
    this.queue = run.catch(() => {});
    return run;
  }

  binaryPath() {
    const custom = this.settings.get().core.binaryPath;
    return custom ? custom : this.config.coreBin;
  }

  async exists() {
    try {
      await fs.promises.access(this.binaryPath(), fs.constants.X_OK);
      return true;
    } catch {
      try {
        await fs.promises.access(this.binaryPath(), fs.constants.F_OK);
        return process.platform === 'win32';
      } catch {
        return false;
      }
    }
  }

  async detectFeatures(force = false) {
    if (this.features && !force) return this.features;
    if (!(await this.exists())) {
      this.features = { v2rayApi: false, clashApi: false, quic: false, acme: false, utls: false, tags: [] };
      return this.features;
    }
    const res = await this.runCapture(this.binaryPath(), ['version']);
    const tagLine = (res.output.match(/Tags:\s*(.+)/) || [])[1] || '';
    const tags = tagLine.split(',').map((t) => t.trim()).filter(Boolean);
    this.features = {
      v2rayApi: tags.includes('with_v2ray_api'),
      clashApi: tags.includes('with_clash_api'),
      quic: tags.includes('with_quic'),
      acme: tags.includes('with_acme'),
      utls: tags.includes('with_utls'),
      tags,
    };
    return this.features;
  }

  supportsV2rayApi() {
    return Boolean(this.features?.v2rayApi);
  }

  async version(force = false) {
    if (this.versionCache && !force) return this.versionCache;
    const bin = this.binaryPath();
    if (!(await this.exists())) return null;
    const res = await this.runCapture(bin, ['version']);
    const m = res.output.match(/sing-box version (\S+)/);
    const v = m ? m[1] : null;
    if (v) this.versionCache = v;
    return v;
  }

  runCapture(bin, args, { timeoutMs = 20000 } = {}) {
    return new Promise((resolve) => {
      const outFile = path.join(this.config.dirs.tmp, `capture-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}.log`);
      let fd = null;
      try {
        fd = fs.openSync(outFile, 'w');
      } catch (err) {
        return resolve({ code: -1, output: `无法创建临时文件: ${err.message}` });
      }
      let settled = false;
      let child;
      const finish = (code) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        try { fs.closeSync(fd); } catch { /* ignore */ }
        let output = '';
        try { output = fs.readFileSync(outFile, 'utf8').slice(0, 65536); } catch { /* ignore */ }
        try { fs.unlinkSync(outFile); } catch { /* ignore */ }
        resolve({ code, output });
      };
      const timer = setTimeout(() => {
        try { child?.kill('SIGKILL'); } catch { /* ignore */ }
        finish(-2);
      }, timeoutMs);
      try {
        child = spawn(bin, args, { stdio: ['ignore', fd, fd], windowsHide: true });
      } catch (err) {
        return finish(-1);
      }
      child.on('error', () => finish(-1));
      child.on('close', (code) => finish(code ?? -1));
    });
  }

  status() {
    return {
      state: this.state,
      pid: this.pid,
      version: this.versionCache,
      startedAt: this.startedAt,
      uptimeMs: this.startedAt ? now() - this.startedAt : 0,
      restarts: this.restarts,
      lastError: this.lastError,
      lastExit: this.lastExit,
      binary: this.binaryPath(),
      binaryExists: fs.existsSync(this.binaryPath()),
      configUpdatedAt: this.configUpdatedAt,
      continuousFailures: this.consecutiveFailures,
      features: this.features,
    };
  }

  setState(state, extra = {}) {
    this.state = state;
    this.emit('change', this.status());
    if (extra.log) this.logger.info(extra.log);
  }

  async writeConfigFile(config) {
    atomicWriteJson(this.config.coreConfigPath, config, 0o600);
    this.configUpdatedAt = now();
  }

  async checkConfig(config) {
    if (!(await this.exists())) {
      return { ok: false, output: `未找到 sing-box 内核：${this.binaryPath()}，请先在“系统设置 → 内核”中安装。` };
    }
    const tmp = path.join(this.config.dirs.tmp, `check-${process.pid}-${Date.now()}.json`);
    try {
      fs.writeFileSync(tmp, JSON.stringify(config, null, 2));
      const res = await this.runCapture(this.binaryPath(), ['check', '-c', tmp, '-D', this.config.dirs.core]);
      return { ok: res.code === 0, output: res.output.trim() || (res.code === 0 ? '配置校验通过' : `内核退出码 ${res.code}`) };
    } finally {
      try { fs.unlinkSync(tmp); } catch { /* ignore */ }
    }
  }

  openLog() {
    try {
      if (fs.existsSync(this.config.coreLog) && fs.statSync(this.config.coreLog).size > 10 * 1024 * 1024) {
        fs.renameSync(this.config.coreLog, this.config.coreLog + '.1');
      }
    } catch { /* ignore */ }
    try {
      this.logFd = fs.openSync(this.config.coreLog, 'a');
    } catch (err) {
      this.logger.warn(`无法打开内核日志文件: ${err.message}`);
      this.logFd = null;
    }
  }

  closeLog() {
    if (this.logFd !== null) {
      try { fs.closeSync(this.logFd); } catch { /* ignore */ }
      this.logFd = null;
    }
  }

  async start() {
    return this.enqueue(() => this._start());
  }

  async _start() {
    if (this.state === 'running' && this.child) return this.status();
    if (this.restartTimer) { clearTimeout(this.restartTimer); this.restartTimer = null; }
    this.stopping = false;
    if (!(await this.exists())) {
      this.setState('missing', { log: '内核不存在，跳过启动' });
      this.lastError = '未安装 sing-box 内核';
      return this.status();
    }
    if (!fs.existsSync(this.config.coreConfigPath)) {
      this.lastError = '尚未生成内核配置';
      this.setState('stopped');
      return this.status();
    }
    await this.version(true);
    this.openLog();
    this.setState('starting');
    const bin = this.binaryPath();
    const args = ['run', '-c', this.config.coreConfigPath, '-D', this.config.dirs.core, '--disable-color'];
    let child;
    try {
      child = spawn(bin, args, {
        stdio: ['ignore', this.logFd ?? 'ignore', this.logFd ?? 'ignore'],
        windowsHide: true,
        env: { ...process.env, ENABLE_DEPRECATED_LEGACY_DNS_SERVERS: 'false' },
      });
    } catch (err) {
      this.lastError = `启动失败: ${err.message}`;
      this.closeLog();
      this.setState('error');
      return this.status();
    }
    this.child = child;
    this.pid = child.pid;
    this.startedAt = now();
    try { fs.writeFileSync(path.join(this.config.dirs.core, 'core.pid'), String(child.pid)); } catch { /* ignore */ }
    this.logger.info(`sing-box 已启动 (pid ${child.pid})`);
    this.setState('running');
    child.on('error', (err) => {
      this.lastError = err.message;
      this.child = null;
      this.pid = null;
      this.startedAt = null;
      this.logger.error(`sing-box 进程错误: ${err.message}`);
      if (this.state !== 'stopping') this.setState('error');
    });
    child.on('exit', (code, signal) => {
      this.child = null;
      this.pid = null;
      this.startedAt = null;
      this.lastExit = { code, signal, at: now() };
      this.closeLog();
      try { fs.unlinkSync(path.join(this.config.dirs.core, 'core.pid')); } catch { /* ignore */ }
      if (this.stopping) {
        this.setState('stopped');
        return;
      }
      if (code === 0) {
        this.setState('stopped', { log: 'sing-box 正常退出' });
        this.consecutiveFailures = 0;
        return;
      }
      this.lastError = `内核异常退出 (code ${code ?? signal})，请查看内核日志`;
      this.setState('error');
      this.consecutiveFailures++;
      const cfg = this.settings.get().core;
      if (cfg.autoRestart && !this.stopping && this.consecutiveFailures <= MAX_RESTARTS) {
        const delay = Math.min(30000, 1000 * 2 ** Math.min(this.consecutiveFailures, 5));
        this.logger.warn(`sing-box 将在 ${delay}ms 后重启（第 ${this.consecutiveFailures} 次）`);
        this.restartTimer = setTimeout(() => {
          this.restartTimer = null;
          this._start().catch((e) => this.logger.error(`自动重启失败: ${e.message}`));
        }, delay);
        this.restartTimer.unref?.();
      }
    });
    this.emit('change', this.status());
    return this.status();
  }

  async stop() {
    return this.enqueue(() => this._stop());
  }

  async _stop() {
    if (this.restartTimer) { clearTimeout(this.restartTimer); this.restartTimer = null; }
    if (this.applyRestartTimer) { clearTimeout(this.applyRestartTimer); this.applyRestartTimer = null; }
    this.stopping = true;
    this.consecutiveFailures = 0;
    const child = this.child;
    if (!child) {
      this.setState('stopped');
      return this.status();
    }
    this.setState('stopping');
    const exited = new Promise((resolve) => {
      const timer = setTimeout(() => {
        try { child.kill('SIGKILL'); } catch { /* ignore */ }
        resolve();
      }, 6000);
      child.once('exit', () => { clearTimeout(timer); resolve(); });
    });
    try { child.kill('SIGTERM'); } catch { /* ignore */ }
    await exited;
    this.child = null;
    this.pid = null;
    this.startedAt = null;
    this.setState('stopped', { log: 'sing-box 已停止' });
    return this.status();
  }

  async restart() {
    if (this.applyRestartTimer) { clearTimeout(this.applyRestartTimer); this.applyRestartTimer = null; }
    return this.enqueue(async () => {
      await this._stop();
      return this._start();
    });
  }

  /**
   * Coalesce a config-apply restart so the HTTP response that triggered it can
   * be flushed first. Necessary when the operator reaches the panel through a
   * proxy node on this same core: an immediate restart would cut the response.
   */
  scheduleApplyRestart(delayMs, reason = '配置变更') {
    if (this.applyRestartTimer) clearTimeout(this.applyRestartTimer);
    this.applyRestartTimer = setTimeout(() => {
      this.applyRestartTimer = null;
      this.restart().catch((err) => this.logger.error(`延迟重启 sing-box 失败: ${err.message}`));
    }, Math.max(250, Number(delayMs) || 1200));
    this.applyRestartTimer.unref?.();
  }

  /**
   * Validate, persist and (if appropriate) hot-restart the core. The previous
   * config is kept as config.last-good.json and restored when a check fails.
   */
  async apply(config, { reason = '配置变更', restartIfStopped = false, deferRestartMs = 0, forceRestart = false } = {}) {
    return this.enqueue(async () => {
      const nextHash = configHash(config);
      if (!(await this.exists())) {
        this.lastConfig = config;
        this.lastConfigHash = nextHash;
        await this.writeConfigFile(config);
        this.logger.warn('sing-box 内核未安装，配置已保存但尚未生效');
        return { ...this.status(), warning: 'sing-box 内核未安装，配置已保存但未生效' };
      }
      const wasRunning = this.state === 'running' || this.state === 'starting';
      if (!forceRestart && wasRunning && this.lastConfigHash === nextHash) {
        return { ...this.status(), unchanged: true };
      }
      const check = await this.checkConfig(config);
      if (!check.ok) {
        const err = new Error(`sing-box 配置校验失败：${check.output}`);
        err.code = 'CORE_CONFIG_INVALID';
        err.output = check.output;
        throw err;
      }
      this.lastConfig = config;
      this.lastConfigHash = nextHash;
      await this.writeConfigFile(config);
      try { atomicWriteJson(this.config.coreConfigBackupPath, config, 0o600); } catch { /* ignore */ }
      if (wasRunning) {
        this.logger.info(`应用${reason}，重启 sing-box`);
        if (deferRestartMs > 0) {
          this.scheduleApplyRestart(deferRestartMs, reason);
          this.configUpdatedAt = now();
          return { ...this.status(), pendingRestart: true };
        }
        await this._stop();
        return this._start();
      }
      if (restartIfStopped) {
        return this._start();
      }
      this.configUpdatedAt = now();
      return this.status();
    });
  }

  /** Restore the last known-good config after a failed boot. */
  async rollback() {
    try {
      const good = JSON.parse(fs.readFileSync(this.config.coreConfigBackupPath, 'utf8'));
      await this.writeConfigFile(good);
      return good;
    } catch {
      return null;
    }
  }

  async cleanStalePid() {
    const pidFile = path.join(this.config.dirs.core, 'core.pid');
    try {
      const pid = Number(fs.readFileSync(pidFile, 'utf8'));
      if (!Number.isInteger(pid) || pid <= 0) throw new Error('bad pid');
      process.kill(pid, 0);
      this.logger.warn(`检测到上次遗留的 sing-box 进程 (pid ${pid})，正在终止`);
      try { process.kill(pid, 'SIGKILL'); } catch { /* ignore */ }
      await sleep(200);
    } catch {
      /* no stale process */
    }
    try { fs.unlinkSync(pidFile); } catch { /* ignore */ }
  }

  // ------------------------------------------------------------- core install

  platformAsset() {
    const platform = process.platform === 'win32' ? 'windows' : process.platform === 'darwin' ? 'darwin' : 'linux';
    const arch = process.arch === 'x64' ? 'amd64' : process.arch === 'arm64' ? 'arm64' : process.arch === 'ia32' ? '386' : process.arch;
    const ext = platform === 'windows' ? 'zip' : 'tar.gz';
    let flavor = '';
    if (platform === 'linux') {
      try {
        if (fs.readdirSync('/lib').some((n) => n.startsWith('ld-musl-'))) flavor = '-musl';
      } catch { /* ignore */ }
    }
    return { platform, arch, ext, flavor };
  }

  async latestVersion() {
    const res = await fetch('https://api.github.com/repos/SagerNet/sing-box/releases/latest', {
      headers: { 'user-agent': 'orbit-panel', accept: 'application/vnd.github+json' },
    });
    if (!res.ok) throw new Error(`获取最新版本失败: HTTP ${res.status}`);
    const json = await res.json();
    return json.tag_name?.replace(/^v/, '') || null;
  }

  async installCore({ version = null, onProgress = () => {} } = {}) {
    return this.enqueue(async () => {
      const targetVersion = version || (await this.latestVersion());
      if (!targetVersion) throw new Error('无法确定 sing-box 版本');
      const { platform, arch, ext, flavor } = this.platformAsset();
      const asset = `sing-box-${targetVersion}-${platform}-${arch}${flavor}.${ext}`;
      const url = `https://github.com/SagerNet/sing-box/releases/download/v${targetVersion}/${asset}`;
      this.logger.info(`开始下载 ${asset}`);
      const res = await fetch(url, { headers: { 'user-agent': 'orbit-panel' }, redirect: 'follow' });
      if (!res.ok) throw new Error(`下载失败: HTTP ${res.status} (${asset})`);
      const total = Number(res.headers.get('content-length') || 0);
      const chunks = [];
      let received = 0;
      for await (const chunk of res.body) {
        chunks.push(chunk);
        received += chunk.length;
        onProgress({ received, total });
      }
      const archive = path.join(this.config.dirs.tmp, asset);
      fs.writeFileSync(archive, Buffer.concat(chunks));
      const extractDir = path.join(this.config.dirs.tmp, `extract-${Date.now()}`);
      fs.mkdirSync(extractDir, { recursive: true });
      try {
        await new Promise((resolve, reject) => {
          const p = spawn('tar', ['-xf', archive, '-C', extractDir], { stdio: 'ignore', windowsHide: true });
          p.on('error', () => reject(new Error('系统缺少 tar 命令，无法解压内核压缩包')));
          p.on('exit', (code) => (code === 0 ? resolve() : reject(new Error(`解压失败，tar 退出码 ${code}`))));
        });
        const found = findBinary(extractDir);
        if (!found) throw new Error('压缩包内未找到 sing-box 可执行文件');
        const wasRunning = this.state === 'running';
        if (wasRunning) await this._stop();
        fs.mkdirSync(path.dirname(this.binaryPath()), { recursive: true });
        try { fs.chmodSync(this.binaryPath(), 0o755); } catch { /* ignore */ }
        fs.copyFileSync(found, this.binaryPath());
        fs.chmodSync(this.binaryPath(), 0o755);
        this.versionCache = null;
        const v = await this.version(true);
        await this.detectFeatures(true);
        atomicWriteJson(this.config.coreVersionFile, { version: v, installedAt: now(), asset });
        this.logger.info(`sing-box ${v || targetVersion} 安装完成`);
        if (wasRunning) await this._start();
        return { version: v || targetVersion, asset };
      } finally {
        try { fs.rmSync(extractDir, { recursive: true, force: true }); } catch { /* ignore */ }
        try { fs.unlinkSync(archive); } catch { /* ignore */ }
      }
    });
  }

  async generateTlsKeypair(host) {
    if (!(await this.exists())) throw new Error('未安装 sing-box 内核，无法生成自签证书');
    const res = await this.runCapture(this.binaryPath(), ['generate', 'tls-keypair', host || 'localhost']);
    if (res.code !== 0) throw new Error(res.output || '证书生成失败');
    const certMatch = res.output.match(/-----BEGIN CERTIFICATE-----[\s\S]+?-----END CERTIFICATE-----/);
    const keyMatch = res.output.match(/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]+?-----END [A-Z ]*PRIVATE KEY-----/);
    if (!certMatch || !keyMatch) throw new Error('无法解析生成的证书');
    return { certificate: certMatch[0], key: keyMatch[0] };
  }

  async generateRealityKeypair() {
    if (await this.exists()) {
      const res = await this.runCapture(this.binaryPath(), ['generate', 'reality-keypair']);
      const priv = res.output.match(/PrivateKey:\s*(\S+)/);
      const pub = res.output.match(/PublicKey:\s*(\S+)/);
      if (priv && pub) return { privateKey: priv[1], publicKey: pub[1] };
    }
    return null;
  }
}

function findBinary(dir) {
  const stack = [dir];
  while (stack.length) {
    const current = stack.pop();
    let entries = [];
    try { entries = fs.readdirSync(current, { withFileTypes: true }); } catch { continue; }
    for (const entry of entries) {
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) stack.push(full);
      else if (entry.name === 'sing-box' || entry.name === 'sing-box.exe') return full;
    }
  }
  return null;
}
