import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { startNativePanelsHost } from '../sidecars/native-panels/main.mjs';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function waitFor(predicate, label = 'condition', timeoutMs = 6000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await predicate()) return;
    await sleep(35);
  }
  throw new Error('Timed out waiting for ' + label);
}
function pidAlive(pid) { try { process.kill(pid, 0); return true; } catch (err) { return err.code !== 'ESRCH'; } }
function publicJson(response) { return response.json(); }

test('sidecar starts real MCP panels, serves authenticated loopback HTML, hot-reloads config and cleans everything on stop', async (t) => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'dsnp-sidecar-'));
  const dataDir = path.join(temp, 'data');
  const whaleData = path.join(temp, 'whale-data');
  const memoryData = path.join(temp, 'memory-data');
  const pilotHome = path.join(temp, 'pilot-home');
  const pluginsDir = path.join(temp, 'plugins-empty');
  for (const dir of [dataDir, whaleData, memoryData, pilotHome, pluginsDir]) fs.mkdirSync(dir, { recursive: true });
  // Fake DevTools HTTP endpoint: no renderer target is advertised, so this test exercises sidecar/HTTP/MCP lifecycle without attaching to a browser.
  const cdpHits = [];
  const fakeCdp = http.createServer((req, res) => { cdpHits.push(req.method + ' ' + req.url); res.writeHead(200, { 'content-type': 'application/json' }); res.end('[]'); });
  await new Promise((resolve) => fakeCdp.listen(0, '127.0.0.1', resolve));
  const portFile = path.join(temp, 'DevToolsActivePort');
  fs.writeFileSync(portFile, String(fakeCdp.address().port) + '\n/ignored\n', 'utf8');
  t.after(async () => {
    await new Promise((resolve) => { try { fakeCdp.close(resolve); } catch { resolve(); } });
    try { fs.rmSync(temp, { recursive: true, force: true }); } catch { /* best effort after children stopped */ }
  });
  const env = {
    ...process.env, NODE_USE_ENV_PROXY: '0',
    AGY_NATIVE_PANELS_DATA_DIR: dataDir, AGY_NATIVE_PANELS_NODE: process.execPath,
    AGY_NATIVE_PANELS_PLUGINS_DIR: pluginsDir, AGY_NATIVE_PANELS_FORCE_STDIO: '1',
    ANTIGRAVITY_CDP_PORT_FILE: portFile, AGY_BROWSER_ACTIVE_PORT_FILE: portFile,
    AGY_WHALE_DATA_DIR: whaleData, AGY_DSH_PILOT_HOME: pilotHome,
    PRIME_MEMORY_DATA_DIR: memoryData, DSH_MEMORY_DATA_DIR: memoryData, PRIME_MEMORY_DISABLE_EMBED: '1', PRIME_MEMORY_ALLOW_WRITE: '0',
  };
  const logs = [];
  const runtime = await startNativePanelsHost({ env, log: (line) => logs.push(String(line)) });
  t.after(async () => { try { await runtime.stop(); } catch { /* already stopped by test */ } });
  const token = runtime.httpHost.token;
  assert.equal(runtime.registry.panels().every((panel) => panel.enabled), true, 'default config enables all three panels');
  assert.equal(runtime.registry.panels().map((panel) => panel.id).join(','), 'pilot,memory,whale');
  assert.equal(runtime.panelHost.role, 'leader');
  assert.equal(runtime.panelHost.state, 'waiting-target');
  assert.equal(runtime.httpHost.origin.startsWith('http://127.0.0.1:'), true);
  const lockFile = path.join(dataDir, 'leader.json');
  assert.equal(JSON.parse(fs.readFileSync(lockFile, 'utf8')).pid, process.pid);
  assert.ok(logs.some((line) => line.includes('sidecar ready') && !line.includes(token)));

  const warm = await runtime.warmPromise;
  assert.deepEqual(Object.fromEntries(Object.entries(warm).map(([id, info]) => [id, info.phase])), { pilot: 'ready', memory: 'ready', whale: 'ready' });
  const initialPids = Object.fromEntries(['pilot', 'memory', 'whale'].map((id) => [id, runtime.pool.status(id).pid]));
  for (const [id, pid] of Object.entries(initialPids)) assert.ok(Number.isInteger(pid) && pidAlive(pid), id + ' process should be alive');
  assert.ok(cdpHits.length >= 1 && cdpHits.every((line) => line === 'GET /json/list'), 'host discovery only queries /json/list while waiting for a renderer target: ' + cdpHits.join(', '));
  assert.equal(runtime.panelHost.attached, false);

  const unauthorized = await fetch(runtime.httpHost.origin + '/healthz');
  assert.equal(unauthorized.status, 401);
  await unauthorized.arrayBuffer();
  const healthRes = await fetch(runtime.httpHost.origin + '/healthz?token=' + encodeURIComponent(token));
  assert.equal(healthRes.status, 200);
  const health = await publicJson(healthRes);
  assert.equal(health.ok, true);
  assert.equal(health.service, 'dsh2agy-native-panels');
  assert.equal(health.version, '1.1.0');
  const healthText = JSON.stringify(health);
  assert.equal(healthText.includes(token), false, 'health forbids token echo');
  for (const id of ['pilot', 'memory', 'whale']) {
    const res = await fetch(runtime.httpHost.origin + '/panel/' + id + '?token=' + encodeURIComponent(token));
    assert.equal(res.status, 200, id + ' HTML status');
    assert.match(res.headers.get('content-type') || '', /^text\/html; charset=utf-8/i);
    assert.equal(res.headers.get('cache-control'), 'no-store');
    assert.equal(res.headers.get('x-frame-options'), null);
    assert.match(res.headers.get('content-security-policy'), /^frame-ancestors 'self' http:\/\/127\.0\.0\.1:\* http:\/\/localhost:\* http:\/\/\[::1\]:\*$/);
    const html = await res.text();
    assert.ok(html.length > 100000, id + ' HTML unexpectedly small');
    assert.ok(html.includes('dsh-native-panel-host'), 'theme/bootstrap marker injected');
    assert.equal(html.includes(token), false, 'served HTML must not contain the session token');
  }
  assert.match(logs.join('\n'), /panel pool warmed/);
  assert.equal(logs.join('\n').includes(token), false, 'sidecar logs never print the session token');

  // Disabling a panel in config.json is observed by the watcher; its MCP child is stopped and the HTTP route reports 409.
  const diskConfig = JSON.parse(fs.readFileSync(runtime.configFile, 'utf8'));
  diskConfig.enabled.memory = false;
  fs.writeFileSync(runtime.configFile, JSON.stringify(diskConfig, null, 2) + '\n', 'utf8');
  await waitFor(() => runtime.registry.panels().find((panel) => panel.id === 'memory').enabled === false, 'config watcher disables memory');
  await waitFor(() => !pidAlive(initialPids.memory), 'disabled memory child process exits', 3500);
  assert.equal(runtime.pool.status('memory').enabled, false);
  assert.equal(runtime.pool.status('pilot').enabled, true);
  const disabledRes = await fetch(runtime.httpHost.origin + '/panel/memory?token=' + encodeURIComponent(token));
  assert.equal(disabledRes.status, 409);
  await disabledRes.arrayBuffer();
  const stillPilot = await fetch(runtime.httpHost.origin + '/panel/pilot?token=' + encodeURIComponent(token));
  assert.equal(stillPilot.status, 200);
  await stillPilot.arrayBuffer();
  assert.ok(logs.some((line) => line.includes('config reloaded') && line.includes('panels=pilot:on,memory:off,whale:on') && line.includes('enabled=pilot,whale')));

  // Re-enable through an explicit reload: a fresh MCP process is prewarmed and serves HTML again.
  diskConfig.enabled.memory = true;
  fs.writeFileSync(runtime.configFile, JSON.stringify(diskConfig, null, 2) + '\n', 'utf8');
  await runtime.reloadConfig();
  assert.equal(runtime.registry.panels().find((panel) => panel.id === 'memory').enabled, true);
  const rewarmed = await runtime.warmPromise;
  assert.equal(rewarmed.memory.phase, 'ready');
  const newPid = runtime.pool.status('memory').pid;
  assert.ok(Number.isInteger(newPid) && newPid !== initialPids.memory && pidAlive(newPid));
  assert.equal(runtime.pool.openPanelData('memory').phase, 'ready');
  const restoredRes = await fetch(runtime.httpHost.origin + '/panel/memory?token=' + encodeURIComponent(token));
  assert.equal(restoredRes.status, 200);
  await restoredRes.arrayBuffer();
  await sleep(100);
  assert.equal(runtime.registry.panels().find((panel) => panel.id === 'memory').enabled, true, 'watcher does not undo the completed reload');

  const finalPids = Object.values(Object.fromEntries(['pilot', 'memory', 'whale'].map((id) => [id, runtime.pool.status(id).pid])));
  assert.equal(finalPids.length, 3);
  for (const pid of finalPids) assert.equal(pidAlive(pid), true);
  const origin = runtime.httpHost.origin;
  await runtime.stop();
  await runtime.stop(); // idempotent
  assert.equal(fs.existsSync(lockFile), false, 'leader lock removed');
  for (const pid of [...new Set([...Object.values(initialPids), ...finalPids])]) assert.equal(pidAlive(pid), false, 'leftover MCP PID ' + pid);
  await assert.rejects(() => fetch(origin + '/healthz?token=' + encodeURIComponent(token)));
  assert.equal(runtime.panelHost.role, 'closed');
  assert.ok(logs.some((line) => line.includes('sidecar stopped cleanly')));
});
