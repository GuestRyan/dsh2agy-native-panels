import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {
  APP_PROTOCOL_VERSION, HOST_INFO, HOST_CAPABILITIES,
  buildHostContext, buildThemeCss, buildBootstrapScript, injectHostIntoHtml,
  UiHostBridge,
} from '../lib/ui-protocol.mjs';
import { buildRendererBootstrapScript, buildRendererHealthScript, rendererCss } from '../lib/renderer-client.mjs';

const TOKEN = 'fixture-page-token-0123456789abcdefghij';

function fixtureBridge(overrides = {}) {
  const posted = [];
  const calls = [];
  const raws = [];
  const opened = [];
  const states = [];
  const bridge = new UiHostBridge({
    panel: { id: 'pilot', title: 'Agy-DSH通信', resourceUri: 'ui://agy-dsh-pilot/app.html' },
    requestTool: async (name, args) => { calls.push({ name, args }); return { content: [{ type: 'text', text: 'ok' }], structuredContent: { ok: true, name, args } }; },
    rawForwarder: async (method, params) => { raws.push({ method, params }); return { ok: true, method }; },
    postToApp: (msg) => posted.push(msg),
    openExternal: async (url) => { opened.push(url); },
    onState: (value) => states.push(value),
    ...overrides,
  });
  return { bridge, posted, calls, raws, opened, states };
}

test('HTML 注入仅一次并保留原始文档内容', () => {
  const original = '<!doctype html><html><head><meta charset="utf-8"><title>T</title></head><body><div id="app">原始</div><script>window.originalRan=1</script></body></html>';
  const injected = injectHostIntoHtml(original);
  assert.equal(injected.indexOf('name="dsh-native-panel-host"') > 0, true);
  assert.equal(injected.split('name="dsh-native-panel-host"').length - 1, 1);
  assert.equal(injected.split('id="dsh-native-theme"').length - 1, 1);
  assert.equal(injected.split('id="dsh-native-host-bootstrap"').length - 1, 1);
  assert.ok(injected.indexOf('dsh-native-theme') < injected.indexOf('</head>'));
  assert.ok(injected.includes('<div id="app">原始</div><script>window.originalRan=1</script>'));
  assert.ok(injected.includes('--color-background-primary'));
  assert.equal(injectHostIntoHtml(injected), injected);
  assert.equal(injectHostIntoHtml(''), '');
  const bare = injectHostIntoHtml('<body><p>x</p></body>');
  assert.ok(bare.startsWith('<head><meta name="dsh-native-panel-host"'));
  assert.ok(bare.endsWith('<body><p>x</p></body>'));
  const fragment = injectHostIntoHtml('<div>无头片断</div>');
  assert.ok(fragment.startsWith('<meta name="dsh-native-panel-host"'));
  assert.ok(fragment.endsWith('<div>无头片断</div>'));
});

test('宿主上下文与主题变量一致并由父页面消息更新', () => {
  const context = buildHostContext();
  assert.equal(context.theme, 'dark');
  assert.equal(context.displayMode, 'inline');
  assert.deepEqual(context.availableDisplayModes, ['inline']);
  assert.ok(context.styles.variables['--color-background-primary']);
  assert.ok(context.styles.variables['--color-text-primary']);
  assert.ok(buildThemeCss(context).includes(':root'));
  const listeners = new Map();
  const sandbox = { window: null, console };
  const fakeDocument = { documentElement: { style: { setProperty: (name, value) => { sandbox.property = { name, value }; } } } };
  sandbox.document = fakeDocument;
  sandbox.window = {
    parent: { postMessage: (payload, target) => { sandbox.reply = { payload, target }; } },
    addEventListener: (name, fn) => listeners.set(name, fn),
    document: fakeDocument,
  };
  vm.runInNewContext(buildBootstrapScript(context), sandbox);
  assert.equal(sandbox.window.__DSH_NATIVE_PANELS_HOST__.name, 'dsh2agy-native-panels');
  assert.equal(Object.isFrozen(sandbox.window.__DSH_NATIVE_PANELS_HOST__), true);
  assert.equal(typeof listeners.get('message'), 'function');
  assert.equal(sandbox.window.__DSH_NATIVE_PANELS_HOST__.context.theme, 'dark');
  sandbox.property = undefined;
  listeners.get('message')({ source: {}, data: { type: 'dsh-native-panels:host-context', hostContext: { theme: 'light', styles: { variables: { '--primary': '#123456' } } } } });
  assert.equal(sandbox.property, undefined);
  assert.equal(sandbox.window.__DSH_NATIVE_PANELS_HOST__.context.theme, 'dark');
  listeners.get('message')({ source: sandbox.window.parent, data: { type: 'dsh-native-panels:host-context', hostContext: { theme: 'light', styles: { variables: { '--color-background-primary': '#123456' } } } } });
  assert.equal(sandbox.property.name, '--color-background-primary');
  assert.equal(sandbox.property.value, '#123456');
  assert.equal(sandbox.window.__DSH_NATIVE_PANELS_HOST__.context.theme, 'light');
  assert.equal(Object.isFrozen(sandbox.window.__DSH_NATIVE_PANELS_HOST__), true);
});

