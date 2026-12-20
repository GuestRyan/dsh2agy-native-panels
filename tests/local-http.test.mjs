import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn as nodeSpawn } from 'node:child_process';
import { McpStdioPool } from '../lib/mcp-stdio-pool.mjs';
import { LocalPanelHttpHost, createSessionToken, tokenMatches, MAX_HTTP_BODY_BYTES } from '../lib/local-http-host.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const fixtureSource = path.join(here, 'fixtures', 'fake-mcp-server.mjs');
const SECRET_MARKER = 'fake-env-secret-mUST-not-leak-9382';

test('回环 HTTP：随机会话令牌、仅本机监听、安全头与原始 HTML 注入', async (context) => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh2agy-fake-http-'));
  const serverFile = path.join(temp, 'fake-mcp-server.mjs');
  const htmlFile = path.join(temp, 'app.html');
  fs.copyFileSync(fixtureSource, serverFile);
  fs.writeFileSync(htmlFile, '<!doctype html><html><head><title>fake-html</title></head><body><main>fake v1 原始页面</main><script>window.__fakeOriginal = 1;</script></body></html>');
  const panel = { id: 'alpha', title: '假面板', enabled: true, command: process.execPath, args: [serverFile, htmlFile], env: { FAKE_SECRET: SECRET_MARKER }, resourceUri: 'ui://fake/app.html', initTool: 'init_panel', initArgs: { seed: 11 } };
  const spawns = [];
  const pool = new McpStdioPool({ panels: [panel], env: { PATH: process.env.PATH }, requestTimeoutMs: 5000, restartBaseMs: 100, spawnImpl: (cmd, args, opts) => { spawns.push(opts); return nodeSpawn(cmd, args, opts); } });
  const httpHost = new LocalPanelHttpHost({ pool, maxBodyBytes: 256, panelWaitMs: 1500 });
  context.after(async () => { await httpHost.stop(); await pool.close({ timeoutMs: 1000 }); fs.rmSync(temp, { recursive: true, force: true }); });
  assert.match(httpHost.token, /^[A-Za-z0-9_-]{43}$/);
  assert.notEqual(createSessionToken(), createSessionToken());
  assert.equal(tokenMatches(httpHost.token, httpHost.token), true);
  assert.equal(tokenMatches('wrong', httpHost.token), false);
  assert.equal(tokenMatches(null, httpHost.token), false);
  assert.throws(() => new LocalPanelHttpHost({ pool, token: 'short' }), /at least 32/);
  assert.throws(() => new LocalPanelHttpHost({ pool, token: 'bad token with spaces and symbols !'.padEnd(40, 'x') }), /unsupported characters/);
  await httpHost.start();
  assert.match(httpHost.origin, /^http:\/\/127\.0\.0\.1:\d+$/);
  assert.ok(httpHost.port > 0);
  const token = httpHost.token;
  assert.ok(httpHost.panelUrl('alpha').startsWith(httpHost.origin + '/panel/alpha?token='));
  const served = [];
  httpHost.on('served', (event) => served.push(event));
  const call = async (pathname, { method = 'GET', token: useToken = false, body, headers = {} } = {}) => {
    const merged = { ...headers };
    let target = pathname;
    if (useToken) target += (target.includes('?') ? '&' : '?') + 'token=' + encodeURIComponent(token);
    if (body !== undefined && !Object.keys(merged).some((k) => k.toLowerCase() === 'content-type')) merged['Content-Type'] = 'application/json';
    const response = await fetch(httpHost.origin + target, { method, headers: merged, body: body === undefined ? undefined : (typeof body === 'string' ? body : JSON.stringify(body)) });
    const text = await response.text();
    let json = null;
    try { json = JSON.parse(text); } catch { /* HTML */ }
    return { response, text, json, status: response.status, headers: response.headers };
  };
  for (const pathname of ['/healthz', '/api/panels', '/panel/alpha', '/api/bridge', '/no/such/route']) {
    const missing = await call(pathname);
    assert.equal(missing.status, 401, pathname + ' without token');
    assert.deepEqual(missing.json, { ok: false, error: 'unauthorized' });
    const wrong = await call(pathname + '?token=' + 'W'.repeat(43));
    assert.equal(wrong.status, 401);
    assert.equal(wrong.text.includes('W'.repeat(20)), false);
    assert.equal(wrong.response.headers.get('cache-control'), 'no-store');
  }
  const failedPost = await call('/api/bridge', { method: 'POST', body: { panelId: 'alpha', method: 'tools/call', params: { name: 'echo', arguments: {} } } });
  assert.equal(failedPost.status, 401);
  assert.equal(spawns.length, 0);

  const health = await call('/healthz', { token: true });
  assert.equal(health.status, 200);
  assert.equal(health.json.ok, true);
  assert.equal(health.json.version, '1.0.0');
  const interfacesRes = await call('/api/interfaces', { token: true });
  assert.equal(interfacesRes.status, 200);
  assert.equal(interfacesRes.json.ok, true);
  assert.equal(interfacesRes.json.version, '1.0.0');
  assert.ok(interfacesRes.json.interfaces.endpoints.some((e) => e.path === '/api/registry/rescan'));
  assert.equal((await call('/api/interfaces')).status, 401);
  assert.equal((await call('/api/registry/rescan', { method: 'POST' })).status, 401);
  assert.equal((await call('/api/registry/rescan', { method: 'POST', token: true })).status, 501);
  assert.equal(health.json.panels.some((item) => item.enabled && item.phase === 'ready' && item.pid > 0), false);
  const panelsBefore = await call('/api/panels', { token: true });
  assert.equal(panelsBefore.status, 200);
  assert.equal(panelsBefore.json.panels.length, 1);
  assert.equal(panelsBefore.json.panels[0].id, 'alpha');
  assert.equal(panelsBefore.json.panels[0].title, '假面板');
  assert.equal(panelsBefore.json.panels[0].enabled, true);
  for (const forbiddenKey of ['command', 'args', 'env', 'token', 'stderrTail', 'html']) assert.equal(Object.hasOwn(panelsBefore.json.panels[0], forbiddenKey), false);
  assert.equal(panelsBefore.text.includes(token), false);
  assert.equal(panelsBefore.text.includes(SECRET_MARKER), false);
  await pool.prewarm('alpha');
  const healthAfter = await call('/healthz', { token: true });
  assert.equal(healthAfter.json.ok, true);
  assert.equal(healthAfter.json.panels.length, 1);
  assert.equal(healthAfter.json.panels[0].ready, true);
  assert.equal(healthAfter.text.includes(token), false);
  assert.equal(healthAfter.text.includes(SECRET_MARKER), false);
  assert.equal(spawns.length, 1);
  const pid = healthAfter.json.panels[0].pid;
  assert.ok(pid > 0);

  const page = await call('/panel/alpha?token=' + encodeURIComponent(token));
  assert.equal(page.status, 200);
  assert.equal(page.headers.get('content-type'), 'text/html; charset=utf-8');
  for (const [name, value] of [['cache-control', 'no-store'], ['x-content-type-options', 'nosniff'], ['referrer-policy', 'no-referrer'], ['cross-origin-resource-policy', 'same-origin']]) assert.equal(page.headers.get(name), value, name);
  assert.equal(page.headers.get('x-frame-options'), null);
  assert.match(page.headers.get('content-security-policy'), /frame-ancestors 'self' http:\/\/127\.0\.0\.1:\* http:\/\/localhost:\* http:\/\/\[::1\]:\*/);
  assert.ok(page.text.includes('<main>fake v1 原始页面</main><script>window.__fakeOriginal = 1;</script>'));
  assert.equal(page.text.split('name="dsh-native-panel-host"').length - 1, 1);
  assert.equal(page.text.split('id="dsh-native-theme"').length - 1, 1);
  assert.equal(page.text.split('id="dsh-native-host-bootstrap"').length - 1, 1);
  assert.ok(page.text.indexOf('dsh-native-theme') < page.text.indexOf('</head>'));
  assert.ok(page.text.includes('--color-background-primary'));
  assert.ok(page.text.includes('__DSH_NATIVE_PANELS_HOST__'));
  assert.equal(page.text.includes(token), false);
  assert.equal(page.text.includes(SECRET_MARKER), false);
  assert.equal(served.length, 1);
  assert.equal(served[0].panelId, 'alpha');
  assert.equal(served[0].bytes > 100, true);
  const pageAgain = await call('/panel/alpha', { headers: {} , token: false }).catch(() => null);
  if (pageAgain) assert.equal(pageAgain.status, 401);
  const headerOnly = await call('/panel/alpha', { headers: { 'x-dsh-native-panels-token': token } });
  assert.equal(headerOnly.status, 401, '认证只接受 token 查询参数');
  assert.equal(headerOnly.text.includes(token), false);
  const viaQueryAgain = await call('/panel/alpha', { token: true });
  assert.equal(viaQueryAgain.status, 200);
  assert.equal(viaQueryAgain.text.split('name="dsh-native-panel-host"').length - 1, 1);

  const unknownPanel = await call('/panel/nope?token=' + token);
  assert.equal(unknownPanel.status, 404);
  assert.match(unknownPanel.headers.get('content-type'), /text\/html/);
  assert.ok(unknownPanel.text.includes('未知面板'));
  assert.equal((await call('/api/panels/nope/status', { token: true })).status, 404);
  assert.deepEqual((await call('/no/such/route', { token: true })).json, { ok: false, error: 'not_found' });
  assert.equal((await call('/healthz', { method: 'POST', token: true })).status, 405);
  assert.equal((await call('/panel/alpha?token=' + token, { method: 'POST' })).status, 405);
  assert.equal((await call('/api/bridge', { method: 'GET', token: true })).status, 405);

  const status = await call('/api/panels/alpha/status', { token: true });
  assert.equal(status.status, 200);
  assert.equal(status.json.panel.ready, true);
  assert.equal(status.json.panel.pid, pid);
});

