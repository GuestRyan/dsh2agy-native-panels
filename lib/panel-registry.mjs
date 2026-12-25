import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { atomicWriteJsonSync, atomicWriteFileSync } from './fs-util.mjs';
import { SUPPORTED_PANEL_MOODS, PANEL_STYLE_SPEC_VERSION, resolvePanelMood } from './panel-style-spec.mjs';

export const PLUGIN_VERSION = '1.1.0';
export const PLUGIN_ID = 'dsh2agy-native-panels';
export const PANEL_IDS = Object.freeze(['pilot', 'memory', 'whale']);
export const SUPPORTED_INTEGRATION_MODES = Object.freeze(['shared-http', 'stdio', 'hybrid', 'widget-overlay', 'mcp-only']);
export const RESERVED_LIFECYCLE_HOOKS = Object.freeze([
  'onContextChange',
  'onQuotaReset',
  'onSessionStart',
  'onThemeChange',
  'onCostTick',
  'onBranchChange',
]);
export const HOST_INTERFACES = Object.freeze({
  version: PLUGIN_VERSION,
  manifestSchemaVersion: 1,
  endpoints: Object.freeze([
    { method: 'GET', path: '/healthz', status: 'active', summary: '宿主与进程池健康检查' },
    { method: 'GET', path: '/api/panels', status: 'active', summary: '列出已发现面板及公开状态' },
    { method: 'GET', path: '/api/panels/:id/status', status: 'active', summary: '查询单个面板状态' },
    { method: 'GET', path: '/api/panels/:id/snapshot', status: 'active', summary: '读取面板当前预热快照供内建分屏设置桥水合' },
    { method: 'POST', path: '/api/panels/:id/refresh', status: 'active', summary: '刷新单个面板快照/HTML' },
    { method: 'POST', path: '/api/bridge', status: 'active', summary: '转发 MCP App JSON-RPC 调用' },
    { method: 'GET', path: '/panel/:id', status: 'active', summary: '提供注入宿主桥脚本的回环 HTML iframe' },
    { method: 'GET', path: '/api/interfaces', status: 'active', summary: '返回宿主可用接口、集成模式与预留钩子' },
    { method: 'POST', path: '/api/registry/rescan', status: 'active', summary: '立即重扫插件目录并热更新注册表' },
    { method: 'POST', path: '/api/reload', status: 'active', summary: '热重载插件侧车、刷新页面或重启 Antigravity' },
    { method: 'GET', path: '/api/config', status: 'active', summary: '读取宿主配置（含 titlebarReload 开关）' },
    { method: 'PUT', path: '/api/config', status: 'active', summary: '更新宿主配置（含 titlebarReload 开关）并立即热生效' },
    { method: 'GET', path: '/host/settings', status: 'active', summary: '宿主内建原生面板设置界面（TCB_Style_S1）' },
  ]),
  modes: SUPPORTED_INTEGRATION_MODES,
  reservedHooks: RESERVED_LIFECYCLE_HOOKS,
  reservedEndpoints: Object.freeze([
    { method: 'POST', path: '/api/events/:hook', status: 'reserved', summary: '预留生命周期事件广播入口（上下文/配额/会话/主题/成本/分支）' },
  ]),
});
const MODULE_DIR = path.dirname(fileURLToPath(import.meta.url));
const PLUGIN_ROOT = path.resolve(MODULE_DIR, '..');
const DEFAULT_DATA_SUBPATH = ['.gemini', 'antigravity', 'plugin_data', PLUGIN_ID];
const DEFAULT_ORDER = 100;
const SAFE_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/;
const UNSAFE_KEYS = new Set(['__proto__', 'prototype', 'constructor']);
const BUILTIN_DIR_IDS = Object.freeze({ 'agy-dsh-pilot': 'pilot', 'dsh2agy-prime-memory': 'memory', 'dsh2agy-whale-widget': 'whale' });
const BRIDGE_SUBPATH = ['.gemini', 'antigravity', 'plugin_data'];