test('ui/initialize 回显协议、hostCapabilities 与 tool-result 延迟水合', async () => {
  const { bridge, posted } = fixtureBridge();
  const initResult = { content: [{ type: 'text', text: 'ready' }], structuredContent: { ok: true, version: 1 } };
  assert.equal(bridge.notifyToolResult(initResult), false);
  assert.deepEqual(posted, []);
  const init = await bridge.handleMessage({ jsonrpc: '2.0', id: 1, method: 'ui/initialize', params: { protocolVersion: '2026-01-26', appInfo: { name: 'pilot-app', version: '1.0.0' }, appCapabilities: {} } });
  assert.equal(init.id, 1);
  assert.equal(init.result.protocolVersion, APP_PROTOCOL_VERSION);
  assert.deepEqual(init.result.hostInfo, HOST_INFO);
  assert.deepEqual(init.result.hostCapabilities, HOST_CAPABILITIES);
  assert.equal(init.result.hostCapabilities.openLinks !== undefined, true);
  assert.equal(init.result.hostContext.theme, 'dark');
  assert.equal(init.result.hostContext.displayMode, 'inline');
  assert.equal(init.result.hostContext.styles.variables['--font-sans'] !== undefined, true);
  assert.deepEqual(posted, []);
  assert.equal(await bridge.handleMessage({ jsonrpc: '2.0', method: 'ui/notifications/initialized' }), null);
  assert.equal(posted.length, 1);
  assert.equal(posted[0].method, 'ui/notifications/tool-result');
  assert.deepEqual(posted[0].params, initResult);
  const later = { content: [{ type: 'text', text: 'later' }], structuredContent: { tab: 'recent' } };
  assert.equal(bridge.notifyToolResult(later), true);
  assert.equal(posted.length, 2);
  assert.deepEqual(posted[1].params, later);
  assert.deepEqual(bridge.snapshot(), { connected: true, initialized: true, hasToolResult: true, handled: 2, appName: 'pilot-app' });
  const fallback = fixtureBridge().bridge.buildInitResult({}, 7);
  assert.equal(fallback.id, 7);
  assert.equal(fallback.result.protocolVersion, APP_PROTOCOL_VERSION);
});

test('tools/call 转发参数，异常映射为 CallToolResult isError', async () => {
  const { bridge, calls } = fixtureBridge();
  const before = await bridge.handleMessage({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'pilot_app_state', arguments: { action: 'load' } } });
  assert.equal(before.error.code, -32002);
  assert.equal(calls.length, 0);
  await bridge.handleMessage({ jsonrpc: '2.0', id: 3, method: 'ui/initialize', params: {} });
  const bad = await bridge.handleMessage({ jsonrpc: '2.0', id: 4, method: 'tools/call', params: { arguments: {} } });
  assert.equal(bad.error.code, -32602);
  const ok = await bridge.handleMessage({ jsonrpc: '2.0', id: 5, method: 'tools/call', params: { name: 'whale_http_bridge', arguments: { method: 'GET', url: '/dsh-whale/widget-core.js' } } });
  assert.deepEqual(ok.result.structuredContent, { ok: true, name: 'whale_http_bridge', args: { method: 'GET', url: '/dsh-whale/widget-core.js' } });
  assert.deepEqual(calls, [{ name: 'whale_http_bridge', args: { method: 'GET', url: '/dsh-whale/widget-core.js' } }]);
  const missingArgs = await bridge.handleMessage({ jsonrpc: '2.0', id: 6, method: 'tools/call', params: { name: 'ping_tool' } });
  assert.deepEqual(missingArgs.result.structuredContent, { ok: true, name: 'ping_tool', args: {} });
  const failing = fixtureBridge({ requestTool: async () => { throw new Error('sidecar offline'); } }).bridge;
  await failing.handleMessage({ jsonrpc: '2.0', id: 7, method: 'ui/initialize', params: {} });
  const failed = await failing.handleMessage({ jsonrpc: '2.0', id: 8, method: 'tools/call', params: { name: 'any' } });
  assert.equal(failed.error, undefined);
  assert.equal(failed.result.isError, true);
  assert.ok(failed.result.content[0].text.includes('sidecar offline'));
});

