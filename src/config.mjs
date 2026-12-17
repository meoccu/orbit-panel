import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = path.resolve(fileURLToPath(new URL('..', import.meta.url)));
export const VERSION = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).version;

const binName = process.platform === 'win32' ? 'sing-box.exe' : 'sing-box';

/**
 * Resolve runtime paths. Data lives in ORBIT_HOME (default <repo>/data) so the
 * panel can be deployed read-only (e.g. /opt/orbit-panel) while keeping state
 * in /var/lib/orbit-panel.
 */
export function loadConfig(env = process.env) {
  const dataDir = path.resolve(env.ORBIT_HOME || path.join(ROOT, 'data'));
  const dirs = {
    data: dataDir,
    bin: path.join(dataDir, 'bin'),
    core: path.join(dataDir, 'core'),
    certs: path.join(dataDir, 'certs'),
    logs: path.join(dataDir, 'logs'),
    backups: path.join(dataDir, 'backups'),
    tmp: path.join(dataDir, 'tmp'),
  };
  for (const dir of Object.values(dirs)) fs.mkdirSync(dir, { recursive: true });

  return {
    version: VERSION,
    root: ROOT,
    publicDir: path.join(ROOT, 'public'),
    docsDir: path.join(ROOT, 'docs'),
    dataDir,
    dirs,
    dbPath: path.join(dataDir, 'orbit.db'),
    panelLog: path.join(dirs.logs, 'panel.log'),
    coreLog: path.join(dirs.logs, 'core.log'),
    coreConfigPath: path.join(dirs.core, 'config.json'),
    coreConfigBackupPath: path.join(dirs.core, 'config.last-good.json'),
    coreVersionFile: path.join(dirs.core, 'version.json'),
    coreBin: path.resolve(env.ORBIT_CORE_BIN || path.join(dirs.bin, binName)),
    host: env.ORBIT_HOST || '0.0.0.0',
    port: Number(env.ORBIT_PORT || 8080),
    trustProxy: env.ORBIT_TRUST_PROXY === '1',
    logLevel: env.ORBIT_LOG_LEVEL || 'info',
    isWindows: process.platform === 'win32',
  };
}