const DEFINITIONS = [
  {
    id: 'pilot',
    title: 'Agy-DSH通信',
    pluginDirName: 'agy-dsh-pilot',
    iconPath: '~/.gemini/config/plugins/agy-dsh-pilot/assets/logo.svg',
    iconFallback: 'icons/pilot.svg',
    command: 'node',
    nodeCommand: true,
    args: ['~/.gemini/config/plugins/agy-dsh-pilot/src/mcp-server.mjs'],
    env: {},
    resourceUri: 'ui://agy-dsh-pilot/app.html',
    resourceUriFallback: null,
    initTool: 'pilot_open_ui',
    initArgs: {},
    bridgeFile: '~/.gemini/antigravity/plugin_data/agy-dsh-pilot/native-bridge.json',
    order: 10,
    mood: 'indigo',
    styleSpec: 'tcb-style-s1',
    manifestSource: 'builtin',
  },
  {
    id: 'memory',
    title: '记忆库',
    pluginDirName: 'dsh2agy-prime-memory',
    iconPath: '~/.gemini/config/plugins/dsh2agy-prime-memory/assets/logo.svg',
    iconFallback: 'icons/memory.svg',
    command: 'node',
    nodeCommand: true,
    args: ['~/.gemini/config/plugins/dsh2agy-prime-memory/dist/mcp-server.mjs'],
    env: { PRIME_MEMORY_WAIT_VECTOR_MS: '0' },
    resourceUri: 'ui://prime-memory/app.html',
    resourceUriFallback: null,
    initTool: 'memory_open_explorer',
    initArgs: {},
    bridgeFile: '~/.gemini/antigravity/plugin_data/dsh2agy-prime-memory/native-bridge.json',
    order: 20,
    mood: 'emerald',
    styleSpec: 'tcb-style-s1',
    manifestSource: 'builtin',
  },
  {
    id: 'whale',
    title: '小江挂件',
    pluginDirName: 'dsh2agy-whale-widget',
    iconPath: '~/.gemini/config/plugins/dsh2agy-whale-widget/assets/icon.png',
    iconFallback: 'icons/whale.png',
    command: 'node',
    nodeCommand: true,
    args: ['~/.gemini/config/plugins/dsh2agy-whale-widget/dist/mcp-server.mjs'],
    env: { WHALE_NO_OVERLAY: '1' },
    // 上游 MCP Server 仅接受 ui://whale/app.html；另一个 URI 作为兼容别名登记。
    resourceUri: 'ui://whale/app.html',
    resourceUriFallback: 'ui://dsh-whale-widget/app.html',
    initTool: 'whale_open_widget',
    initArgs: {},
    bridgeFile: '~/.gemini/antigravity/plugin_data/dsh2agy-whale-widget/native-bridge.json',
    order: 30,
    mood: 'blue',
    styleSpec: 'tcb-style-s1',
    manifestSource: 'builtin',
  },
];

function isPlainObject(value) {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value));
}

function isNodeAlias(command) {
  return typeof command === 'string' && ['node', 'node.exe'].includes(command.trim().toLowerCase());
}

function defaultWarning(message) {
  try { console.warn('[dsh2agy-native-panels] ' + message); } catch { /* 日志失败不影响发现流程 */ }
}

function warningLogger(options) {
  if (typeof options.log === 'function') return options.log;
  if (typeof options.warn === 'function') return options.warn;
  return defaultWarning;
}

export function resolveHomeDir(env = process.env) {
  return env.USERPROFILE || env.HOME || env.HOMEDRIVE && env.HOMEPATH && path.join(env.HOMEDRIVE, env.HOMEPATH) || os.homedir();
}

// 展开清单和配置中以 ~/ 或 ~\ 开头的路径，避免将当前用户目录写入仓库文件。
export function expandHomePath(value, env = process.env) {
  if (typeof value !== 'string' || !value) return value;
  if (value === '~') return resolveHomeDir(env);
  if (value.startsWith('~/') || value.startsWith('~\\')) return path.join(resolveHomeDir(env), value.slice(2));
  return value;
}

