#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { loadConfig, VERSION } from '../src/config.mjs';
import { createApp, listen } from '../src/app.mjs';
import { hashPassword } from '../src/auth.mjs';

const argv = process.argv.slice(2);
const command = argv[0] || 'start';

function flag(name, fallback = null) {
  const i = argv.indexOf(`--${name}`);
  if (i >= 0) {
    const next = argv[i + 1];
    if (!next || next.startsWith('--')) return true;
    return next;
  }
  const pref = `--${name}=`;
  const found = argv.find((a) => a.startsWith(pref));
  return found ? found.slice(pref.length) : fallback;
}

function banner(app, url) {
  const s = app.settings.get();
  const core = app.core.status();
  const setupDone = app.store.countAdmins() > 0;
  console.log(`
  ◍  ORBIT PANEL  ·  sing-box 节点控制台  v${VERSION}
  ──────────────────────────────────────────────────────────
  访问地址    ${url}
  数据目录    ${app.config.dataDir}
  面板标题    ${s.panel.title}
  内核版本    ${core.version || '未安装'}
  内核状态    ${core.state}
  ${setupDone ? '初始化状态  已初始化，请登录' : '初始化状态  首次访问需创建管理员'}
`);
}

async function cmdStart() {
  const app = await createApp();
  const { server, url } = await listen(app);
  banner(app, url);
  let closing = false;
  const shutdown = async (signal) => {
    if (closing) return;
    closing = true;
    console.log(`\n收到 ${signal}，正在关闭…`);
    server.close();
    await app.close();
    process.exit(0);
  };
  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('uncaughtException', (err) => {
    app.logger.error(`未捕获异常: ${err.stack || err.message}`);
  });
  process.on('unhandledRejection', (err) => {
    app.logger.error(`未处理的 Promise 拒绝: ${err?.stack || err}`);
  });
}

async function cmdSetup() {
  const app = await createApp({ autoStart: false, background: false });
  try {
    const username = String(flag('username') || 'admin');
    let password = flag('password');
    let generated = false;
    if (!password) {
      password = crypto.randomBytes(9).toString('base64url');
      generated = true;
    }
    const title = flag('title') || undefined;
    if (app.store.countAdmins() > 0) {
      console.error('面板已初始化，如需重置密码请使用: orbit reset-password --username admin');
      process.exit(1);
    }
    app.service.setup({ username, password, title }, { actor: 'cli', ip: '127.0.0.1' });
    console.log(`已创建管理员: ${username}`);
    console.log(`密码: ${password}${generated ? '  (随机生成，请立即保存)' : ''}`);
  } finally {
    await app.close();
  }
}

async function cmdResetPassword() {
  const app = await createApp({ autoStart: false, background: false });
  try {
    const username = String(flag('username') || 'admin');
    const admin = app.store.getAdminByName(username);
    if (!admin) {
      console.error(`用户 ${username} 不存在`);
      process.exit(1);
    }
    let password = flag('password');
    let generated = false;
    if (!password) {
      password = crypto.randomBytes(9).toString('base64url');
      generated = true;
    }
    app.store.updateAdmin(admin.id, {
      password_hash: hashPassword(String(password)),
      session_version: (admin.session_version || 1) + 1,
    });
    console.log(`已重置 ${username} 的密码: ${password}${generated ? '  (随机生成)' : ''}`);
    if (admin.totp_enabled) console.log('提示: 该账号启用了两步验证，登录时仍需输入动态验证码。');
  } finally {
    await app.close();
  }
}

async function cmdCore() {
  const sub = argv[1];
  const app = await createApp({ autoStart: false, background: false });
  try {
    if (sub === 'install' || sub === 'update') {
      const version = flag('version') || null;
      console.log(version ? `正在安装 sing-box ${version}…` : '正在获取最新版本并安装…');
      let lastPct = -10;
      const result = await app.service.installCore({
        version,
        onProgress: ({ received, total }) => {
          const pct = total ? Math.floor((received / total) * 100) : 0;
          if (pct >= lastPct + 10) {
            lastPct = pct;
            console.log(`  下载中 ${pct}% (${(received / 1048576).toFixed(1)} MB)`);
          }
        },
      });
      console.log(`sing-box ${result.version} 安装完成: ${app.core.binaryPath()}`);
    } else if (sub === 'version') {
      const v = await app.core.version(true);
      console.log(v ? `sing-box ${v} (${app.core.binaryPath()})` : '未安装 sing-box 内核');
    } else if (sub === 'latest') {
      console.log(JSON.stringify(await app.service.checkLatestCore(), null, 2));
    } else {
      console.log('用法: orbit core <install|update|version|latest> [--version x.y.z]');
    }
  } finally {
    await app.close();
  }
}

async function cmdStatus() {
  const app = await createApp({ autoStart: false, background: false });
  try {
    const status = app.core.status();
    const totals = app.store.totals();
    console.log(JSON.stringify({
      panel: { version: VERSION, dataDir: app.config.dataDir, setup: app.store.countAdmins() > 0, url: `http://127.0.0.1:${app.settings.get().panel.port}` },
      core: status,
      inbounds: totals.inbounds,
      clients: totals.clients,
      traffic: { up: totals.up, down: totals.down },
    }, null, 2));
  } finally {
    await app.close();
  }
}

