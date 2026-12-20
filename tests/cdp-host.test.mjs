import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { LeaderLock, CdpPanelHost, isPidAlive } from '../lib/cdp-panel-host.mjs';
import { atomicWriteJsonSync } from '../lib/fs-util.mjs';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function waitFor(predicate, label = 'condition', timeoutMs = 2500) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await predicate()) return;
    await sleep(10);
  }
  throw new Error('Timed out waiting for ' + label);
}
function tempDataDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsnp-cdp-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

class FakeCdpConnection extends EventEmitter {
  constructor(id = 1) {
    super();
    this.id = id;
    this.closed = false;
    this.healthy = true;
    this.deliverWorks = true;
    this.calls = [];
    this.evaluations = [];
    this.injections = [];
    this.delivered = [];
  }
  async send(method, params = {}) {
    if (this.closed) throw new Error('fake CDP closed');
    this.calls.push(method);
    if (method === 'Runtime.enable' || method === 'Page.enable' || method === 'Runtime.addBinding') return {};
    if (method === 'Page.getFrameTree') return { frameTree: { frame: { id: 'MAIN' } } };
    if (method === 'Runtime.evaluate') {
      const expression = params.expression;
      this.evaluations.push(expression);
      if (expression.includes('var VERSION =') && expression.includes('window.__dshNativePanels')) {
        this.injections.push(expression);
        return { result: { type: 'undefined' } };
      }
      if (expression.includes('api-missing')) {
        return { result: { value: { ok: this.healthy, mounted: true, navAttached: true, styleApplied: true, overlayConnected: true, navOrder: ['[native-panels]'], hasRoot: true, title: 'fake' } } };
      }
      if (expression.includes('.deliver(')) {
        this.delivered.push(expression);
        return { result: { value: this.deliverWorks } };
      }
      if (expression.includes('.reload(')) return { result: { value: true } };
      if (expression.includes('window.open')) return { result: { value: true } };
      return { result: { value: true } };
    }
    throw new Error('unexpected fake CDP method: ' + method);
  }
  close() { this.closed = true; }
  report(payload) {
    this.emit('event', { method: 'Runtime.bindingCalled', params: { name: '__dshNativePanelsReport', payload: JSON.stringify(payload) } });
  }
}

class FakePool extends EventEmitter {
  constructor() {
    super();
    this.panels = ['pilot', 'memory', 'whale'].map((id) => ({ id, title: id + '-title', icon: 'data:image/svg+xml;base64,PHN2Zy8+', enabled: true, resourceUri: 'ui://' + id + '/app.html', initTool: id + '_init', initArgs: {} }));
    this.toolCalls = [];
    this.rawCalls = [];
    this.refreshCalls = [];
    this.htmlChanged = false;
    this.refreshSeq = 0;
  }
  async callTool(panelId, name, args) {
    this.toolCalls.push({ panelId, name, args: structuredClone(args) });
    if (!this.panels.some((panel) => panel.id === panelId && panel.enabled)) throw new Error('panel not running: ' + panelId);
    const result = { content: [{ type: 'text', text: JSON.stringify({ ok: true, name, args }) }], structuredContent: { ok: true, name, args, seq: this.toolCalls.length } };
    this.emit('snapshot', { panelId, name, reason: 'tool', result });
    return result;
  }
  async callRaw(panelId, method, params) {
    this.rawCalls.push({ panelId, method, params: structuredClone(params) });
    return { panelId, method, params, contents: [{ uri: params.uri || 'ui://fixture', text: '<html><body>fixture</body></html>' }] };
  }
  openPanelData(panelId) { return { panelId, initSnapshot: { content: [{ type: 'text', text: 'init' }], structuredContent: { marker: 'init', panelId } } }; }
  async refreshPanel(panelId) {
    this.refreshCalls.push(panelId);
    this.refreshSeq += 1;
    const snapshot = { content: [{ type: 'text', text: 'refresh' }], structuredContent: { marker: 'refresh', seq: this.refreshSeq, panelId } };
    if (!this.htmlChanged) this.emit('snapshot', { panelId, name: panelId + '_init', reason: 'refresh', result: snapshot });
    return { panelId, htmlChanged: this.htmlChanged, snapshot, snapshotAt: Date.now(), phase: 'ready' };
  }
  statusAll() { return this.panels.map((panel) => ({ id: panel.id, enabled: panel.enabled, phase: 'ready' })); }
}

