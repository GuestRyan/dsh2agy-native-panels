import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as registry from '../lib/panel-registry.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
function tempDir(t, prefix = 'dsnp-reg-') { const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix)); t.after(() => { try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ } }); return dir; }
function json(relative) { return JSON.parse(fs.readFileSync(path.join(ROOT, relative), 'utf8')); }

test('清单与 sidecar 声明符合插件规范', () => {
  const plugin = json('plugin.json');
  const pkg = json('package.json');
  const sidecar = json('sidecars/native-panels/sidecar.json');
  assert.equal(plugin.name, 'dsh2agy-native-panels');
  assert.equal(plugin.displayName, '原生面板宿主');
  assert.equal(plugin.version, '1.1.0');
  assert.equal(plugin.logo, 'assets/logo.svg');
  const svg = fs.readFileSync(path.join(ROOT, plugin.logo), 'utf8');
  assert.match(svg, /^<svg[\s>]/);
  assert.match(svg, /viewBox="0 0 128 128"/);
  assert.equal(pkg.type, 'module');
  assert.equal(pkg.scripts.test, 'node --test tests/*.test.mjs');
  assert.equal(pkg.dependencies, undefined);
  assert.equal(pkg.devDependencies, undefined);
  assert.match(pkg.engines.node, />=?20/);
  assert.deepEqual(sidecar, {
    command: 'node', args: ['main.mjs'], restart_policy: 'always', has_web_ui: false,
    env: { NODE_USE_ENV_PROXY: '0', AGY_NATIVE_PANELS_VERSION: '1.1.0' },
  });
  assert.ok(fs.existsSync(path.join(ROOT, 'sidecars', 'native-panels', sidecar.args[0])));
});

test('固定三面板定义、顺序、环境变量与资源 URI', () => {
  assert.equal(registry.PLUGIN_VERSION, '1.1.0');
  assert.deepEqual(registry.PANEL_IDS, ['pilot', 'memory', 'whale']);
  const pilot = registry.getRawDefinition('pilot');
  assert.equal(pilot.title, 'Agy-DSH通信');
  assert.equal(pilot.iconPath, '~/.gemini/config/plugins/agy-dsh-pilot/assets/logo.svg');
  assert.equal(pilot.command, 'node');
  assert.deepEqual(pilot.args, ['~/.gemini/config/plugins/agy-dsh-pilot/src/mcp-server.mjs']);
  assert.equal(pilot.resourceUri, 'ui://agy-dsh-pilot/app.html');
  assert.equal(pilot.initTool, 'pilot_open_ui');
  assert.deepEqual(pilot.initArgs, {});
  const memory = registry.getRawDefinition('memory');
  assert.equal(memory.title, '记忆库');
  assert.equal(memory.iconPath, '~/.gemini/config/plugins/dsh2agy-prime-memory/assets/logo.svg');
  assert.equal(memory.command, 'node');
  assert.deepEqual(memory.args, ['~/.gemini/config/plugins/dsh2agy-prime-memory/dist/mcp-server.mjs']);
  assert.deepEqual(memory.env, { PRIME_MEMORY_WAIT_VECTOR_MS: '0' });
  assert.equal(memory.resourceUri, 'ui://prime-memory/app.html');
  assert.equal(memory.initTool, 'memory_open_explorer');
  const whale = registry.getRawDefinition('whale');
  assert.equal(whale.title, '小江挂件');
  assert.equal(whale.iconPath, '~/.gemini/config/plugins/dsh2agy-whale-widget/assets/icon.png');
  assert.equal(whale.command, 'node');
  assert.deepEqual(whale.args, ['~/.gemini/config/plugins/dsh2agy-whale-widget/dist/mcp-server.mjs']);
  assert.deepEqual(whale.env, { WHALE_NO_OVERLAY: '1' });
  // 上游 mcp-server 只认 ui://whale/app.html；请求中的 ui://dsh-whale-widget/app.html 作为兼容别名。
  assert.equal(whale.resourceUri, 'ui://whale/app.html');
  assert.equal(whale.resourceUriFallback, 'ui://dsh-whale-widget/app.html');
  assert.equal(whale.initTool, 'whale_open_widget');
  assert.deepEqual(whale.initArgs, {});
});

