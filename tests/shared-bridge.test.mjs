import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { spawn as nodeSpawn } from 'node:child_process';
import { McpStdioPool, DEFAULT_SHARED_BRIDGE_WAIT_MS } from '../lib/mcp-stdio-pool.mjs';
import { startNativePanelsHost } from '../sidecars/native-panels/main.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const fixtureServer = path.join(here, 'fixtures', 'fake-mcp-server.mjs');
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitFor(check, timeoutMs = 5000, label = 'condition') {
  const deadline = Date.now() + timeoutMs;
  let last;
  while (Date.now() < deadline) {
    try { last = await check(); if (last) return last; } catch (error) { last = error; }
    await sleep(30);
  }
  throw new Error('Timed out waiting for ' + label + ': ' + (last instanceof Error ? last.message : JSON.stringify(last)));
}

function processAlive(pid) {
  if (!pid) return false;
  try { process.kill(pid, 0); return true; } catch { return false; }
}

function makeToken() { return crypto.randomBytes(24).toString('hex'); }

// Loopback HTTP MCP bridge fixture. It deliberately embeds its bearer token in error payloads
// and rendered HTML so the pool's redaction can be verified with real transport traffic.
class FakeSharedBridge {
  constructor(file, logHtml) {
    this.file = file;
    this.logHtml = Array.isArray(logHtml) ? logHtml : [];
    this.token = makeToken();
    this.pid = process.pid;
    this.id = 0;
    this.seq = 0;
    this.healthHits = 0;
    this.unauthorizedHits = 0;
    this.rpcMethods = [];
    this.toolCalls = [];
    this.server = null;
    this.port = 0;
  }
  get origin() { return 'http://127.0.0.1:' + this.port; }
  async start() {
    const server = http.createServer((req, res) => this.#handle(req, res));
    await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
    this.server = server;
    this.port = server.address().port;
    fs.writeFileSync(this.file, JSON.stringify({ url: this.origin, token: this.token, pid: this.pid }));
  }
  async stop() {
    const server = this.server;
    this.server = null;
    if (!server) return;
    await new Promise((resolve) => { server.close(resolve); server.closeAllConnections(); });
  }
  async restart() {
    await this.stop();
    this.token = makeToken();
    await this.start();
  }
  #json(res, status, body) {
    res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' });
    res.end(JSON.stringify(body));
  }
  #handle(req, res) {
    if (req.headers.authorization !== 'Bearer ' + this.token) {
      this.unauthorizedHits += 1;
      this.#json(res, 401, { ok: false, error: 'unauthorized' });
      return;
    }
    if (req.method === 'GET' && req.url === '/health') {
      this.healthHits += 1;
      this.#json(res, 200, { ok: true, pid: this.pid, bridge: 'fixture' });
      return;
    }
    if (req.method !== 'POST' || req.url !== '/rpc') return this.#json(res, 404, { ok: false });
    const chunks = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', () => {
      let msg;
      try { msg = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { return this.#json(res, 400, { ok: false }); }
      this.rpcMethods.push(msg.method);
      if (msg.id === undefined || msg.id === null) { res.writeHead(202); res.end(); return; }
      try { this.#rpc(res, msg); } catch (error) { this.#json(res, 500, { ok: false, error: error.message }); }
    });
  }
  #reply(res, id, result) { this.#json(res, 200, { jsonrpc: '2.0', id, result }); }
  #rpc(res, msg) {
    const { id, method, params = {} } = msg;
    if (method === 'initialize') return this.#reply(res, id, { protocolVersion: '2024-11-05', serverInfo: { name: 'fake-shared', version: '1.0.0' }, capabilities: { tools: {}, resources: {} } });
    if (method === 'resources/read') {
      const html = '<!doctype html><html><head><title>shared</title></head><body><main id="shared-root">Shared bridge HTML ' + this.seq + ' bearer=' + this.token + '</main></body></html>';
      this.logHtml.push(html);
      return this.#reply(res, id, { contents: [{ uri: params.uri, mimeType: 'text/html', text: html }] });
    }
    if (method === 'tools/list') return this.#reply(res, id, { tools: [{ name: 'init_panel' }, { name: 'echo' }, { name: 'error_with_token' }] });
    if (method === 'tools/call') {
      const name = params.name; const args = params.arguments || {};
      this.toolCalls.push({ name, args });
      if (name === 'error_with_token') return this.#json(res, 200, { jsonrpc: '2.0', id, error: { code: -32001, message: 'upstream rejected bearer ' + this.token, data: { token: this.token, detail: 'secret' } } });
      const structuredContent = { ok: true, name, args, transport: 'shared-http', pid: this.pid, bridgeSeq: ++this.seq };
      return this.#reply(res, id, { content: [{ type: 'text', text: JSON.stringify(structuredContent) }], structuredContent });
    }
    return this.#json(res, 200, { jsonrpc: '2.0', id, error: { code: -32601, message: 'Method not found: ' + method } });
  }
}