const PAGE_TOKEN = 'fixture-session-token-0123456789abcdef';
function fakeHttpHost() { return { origin: 'http://127.0.0.1:43127', token: PAGE_TOKEN }; }
function makeHost(t, options = {}) {
  const dataDir = options.dataDir || tempDataDir(t);
  const pool = options.pool || new FakePool();
  const logs = [];
  const host = new CdpPanelHost({
    pool, httpHost: fakeHttpHost(), dataDir, log: (line) => logs.push(String(line)),
    leaderTtlMs: 160, watchIntervalMs: 18, verifyIntervalMs: 100000, verifyTimeoutMs: 220,
    reconnectBaseMs: 30, reconnectMaxMs: 360, ...options,
  });
  t.after(async () => { try { await host.close(); } catch { /* ignore */ } });
  return { host, pool, logs, dataDir };
}

test('LeaderLock acquires exclusively, heartbeats within TTL, recovers stale/corrupt locks and releases only its own file', () => {
  const dataDir = tempDataDir({ after: (fn) => dirCleanups.push(fn) });
  const filePath = path.join(dataDir, 'leader.json');
  let now = 100000;
  const nowFn = () => now;
  const a = new LeaderLock({ filePath, pid: 4242, hostname: 'host-a', ttlMs: 100, now: nowFn, isPidAlive: () => true });
  const b = new LeaderLock({ filePath, pid: 4243, hostname: 'host-a', ttlMs: 100, now: nowFn, isPidAlive: () => true });
  assert.equal(a.acquire(), true);
  const first = JSON.parse(fs.readFileSync(filePath, 'utf8'));
  assert.deepEqual({ pid: first.pid, hostname: first.hostname, ttlMs: first.ttlMs, owner: first.owner }, { pid: 4242, hostname: 'host-a', ttlMs: 100, owner: a.owner });
  assert.equal(b.acquire(), false);
  assert.equal(b.isLeader, false);
  assert.equal(b.heldBy.pid, 4242);
  assert.equal(b.release(), false);
  assert.equal(fs.existsSync(filePath), true, 'standby release must not delete leader file');
  now += 80;
  assert.equal(a.touch(), true);
  const beaten = JSON.parse(fs.readFileSync(filePath, 'utf8'));
  assert.equal(beaten.updatedAt, 100080);
  assert.equal(a.touch(), true); // within touch throttle interval, no rewrite needed
  now += 101; // age 181 > TTL 100
  assert.equal(a.status().holderStale, true);
  assert.equal(b.acquire(), true, 'expired lease can be taken over');
  assert.equal(a.holdBy, undefined);
  assert.equal(a.touch(), false, 'old owner loses leadership after takeover');
  assert.equal(a.release(), false);
  assert.equal(JSON.parse(fs.readFileSync(filePath, 'utf8')).owner, b.owner);
  assert.equal(b.release(), true);
  assert.equal(fs.existsSync(filePath), false);
  fs.writeFileSync(filePath, '{broken json', 'utf8');
  const c = new LeaderLock({ filePath, pid: 4244, hostname: 'host-a', ttlMs: 100, now: nowFn, isPidAlive: () => true });
  assert.equal(c.acquire(), true, 'corrupt lock is replaced');
  assert.equal(JSON.parse(fs.readFileSync(filePath, 'utf8')).owner, c.owner);
  fs.writeFileSync(filePath, JSON.stringify({ pid: 999999, hostname: 'host-a', owner: 'dead', updatedAt: now }));
  const d = new LeaderLock({ filePath, pid: 4245, hostname: 'host-a', ttlMs: 100, now: nowFn, isPidAlive: (pid) => pid !== 999999 });
  assert.equal(d.acquire(), true, 'dead PID is stale even inside TTL');
  d.release();
  assert.equal(isPidAlive(process.pid), true);
  assert.equal(isPidAlive(-1), false);
});
const dirCleanups = [];
test.after(() => { for (const fn of dirCleanups.splice(0)) fn(); });

