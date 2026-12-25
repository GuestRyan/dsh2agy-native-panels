#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  PLUGIN_ID, PLUGIN_VERSION, pluginDataDir, configFilePath, ensureConfigFile, readConfig, writeConfig, createRegistry, normalizeConfig,
} from '../../lib/panel-registry.mjs';
import { ensureDir } from '../../lib/fs-util.mjs';
import { McpStdioPool } from '../../lib/mcp-stdio-pool.mjs';
import { LocalPanelHttpHost } from '../../lib/local-http-host.mjs';
import { CdpPanelHost } from '../../lib/cdp-panel-host.mjs';
import { createReloadController } from '../../lib/reload-controller.mjs';

function defaultLog(message) {
  try { process.stderr.write('[' + PLUGIN_ID + ' ' + new Date().toISOString() + '] ' + message + '\n'); } catch { /* 忽略日志写入失败 */ }
}

// 启动 sidecar：本地回环 HTTP + MCP stdio 进程池 + CDP 面板宿主；返回可整体停止的运行时句柄。
// 启动不等待三个 MCP 子进程全部预热完成，避免阻塞 Antigravity 的侧车就绪判定。
export async function startNativePanelsHost(options = {}) {
  const env = options.env || process.env;
  const log = options.log || defaultLog;
  const dataDir = options.dataDir || pluginDataDir(env);
  const poolOptions = options.poolOptions || {};
  const httpOptions = options.httpOptions || {};
  const hostOptions = options.hostOptions || {};
  ensureDir(dataDir);
  try { ensureConfigFile({ env, dataDir }); } catch (err) { log('could not persist default config: ' + String(err && err.message || err)); }
  const registry = createRegistry({ env, dataDir });
  const cache = new Map();
  // 清单变化可能包含大型图标数据，签名只保留长度的 SHA-256，避免日志和状态重复携带图标。
  const signatureFor = (panels) => JSON.stringify(panels.map((panel) => ({
    id: panel.id, title: panel.title, icon: createHash('sha256').update(String(panel.icon || '')).digest('hex'),
    command: panel.command, args: panel.args, env: panel.env, cwd: panel.cwd, resourceUri: panel.resourceUri,
    resourceUriFallback: panel.resourceUriFallback, initTool: panel.initTool, initArgs: panel.initArgs,
    bridgeFile: panel.bridgeFile, order: panel.order, mood: panel.mood || null, styleSpec: panel.styleSpec || null, manifestSource: panel.manifestSource,
    enabled: panel.enabled, iconSource: panel.iconSource,
    capabilities: panel.capabilities || [], integration: panel.integration || null,
  })));
  const initialPanels = registry.panels();
  let lastConfigJson = JSON.stringify(normalizeConfig(readConfig({ env, dataDir })));
  let lastPanelsSignature = signatureFor(initialPanels);
  const pool = new McpStdioPool({ panels: initialPanels, env, log, ...poolOptions });
  let reloadConfig = async () => {};
  let reloadController = null;
  let panelHost = null;
  const updateHostConfig = async (patch = {}) => {
    const cur = readConfig({ env, dataDir });
    const next = { ...cur };
    if (typeof patch.titlebarReload === 'boolean') next.titlebarReload = patch.titlebarReload;
    if (patch.enabled && typeof patch.enabled === 'object' && !Array.isArray(patch.enabled)) {
      next.enabled = { ...cur.enabled, ...patch.enabled };
    }
    const saved = writeConfig(next, { env, dataDir });
    await reloadConfig();
    if (panelHost && panelHost.renderer && panelHost.attached && typeof saved.titlebarReload === 'boolean') {
      try {
        await panelHost.renderer.evaluate(
          '(function(){ var a = window.__dshNativePanels; if (a && typeof a.setReloadButtonVisible === "function") a.setReloadButtonVisible(' + (saved.titlebarReload ? 'true' : 'false') + '); })()',
          { awaitPromise: false },
        );
      } catch { /* ignore */ }
    }
    return saved;
  };
  const httpHost = new LocalPanelHttpHost({
    pool,
    log,
    onRescan: async () => {
      await reloadConfig();
      return registry.panels();
    },
    onReload: (mode) => reloadController.execute(mode),
    onGetConfig: () => readConfig({ env, dataDir }),
    onUpdateConfig: (patch) => updateHostConfig(patch),
    ...httpOptions,
  });
  await httpHost.start();
  panelHost = new CdpPanelHost({
    pool,
    httpHost,
    env,
    dataDir,
    log,
    getShowReloadButton: () => readConfig({ env, dataDir }).titlebarReload !== false,
    onReloadRequest: (mode) => reloadController.execute(mode),
    onConfigToggle: async ({ key, value }) => {
      if (key === 'titlebarReload' && typeof value === 'boolean') {
        await updateHostConfig({ titlebarReload: value });
      }
    },
    ...hostOptions,
  });
  reloadController = createReloadController({
    env,
    dataDir,
    pool,
    httpHost,
    panelHost,
    onRescan: () => reloadConfig(),
    onSelfExit: typeof options.onSelfExit === 'function' ? options.onSelfExit : null,
    log,
    ...(options.reloadOptions || {}),
  });
  const configFile = configFilePath(dataDir);
  let stopped = false;
  let stopping = null;
  let warmPromise = null;
  let reloading = false;
  let reloadQueued = false;
  const warm = (reason) => {
    if (stopped) return Promise.resolve(null);
    warmPromise = pool.startAll().then((results) => {
      log('panel pool warmed (' + reason + '): ' + Object.entries(results).map(([id, info]) => id + '=' + info.phase).join(', '));
      return results;
    }).catch((err) => { log('panel prewarm failed (' + reason + '): ' + String(err && err.message || err)); return null; });
    return warmPromise;
  };
  const onLeader = () => { warm('became leader'); };
  reloadConfig = async () => {
    if (stopped) return;
    if (reloading) { reloadQueued = true; return; }
    reloading = true;
    try {
      const next = readConfig({ env, dataDir });
      const nextJson = JSON.stringify(next);
      const configChanged = nextJson !== lastConfigJson;
      // 即使宿主配置未变，也要重新扫描插件目录，以发现新安装、更新或卸载的声明清单。
      if (configChanged) {
        registry.refresh(next);
        lastConfigJson = nextJson;
      }
      const panels = registry.panels();
      const signature = signatureFor(panels);
      const panelsChanged = signature !== lastPanelsSignature;
      if (!configChanged && !panelsChanged) return;
      lastPanelsSignature = signature;
      pool.updatePanels(panels);
      const current = registry.config();
      log('config reloaded: revision=' + registry.revision + ' panels=' + panels.map((panel) => panel.id + ':' + (panel.enabled ? 'on' : 'off')).join(',') + ' enabled=' + Object.entries(current.enabled).filter(([, on]) => on).map(([id]) => id).join(','));
      if (panelHost.role === 'leader') warm('config or manifest changed');
      await panelHost.refreshInjection();
    } catch (err) {
      log('config reload failed: ' + String(err && err.message || err));
    } finally {
      reloading = false;
      if (reloadQueued && !stopped) { reloadQueued = false; await reloadConfig(); }
    }
  };
  const onConfigChange = () => { reloadConfig().catch((err) => log('config watcher failed: ' + String(err && err.message || err))); };
  panelHost.on('leader', onLeader);
  if (options.watchConfig !== false) fs.watchFile(configFile, { interval: 800, persistent: false }, onConfigChange);
  const manifestScanIntervalMs = options.manifestScanIntervalMs === undefined ? 10000 : Number(options.manifestScanIntervalMs) || 0;
  let manifestTimer = null;
  if (manifestScanIntervalMs > 0) {
    manifestTimer = setInterval(onConfigChange, manifestScanIntervalMs);
    if (typeof manifestTimer.unref === 'function') manifestTimer.unref();
  }
  await panelHost.start();
  if (!stopped && panelHost.role === 'leader') warm('startup');
  log('sidecar ready: http=' + httpHost.origin + ' role=' + panelHost.role + ' state=' + panelHost.state + ' dataDir=' + dataDir);
  const stop = async () => {
    if (stopping) return stopping;
    stopping = (async () => {
      stopped = true;
      if (manifestTimer) { clearInterval(manifestTimer); manifestTimer = null; }
      if (options.watchConfig !== false) { try { fs.unwatchFile(configFile, onConfigChange); } catch { /* ignore */ } }
      panelHost.removeListener('leader', onLeader);
      try { await panelHost.close(); } catch (err) { log('panel host close error: ' + String(err && err.message || err)); }
      try { await httpHost.stop(); } catch (err) { log('http host close error: ' + String(err && err.message || err)); }
      try { await pool.close({ timeoutMs: 1500 }); } catch (err) { log('pool close error: ' + String(err && err.message || err)); }
      if (warmPromise) { try { await warmPromise; } catch { /* prewarm 自己记录错误 */ } }
      log('sidecar stopped cleanly');
    })();
    return stopping;
  };
  return {
    pluginId: PLUGIN_ID, version: PLUGIN_VERSION, dataDir, configFile, registry, pool, httpHost, panelHost, reloadController,
    get warmPromise() { return warmPromise; },
    health() { return { service: PLUGIN_ID, version: PLUGIN_VERSION, pid: process.pid, httpOrigin: httpHost.origin, uptimeMs: httpHost.startedAt ? Date.now() - httpHost.startedAt : 0, config: readConfig({ env, dataDir }), host: panelHost.health() }; },
    reloadConfig, updateHostConfig, stop,
  };
}