function createTemp(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsnp-shared-'));
  const htmlFile = path.join(dir, 'panel.html');
  fs.writeFileSync(htmlFile, '<html><head></head><body><main id="stdio-root">stdio fixture</main></body></html>');
  return { dir, htmlFile, cleanup() { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }); } };
}

function poolPanel(htmlFile, bridgeFile, id = 'hybrid') {
  return {
    id, title: 'Hybrid fixture', command: process.execPath, args: [fixtureServer, htmlFile],
    cwd: here, env: { PANEL_FLAG: 'kept' }, resourceUri: 'ui://' + id + '/app.html',
    initTool: 'init_panel', initArgs: { seed: 'hybrid' }, enabled: true, bridgeFile, order: 100, manifestSource: 'test',
  };
}

test('shared bridge constants and safe defaults remain exported', () => {
  assert.equal(DEFAULT_SHARED_BRIDGE_WAIT_MS, 2500);
  assert.equal(typeof McpStdioPool.prototype.probeSharedBridges, 'function');
});

test('shared-http initializes without spawning stdio, forwards calls, and redacts tokens everywhere', async (t) => {
  const { dir, htmlFile, cleanup } = createTemp(t);
  const bridgeFile = path.join(dir, 'native-bridge.json');
  const bridge = new FakeSharedBridge(bridgeFile);
  const spawnRecords = [];
  const logs = [];
  const pool = new McpStdioPool({
    panels: [poolPanel(htmlFile, bridgeFile)], env: {}, log: (line) => logs.push(line),
    sharedBridgeWaitMs: 300, sharedBridgeProbeIntervalMs: 35, sharedBridgeRetryMs: 20, bridgeProbeTimeoutMs: 120,
    spawnImpl: (command, args, options) => { spawnRecords.push({ command, args, options }); return nodeSpawn(command, args, options); },
  });
  t.after(async () => { await pool.close(); await bridge.stop(); cleanup(); });
  await bridge.start();
  const started = await pool.prewarm('hybrid');
  assert.equal(started.phase, 'ready');
  const status = pool.status('hybrid');
  assert.equal(status.transport, 'shared-http');
  assert.equal(status.ready, true);
  assert.equal(status.spawnCount, 0);
  assert.equal(status.pid, null);
  assert.equal(status.childPid, null);
  assert.equal(status.bridgePid, process.pid);
  assert.equal(spawnRecords.length, 0);
  assert.equal(bridge.healthHits > 0, true);

  const cached = pool.openPanelData('hybrid');
  assert.match(cached.html, /Shared bridge HTML/);
  assert.equal(cached.html.includes(bridge.token), false);
  assert.equal(cached.snapshot.structuredContent.transport, 'shared-http');
  assert.equal(cached.snapshot.structuredContent.name, 'init_panel');
  assert.deepEqual(cached.snapshot.structuredContent.args, { seed: 'hybrid' });

  // The shared transport must not send notifications to /rpc; JSON-RPC requests still work.
  assert.deepEqual(bridge.rpcMethods.slice(0, 3), ['initialize', 'resources/read', 'tools/list']);
  assert.equal(bridge.rpcMethods.includes('notifications/initialized'), false);
  const echoed = await pool.callTool('hybrid', 'echo', { value: 17 });
  assert.deepEqual(echoed.structuredContent.args, { value: 17 });
  assert.equal(echoed.structuredContent.bridgeSeq, cached.snapshot.structuredContent.bridgeSeq + 1);
  const raw = await pool.callRaw('hybrid', 'resources/read', { uri: 'ui://hybrid/app.html' });
  assert.equal(raw.contents[0].text.includes(bridge.token), false);
  assert.match(raw.contents[0].text, /bearer=\[redacted\]/);
  assert.equal(pool.openPanelData('hybrid').snapshot.structuredContent.bridgeSeq, echoed.structuredContent.bridgeSeq);

  let captured;
  await assert.rejects(() => pool.callTool('hybrid', 'error_with_token', {}), (error) => {
    captured = error;
    assert.equal(error.code, -32001);
    return true;
  });
  await waitFor(() => pool.status('hybrid').phase === 'ready', 3000, 'shared pool recovery after RPC error');
  const visible = JSON.stringify({ status: pool.status('hybrid'), all: pool.statusAll(), logs, cached, echoed, raw, error: { message: captured.message, rpcMessage: captured.rpcMessage, data: captured.data }, lastError: pool.status('hybrid').lastError });
  assert.equal(visible.includes(bridge.token), false, 'bridge bearer leaked through observable state or output');
  assert.equal(status.spawnCount, 0);
  assert.equal(spawnRecords.length, 0);
});