// 测试或便携部署可设置 AGY_NATIVE_PANELS_DATA_DIR；生产默认沿用 Antigravity 官方插件数据目录。
export function pluginDataDir(env = process.env) {
  if (env.AGY_NATIVE_PANELS_DATA_DIR) return path.resolve(expandHomePath(env.AGY_NATIVE_PANELS_DATA_DIR, env));
  return path.join(resolveHomeDir(env), ...DEFAULT_DATA_SUBPATH);
}

export function configFilePath(dataDir = pluginDataDir()) {
  return path.join(dataDir, 'config.json');
}

export function leaderFilePath(dataDir = pluginDataDir()) {
  return path.join(dataDir, 'leader.json');
}

export function iconCacheDir(dataDir = pluginDataDir()) {
  return path.join(dataDir, 'icon-cache');
}

export function defaultConfig() {
  return { version: 1, enabled: { pilot: true, memory: true, whale: true }, panels: {}, titlebarReload: true };
}

export function normalizeConfig(raw) {
  const base = defaultConfig();
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return base;
  const src = raw.enabled && typeof raw.enabled === 'object' ? raw.enabled : {};
  for (const [id, value] of Object.entries(src)) {
    if (UNSAFE_KEYS.has(id) || !id) continue;
    if (typeof value === 'boolean') base.enabled[id] = value;
    else if (value && typeof value === 'object' && typeof value.enabled === 'boolean') base.enabled[id] = value.enabled;
  }
  if (raw.panels && typeof raw.panels === 'object' && !Array.isArray(raw.panels)) base.panels = { ...raw.panels };
  if (typeof raw.titlebarReload === 'boolean') base.titlebarReload = raw.titlebarReload;
  if (Number.isFinite(raw.version)) base.version = raw.version;
  return base;
}

export function readConfig(options = {}) {
  const env = options.env || process.env;
  const dataDir = options.dataDir || pluginDataDir(env);
  const file = options.configPath || configFilePath(dataDir);
  try {
    return normalizeConfig(JSON.parse(fs.readFileSync(file, 'utf8')));
  } catch (err) {
    if (err && err.code !== 'ENOENT') {
      // 配置被写坏时沿用全开默认值，不阻断宿主启动；下次保存会覆盖为合法 JSON。
      return defaultConfig();
    }
    return defaultConfig();
  }
}

export function writeConfig(config, options = {}) {
  const env = options.env || process.env;
  const dataDir = options.dataDir || pluginDataDir(env);
  const file = options.configPath || configFilePath(dataDir);
  const normalized = normalizeConfig(config);
  atomicWriteJsonSync(file, normalized);
  return normalized;
}

export function ensureConfigFile(options = {}) {
  const env = options.env || process.env;
  const dataDir = options.dataDir || pluginDataDir(env);
  const file = options.configPath || configFilePath(dataDir);
  if (!fs.existsSync(file)) {
    try { writeConfig(defaultConfig(), { ...options, dataDir, env }); } catch { /* 只读磁盘时继续使用内存默认配置 */ }
  }
  return file;
}