function isEntryPoint() {
  const argv1 = process.argv[1];
  if (!argv1) return false;
  try {
    const script = fs.realpathSync.native(argv1);
    const self = fileURLToPath(import.meta.url);
    return path.resolve(script).toLowerCase() === path.resolve(self).toLowerCase();
  } catch { return false; }
}

async function runCli() {
  const log = defaultLog;
  let runtime;
  let shuttingDown = false;
  const shutdown = (signal) => {
    if (shuttingDown) return;
    shuttingDown = true;
    log('received ' + signal + ', shutting down');
    if (!runtime) { process.exit(0); return; }
    runtime.stop().then(() => { process.exit(0); }).catch((err) => { log('shutdown error: ' + String(err && err.message || err)); process.exit(1); });
  };
  try {
    runtime = await startNativePanelsHost({
      log,
      onSelfExit: (reason) => shutdown(reason),
    });
  } catch (err) { log('fatal startup error: ' + String(err && err.stack || err)); process.exitCode = 1; return; }
  process.once('SIGINT', () => shutdown('SIGINT'));
  process.once('SIGTERM', () => shutdown('SIGTERM'));
  process.once('SIGHUP', () => shutdown('SIGHUP'));
  process.on('uncaughtException', (err) => { log('uncaughtException: ' + String(err && err.stack || err)); shutdown('uncaughtException'); });
  process.on('unhandledRejection', (err) => { log('unhandledRejection: ' + String(err && err.stack || err)); });
}

if (isEntryPoint()) runCli();