test('CdpPanelHost attaches to the main page, verifies health, and routes MCP Apps messages through the bridge', async (t) => {
  const conn = new FakeCdpConnection(1);
  const { host, pool, logs } = makeHost(t, { createConnection: async () => ({ connection: conn, target: { id: 'MAIN_TARGET', title: '主对话 - Code - Antigravity', url: 'http://127.0.0.1:43128/c/fixture' } }) });
  await host.start();
  assert.equal(host.role, 'leader');
  assert.equal(host.state, 'attached');
  assert.equal(host.attached, true);
  assert.equal(host.health().ok, true);
  assert.deepEqual(conn.calls.slice(0, 4), ['Runtime.enable', 'Page.enable', 'Page.getFrameTree', 'Runtime.addBinding']);
  assert.equal(conn.injections.length, 1);
  assert.match(conn.injections[0], /var PANELS = \[.*"id":"pilot".*"id":"memory".*"id":"whale"/);
  assert.match(conn.injections[0], /var HTTP_ORIGIN = "http:\/\/127\.0\.0\.1:43127"/);
  assert.match(conn.injections[0], /var TOP_INSET = 44/);
  assert.match(conn.injections[0], /data:image\/svg\+xml;base64,PHN2Zy8\+/); // cached icons are embedded for the three nav buttons
  const lockOnDisk = JSON.parse(fs.readFileSync(path.join(host.dataDir, 'leader.json'), 'utf8'));
  assert.equal(lockOnDisk.pid, process.pid);
  assert.equal(conn.closed, false);

  // The page-side script asks the host to initialize; the Node bridge replies through the iframe delivery channel.
  conn.report({ type: 'app-message', panelId: 'pilot', message: { jsonrpc: '2.0', id: 7, method: 'ui/initialize', params: { protocolVersion: '2026-01-26', appInfo: { name: 'fixture' } } } });
  await waitFor(() => conn.delivered.some((line) => line.includes('"id":7')));
  const initReply = conn.delivered.find((line) => line.includes('"id":7'));
  assert.match(initReply, /"result":\{"protocolVersion":"2026-01-26","hostInfo"/);
  assert.match(initReply, /"hostCapabilities"/);
  assert.match(initReply, /"theme":"dark"/);
  assert.equal(pool.toolCalls.length, 0);

  conn.report({ type: 'app-message', panelId: 'pilot', message: { jsonrpc: '2.0', id: 8, method: 'tools/call', params: { name: 'echo', arguments: { value: 42 } } } });
  await waitFor(() => conn.delivered.some((line) => line.includes('"id":8')));
  assert.deepEqual(pool.toolCalls, [{ panelId: 'pilot', name: 'echo', args: { value: 42 } }]);
  const toolReply = conn.delivered.find((line) => line.includes('"id":8'));
  assert.match(toolReply, /structuredContent/);
  assert.match(toolReply, /"seq":1/);

  conn.report({ type: 'app-message', panelId: 'memory', message: { jsonrpc: '2.0', id: 91, method: 'ui/initialize', params: {} } });
  await waitFor(() => conn.delivered.some((line) => line.includes('"id":91')));
  conn.report({ type: 'app-message', panelId: 'memory', message: { jsonrpc: '2.0', id: 9, method: 'resources/read', params: { uri: 'ui://prime-memory/app.html' } } });
  await waitFor(() => conn.delivered.some((line) => line.includes('"id":9')));
  assert.deepEqual(pool.rawCalls, [{ panelId: 'memory', method: 'resources/read', params: { uri: 'ui://prime-memory/app.html' } }], conn.delivered[conn.delivered.length - 1]);

  conn.report({ type: 'app-message', panelId: 'whale', message: { jsonrpc: '2.0', id: 10, method: 'ui/update-model-context', params: { content: [] } } });
  await waitFor(() => conn.delivered.some((line) => line.includes('"id":10')));
  assert.match(conn.delivered.find((line) => line.includes('"id":10')), /"code":-32601/);
  assert.equal(pool.toolCalls.length, 1, 'unsupported UI request must not reach an MCP server');

  // Tool snapshots update the cached bridge state, while explicit refresh notifications are pushed.
  const health = host.health();
  assert.equal(health.target.id, 'MAIN_TARGET');
  assert.equal(health.attachCount, 1);
  const pilotBridge = health.bridges.find((item) => item.panelId === 'pilot');
  assert.equal(pilotBridge.hasToolResult, true);
  assert.equal(health.bridges.length, 3);
  const clean = JSON.stringify(health) + logs.join('\n');
  assert.equal(clean.includes(PAGE_TOKEN), false, 'token is sent only to the page script, never surfaced in health/logs');
  assert.equal(conn.injections.join('\n').includes(PAGE_TOKEN), true, 'bootstrap closure receives the random page token for iframe URLs');
  await host.close();
  assert.equal(host.role, 'closed');
  assert.equal(conn.closed, true);
  assert.equal(fs.existsSync(path.join(host.dataDir, 'leader.json')), false);
});

test('background refresh pushes fresh tool results and reloads the iframe only when HTML changed', async (t) => {
  const conn = new FakeCdpConnection(1);
  const { host, pool } = makeHost(t, { createConnection: async () => ({ connection: conn, target: { id: 'MAIN_TARGET' } }) });
  const refreshEvents = []; const refreshErrors = [];
  host.on('refreshed', (event) => refreshEvents.push(event));
  host.on('refresh-error', (event) => refreshErrors.push(event));
  await host.start();
  conn.report({ type: 'app-message', panelId: 'pilot', message: { jsonrpc: '2.0', id: 1, method: 'ui/initialize', params: {} } });
  await waitFor(() => conn.delivered.some((line) => line.includes('"id":1')));
  const deliverBefore = conn.delivered.length;
  conn.report({ type: 'open-new', panelId: 'pilot' });
  await waitFor(() => refreshEvents.length === 1);
  assert.equal(refreshEvents[0].ok, true);
  assert.equal(refreshEvents[0].reason, 'open-new');
  assert.equal(refreshEvents[0].htmlChanged, false);
  assert.deepEqual(pool.refreshCalls, ['pilot']);
  assert.equal(pool.toolCalls.length, 0, 'refresh must not impersonate a frontend business tool call');
  await waitFor(() => conn.delivered.length > deliverBefore);
  const pushed = conn.delivered[conn.delivered.length - 1];
  assert.match(pushed, /ui\/notifications\/tool-result/);
  assert.match(pushed, /"marker":"refresh"/);
  assert.match(pushed, /"seq":1/);
  assert.equal((await host.health()).bridges.find((b) => b.panelId === 'pilot').hasToolResult, true);
  assert.match(conn.delivered[conn.delivered.length - 1], /"method":"ui\/notifications\/tool-result","params":\{.*"structuredContent":\{"marker":"refresh"/);
  assert.equal(conn.evaluations.some((line) => line.includes('.reload(')), false);

  pool.htmlChanged = true;
  const manual = await host.refreshPanel('pilot', 'manual-test');
  assert.equal(manual.ok, true);
  assert.equal(manual.htmlChanged, true);
  assert.equal(host.refreshedCount, 2);
  await waitFor(() => conn.evaluations.some((line) => line.includes('.reload("pilot")')));
  assert.equal(refreshErrors.length, 0);
  await host.close();
});

test('CdpPanelHost backs off exponentially after disconnect, then recovers from a crashed target', async (t) => {
  const made = []; const factoryTimes = [];
  let factoryCall = 0;
  const createConnection = async () => {
    const index = factoryCall++;
    factoryTimes.push({ index, at: Date.now() });
    if (index === 1 || index === 2) throw new Error('CDP endpoint temporarily unavailable');
    const connection = new FakeCdpConnection(made.length + 1);
    made.push(connection);
    return { connection, target: { id: 'MAIN_TARGET' } };
  };
  const logs = [];
  const { host } = makeHost(t, { createConnection, log: (line) => logs.push(line) });
  await host.start();
  assert.equal(host.state, 'attached');
  assert.equal(made.length, 1);
  assert.equal(factoryTimes.length, 1);
  const disconnectedAt = Date.now();
  made[0].emit('disconnected', { code: 1006, reason: 'fixture-drop' });
  await waitFor(() => host.attachCount === 2 && host.attached, 'reconnect after two failures');
  assert.equal(factoryTimes.length, 4);
  assert.equal(made.length, 2);
  assert.notEqual(host.conn, made[0], 'disconnected socket is replaced');
  const firstReconnectDelay = factoryTimes[1].at - disconnectedAt;
  const secondDelay = factoryTimes[2].at - factoryTimes[1].at;
  const thirdDelay = factoryTimes[3].at - factoryTimes[2].at;
  assert.ok(firstReconnectDelay >= 18 && firstReconnectDelay < 180, 'first retry ~base delay: ' + firstReconnectDelay);
  assert.ok(secondDelay >= 42, 'second retry doubles delay: ' + secondDelay);
  assert.ok(thirdDelay >= Math.max(70, Math.round(secondDelay * 1.15)), 'third retry keeps backing off: ' + secondDelay + ' -> ' + thirdDelay);
  assert.ok(thirdDelay < 420, 'delay capped: ' + thirdDelay);
  assert.equal(host.reconnectAttempts, 0);
  assert.equal(host.reconnectCount, 1);
  assert.equal(host.health().ok, true);
  assert.equal(made[1].injections.length, 1, 'reconnected target is injected again');
  assert.ok(logs.some((line) => line.includes('reconnect scheduled')), 'backoff decisions are logged');

  made[1].emit('event', { method: 'Inspector.targetCrashed', params: {} });
  await waitFor(() => host.attachCount === 3 && host.attached, 'reconnect after target crash');
  assert.equal(made[1].closed, true);
  assert.equal(made.length, 3);
  assert.equal(host.reconnectCount, 2);
  assert.equal(host.health().ok, true);
  await host.close();
});

test('standby takes over only after the leader loses its lease, and a stepped-down host never deletes the new leader file', async (t) => {
  const dataDir = tempDataDir(t);
  const madeA = []; const madeB = [];
  const a = makeHost(t, { dataDir, createConnection: async () => { const connection = new FakeCdpConnection(madeA.length + 1); madeA.push(connection); return { connection, target: { id: 'MAIN_A' } }; } });
  const b = makeHost(t, { dataDir, watchIntervalMs: 15, createConnection: async () => { const connection = new FakeCdpConnection(madeB.length + 1); madeB.push(connection); return { connection, target: { id: 'MAIN_B' } }; } });
  const transitionsA = []; const transitionsB = [];
  a.host.on('leader-lost', (event) => transitionsA.push(event)); a.host.on('leader', (event) => transitionsA.push(event));
  b.host.on('leader-lost', (event) => transitionsB.push(event)); b.host.on('leader', (event) => transitionsB.push(event));
  await a.host.start();
  assert.equal(a.host.role, 'leader'); assert.equal(a.host.attached, true);
  await b.host.start();
  assert.equal(b.host.role, 'standby'); assert.equal(b.host.state, 'standby'); assert.equal(b.host.attached, false);
  assert.equal(madeB.length, 0, 'standby does not attach to the renderer');
  await sleep(45);
  clearInterval(a.host.tickTimer); a.host.tickTimer = null; // freeze this ticker so the handover is deterministic
  await sleep(55); // let any already-throttled heartbeat window expire before tampering with the lease file
  const lockFile = path.join(dataDir, 'leader.json');
  const foreign = { pid: process.pid, hostname: os.hostname(), owner: 'foreign-owner', startedAt: Date.now() - 2000, updatedAt: Date.now() - 1000, ttlMs: 160 };
  atomicWriteJsonSync(lockFile, foreign);
  await a.host.tick();
  assert.equal(a.host.role, 'standby');
  assert.equal(a.host.attached, false);
  assert.equal(a.host.state, 'standby');
  assert.equal(madeA[0].closed, true, 'lost lease closes old renderer bridge');
  assert.equal(fs.existsSync(lockFile), true, 'stepped-down process must not delete another owner file');
  assert.equal(transitionsA.length, 1);
  await waitFor(() => b.host.role === 'leader' && b.host.attached, 'standby promotion after stale foreign lease');
  assert.equal(madeB.length, 1);
  assert.equal(JSON.parse(fs.readFileSync(lockFile, 'utf8')).owner, b.host.lock.owner);
  assert.equal(b.host.health().ok, true);
  assert.equal(transitionsB.length, 1);
  assert.equal(transitionsB[0].pid, process.pid);
  await a.host.close();
  assert.equal(fs.existsSync(lockFile), true, 'closing former leader leaves current leader lease intact');
  assert.equal(b.host.role, 'leader'); assert.equal(b.host.attached, true);
  await b.host.close();
  assert.equal(fs.existsSync(lockFile), false);
});

test('main-frame navigation reinjects after the debounce while child and unrelated frames are ignored', async (t) => {
  const conn = new FakeCdpConnection(1);
  const { host } = makeHost(t, { createConnection: async () => ({ connection: conn, target: { id: 'MAIN_TARGET' } }) });
  const reinjected = [];
  host.on('reinjected', (event) => reinjected.push(event));
  await host.start();
  assert.equal(conn.injections.length, 1);
  conn.emit('event', { method: 'Page.frameNavigated', params: { frame: { id: 'CHILD', parentId: 'MAIN' } } });
  conn.emit('event', { method: 'Page.frameNavigated', params: { frame: { id: 'OTHER', parentId: 'ROOT' } } });
  await sleep(430);
  assert.equal(conn.injections.length, 1, 'non-main frames do not trigger reinjection');
  conn.emit('event', { method: 'Page.frameNavigated', params: { frame: { id: 'MAIN', parentId: undefined } } });
  await waitFor(() => reinjected.length === 1, 'main-frame reinjection', 2200);
  assert.equal(conn.injections.length, 2);
  assert.match(conn.injections[1], /var FORCE_RESET = true/);
  assert.equal(host.health().ok, true);
  const health = host.health();
  assert.equal(health.attachCount, 1, 'reinjection does not create a new target attachment');
  await host.close();
});