test('本地桥接：工具与资源转发、刷新、参数校验、载荷限制及停用/恢复', async (context) => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh2agy-fake-http-bridge-'));
  const serverFile = path.join(temp, 'fake-mcp-server.mjs');
  const htmlFile = path.join(temp, 'app.html');
  fs.copyFileSync(fixtureSource, serverFile);
  fs.writeFileSync(htmlFile, '<!doctype html><html><head></head><body><p>bridge v1</p></body></html>');
  const panel = { id: 'alpha', title: '假面板', enabled: true, command: process.execPath, args: [serverFile, htmlFile], env: {}, resourceUri: 'ui://fake/app.html', initTool: 'init_panel', initArgs: { seed: 3 } };
  const spawns = [];
  const pool = new McpStdioPool({ panels: [panel], env: {}, requestTimeoutMs: 5000, restartBaseMs: 100, spawnImpl: (cmd, args, opts) => { spawns.push(Date.now()); return nodeSpawn(cmd, args, opts); } });
  const httpHost = new LocalPanelHttpHost({ pool, maxBodyBytes: 512, panelWaitMs: 2000 });
  context.after(async () => { await httpHost.stop(); await pool.close({ timeoutMs: 1000 }); fs.rmSync(temp, { recursive: true, force: true }); });
  await httpHost.start();
  const token = httpHost.token;
  const refreshedEvents = [];
  httpHost.on('refreshed', (event) => refreshedEvents.push(event));
  const api = async (pathname, payload, method = 'POST') => {
    const target = pathname + (pathname.includes('?') ? '&' : '?') + 'token=' + encodeURIComponent(token);
    const response = await fetch(httpHost.origin + target, {
      method,
      headers: { 'Content-Type': 'application/json' },
      body: method === 'GET' || method === 'HEAD' || payload === undefined ? undefined : (typeof payload === 'string' ? payload : JSON.stringify(payload)),
    });
    const text = await response.text();
    let json = null; try { json = JSON.parse(text); } catch { /* non-JSON */ }
    return { status: response.status, text, json, headers: response.headers };
  };
  const bridge = (body) => api('/api/bridge', body);
  assert.equal(spawns.length, 0);
  const warm = await api('/api/bridge', { panelId: 'alpha', method: 'tools/call', params: { name: 'echo', arguments: { warm: true } } });
  assert.equal(warm.status, 200);
  assert.equal(warm.json.ok, true);
  assert.equal(warm.json.panelId, 'alpha');
  assert.equal(warm.json.method, 'tools/call');
  assert.equal(warm.json.result.structuredContent.args.warm, true);
  assert.equal(warm.text.includes(token), false);
  assert.equal(spawns.length, 1);
  const pid = warm.json.result.structuredContent.pid;
  assert.ok(pid > 0);
  const echo = await bridge({ panelId: 'alpha', method: 'tools/call', params: { name: 'echo', arguments: { text: '小江' } } });
  assert.equal(echo.status, 200);
  assert.deepEqual(echo.json.result.structuredContent.args, { text: '小江' });
  assert.equal(echo.json.result.structuredContent.pid, pid);
  const read = await bridge({ panelId: 'alpha', method: 'resources/read', params: { uri: 'ui://fake/app.html' } });
  assert.equal(read.status, 200);
  assert.ok(read.json.result.contents[0].text.includes('bridge v1'));
  const list = await bridge({ panelId: 'alpha', method: 'tools/list', params: {} });
  assert.equal(list.status, 200);
  assert.ok(list.json.result.tools.some((t) => t.name === 'echo'));
  assert.equal(spawns.length, 1);

  for (const bad of [null, [], 12, '"text"', '{broken']) {
    const invalid = await bridge(bad);
    assert.equal(invalid.status, 400);
    assert.equal(invalid.json.error, 'invalid_json');
  }
  assert.equal((await bridge({})).json.error, 'invalid_panel');
  assert.equal((await bridge({ panelId: 'alpha', method: 'initialize', params: {} })).json.error, 'unsupported_method');
  assert.equal((await bridge({ panelId: 'alpha', method: 'tools/call', params: { arguments: {} } })).json.error, 'invalid_params');
  assert.equal((await bridge({ panelId: 'alpha', method: 'resources/read', params: {} })).json.error, 'invalid_params');
  assert.equal((await bridge({ panelId: '', method: 'tools/call', params: { name: 'echo' } })).json.error, 'invalid_panel');
  assert.equal((await bridge({ panelId: 'nope', method: 'tools/call', params: { name: 'echo' } })).status, 404);
  const unknownTool = await bridge({ panelId: 'alpha', method: 'tools/call', params: { name: 'not_a_tool', arguments: {} } });
  assert.equal(unknownTool.status, 502);
  assert.equal(unknownTool.json.error, 'mcp_call_failed');
  const tooBig = await bridge(JSON.stringify({ padding: 'x'.repeat(700) }));
  assert.equal(tooBig.status, 413);
  assert.equal(tooBig.json.error, 'payload_too_large');
  assert.equal((await callRefresh({ padding: 'x'.repeat(700) })).status, 413);
  assert.equal(spawns.length, 1);

  async function callRefresh(payload, pathname = '/api/panels/alpha/refresh') { return api(pathname, payload); }
  const refreshed = await callRefresh({ forceHtml: true });
  assert.equal(refreshed.status, 200);
  assert.deepEqual({ ...refreshed.json, snapshotAt: typeof refreshed.json.snapshotAt }, { ok: true, panelId: 'alpha', htmlChanged: true, snapshotAt: 'number', phase: 'ready' });
  assert.equal(spawns.length, 2);
  assert.deepEqual(refreshedEvents.at(-1), { panelId: 'alpha', htmlChanged: true });
  const warmRefresh = await callRefresh({});
  assert.equal(warmRefresh.status, 200);
  assert.equal(warmRefresh.json.htmlChanged, false);
  assert.equal(spawns.length, 2);
  assert.deepEqual(refreshedEvents.at(-1), { panelId: 'alpha', htmlChanged: false });
  assert.equal((await callRefresh({}, '/api/panels/nope/refresh')).status, 404);
  assert.equal((await api('/api/panels/alpha/refresh', {}, 'GET')).status, 405);

  pool.updatePanels([{ ...panel, enabled: false }]);
  const disabledPage = await fetch(httpHost.panelUrl('alpha'));
  assert.equal(disabledPage.status, 409);
  assert.ok((await disabledPage.text()).includes('停用'));
  const disabledInfo = await api('/api/panels/alpha/status', undefined, 'GET');
  assert.equal(disabledInfo.json.panel.enabled, false);
  assert.equal((await bridge({ panelId: 'alpha', method: 'tools/call', params: { name: 'echo', arguments: {} } })).status, 409);
  assert.equal((await callRefresh({ forceHtml: true })).status, 409);
  assert.equal(pool.openPanelData('alpha'), null);
  pool.updatePanels([panel]);
  const recovered = await api('/api/bridge', { panelId: 'alpha', method: 'tools/call', params: { name: 'echo', arguments: { enabledAgain: true } } });
  assert.equal(recovered.status, 200);
  assert.deepEqual(recovered.json.result.structuredContent.args, { enabledAgain: true });
  assert.ok(recovered.json.result.structuredContent.pid !== pid);
  const recoveredPage = await fetch(httpHost.panelUrl('alpha'));
  assert.equal(recoveredPage.status, 200);
  const recoveredHtml = await recoveredPage.text();
  assert.ok(recoveredHtml.includes('bridge v1'));
  assert.ok(recoveredHtml.includes('dsh-native-panel-host'));
  assert.equal(recoveredHtml.includes(token), false);

  await httpHost.stop();
  await assert.rejects(() => fetch(httpHost.origin + '/healthz?token=' + token));
  await httpHost.stop();
});