test('node 命令解析、数据目录与图标首次缓存和复用', (t) => {
  const dataDir = tempDir(t);
  const fakeEnv = {
    AGY_NATIVE_PANELS_DATA_DIR: dataDir,
    AGY_NATIVE_PANELS_PLUGINS_DIR: tempDir(t, 'dsnp-reg-plugins-'),
    AGY_NATIVE_PANELS_NODE: 'Z:\\custom\\node.exe',
  };
  assert.equal(registry.resolveNodeCommand('node', fakeEnv), 'Z:\\custom\\node.exe');
  assert.equal(registry.resolveNodeCommand('D:\\abs\\node.exe', fakeEnv), 'D:\\abs\\node.exe');
  const panels = registry.listPanels({ env: fakeEnv, dataDir });
  assert.deepEqual(panels.map((p) => p.id), ['pilot', 'memory', 'whale']);
  for (const panel of panels) {
    assert.equal(panel.enabled, true);
    assert.match(panel.icon, /^data:image\//);
    assert.ok(panel.icon.length > 100);
    assert.ok(fs.existsSync(path.join(registry.iconCacheDir(dataDir), panel.id + '.txt')));
  }
  assert.equal(panels[0].iconSource, 'source');
  assert.equal(panels[0].command, 'Z:\\custom\\node.exe');
  assert.equal(panels[1].command, 'Z:\\custom\\node.exe');
  assert.equal(panels[2].command, 'Z:\\custom\\node.exe');
  // 篡改缓存为合法标记样式后再次读取，应来自缓存而不是源文件。
  const marker = 'data:image/svg+xml;base64,' + Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>').toString('base64');
  fs.writeFileSync(path.join(registry.iconCacheDir(dataDir), 'whale.txt'), marker);
  const again = registry.listPanels({ env: fakeEnv, dataDir });
  assert.equal(again[2].iconSource, 'cache');
  assert.equal(again[2].icon, marker);
  assert.equal(registry.acceptedResourceUris(again[2]).includes('ui://dsh-whale-widget/app.html'), true);
  assert.equal(registry.findPanelByResourceUri(again, 'ui://whale/app.html').id, 'whale');
  assert.equal(registry.findPanelByResourceUri(again, 'ui://dsh-whale-widget/app.html').id, 'whale');
  assert.equal(registry.findPanelByResourceUri(again, 'ui://memory/app.html'), null);
});

test('启停配置默认全开、原子写入与损坏回退', (t) => {
  const dataDir = tempDir(t);
  const env = { AGY_NATIVE_PANELS_DATA_DIR: dataDir, AGY_NATIVE_PANELS_PLUGINS_DIR: tempDir(t, 'dsnp-reg-plugins-') };
  assert.equal(registry.pluginDataDir(env), dataDir);
  assert.deepEqual(registry.defaultConfig(), { version: 1, enabled: { pilot: true, memory: true, whale: true }, panels: {}, titlebarReload: true });
  const file = registry.ensureConfigFile({ env, dataDir });
  assert.equal(file, path.join(dataDir, 'config.json'));
  assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).enabled.memory, true);
  registry.writeConfig({ version: 1, enabled: { pilot: true, memory: false, whale: false } }, { env, dataDir });
  assert.deepEqual(registry.readConfig({ env, dataDir }).enabled, { pilot: true, memory: false, whale: false });
  const reg = registry.createRegistry({ env, dataDir });
  assert.deepEqual(reg.enabled().map((p) => p.id), ['pilot']);
  const rev = reg.revision;
  reg.refresh({ enabled: { pilot: false, memory: true, whale: true } });
  assert.equal(reg.revision, rev + 1);
  assert.deepEqual(reg.enabled().map((p) => p.id), ['memory', 'whale']);
  fs.writeFileSync(file, '{not valid json');
  assert.deepEqual(registry.readConfig({ env, dataDir }).enabled, { pilot: true, memory: true, whale: true });
  // 没有残留临时文件。
  assert.deepEqual(fs.readdirSync(dataDir).filter((name) => name.includes('.tmp')), []);
});