test('resources/read、tools/list 等原始方法转发并规范错误', async () => {
  const { bridge, raws } = fixtureBridge();
  const denied = await bridge.handleMessage({ jsonrpc: '2.0', id: 1, method: 'resources/read', params: { uri: 'ui://prime-memory/app.html' } });
  assert.equal(denied.error.code, -32002);
  await bridge.handleMessage({ jsonrpc: '2.0', id: 2, method: 'ui/initialize', params: {} });
  for (const method of ['tools/list', 'resources/list', 'resources/templates/list', 'resources/read']) {
    const params = method === 'resources/read' ? { uri: 'ui://prime-memory/app.html' } : {};
    const response = await bridge.handleMessage({ jsonrpc: '2.0', id: 3, method, params });
    assert.deepEqual(response.result, { ok: true, method });
    assert.deepEqual(raws.at(-1), { method, params });
  }
  const ping = await bridge.handleMessage({ jsonrpc: '2.0', id: 4, method: 'ping' });
  assert.deepEqual(ping.result, {});
  assert.equal(raws.length, 4);
  const broken = fixtureBridge({ rawForwarder: async () => { throw new Error('upstream refused'); } }).bridge;
  await broken.handleMessage({ jsonrpc: '2.0', id: 5, method: 'ui/initialize', params: {} });
  const failed = await broken.handleMessage({ jsonrpc: '2.0', id: 6, method: 'tools/list' });
  assert.equal(failed.error.code, -32603);
  assert.ok(failed.error.message.includes('upstream refused'));
});

test('UI 辅助请求：外链限制、显示模式、视图状态、下载与 teardown', async () => {
  const { bridge, opened, states } = fixtureBridge();
  await bridge.handleMessage({ jsonrpc: '2.0', id: 1, method: 'ui/initialize', params: {} });
  for (const url of ['javascript:alert(1)', 'file:///C:/secret', 'data:text/html,hi', '', null]) {
    const bad = await bridge.handleMessage({ jsonrpc: '2.0', id: 2, method: 'ui/open-link', params: { url } });
    assert.equal(bad.error.code, -32602);
  }
  assert.deepEqual(opened, []);
  const link = await bridge.handleMessage({ jsonrpc: '2.0', id: 3, method: 'ui/open-link', params: { url: 'https://example.test/docs' } });
  assert.deepEqual(link.result, {});
  assert.deepEqual(opened, ['https://example.test/docs']);
  const mode = await bridge.handleMessage({ jsonrpc: '2.0', id: 4, method: 'ui/request-display-mode', params: { mode: 'fullscreen' } });
  assert.deepEqual(mode.result, { mode: 'inline' });
  const viewState = { tab: 'overview', filters: ['a'] };
  const setState = await bridge.handleMessage({ jsonrpc: '2.0', id: 5, method: 'ui/set-view-state', params: { state: viewState } });
  assert.deepEqual(setState.result, {});
  assert.deepEqual(bridge.viewState, viewState);
  assert.deepEqual(states, [{ viewState }]);
  const download = await bridge.handleMessage({ jsonrpc: '2.0', id: 6, method: 'ui/download-file', params: { path: 'x' } });
  assert.equal(download.result.isError, true);
  assert.equal(download.error, undefined);
  for (const method of ['ui/message', 'ui/update-model-context']) {
    const unsupported = await bridge.handleMessage({ jsonrpc: '2.0', id: 7, method, params: {} });
    assert.equal(unsupported.error.code, -32601);
  }
  const unknown = await bridge.handleMessage({ jsonrpc: '2.0', id: 8, method: 'ui/never-seen', params: {} });
  assert.equal(unknown.error.code, -32601);
  const teardown = await bridge.handleMessage({ jsonrpc: '2.0', id: 9, method: 'ui/resource-teardown' });
  assert.deepEqual(teardown.result, {});
  assert.equal(bridge.connected, false);
  const afterClose = await bridge.handleMessage({ jsonrpc: '2.0', id: 10, method: 'tools/list' });
  assert.equal(afterClose.error.code, -32002);
  const errorLink = fixtureBridge({ openExternal: async () => { throw new Error('shell failed'); } }).bridge;
  const failure = await errorLink.handleMessage({ jsonrpc: '2.0', id: 11, method: 'ui/open-link', params: { url: 'http://127.0.0.1:9000' } });
  assert.equal(failure.error.code, -32603);
});