test('bridge restart with a rotated token reconnects in place without spawning fallback', async (t) => {
  const { dir, htmlFile, cleanup } = createTemp(t);
  const bridgeFile = path.join(dir, 'native-bridge.json');
  const bridge = new FakeSharedBridge(bridgeFile);
  const spawnRecords = [];
  const logs = [];
  const pool = new McpStdioPool({
    panels: [poolPanel(htmlFile, bridgeFile)], env: {}, log: (line) => logs.push(line),
    sharedBridgeWaitMs: 300, sharedBridgeProbeIntervalMs: 35, sharedBridgeRetryMs: 20, bridgeProbeTimeoutMs: 120,
    spawnImpl: (command, args, options) => { spawnRecords.push({ command, args, options }); return nodeSpawn(command, args, options); },
  });
  t.after(async () => { await pool.close(); await bridge.stop(); cleanup(); });
  await bridge.start();
  const oldToken = bridge.token;
  const first = await pool.prewarm('hybrid');
  assert.equal(first.phase, 'ready');
  const before = pool.status('hybrid');
  assert.equal(before.transport, 'shared-http');
  assert.equal(before.spawnCount, 0);
  const firstHtml = pool.openPanelData('hybrid').html;
  assert.equal(firstHtml.includes(oldToken), false);

  const oldPort = bridge.port;
  await bridge.restart();
  assert.notEqual(bridge.token, oldToken);
  assert.equal(JSON.parse(fs.readFileSync(bridgeFile, 'utf8')).token, bridge.token);
  const echoed = await pool.callTool('hybrid', 'echo', { after: 'restart' });
  assert.equal(echoed.structuredContent.transport, 'shared-http');
  assert.deepEqual(echoed.structuredContent.args, { after: 'restart' });
  const after = pool.status('hybrid');
  assert.equal(after.transport, 'shared-http');
  assert.equal(after.ready, true);
  assert.equal(after.pid, null);
  assert.equal(after.childPid, null);
  assert.equal(after.bridgePid, process.pid);
  assert.equal(after.spawnCount, 0);
  assert.equal(spawnRecords.length, 0);
  const refreshed = pool.openPanelData('hybrid');
  assert.equal(refreshed.snapshot.structuredContent.bridgeSeq, echoed.structuredContent.bridgeSeq);
  assert.equal(refreshed.snapshot.structuredContent.args.after, 'restart');
  assert.equal(JSON.stringify({ status: after, all: pool.statusAll(), logs, refreshed }).includes(bridge.token), false);
  if (bridge.port !== oldPort) assert.equal(after.transport, 'shared-http');
});