const ICON_MIME = { '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.webp': 'image/webp', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg' };

function fallbackIconDataUri() {
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"><rect width="16" height="16" rx="4" fill="#2F71E3"/><rect x="4" y="4" width="8" height="8" rx="2" fill="none" stroke="#fff" stroke-width="1.4"/></svg>';
  return 'data:image/svg+xml;base64,' + Buffer.from(svg).toString('base64');
}

function iconStatSignature(file) {
  if (!file) return null;
  try { const stat = fs.statSync(file); return stat.isFile() ? stat.mtimeMs + ':' + stat.size : null; } catch { return null; }
}

function encodeIcon(file) {
  const ext = path.extname(file).toLowerCase();
  const mime = ICON_MIME[ext];
  if (!mime) return null;
  const stat = fs.statSync(file);
  if (!stat.isFile() || stat.size === 0 || stat.size > 4 * 1024 * 1024) return null;
  return 'data:' + mime + ';base64,' + fs.readFileSync(file).toString('base64');
}

export function loadPanelIcon(def, options = {}) {
  const env = options.env || process.env;
  const dataDir = options.dataDir || pluginDataDir(env);
  const cacheDir = iconCacheDir(dataDir);
  const cacheFile = path.join(cacheDir, def.id + '.txt');
  const metaFile = path.join(cacheDir, def.id + '.meta.json');
  let cached = null;
  try {
    const value = fs.readFileSync(cacheFile, 'utf8').trim();
    if (value.startsWith('data:image/')) cached = value;
  } catch { /* 尚未缓存 */ }
  const expandedIconPath = def.iconPath ? expandHomePath(def.iconPath, env) : null;
  const candidates = [expandedIconPath, def.iconFallback ? path.join(PLUGIN_ROOT, 'assets', def.iconFallback) : null].filter(Boolean);
  if (cached) {
    let meta = null;
    try { meta = JSON.parse(fs.readFileSync(metaFile, 'utf8')); } catch { /* 旧版缓存没有元数据 */ }
    // 旧版纯文本缓存继续可用；新版元数据匹配当前源时才直接复用，图标源变化后及时更新。
    if (!meta || (meta.source === candidates[0] && meta.signature === iconStatSignature(candidates[0]))) return { icon: cached, iconSource: 'cache' };
  }
  for (const candidate of candidates) {
    try {
      const signature = iconStatSignature(candidate);
      const encoded = encodeIcon(candidate);
      if (!encoded) continue;
      try {
        atomicWriteFileSync(cacheFile, encoded);
        atomicWriteJsonSync(metaFile, { source: candidate, signature });
      } catch { /* 缓存目录只读时仍可显示 */ }
      return { icon: encoded, iconSource: candidate === expandedIconPath ? 'source' : 'fallback' };
    } catch { /* 尝试下一个后备图标 */ }
  }
  if (cached) return { icon: cached, iconSource: 'cache' };
  return { icon: fallbackIconDataUri(), iconSource: 'builtin' };
}

function pathOnPathEnv(env, windows) {
  const raw = env.PATH ?? env.Path ?? env.path;
  if (typeof raw !== 'string' || !raw) return [];
  return raw.split(path.delimiter).map((part) => part.trim().replace(/^"|"$/g, '')).filter(Boolean);
}

function isUsableNodeExecutable(file) {
  if (!file) return false;
  try { return fs.statSync(file).isFile(); } catch { return false; }
}

export function resolveNodeCommand(command, env = process.env) {
  if (!isNodeAlias(command)) return command;
  const configured = env.AGY_NATIVE_PANELS_NODE;
  if (typeof configured === 'string' && configured.trim()) return configured;
  const execBase = path.basename(process.execPath || '').toLowerCase();
  if (execBase === 'node.exe' || execBase === 'node') return process.execPath;
  const windows = process.platform === 'win32';
  const candidates = [];
  if (windows) {
    candidates.push('C:\\Program Files\\nodejs\\node.exe');
    for (const key of ['ProgramFiles', 'PROGRAMFILES', 'ProgramW6432', 'ProgramFiles(x86)']) {
      if (env[key]) candidates.push(path.join(env[key], 'nodejs', 'node.exe'));
    }
  } else {
    candidates.push('/usr/local/bin/node', '/usr/bin/node', '/opt/homebrew/bin/node', '/opt/local/bin/node');
  }
  for (const dir of pathOnPathEnv(env, windows)) candidates.push(path.join(dir, windows ? 'node.exe' : 'node'));
  const seen = new Set();
  for (const candidate of candidates) {
    const key = windows ? candidate.toLowerCase() : candidate;
    if (seen.has(key)) continue;
    seen.add(key);
    if (isUsableNodeExecutable(candidate)) return candidate;
  }
  return windows ? 'node.exe' : 'node';
}

export function getRawDefinition(id) {
  const def = DEFINITIONS.find((item) => item.id === id);
  if (!def) throw new Error('Unknown panel: ' + id);
  return def;
}

function readAntigravityPluginsConfig(env) {
  const file = path.join(resolveHomeDir(env), '.gemini', 'config', 'config.json');
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
    return isPlainObject(parsed) && isPlainObject(parsed.plugins) ? parsed.plugins : {};
  } catch { return {}; }
}