function writeManifestPlugin(pluginsDir, dirName, manifest) {
  const dir = path.join(pluginsDir, dirName);
  fs.mkdirSync(path.join(dir, 'art'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'art', 'icon.svg'), '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"><circle cx="8" cy="8" r="6"/></svg>');
  fs.writeFileSync(path.join(dir, 'native-panel.json'), JSON.stringify(manifest));
  return dir;
}
function manifestFor(id, overrides = {}) {
  return {
    schemaVersion: 1,
    id,
    title: 'Panel ' + id,
    icon: 'art/icon.svg',
    order: 50,
    mcp: { command: 'node', args: ['server.mjs'], env: { PANEL_ID: id } },
    panel: { resourceUri: 'ui://' + id + '/app.html', initTool: 'open_' + id, initArgs: { mode: id }, bridgeFile: '~/bridge/' + id + '.json' },
    ...overrides,
  };
}

test('声明清单多目录发现、主目录展开、动态启停、排序与损坏清单容错', (t) => {
  const root = tempDir(t, 'dsnp-discover-');
  const home = path.join(root, 'home');
  const dataDir = path.join(root, 'data');
  const pluginsDir = path.join(home, 'custom-plugins');
  fs.mkdirSync(dataDir, { recursive: true });
  writeManifestPlugin(pluginsDir, 'zeta-dir', manifestFor('zeta'));
  writeManifestPlugin(pluginsDir, 'alpha-dir', manifestFor('alpha'));
  writeManifestPlugin(pluginsDir, 'early-dir', manifestFor('early', { order: 5, mcp: { command: 'node', args: ['~/runner.mjs', '--flag'], env: { PANEL_ID: 'early' } }, panel: { ...manifestFor('early').panel, bridgeFile: '~/bridge/custom.json' } }));
  writeManifestPlugin(pluginsDir, 'disabled-dir', manifestFor('disabled'));
  writeManifestPlugin(pluginsDir, 'antigravity-disabled-dir', manifestFor('antid'));
  writeManifestPlugin(pluginsDir, 'duplicate-dir', manifestFor('zeta'));
  const brokenDir = path.join(pluginsDir, 'broken-dir');
  fs.mkdirSync(brokenDir, { recursive: true });
  fs.writeFileSync(path.join(brokenDir, 'native-panel.json'), '{broken json');
  writeManifestPlugin(pluginsDir, 'wrong-schema-dir', manifestFor('wrong-schema', { schemaVersion: 2 }));
  const agyConfigDir = path.join(home, '.gemini', 'config');
  fs.mkdirSync(agyConfigDir, { recursive: true });
  fs.writeFileSync(path.join(agyConfigDir, 'config.json'), JSON.stringify({ plugins: {
    'antigravity-disabled-dir': { enabled: false },
    'dsh2agy-whale-widget': { enabled: false },
  } }));
  registry.writeConfig({ version: 1, enabled: { pilot: false, zeta: false, disabled: false } }, { env: { USERPROFILE: home }, dataDir });
  const env = { USERPROFILE: home, HOME: home, AGY_NATIVE_PANELS_PLUGINS_DIR: '~/custom-plugins', AGY_NATIVE_PANELS_DATA_DIR: dataDir };
  const warnings = [];
  const panels = registry.listPanels({ env, dataDir, warn: (message) => warnings.push(message) });
  assert.deepEqual(panels.map((panel) => panel.id), ['early', 'pilot', 'memory', 'alpha', 'disabled', 'zeta']);
  assert.equal(panels[0].order, 5);
  assert.equal(panels[0].manifestSource, 'manifest');
  assert.equal(panels[0].bridgeFile, path.join(home, 'bridge', 'custom.json'));
  assert.deepEqual(panels[0].args, [path.join(home, 'runner.mjs'), '--flag']);
  assert.ok(panels[0].icon.startsWith('data:image/svg+xml;base64,'));
  const alpha = panels.find((panel) => panel.id === 'alpha');
  assert.equal(alpha.enabled, true);
  assert.equal(alpha.bridgeFile, path.join(home, 'bridge', 'alpha.json'));
  assert.equal(alpha.args[0], path.join(pluginsDir, 'alpha-dir', 'server.mjs'));
  assert.deepEqual(alpha.initArgs, { mode: 'alpha' });
  assert.equal(panels.find((panel) => panel.id === 'pilot').enabled, false, '原生配置可关闭内建面板');
  assert.equal(panels.some((panel) => panel.id === 'whale'), false, '上游插件配置可关闭内建面板及其后备');
  assert.equal(panels.find((panel) => panel.id === 'disabled').enabled, false, '原生配置可关闭新发现面板');
  assert.equal(panels.find((panel) => panel.id === 'zeta').enabled, false);
  assert.equal(panels.some((panel) => panel.id === 'antid'), false, '上游配置可关闭第三方插件目录');
  assert.equal(panels.some((panel) => panel.id === 'wrong-schema'), false);
  assert.ok(warnings.some((line) => line.includes('ignored invalid native-panel.json') && line.includes('broken-dir')));
  assert.ok(warnings.some((line) => line.includes('ignored native-panel.json in wrong-schema-dir')));
  assert.ok(warnings.some((line) => line.includes('duplicate panel id zeta')));
  assert.equal(panels.filter((panel) => panel.id === 'zeta').length, 1);
  assert.equal(registry.expandHomePath('~/bridge/a.json', env), path.join(home, 'bridge', 'a.json'));
  assert.equal(registry.expandHomePath('~/bridge/a.json', { USERPROFILE: 'Z:\\other' }), path.resolve('Z:\\other', 'bridge', 'a.json'));
});