test('missing bridge times out to stdio with the child marker, then upgrades and stops the private child', async (t) => {
  const { dir, htmlFile, cleanup } = createTemp(t);
  const bridgeFile = path.join(dir, 'native-bridge.json');
  const bridge = new FakeSharedBridge(bridgeFile);
  const spawnRecords = [];
  const logs = [];
  let spawnedPid = null;
  const pool = new McpStdioPool({
    panels: [poolPanel(htmlFile, bridgeFile)], env: { BASE_MARKER: 'base' }, log: (line) => logs.push(line),
    sharedBridgeWaitMs: 180, sharedBridgeRetryMs: 25, sharedBridgeProbeIntervalMs: 40, bridgeProbeTimeoutMs: 100,
    spawnImpl: (command, args, options) => {
      const child = nodeSpawn(command, args, options);
      spawnRecords.push({ command, args, options, pid: child.pid });
      return child;
    },
  });
  t.after(async () => { await pool.close(); await bridge.stop(); cleanup(); });
  const startedAt = Date.now();
  const warmed = await pool.prewarm('hybrid');
  const elapsedMs = Date.now() - startedAt;
  assert.equal(warmed.phase, 'ready', JSON.stringify({ warmed, logs: logs.slice(-8), all: pool.statusAll() }));
  assert.equal(elapsedMs >= 140, true, 'stdio fallback should wait briefly for the shared bridge, took ' + elapsedMs + 'ms');
  const before = pool.status('hybrid');
  assert.equal(before.transport, 'stdio');
  assert.equal(before.ready, true);
  assert.equal(before.spawnCount, 1);
  assert.equal(before.sharedFallbacks, 0, 'a bridge that never came online should not count as a runtime fallback');
  assert.equal(before.pid, before.childPid);
  assert.equal(spawnRecords.length, 1);
  spawnedPid = spawnRecords[0].pid;
  assert.equal(processAlive(spawnedPid), true);
  const childEnv = spawnRecords[0].options.env;
  assert.equal(spawnRecords[0].options.windowsHide, true);
  assert.equal(childEnv.AGY_NATIVE_PANELS_STDIO_CHILD, '1');
  assert.equal(childEnv.WHALE_NO_OVERLAY, undefined);
  assert.equal(childEnv.BASE_MARKER, 'base');
  assert.equal(childEnv.PANEL_FLAG, 'kept');
  const viaSpawn = await pool.callTool('hybrid', 'echo', { via: 'spawn' });
  assert.deepEqual(viaSpawn.structuredContent.args, { via: 'spawn' });
  assert.equal(viaSpawn.structuredContent.pid, spawnedPid);
  assert.equal(pool.openPanelData('hybrid').snapshot.structuredContent.pid, spawnedPid);

  await bridge.start();
  const upgraded = await waitFor(() => {
    const s = pool.status('hybrid');
    return s.transport === 'shared-http' && s.ready ? s : null;
  }, 4000, 'automatic upgrade to shared-http');
  assert.equal(upgraded.bridgePid, process.pid);
  assert.equal(upgraded.pid, null);
  assert.equal(upgraded.childPid, null);
  assert.equal(upgraded.spawnCount, 1, 'the earlier private spawn stays in the cumulative counter');
  assert.equal(spawnRecords.length, 1, 'upgrade must not spawn a second child');
  await waitFor(() => !processAlive(spawnedPid), 3000, 'private stdio child exit after upgrade');
  const viaShared = await pool.callTool('hybrid', 'echo', { via: 'shared' });
  assert.equal(viaShared.structuredContent.transport, 'shared-http');
  assert.equal(viaShared.structuredContent.pid, process.pid);
  assert.equal(pool.status('hybrid').transport, 'shared-http');
  assert.equal(pool.openPanelData('hybrid').snapshot.structuredContent.transport, 'shared-http');
  assert.equal(JSON.stringify({ status: pool.status('hybrid'), all: pool.statusAll(), logs, data: pool.openPanelData('hybrid') }).includes(bridge.token), false);
});