function resolveManifestPath(value, pluginDir, env) {
  const expanded = expandHomePath(value, env);
  return path.isAbsolute(expanded) ? expanded : path.resolve(pluginDir, expanded);
}

function parseManifest(manifest, pluginDir, env) {
  if (!isPlainObject(manifest)) throw new Error('root must be an object');
  if (manifest.schemaVersion !== 1) throw new Error('schemaVersion must be 1');
  if (typeof manifest.id !== 'string' || !manifest.id.trim()) throw new Error('id is required');
  const id = manifest.id.trim();
  if (!SAFE_ID.test(id)) throw new Error('id contains unsupported characters');
  if (typeof manifest.title !== 'string' || !manifest.title.trim()) throw new Error('title is required');
  const title = manifest.title.trim();
  const mcp = manifest.mcp;
  const panel = manifest.panel;
  if (!isPlainObject(mcp)) throw new Error('mcp must be an object');
  if (typeof mcp.command !== 'string' || !mcp.command.trim()) throw new Error('mcp.command is required');
  if (!Array.isArray(mcp.args) || mcp.args.some((arg) => typeof arg !== 'string')) throw new Error('mcp.args must be an array of strings');
  if (mcp.env !== undefined && !isPlainObject(mcp.env)) throw new Error('mcp.env must be an object');
  if (!isPlainObject(panel)) throw new Error('panel must be an object');
  if (typeof panel.resourceUri !== 'string' || !panel.resourceUri.trim()) throw new Error('panel.resourceUri is required');
  if (typeof panel.initTool !== 'string' || !panel.initTool.trim()) throw new Error('panel.initTool is required');
  if (panel.resourceUriFallback !== undefined && panel.resourceUriFallback !== null && (typeof panel.resourceUriFallback !== 'string' || !panel.resourceUriFallback.trim())) throw new Error('panel.resourceUriFallback must be a non-empty string or null');
  if (panel.initArgs !== undefined && !isPlainObject(panel.initArgs)) throw new Error('panel.initArgs must be an object');
  if (panel.bridgeFile !== undefined && panel.bridgeFile !== null && (typeof panel.bridgeFile !== 'string' || !panel.bridgeFile.trim())) throw new Error('panel.bridgeFile must be a non-empty string or null');
  if (panel.mood !== undefined && panel.mood !== null) {
    if (typeof panel.mood !== 'string' || !SUPPORTED_PANEL_MOODS.includes(panel.mood.trim().toLowerCase())) {
      throw new Error('panel.mood must be one of: ' + SUPPORTED_PANEL_MOODS.join(', '));
    }
  }
  if (panel.styleSpec !== undefined && panel.styleSpec !== null && (typeof panel.styleSpec !== 'string' || !panel.styleSpec.trim())) {
    throw new Error('panel.styleSpec must be a non-empty string or null');
  }
  if (manifest.icon !== undefined && (typeof manifest.icon !== 'string' || !manifest.icon.trim())) throw new Error('icon must be a non-empty string');
  if (manifest.order !== undefined && (typeof manifest.order !== 'number' || !Number.isFinite(manifest.order))) throw new Error('order must be a finite number');
  let capabilities = [];
  if (manifest.capabilities !== undefined) {
    if (!Array.isArray(manifest.capabilities) || manifest.capabilities.some((item) => typeof item !== 'string' || !item.trim())) {
      throw new Error('capabilities must be an array of non-empty strings');
    }
    capabilities = [...new Set(manifest.capabilities.map((item) => item.trim()))];
  }
  let integration = null;
  if (manifest.integration !== undefined && manifest.integration !== null) {
    if (!isPlainObject(manifest.integration)) throw new Error('integration must be an object or null');
    const rawInt = manifest.integration;
    if (rawInt.dshPlugin !== undefined && rawInt.dshPlugin !== null && (typeof rawInt.dshPlugin !== 'string' || !rawInt.dshPlugin.trim())) {
      throw new Error('integration.dshPlugin must be a non-empty string or null');
    }
    if (rawInt.mode !== undefined && (typeof rawInt.mode !== 'string' || !SUPPORTED_INTEGRATION_MODES.includes(rawInt.mode.trim()))) {
      throw new Error('integration.mode must be one of: ' + SUPPORTED_INTEGRATION_MODES.join(', '));
    }
    if (rawInt.minNode !== undefined && rawInt.minNode !== null && (typeof rawInt.minNode !== 'string' || !rawInt.minNode.trim())) {
      throw new Error('integration.minNode must be a non-empty string or null');
    }
    if (rawInt.dataDir !== undefined && rawInt.dataDir !== null && (typeof rawInt.dataDir !== 'string' || !rawInt.dataDir.trim())) {
      throw new Error('integration.dataDir must be a non-empty string or null');
    }
    if (rawInt.reservedHooks !== undefined) {
      if (!Array.isArray(rawInt.reservedHooks) || rawInt.reservedHooks.some((item) => typeof item !== 'string' || !item.trim())) {
        throw new Error('integration.reservedHooks must be an array of non-empty strings');
      }
    }
    integration = {
      dshPlugin: rawInt.dshPlugin ? rawInt.dshPlugin.trim() : null,
      mode: rawInt.mode ? rawInt.mode.trim() : (panel.bridgeFile ? 'hybrid' : 'stdio'),
      minNode: rawInt.minNode ? rawInt.minNode.trim() : null,
      dataDir: rawInt.dataDir ? rawInt.dataDir.trim() : null,
      reservedHooks: rawInt.reservedHooks ? [...new Set(rawInt.reservedHooks.map((item) => item.trim()))] : [],
    };
  }
  const envValues = {};
  for (const [key, value] of Object.entries(mcp.env || {})) {
    if (typeof value !== 'string') throw new Error('mcp.env.' + key + ' must be a string');
    envValues[key] = value;
  }
  const rawCommand = mcp.command.trim();
  const nodeCommand = isNodeAlias(rawCommand);
  let command = expandHomePath(rawCommand, env);
  if (!nodeCommand && !path.isAbsolute(command) && (/[\\/]/.test(command) || command.startsWith('.'))) command = path.resolve(pluginDir, command);
  const args = mcp.args.map((rawArg, index) => {
    const expanded = expandHomePath(rawArg, env);
    if (path.isAbsolute(expanded) || expanded.startsWith('-')) return expanded;
    if (index === 0 || /[\\/]/.test(expanded) || /\.(?:[cm]?js|json|py|sh|ps1)$/i.test(expanded)) return path.resolve(pluginDir, expanded);
    return expanded;
  });
  const iconPath = manifest.icon ? resolveManifestPath(manifest.icon.trim(), pluginDir, env) : null;
  const bridgeFile = panel.bridgeFile ? resolveManifestPath(panel.bridgeFile.trim(), pluginDir, env) : null;
  return {
    id,
    title,
    iconPath,
    iconFallback: null,
    command,
    nodeCommand,
    args,
    env: envValues,
    cwd: pluginDir,
    resourceUri: panel.resourceUri.trim(),
    resourceUriFallback: panel.resourceUriFallback ? panel.resourceUriFallback.trim() : null,
    initTool: panel.initTool.trim(),
    initArgs: panel.initArgs ? { ...panel.initArgs } : {},
    bridgeFile,
    order: manifest.order === undefined ? DEFAULT_ORDER : manifest.order,
    mood: resolvePanelMood(id, panel.mood),
    styleSpec: panel.styleSpec ? panel.styleSpec.trim() : PANEL_STYLE_SPEC_VERSION,
    manifestSource: 'manifest',
    capabilities,
    integration,
  };
}