async function cmdDoctor() {
  const config = loadConfig();
  const checks = [];
  const push = (name, ok, detail) => checks.push({ name, ok, detail });
  push('Node.js', Number(process.versions.node.split('.')[0]) >= 24 || (Number(process.versions.node.split('.')[0]) === 22 && Number(process.versions.node.split('.')[1]) >= 16), process.version);
  try {
    const app = await createApp({ autoStart: false, echo: false, background: false });
    push('SQLite', true, app.config.dbPath);
    const v = await app.core.version(true);
    push('sing-box', Boolean(v), v ? `${v} (${app.core.binaryPath()})` : `未安装，请运行: orbit core install`);
    const s = app.settings.get();
    push('面板端口', s.panel.port > 0, `${s.panel.port}`);
    push('数据目录可写', fs.existsSync(app.config.dataDir), app.config.dataDir);
    push('管理员', app.store.countAdmins() > 0, app.store.countAdmins() > 0 ? '已初始化' : '未初始化（访问面板创建）');
    await app.close();
  } catch (err) {
    push('启动检查', false, err.message);
  }
  console.log('');
  for (const c of checks) console.log(`${c.ok ? '✔' : '✘'} ${c.name.padEnd(14)} ${c.detail}`);
  console.log('');
}

async function cmdBackup() {
  const app = await createApp({ autoStart: false, background: false });
  try {
    const out = flag('out') || path.join(app.config.dirs.backups, `orbit-${new Date().toISOString().replace(/[:.]/g, '-')}.json`);
    const data = await app.service.backup();
    fs.mkdirSync(path.dirname(path.resolve(out)), { recursive: true });
    fs.writeFileSync(path.resolve(out), JSON.stringify(data, null, 2), { mode: 0o600 });
    console.log(`备份已写入 ${path.resolve(out)}`);
  } finally {
    await app.close();
  }
}

async function cmdRestore() {
  const app = await createApp({ autoStart: false, background: false });
  try {
    const file = flag('file');
    if (!file || !fs.existsSync(file)) {
      console.error('用法: orbit restore --file backup.json');
      process.exit(1);
    }
    const data = JSON.parse(fs.readFileSync(file, 'utf8'));
    await app.service.restore(data, { actor: 'cli', ip: '127.0.0.1' });
    console.log('备份恢复完成');
  } finally {
    await app.close();
  }
}

async function cmdConfig() {
  const app = await createApp({ autoStart: false, echo: false });
  try {
    const patch = {};
    if (flag('port') !== null) {
      const port = Number(flag('port'));
      if (!Number.isInteger(port) || port < 1 || port > 65535) {
        console.error('端口必须是 1-65535 的整数');
        process.exit(1);
      }
      patch.port = port;
    }
    if (flag('listen') !== null) patch.listen = String(flag('listen'));
    if (flag('title') !== null) patch.title = String(flag('title'));
    if (flag('public-url') !== null) patch.publicUrl = String(flag('public-url'));
    if (!Object.keys(patch).length) {
      console.log(JSON.stringify(app.settings.get().panel, null, 2));
      return;
    }
    const next = app.settings.patch({ panel: patch });
    console.log(JSON.stringify(next.panel, null, 2));
  } finally {
    await app.close();
  }
}

async function cmdAdmins() {
  const app = await createApp({ autoStart: false, background: false, echo: false });
  try {
    const admins = app.store.exportAdmins().map((a) => ({
      id: a.id,
      username: a.username,
      totpEnabled: Boolean(a.totp_enabled),
      sessionVersion: a.session_version,
      lastLoginAt: a.last_login_at ? new Date(a.last_login_at).toISOString() : null,
    }));
    console.log(JSON.stringify(admins, null, 2));
  } finally {
    await app.close();
  }
}

async function usage() {
  console.log(`Orbit Panel v${VERSION}

用法: orbit <命令> [选项]

命令:
  start                         启动面板（默认）
  setup --username admin        初始化管理员（可选 --password / --title）
  reset-password --username     重置管理员密码（未提供 --password 时随机生成）
  status                        显示运行状态摘要
  doctor                        环境自检
  config [--port N] [--listen H] [--title T] [--public-url URL]
                                查看/修改面板基础设置
  core install [--version]      下载并安装 sing-box 内核
  core update                   更新到最新内核
  core version                  查看内核版本
  backup [--out file]           导出备份
  restore --file file           导入备份

环境变量:
  ORBIT_HOME        数据目录（默认 ./data）
  ORBIT_PORT        面板端口（覆盖设置）
  ORBIT_HOST        监听地址（覆盖设置）
  ORBIT_CORE_BIN    sing-box 可执行文件路径
  ORBIT_TRUST_PROXY 设为 1 时信任 X-Forwarded-For / Proto
`);
}

const commands = {
  start: cmdStart,
  setup: cmdSetup,
  'reset-password': cmdResetPassword,
  admins: cmdAdmins,
  core: cmdCore,
  status: cmdStatus,
  doctor: cmdDoctor,
  config: cmdConfig,
  backup: cmdBackup,
  restore: cmdRestore,
  help: usage,
  '--help': usage,
  '-h': usage,
};

const fn = commands[command];
if (!fn) {
  usage();
  process.exit(1);
}
fn().catch((err) => {
  console.error(`错误: ${err.message}`);
  if (process.env.ORBIT_DEBUG) console.error(err.stack);
  process.exit(1);
});