test('sidecar periodically discovers a fourth manifest panel, serves it, then removes it and stops its process', async (t) => {
  const { dir, htmlFile, cleanup } = createTemp(t);
  const pluginsDir = path.join(dir, 'plugins'); fs.mkdirSync(pluginsDir);
  const dataDir = path.join(dir, 'data'); const whaleDir = path.join(dir, 'whale'); const memoryDir = path.join(dir, 'memory'); const pilotHome = path.join(dir, 'pilot');
  for (const d of [whaleDir, memoryDir, pilotHome]) fs.mkdirSync(d);
  const fourthDir = path.join(pluginsDir, 'fourth-panel'); fs.mkdirSync(fourthDir);
  const manifestFile = path.join(fourthDir, 'native-panel.json');
  const iconFile = path.join(fourthDir, 'icon.svg'); fs.writeFileSync(iconFile, '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"><rect width="16" height="16" rx="3" fill="#44aaff"/></svg>');
  const manifest = {
    schemaVersion: 1, id: 'fourth', title: '第四个动态面板', icon: 'icon.svg', order: 40,
    mcp: { command: process.execPath, args: [fixtureServer, htmlFile], env: { FOURTH_PANEL_ENV: 'present' } },
    panel: { resourceUri: 'ui://fourth/app.html', initTool: 'init_panel', initArgs: { from: 'manifest' } },
  };
  const env = {
    ...process.env, AGY_NATIVE_PANELS_DATA_DIR: dataDir, AGY_NATIVE_PANELS_PLUGINS_DIR: pluginsDir,
    AGY_NATIVE_PANELS_DISABLE_FALLBACK: '1', AGY_NATIVE_PANELS_NODE: process.execPath,
    AGY_NATIVE_PANELS_FORCE_STDIO: '1', ANTIGRAVITY_CDP_PORT_FILE: path.join(dir, 'missing-port'), AGY_BROWSER_ACTIVE_PORT_FILE: path.join(dir, 'missing-port'),
    AGY_WHALE_DATA_DIR: whaleDir, AGY_DSH_PILOT_HOME: pilotHome, PRIME_MEMORY_DATA_DIR: memoryDir, DSH_MEMORY_DATA_DIR: memoryDir,
    PRIME_MEMORY_DISABLE_EMBED: '1', PRIME_MEMORY_ALLOW_WRITE: '0', NODE_USE_ENV_PROXY: '0',
  };
  const logs = [];
  const runtime = await startNativePanelsHost({ env, log: (line) => logs.push(line), manifestScanIntervalMs: 70, watchConfig: false, poolOptions: { sharedBridgeWaitMs: 80, sharedBridgeRetryMs: 20, requestTimeoutMs: 4000 } });
  t.after(async () => { await runtime.stop(); cleanup(); });
  const initial = runtime.registry.panels();
  assert.equal(initial.length, 0, 'empty plugin directory plus disabled fallback must not expose builtin panels');
  const token = runtime.httpHost.token;
  const base = runtime.httpHost.origin;
  fs.writeFileSync(manifestFile, JSON.stringify(manifest, null, 2));
  const status = await waitFor(async () => {
    if (!runtime.registry.panels().some((p) => p.id === 'fourth')) return null;
    const s = runtime.pool.status('fourth');
    if (!s.ready) return null;
    const res = await fetch(base + '/panel/fourth?token=' + encodeURIComponent(token));
    if (res.status !== 200) return null;
    const html = await res.text();
    return html.includes('stdio-root') && html.includes('dsh-native-panel-host') ? s : null;
  }, 5000, 'fourth manifest panel ready and served');
  assert.equal(status.transport, 'stdio');
  assert.equal(status.spawnCount, 1);
  assert.equal(typeof status.pid, 'number');
  const fourthPid = status.pid;
  assert.equal(processAlive(fourthPid), true);
  assert.deepEqual(runtime.registry.panels().map((p) => p.id), ['fourth']);
  const listed = await (await fetch(base + '/api/panels?token=' + encodeURIComponent(token))).json();
  assert.deepEqual(listed.panels.map((p) => p.id), ['fourth']);
  assert.equal(listed.panels[0].title, '第四个动态面板');
  assert.equal(runtime.registry.panels()[0].icon.startsWith('data:image/svg+xml'), true);
  assert.equal(JSON.stringify(listed).includes(token), false, 'HTTP status listing leaked the session token');
  const bridgeResult = await (await fetch(base + '/api/bridge?token=' + encodeURIComponent(token), { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ panelId: 'fourth', method: 'tools/call', params: { name: 'echo', arguments: { hot: true } } }) })).json();
  assert.deepEqual(bridgeResult.result.structuredContent.args, { hot: true });
  assert.equal(logs.some((line) => line.includes('config reloaded')), true);

  // Removing the manifest alone must be detected by the periodic scan.
  fs.rmSync(manifestFile);
  await waitFor(() => runtime.registry.panels().length === 0 && runtime.pool.statusAll().length === 0 && !processAlive(fourthPid), 5000, 'fourth removal and process exit');
  const missing = await fetch(base + '/panel/fourth?token=' + encodeURIComponent(token));
  assert.equal(missing.status, 404);
  const listedAfter = await (await fetch(base + '/api/panels?token=' + encodeURIComponent(token))).json();
  assert.deepEqual(listedAfter.panels, []);
});