export function discoverPluginPanels(options = {}) {
  const env = options.env || process.env;
  const warn = warningLogger(options);
  const pluginsDirRaw = options.pluginsDir || env.AGY_NATIVE_PANELS_PLUGINS_DIR || path.join(resolveHomeDir(env), '.gemini', 'config', 'plugins');
  const pluginsDir = path.resolve(expandHomePath(pluginsDirRaw, env));
  const definitions = [];
  const suppressedIds = new Set();
  const claimed = new Map();
  const antigravityPlugins = readAntigravityPluginsConfig(env);
  const errors = [];
  // 上游 config.json 可能禁用尚未安装目录的内建插件，后备定义也必须一并停用。
  for (const [dirName, entry] of Object.entries(antigravityPlugins)) {
    const builtinId = BUILTIN_DIR_IDS[dirName];
    if (builtinId && entry && entry.enabled === false) suppressedIds.add(builtinId);
  }
  let dirs = [];
  try {
    dirs = fs.readdirSync(pluginsDir, { withFileTypes: true }).filter((entry) => entry.isDirectory()).map((entry) => entry.name).sort();
  } catch { return { pluginsDir, definitions, suppressedIds, errors }; }
  for (const dirName of dirs) {
    const builtinId = BUILTIN_DIR_IDS[dirName];
    if (antigravityPlugins[dirName] && antigravityPlugins[dirName].enabled === false) continue;
    const pluginDir = path.join(pluginsDir, dirName);
    const manifestFile = path.join(pluginDir, 'native-panel.json');
    if (!fs.existsSync(manifestFile)) continue;
    if (builtinId) suppressedIds.add(builtinId);
    let manifest;
    try { manifest = JSON.parse(fs.readFileSync(manifestFile, 'utf8').replace(/^\uFEFF/, '')); }
    catch (err) {
      const message = 'ignored invalid native-panel.json in ' + dirName + ': ' + String(err && err.message || err);
      errors.push(message); warn(message); continue;
    }
    let def;
    try { def = parseManifest(manifest, pluginDir, env); }
    catch (err) {
      const message = 'ignored native-panel.json in ' + dirName + ': ' + String(err && err.message || err);
      errors.push(message); warn(message); continue;
    }
    if (claimed.has(def.id)) {
      const message = 'ignored duplicate panel id ' + def.id + ' from ' + dirName + ' (already declared by ' + claimed.get(def.id) + ')';
      errors.push(message); warn(message); continue;
    }
    claimed.set(def.id, dirName);
    definitions.push(def);
  }
  return { pluginsDir, definitions, suppressedIds, errors };
}

