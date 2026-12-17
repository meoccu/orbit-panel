import { loadConfig } from './config.mjs';
import { Logger } from './logger.mjs';
import { Store } from './store.mjs';
import { SettingsService } from './settings.mjs';
import { CoreManager } from './core/manager.mjs';
import { StatsService } from './core/stats.mjs';
import { LogTail } from './core/logtail.mjs';
import { OrbitService } from './service.mjs';
import { AgentGateway } from './agent/gateway.mjs';
import { RateLimiter, newApiToken } from './auth.mjs';
import { protocolMeta } from './core/config.mjs';

/**
 * Wire all services together. `autoStart: false` is used by tests and CLI
 * subcommands so they never spawn the proxy core as a side effect.
 */
export async function createApp({ config = loadConfig(), autoStart = true, echo = true, background = true } = {}) {
  const logger = new Logger({ file: config.panelLog, level: config.logLevel, echo });
  const store = new Store(config.dbPath);
  const settings = new SettingsService(store, config);
  settings.ensureSecrets();

  const limiter = new RateLimiter();
  const core = new CoreManager({ config, settings, logger, store });
  const logTail = new LogTail(config.coreLog);
  if (background) logTail.start();
  const stats = new StatsService({ store, settings, logger, core });
  const agentGateway = new AgentGateway({ store, logger, stats });
  const service = new OrbitService({ config, store, settings, core, stats, logger, logTail, agentGateway });
  const helperMeta = protocolMeta();

  const app = {
    config,
    logger,
    store,
    settings,
    limiter,
    core,
    logTail,
    stats,
    agentGateway,
    service,
    startedAt: Date.now(),
    installJob: { running: false, progress: 0, received: 0, total: 0, version: null, error: null, startedAt: null, finishedAt: null },
    helpers: {
      protocolMeta,
      ssMethods: helperMeta.ssMethods,
      newApiToken,
    },
  };

  if (background) {
    stats.start();
    service.startCertWatcher();
    await core.cleanStalePid();
  }
  await core.detectFeatures();
  if (autoStart) {
    try {
      const { status } = await service.applyCore('面板启动');
      if (settings.get().core.autoStart && !status?.warning) {
        await core.start();
      }
    } catch (err) {
      logger.error(`启动内核失败：${err.message}`);
      logger.warn('面板仍会启动，请在 WebUI 中检查内核配置');
    }
  }

  app.close = async () => {
    try { service.stopCertWatcher(); } catch { /* ignore */ }
    try { agentGateway.close(); } catch { /* ignore */ }
    try { await core.stop(); } catch { /* ignore */ }
    stats.stop();
    logTail.stop();
    limiter.prune();
    store.close();
    logger.close();
  };
  return app;
}

export async function listen(app, { host, port } = {}) {
  const { createHttpServer } = await import('./server.mjs');
  const server = createHttpServer(app);
  const s = app.settings.get();
  const listenHost = host ?? (process.env.ORBIT_HOST || s.panel.listen || '0.0.0.0');
  const listenPort = port ?? (process.env.ORBIT_PORT ? Number(process.env.ORBIT_PORT) : s.panel.port || 8080);
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(listenPort, listenHost, () => {
      server.off('error', reject);
      resolve();
    });
  });
  const addr = server.address();
  let urlHost = typeof addr === 'object' ? addr.address : listenHost;
  if (!urlHost || urlHost === '::' || urlHost === '0.0.0.0') urlHost = '127.0.0.1';
  if (urlHost.includes(':') && !urlHost.startsWith('[')) urlHost = `[${urlHost}]`;
  const url = `http://${urlHost}:${addr.port}`;
  app.logger.info(`Orbit Panel 已启动: ${url}`);
  return { server, url, port: addr.port };
}
