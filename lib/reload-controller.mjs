import fs from 'node:fs';
import path from 'node:path';
import { spawn as nodeSpawn, spawnSync as nodeSpawnSync } from 'node:child_process';
import { PLUGIN_ID, pluginDataDir, resolveHomeDir, resolveNodeCommand } from './panel-registry.mjs';
import { atomicWriteFileSync } from './fs-util.mjs';

const VALID_MODES = new Set(['plugins', 'page', 'app']);
const LEADER_FILES = ['overlay-leader.json', 'leader.json'];

const SCRUB_ENV_EXACT = new Set([
  'ELECTRON_RUN_AS_NODE',
  'NODE_OPTIONS',
  'NODE_USE_ENV_PROXY',
  'ANTIGRAVITY_LS_ADDRESS',
  'ANTIGRAVITY_CSRF_TOKEN',
  'ANTIGRAVITY_AGENTAPI_EXE',
  'AGY_POWERTOOLS_VERSION',
]);
const SCRUB_ENV_PREFIXES = [
  'ANTIGRAVITY_SIDECAR_',
  'AGY_RELAUNCH_',
  'AGY_UPDATE_',
  'AGY_ONBOARDING_',
];

export function scrubElectronEnv(baseEnv = process.env) {
  const clean = {};
  if (!baseEnv || typeof baseEnv !== 'object') return clean;
  for (const [key, value] of Object.entries(baseEnv)) {
    if (value === undefined) continue;
    const upper = String(key).toUpperCase();
    if (SCRUB_ENV_EXACT.has(upper)) continue;
    if (SCRUB_ENV_PREFIXES.some((prefix) => upper.startsWith(prefix))) continue;
    clean[key] = value;
  }
  return clean;
}

function defaultIsPidAlive(pid) {
  const num = Number(pid);
  if (!Number.isInteger(num) || num <= 0) return false;
  try {
    process.kill(num, 0);
    return true;
  } catch (err) {
    return err?.code === 'EPERM';
  }
}

export function discoverSidecarLeaderPids(options = {}) {
  const root = options.pluginDataRoot
    ? path.resolve(String(options.pluginDataRoot))
    : path.resolve(options.dataDir || pluginDataDir(options.env || process.env), '..');
  const selfPluginId = options.selfPluginId || PLUGIN_ID;
  const selfPid = options.selfPid === undefined ? process.pid : Number(options.selfPid);
  const nowMs = options.nowMs === undefined ? Date.now() : Number(options.nowMs);
  const isPidAlive = typeof options.isPidAlive === 'function' ? options.isPidAlive : defaultIsPidAlive;
  const results = [];
  const seenPids = new Set();

  let entries = [];
  try {
    entries = fs.readdirSync(root, { withFileTypes: true });
  } catch {
    return results;
  }

  for (const entry of entries) {
    if (!entry || !entry.isDirectory()) continue;
    const pluginId = entry.name;
    if (!pluginId.startsWith('dsh2agy-') || pluginId === selfPluginId) continue;
    for (const fileName of LEADER_FILES) {
      const filePath = path.join(root, pluginId, fileName);
      let raw;
      try {
        if (!fs.existsSync(filePath)) continue;
        raw = JSON.parse(fs.readFileSync(filePath, 'utf8'));
      } catch {
        continue;
      }
      if (!raw || typeof raw !== 'object') continue;
      const pid = Number(raw.pid);
      if (!Number.isInteger(pid) || pid <= 0 || pid === selfPid || seenPids.has(pid)) continue;
      const ttlMs = Number(raw.ttlMs) > 0 ? Number(raw.ttlMs) : 10000;
      const updatedMs = Number(raw.updatedAtMs || raw.updatedAt || 0);
      const alive = Boolean(isPidAlive(pid));
      if (!alive) continue;
      if (updatedMs > 0 && nowMs - updatedMs > Math.max(ttlMs * 3, 60000) && !raw.forceLive) {
        // 即使文件较旧，只要进程仍在且是 dsh2agy-* 目录仍保守跳过以免误杀复用 PID。
        continue;
      }
      seenPids.add(pid);
      results.push({ pluginId, pid, file: fileName });
    }
  }
  return results;
}