function resolveBuiltinArgs(def, env = process.env) {
  const expanded = def.args.map((arg) => expandHomePath(arg, env));
  if (def.manifestSource !== 'builtin' || !def.pluginDirName) return expanded;
  if (expanded[0] && fs.existsSync(expanded[0])) return expanded;
  const pluginDir = path.join(resolveHomeDir(env), '.gemini', 'config', 'plugins', def.pluginDirName);
  const mcpConfigPath = path.join(pluginDir, 'mcp_config.json');
  try {
    const parsed = JSON.parse(fs.readFileSync(mcpConfigPath, 'utf8').replace(/^\uFEFF/, ''));
    const servers = isPlainObject(parsed?.mcpServers) ? Object.values(parsed.mcpServers) : [];
    for (const srv of servers) {
      if (!Array.isArray(srv?.args) || srv.args.length === 0) continue;
      if (srv.args.some((item) => typeof item !== 'string')) continue;
      return srv.args.map((item) => expandHomePath(item.replaceAll('${PLUGIN_ROOT}', pluginDir), env));
    }
  } catch { /* 插件目录不存在或配置不可读时保留默认展开参数 */ }
  return expanded;
}

function iconCacheKey(def, env = process.env) {
  const expandedIconPath = def.iconPath ? expandHomePath(def.iconPath, env) : '';
  return def.id + '|' + expandedIconPath + '|' + (def.iconFallback || '') + '|' + (iconStatSignature(expandedIconPath) || '');
}