test('动态面板加入注册表、保留第三方开关，并在移除后重新出现内建后备', (t) => {
  const root = tempDir(t, 'dsnp-dynamic-');
  const home = path.join(root, 'home');
  const pluginsDir = path.join(root, 'plugins');
  const dataDir = path.join(root, 'data');
  fs.mkdirSync(pluginsDir, { recursive: true });
  fs.mkdirSync(dataDir, { recursive: true });
  const env = { USERPROFILE: home, HOME: home, AGY_NATIVE_PANELS_DATA_DIR: dataDir, AGY_NATIVE_PANELS_PLUGINS_DIR: pluginsDir, AGY_NATIVE_PANELS_NODE: process.execPath };
  registry.writeConfig({ version: 1, enabled: { memory: false, future: false } }, { env, dataDir });
  const reg = registry.createRegistry({ env, dataDir });
  assert.deepEqual(reg.enabled().map((panel) => panel.id), ['pilot', 'whale']);
  const dir = writeManifestPlugin(pluginsDir, 'fourth-dir', manifestFor('fourth', { order: 40 }));
  assert.deepEqual(reg.panels().map((panel) => panel.id), ['pilot', 'memory', 'whale', 'fourth']);
  assert.deepEqual(reg.enabled().map((panel) => panel.id), ['pilot', 'whale', 'fourth']);
  assert.equal(reg.get('fourth').enabled, true);
  assert.equal(reg.config().enabled.future, false);
  assert.equal(reg.config().enabled.memory, false);
  registry.writeConfig({ version: 1, enabled: { memory: false, future: false, fourth: false } }, { env, dataDir });
  reg.refresh(registry.readConfig({ env, dataDir }));
  assert.equal(reg.enabled().some((panel) => panel.id === 'fourth'), false);
  assert.deepEqual(reg.enabled().map((panel) => panel.id), ['pilot', 'whale']);
  assert.deepEqual(reg.panels().map((panel) => panel.id), ['pilot', 'memory', 'whale', 'fourth']);
  fs.rmSync(dir, { recursive: true, force: true });
  assert.deepEqual(reg.panels().map((panel) => panel.id), ['pilot', 'memory', 'whale']);
});