export function resolveAntigravityExecutable(options = {}) {
  const env = options.env || process.env;
  const execPath = options.execPath === undefined ? process.execPath : String(options.execPath || '');
  const existsSync = typeof options.existsSync === 'function' ? options.existsSync : fs.existsSync;
  const platform = options.platform || process.platform;

  if (execPath) {
    const base = path.basename(execPath);
    if (/^antigravity(\.exe)?$/i.test(base) && existsSync(execPath)) {
      return execPath;
    }
  }

  const candidates = [];
  if (platform === 'win32') {
    const localAppData = env.LOCALAPPDATA || '';
    if (localAppData) candidates.push(path.join(localAppData, 'Programs', 'antigravity', 'Antigravity.exe'));
    if (env.ProgramFiles) candidates.push(path.join(env.ProgramFiles, 'Antigravity', 'Antigravity.exe'));
  } else if (platform === 'darwin') {
    candidates.push('/Applications/Antigravity.app/Contents/MacOS/Antigravity');
    candidates.push('/Applications/Antigravity.app');
  } else {
    candidates.push('/usr/bin/antigravity', '/usr/local/bin/antigravity');
  }

  for (const candidate of candidates) {
    try {
      if (candidate && existsSync(candidate)) return candidate;
    } catch { /* ignore */ }
  }
  return null;
}