export function listPanels(options = {}) {
  const env = options.env || process.env;
  const dataDir = options.dataDir || pluginDataDir(env);
  const config = options.config || readConfig({ env, dataDir });
  let cache = options._iconCache;
  if (!cache) cache = new Map();
  const discovered = discoverPluginPanels({ ...options, env });
  const byId = new Map();
  for (const def of discovered.definitions) byId.set(def.id, def);
  const fallbackAllowed = options.disableBuiltinFallback !== true && env.AGY_NATIVE_PANELS_DISABLE_FALLBACK !== '1';
  if (fallbackAllowed) {
    for (const def of DEFINITIONS) {
      if (byId.has(def.id) || discovered.suppressedIds.has(def.id)) continue;
      byId.set(def.id, def);
    }
  }
  const defs = [...byId.values()].sort((a, b) => {
    const orderA = Number.isFinite(a.order) ? a.order : DEFAULT_ORDER;
    const orderB = Number.isFinite(b.order) ? b.order : DEFAULT_ORDER;
    return orderA - orderB || a.id.localeCompare(b.id);
  });
  return defs.map((def) => {
    const cacheKey = iconCacheKey(def, env);
    let loaded = cache.get(cacheKey);
    if (!loaded) {
      loaded = loadPanelIcon(def, { env, dataDir });
      cache.set(cacheKey, loaded);
    }
    const nodeAlias = def.nodeCommand === true || isNodeAlias(def.command);
    const enabledValue = config && config.enabled ? config.enabled[def.id] : undefined;
    return {
      id: def.id,
      title: def.title,
      icon: loaded.icon,
      iconSource: loaded.iconSource,
      command: nodeAlias ? resolveNodeCommand(def.command, env) : def.command,
      args: resolveBuiltinArgs(def, env),
      env: { ...def.env },
      resourceUri: def.resourceUri,
      resourceUriFallback: def.resourceUriFallback || null,
      initTool: def.initTool,
      initArgs: { ...def.initArgs },
      enabled: typeof enabledValue === 'boolean' ? enabledValue : true,
      bridgeFile: def.bridgeFile ? expandHomePath(def.bridgeFile, env) : null,
      cwd: def.cwd || null,
      order: Number.isFinite(def.order) ? def.order : DEFAULT_ORDER,
      mood: resolvePanelMood(def.id, def.mood),
      styleSpec: def.styleSpec || PANEL_STYLE_SPEC_VERSION,
      manifestSource: def.manifestSource || 'builtin',
      capabilities: Array.isArray(def.capabilities) ? [...def.capabilities] : [],
      integration: def.integration ? { ...def.integration, reservedHooks: [...(def.integration.reservedHooks || [])] } : null,
    };
  });
}

export function acceptedResourceUris(panel) {
  return [panel.resourceUri, panel.resourceUriFallback].filter(Boolean);
}

export function findPanelByResourceUri(panels, uri) {
  if (!uri || typeof uri !== 'string') return null;
  return panels.find((panel) => acceptedResourceUris(panel).includes(uri)) || null;
}

export function createRegistry(options = {}) {
  const env = options.env || process.env;
  const dataDir = options.dataDir || pluginDataDir(env);
  const iconCache = new Map();
  let config = options.config ? normalizeConfig(options.config) : readConfig({ env, dataDir });
  let revision = 1;
  function all() {
    const panels = listPanels({ ...options, env, dataDir, config, _iconCache: iconCache });
    // 新发现的第三方面板默认启用，并加入当前注册表的配置结构；显式停用值保持不变。
    for (const panel of panels) {
      if (typeof config.enabled[panel.id] !== 'boolean') config.enabled[panel.id] = true;
    }
    return panels;
  }
  return {
    env,
    dataDir,
    get revision() { return revision; },
    config() { all(); return normalizeConfig(config); },
    panels() { return all(); },
    get(id) { return all().find((panel) => panel.id === id) || null; },
    enabled() { return all().filter((panel) => panel.enabled); },
    refresh(nextConfig) {
      config = normalizeConfig(nextConfig);
      revision += 1;
      return all();
    },
  };
}