test('非 Node 宿主进程路径绝不作为 Node 可执行文件返回', () => {
  const original = Object.getOwnPropertyDescriptor(process, 'execPath');
  Object.defineProperty(process, 'execPath', { ...original, value: 'C:\\Apps\\Antigravity\\Antigravity.exe' });
  try {
    const resolved = registry.resolveNodeCommand('node', { ...process.env, AGY_NATIVE_PANELS_NODE: '' });
    assert.notEqual(resolved, 'C:\\Apps\\Antigravity\\Antigravity.exe');
    assert.match(path.basename(resolved).toLowerCase(), /^node(?:\.exe)?$/);
    assert.equal(registry.resolveNodeCommand('node', { ...process.env, AGY_NATIVE_PANELS_NODE: 'D:\\Portable\\node.exe' }), 'D:\\Portable\\node.exe');
  } finally {
    Object.defineProperty(process, 'execPath', original);
  }
});

test('1.0.0 扩展清单字段（capabilities / integration）与内置迁移 Skill 校验', () => {
  const skillPath = path.join(ROOT, 'skills', 'dsh2agy-migrate', 'SKILL.md');
  assert.ok(fs.existsSync(skillPath), 'built-in migration skill must exist');
  const skillText = fs.readFileSync(skillPath, 'utf8');
  assert.match(skillText, /^---\r?\nname:\s*dsh2agy-migrate\r?\n/);
  for (const stage of ['阶段一：查重与先例评估', '阶段二：可行性与硬约束校验', '阶段三：最小适配层迁移', '阶段四：对接 `native-panels` 并激活验收']) {
    assert.ok(skillText.includes(stage), 'missing stage: ' + stage);
  }
  assert.equal(registry.HOST_INTERFACES.version, '1.1.0');
  assert.ok(registry.SUPPORTED_INTEGRATION_MODES.includes('hybrid'));
  assert.ok(registry.RESERVED_LIFECYCLE_HOOKS.includes('onContextChange'));

  const env = { ...process.env };
  const dataDir = tempDir(null || { after() {} });
  const pluginsDir = tempDir(null || { after() {} });
  const validDir = path.join(pluginsDir, 'ext-panel');
  fs.mkdirSync(validDir, { recursive: true });
  fs.writeFileSync(path.join(validDir, 'native-panel.json'), JSON.stringify({
    schemaVersion: 1,
    id: 'ctx',
    title: '上下文面板',
    order: 50,
    capabilities: ['mcp-app', 'shared-bridge', 'mcp-app'],
    integration: {
      dshPlugin: 'dsh-context',
      mode: 'hybrid',
      minNode: '>=20',
      dataDir: '~/.gemini/antigravity/plugin_data/dsh2agy-context',
      reservedHooks: ['onContextChange', 'onSessionStart'],
    },
    mcp: { command: 'node', args: ['server.mjs'] },
    panel: { resourceUri: 'ui://ctx/app.html', initTool: 'ctx_open' },
  }));
  const warnings = [];
  const discovered = registry.discoverPluginPanels({ env, pluginsDir, log: (msg) => warnings.push(msg) });
  assert.equal(warnings.length, 0);
  const ctx = discovered.definitions.find((item) => item.id === 'ctx');
  assert.ok(ctx);
  assert.deepEqual(ctx.capabilities, ['mcp-app', 'shared-bridge']);
  assert.deepEqual(ctx.integration, {
    dshPlugin: 'dsh-context',
    mode: 'hybrid',
    minNode: '>=20',
    dataDir: '~/.gemini/antigravity/plugin_data/dsh2agy-context',
    reservedHooks: ['onContextChange', 'onSessionStart'],
  });
  const badDir = path.join(pluginsDir, 'bad-ext');
  fs.mkdirSync(badDir, { recursive: true });
  fs.writeFileSync(path.join(badDir, 'native-panel.json'), JSON.stringify({
    schemaVersion: 1,
    id: 'badctx',
    title: '非法模式',
    integration: { mode: 'invalid-mode' },
    mcp: { command: 'node', args: ['server.mjs'] },
    panel: { resourceUri: 'ui://badctx/app.html', initTool: 'bad_open' },
  }));
  const badDiscovered = registry.discoverPluginPanels({ env, pluginsDir, log: (msg) => warnings.push(msg) });
  assert.equal(badDiscovered.definitions.some((item) => item.id === 'badctx'), false);
  assert.ok(warnings.some((msg) => msg.includes('integration.mode')));
  fs.rmSync(dataDir, { recursive: true, force: true });
  fs.rmSync(pluginsDir, { recursive: true, force: true });
});