export function buildRestartHelperScript(input, legacyPlatform) {
  const opts = typeof input === 'string'
    ? { executable: input, platform: legacyPlatform || process.platform }
    : (input || {});
  const executable = String(opts.executable || '');
  const platform = opts.platform || process.platform;
  const nodeCmd = String(opts.nodeCmd || 'node');
  const helperPath = opts.helperPath ? String(opts.helperPath) : '';
  const receiptPath = opts.receiptPath ? String(opts.receiptPath) : '';
  const powertoolsLauncherPath = opts.powertoolsLauncherPath ? String(opts.powertoolsLauncherPath) : '';

  const exactList = JSON.stringify([...SCRUB_ENV_EXACT]);
  const prefixList = JSON.stringify(SCRUB_ENV_PREFIXES);

  if (platform === 'win32') {
    return [
      "'use strict';",
      "const fs = require('node:fs');",
      "const path = require('node:path');",
      "const { spawn, spawnSync } = require('node:child_process');",
      'const exe = ' + JSON.stringify(executable) + ';',
      'const nodeCmd = ' + JSON.stringify(nodeCmd) + ';',
      'const helperPath = ' + JSON.stringify(helperPath) + ';',
      'const receiptPath = ' + JSON.stringify(receiptPath) + ';',
      'const powertoolsLauncherPath = ' + JSON.stringify(powertoolsLauncherPath) + ';',
      'const EXACT = new Set(' + exactList + ');',
      'const PREFIXES = ' + prefixList + ';',
      'const sleep = (ms) => new Promise((r) => setTimeout(r, ms));',
      'function writeReceipt(data) {',
      '  if (!receiptPath) return;',
      '  try { fs.mkdirSync(path.dirname(receiptPath), { recursive: true }); fs.writeFileSync(receiptPath, JSON.stringify(data, null, 2) + "\\n", "utf8"); } catch {}',
      '}',
      'function cleanEnv() {',
      '  const out = {};',
      '  for (const [k, v] of Object.entries(process.env)) {',
      '    if (v === undefined) continue;',
      '    const u = String(k).toUpperCase();',
      '    if (EXACT.has(u) || PREFIXES.some((p) => u.startsWith(p))) continue;',
      '    out[k] = v;',
      '  }',
      '  return out;',
      '}',
      '(async () => {',
      '  const startedAt = new Date().toISOString();',
      '  writeReceipt({ ok: false, phase: "starting", executable: exe, startedAt });',
      '  await sleep(350);',
      '  try { spawnSync("taskkill", ["/IM", "Antigravity.exe"], { stdio: "ignore", windowsHide: true }); } catch {}',
      '  let running = true;',
      '  for (let i = 0; i < 16; i++) {',
      '    await sleep(500);',
      '    try {',
      '      const out = spawnSync("tasklist", ["/FI", "IMAGENAME eq Antigravity.exe", "/NH"], { encoding: "utf8", windowsHide: true });',
      '      if (!/Antigravity\\.exe/i.test(String(out.stdout || ""))) { running = false; break; }',
      '    } catch { break; }',
      '  }',
      '  if (running) {',
      '    try { spawnSync("taskkill", ["/IM", "Antigravity.exe", "/F", "/T"], { stdio: "ignore", windowsHide: true }); } catch {}',
      '  }',
      '  await sleep(700);',
      '  const env = cleanEnv();',
      '  let launchMethod = "";',
      '  let ok = false;',
      '  let error = null;',
      '  try {',
      '    if (powertoolsLauncherPath && fs.existsSync(powertoolsLauncherPath)) {',
      '      const res = spawnSync(nodeCmd, [powertoolsLauncherPath], { env, windowsHide: true, timeout: 15000, stdio: "ignore" });',
      '      if (res && res.status === 0) { ok = true; launchMethod = "powertools-launcher"; }',
      '    }',
      '  } catch (err) { error = String(err && err.message || err); }',
      '  if (!ok) {',
      '    try {',
      '      const child = spawn(exe, ["--remote-debugging-port=0"], { cwd: path.dirname(exe), env, detached: true, stdio: "ignore", windowsHide: false });',
      '      child.unref();',
      '      ok = true;',
      '      launchMethod = "direct-exe";',
      '      error = null;',
      '    } catch (err) { error = String(err && err.message || err); }',
      '  }',
      '  writeReceipt({ ok, phase: "done", executable: exe, launchMethod, startedAt, launchedAt: new Date().toISOString(), error });',
      '  if (helperPath) { try { fs.unlinkSync(helperPath); } catch {} }',
      '})();',
    ].join('\n');
  }

  return [
    "'use strict';",
    "const fs = require('node:fs');",
    "const path = require('node:path');",
    "const { spawn, spawnSync } = require('node:child_process');",
    'const exe = ' + JSON.stringify(executable) + ';',
    'const helperPath = ' + JSON.stringify(helperPath) + ';',
    'const receiptPath = ' + JSON.stringify(receiptPath) + ';',
    'const EXACT = new Set(' + exactList + ');',
    'const PREFIXES = ' + prefixList + ';',
    'const sleep = (ms) => new Promise((r) => setTimeout(r, ms));',
    'function writeReceipt(data) {',
    '  if (!receiptPath) return;',
    '  try { fs.mkdirSync(path.dirname(receiptPath), { recursive: true }); fs.writeFileSync(receiptPath, JSON.stringify(data, null, 2) + "\\n", "utf8"); } catch {}',
    '}',
    'function cleanEnv() {',
    '  const out = {};',
    '  for (const [k, v] of Object.entries(process.env)) {',
    '    if (v === undefined) continue;',
    '    const u = String(k).toUpperCase();',
    '    if (EXACT.has(u) || PREFIXES.some((p) => u.startsWith(p))) continue;',
    '    out[k] = v;',
    '  }',
    '  return out;',
    '}',
    '(async () => {',
    '  const startedAt = new Date().toISOString();',
    '  writeReceipt({ ok: false, phase: "starting", executable: exe, startedAt });',
    '  await sleep(350);',
    '  try { spawnSync("pkill", ["-TERM", "-f", exe], { stdio: "ignore" }); } catch {}',
    '  await sleep(1200);',
    '  let ok = false;',
    '  let error = null;',
    '  try {',
    '    const child = spawn(exe, ["--remote-debugging-port=0"], { cwd: path.dirname(exe), env: cleanEnv(), detached: true, stdio: "ignore" });',
    '    child.unref();',
    '    ok = true;',
    '  } catch (err) { error = String(err && err.message || err); }',
    '  writeReceipt({ ok, phase: "done", executable: exe, launchMethod: "direct-exe", startedAt, launchedAt: new Date().toISOString(), error });',
    '  if (helperPath) { try { fs.unlinkSync(helperPath); } catch {} }',
    '})();',
  ].join('\n');
}