test('通知不产生响应帧，未知通知与非法消息被忽略', async () => {
  const { bridge, posted } = fixtureBridge();
  for (const msg of [null, undefined, 'text', 5, {}, { method: 42 }, { jsonrpc: '2.0', method: 'unknown/notification' }]) {
    assert.equal(await bridge.handleMessage(msg), null);
  }
  assert.equal(bridge.handled, 0);
  bridge.notifyToolResult({ content: [], structuredContent: { warmer: true } });
  assert.equal(await bridge.handleMessage({ jsonrpc: '2.0', method: 'ui/notifications/initialized' }), null);
  assert.equal(posted.length, 1);
  assert.equal(await bridge.handleMessage({ jsonrpc: '2.0', method: 'ui/size-change', params: { width: 640, height: 480 } }), null);
  assert.deepEqual(bridge.size, { width: 640, height: 480 });
  assert.equal(await bridge.handleMessage({ jsonrpc: '2.0', method: 'ui/notifications/size-changed', params: { width: '320', height: 200 } }), null);
  assert.deepEqual(bridge.size, { width: 320, height: 200 });
  await bridge.handleMessage({ jsonrpc: '2.0', method: 'ui/notifications/tool-input', params: {} });
  assert.equal(bridge.handled, 4);
  const raw = await bridge.handleMessage({ jsonrpc: '2.0', method: 'tools/list' });
  assert.equal(raw, null);
  assert.equal(bridge.handled, 4);
  assert.equal(posted.length, 1);
});

test('渲染器注入脚本与健康探针语法有效，绑定 iframe 与回环基址', () => {
  const options = {
    version: '1.1.0', protocolVersion: APP_PROTOCOL_VERSION, topInset: 44, httpOrigin: 'http://127.0.0.1:43123', pageToken: TOKEN,
    panels: [{ id: 'pilot', title: 'Agy-DSH通信', icon: 'data:image/svg+xml;base64,PHN2Zy8+' }, { id: 'memory', title: '记忆库', icon: 'data:image/svg+xml;base64,PHN2Zy8+' }, { id: 'whale', title: '小江挂件', icon: 'data:image/png;base64,iVBORw0KGgo=' }],
  };
  const script = buildRendererBootstrapScript(options);
  assert.equal(typeof script, 'string');
  assert.doesNotThrow(() => new Function(script));
  assert.ok(script.includes('__dshNativePanels'));
  assert.ok(script.includes('__dshNativePanelsReport'));
  assert.ok(script.includes('window.__dshNativePanelsReport(JSON.stringify(payload))'), 'Chrome Runtime.addBinding 只接受字符串参数');
  assert.ok(script.includes('mode:result.created ? "create" : (wasHidden ? "switch-back" : "switch")'), '首次创建、已显示切换与隐藏后切回分别记录');
  assert.ok(script.includes('http://127.0.0.1:43123'));
  assert.ok(script.includes(TOKEN));
  assert.ok(script.includes('sidebar-navigation-items'));
  assert.ok(script.includes('agy-management-trigger'));
  assert.ok(script.includes('plugin-nav-items'));
  assert.ok(script.includes('iframe'));
  assert.ok(!/\b(require|import)\s*\(/.test(script));
  const reset = buildRendererBootstrapScript({ ...options, forceReset: true });
  assert.doesNotThrow(() => new Function(reset));
  assert.ok(reset.includes('forceReset'));
  assert.doesNotThrow(() => new Function(buildRendererHealthScript()));
  assert.ok(buildRendererHealthScript().includes('__dshNativePanels'));
  const css = rendererCss();
  assert.ok(css.includes('dsnp-overlay'));
  assert.ok(css.includes('z-index:20'));
  assert.ok(css.includes('height:32px'));
  const emptyScript = buildRendererBootstrapScript({ ...options, panels: [] });
  assert.doesNotThrow(() => new Function(emptyScript));
  assert.ok(emptyScript.includes('/host/settings?token='), '空面板列表仍须注入内建宿主设置入口');
  assert.throws(() => buildRendererBootstrapScript({ ...options, httpOrigin: 'file:///C:/tmp' }), /httpOrigin/i);
});