function defaultWmiLaunch(commandLine, env) {
  const psCommand = [
    "$si = New-CimInstance -ClassName Win32_ProcessStartup -Property @{ ShowWindow = [uint16]0 } -ClientOnly;",
    "$res = Invoke-CimMethod -ClassName Win32_Process -MethodName Create -Arguments @{ CommandLine = $env:DSNP_RESTART_CMD; ProcessStartupInformation = $si };",
    "if ($res -and $res.ReturnValue -eq 0) { Write-Output ('OK:' + $res.ProcessId); exit 0 } else { Write-Output ('ERR:' + ($res.ReturnValue)); exit 1 }",
  ].join(' ');
  const res = nodeSpawnSync(
    'powershell.exe',
    ['-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-Command', psCommand],
    {
      env: { ...scrubElectronEnv(env), DSNP_RESTART_CMD: commandLine },
      encoding: 'utf8',
      windowsHide: true,
      timeout: 8000,
    },
  );
  if (res && res.status === 0) {
    const m = /OK:(\d+)/.exec(String(res.stdout || ''));
    return { ok: true, pid: m ? Number(m[1]) : null };
  }
  return { ok: false, error: String((res && (res.stdout || res.stderr)) || 'wmi_failed').trim() };
}

export function createReloadController(options = {}) {
  const env = options.env || process.env;
  const dataDir = options.dataDir || pluginDataDir(env);
  const httpHost = options.httpHost || null;
  const panelHost = options.panelHost || null;
  const onRescan = typeof options.onRescan === 'function' ? options.onRescan : null;
  const onSelfExit = typeof options.onSelfExit === 'function' ? options.onSelfExit : null;
  const log = typeof options.log === 'function' ? options.log : (() => {});
  const killImpl = typeof options.killImpl === 'function' ? options.killImpl : (pid, sig) => process.kill(pid, sig);
  const hasCustomSpawn = typeof options.spawnImpl === 'function';
  const spawnImpl = hasCustomSpawn ? options.spawnImpl : nodeSpawn;
  const wmiLaunch = typeof options.wmiLaunch === 'function' ? options.wmiLaunch : defaultWmiLaunch;
  const isPidAlive = typeof options.isPidAlive === 'function' ? options.isPidAlive : defaultIsPidAlive;
  const existsSync = typeof options.existsSync === 'function' ? options.existsSync : fs.existsSync;
  const resolveNode = typeof options.resolveNode === 'function'
    ? options.resolveNode
    : () => resolveNodeCommand('node', env);
  const platform = options.platform || process.platform;
  const nowFn = typeof options.now === 'function' ? options.now : Date.now;
  const throttleMs = options.throttleMs === undefined ? 3000 : Math.max(0, Number(options.throttleMs) || 0);
  const selfExitDelayMs = options.selfExitDelayMs === undefined ? 180 : Math.max(0, Number(options.selfExitDelayMs) || 0);

  let inFlight = false;
  let lastTriggerAt = 0;

  async function reloadPlugins() {
    if (onRescan) {
      try { await onRescan(); } catch (err) { log('reload rescan failed: ' + String(err && err.message || err)); }
    }
    if (httpHost && typeof httpHost.clearHtmlCache === 'function') {
      try { httpHost.clearHtmlCache(); } catch { /* ignore */ }
    }
    const targets = discoverSidecarLeaderPids({
      pluginDataRoot: options.pluginDataRoot || path.resolve(dataDir, '..'),
      selfPluginId: PLUGIN_ID,
      nowMs: nowFn(),
      isPidAlive,
    });
    const restartedSidecars = [];
    for (const target of targets) {
      try {
        killImpl(target.pid, 'SIGTERM');
        restartedSidecars.push({ pluginId: target.pluginId, pid: target.pid, signal: 'SIGTERM' });
      } catch (err) {
        log('could not signal sidecar ' + target.pluginId + ' (' + target.pid + '): ' + String(err && err.message || err));
      }
    }
    const selfRestartScheduled = Boolean(onSelfExit);
    if (onSelfExit) {
      const timer = setTimeout(() => {
        try { onSelfExit('reload-plugins'); } catch (err) { log('self-exit failed: ' + String(err && err.message || err)); }
      }, selfExitDelayMs);
      if (typeof timer.unref === 'function') timer.unref();
    }
    return {
      ok: true,
      mode: 'plugins',
      restartedSidecars,
      selfRestartScheduled,
      message: restartedSidecars.length
        ? '已触发 ' + restartedSidecars.length + ' 个后台服务与宿主热重载'
        : '已触发宿主热重载',
    };
  }

  async function reloadPage() {
    if (panelHost && panelHost.renderer) {
      try { if (typeof panelHost.renderer.closePanels === 'function') await panelHost.renderer.closePanels(); } catch { /* ignore */ }
      await panelHost.renderer.evaluate('window.location.reload()', { awaitPromise: false });
      return { ok: true, mode: 'page', message: '正在刷新界面…' };
    }
    return { ok: false, mode: 'page', error: 'renderer_disconnected', message: '主窗口未连接，无法刷新界面' };
  }

  async function restartApp() {
    const executable = resolveAntigravityExecutable({ env, execPath: options.execPath, existsSync, platform });
    if (!executable) {
      return { ok: false, mode: 'app', error: 'executable_not_found', message: '未找到 Antigravity 可执行文件' };
    }
    const nodeCmd = resolveNode();
    const helperPath = path.join(dataDir, 'restart-helper.cjs');
    const receiptPath = path.join(dataDir, 'last-restart.json');
    const powertoolsLauncherPath = options.powertoolsLauncherPath !== undefined
      ? String(options.powertoolsLauncherPath || '')
      : path.join(resolveHomeDir(env), '.gemini', 'config', 'plugins', 'agy-powertools', 'scripts', 'launch-windows.mjs');
    const helper = buildRestartHelperScript({
      executable,
      platform,
      nodeCmd,
      helperPath,
      receiptPath,
      powertoolsLauncherPath,
    });
    atomicWriteFileSync(helperPath, helper, 'utf8');

    const shouldTryWmi = platform === 'win32' && (typeof options.wmiLaunch === 'function' || !hasCustomSpawn);
    if (shouldTryWmi) {
      const commandLine = '"' + nodeCmd + '" "' + helperPath + '"';
      const wmiRes = wmiLaunch(commandLine, env);
      if (wmiRes && wmiRes.ok) {
        return {
          ok: true,
          mode: 'app',
          executable,
          launchMethod: 'wmi-detached',
          helperPath,
          receiptPath,
          pid: wmiRes.pid ?? null,
          message: '即将重启 Antigravity…',
        };
      }
      log('WMI detached restart launch failed, falling back to spawn: ' + String(wmiRes && wmiRes.error || 'unknown'));
    }

    const child = spawnImpl(nodeCmd, [helperPath], {
      detached: true,
      stdio: 'ignore',
      windowsHide: true,
      env: scrubElectronEnv(env),
    });
    if (child && typeof child.unref === 'function') child.unref();
    return {
      ok: true,
      mode: 'app',
      executable,
      launchMethod: 'spawn-detached',
      helperPath,
      receiptPath,
      message: '即将重启 Antigravity…',
    };
  }

  async function execute(rawMode = 'plugins') {
    const mode = typeof rawMode === 'string' ? rawMode.trim().toLowerCase() : 'plugins';
    if (!VALID_MODES.has(mode)) {
      return { ok: false, error: 'invalid_mode', message: '不支持的重载模式: ' + String(rawMode) };
    }
    const now = nowFn();
    if (inFlight || (throttleMs > 0 && lastTriggerAt > 0 && now - lastTriggerAt < throttleMs)) {
      return { ok: false, error: 'throttled', mode, message: '操作过于频繁，请稍候再试' };
    }
    inFlight = true;
    lastTriggerAt = now;
    try {
      if (mode === 'plugins') return await reloadPlugins();
      if (mode === 'page') return await reloadPage();
      return await restartApp();
    } catch (err) {
      const message = String(err && err.message || err);
      log('reload execute (' + mode + ') failed: ' + message);
      return { ok: false, mode, error: 'reload_failed', message };
    } finally {
      inFlight = false;
    }
  }

  return { execute, reloadPlugins, reloadPage, restartApp };
}
