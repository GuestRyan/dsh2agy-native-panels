import { spawn, spawnSync } from 'node:child_process';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import { PLUGIN_ID, PLUGIN_VERSION } from './panel-registry.mjs';
import { probeSharedBridge, sendSharedRpc, isSharedTransportError } from './shared-bridge-client.mjs';

export const DEFAULT_REQUEST_TIMEOUT_MS = 20000;
export const DEFAULT_RESTART_BASE_MS = 100;
export const DEFAULT_RESTART_MAX_MS = 30000;
export const DEFAULT_SNAPSHOT_TTL_MS = 15000;

// 失败次数从 1 开始：base、2×base、4×base……，达到上限后保持固定间隔。
export function computeRestartDelay(failures, baseMs = DEFAULT_RESTART_BASE_MS, maxMs = DEFAULT_RESTART_MAX_MS) {
  const exponent = Math.max(0, Math.min(20, Number(failures || 1) - 1));
  return Math.min(maxMs, baseMs * Math.pow(2, exponent));
}

export class RpcError extends Error {
  constructor(code, message, data) {
    super('JSON-RPC error ' + code + ': ' + message);
    this.name = 'RpcError';
    this.code = code;
    this.rpcMessage = message;
    this.data = data;
  }
}

export function encodeJsonRpcFrame(message, framing = 'ndjson') {
  const json = JSON.stringify(message);
  if (framing === 'content-length') return 'Content-Length: ' + Buffer.byteLength(json, 'utf8') + '\r\n\r\n' + json;
  return json + '\n';
}

// 同时接受 NDJSON 行与 LSP 风格 Content-Length 帧；实际写入统一使用 NDJSON（三个上游均支持）。
export class JsonRpcFrameParser {
  constructor(options = {}) {
    this.chunks = [];
    this.bufferedBytes = 0;
    this.errors = [];
    this.maxBufferBytes = options.maxBufferBytes || 64 * 1024 * 1024;
  }

  get buffer() {
    if (this.chunks.length === 0) return Buffer.alloc(0);
    if (this.chunks.length === 1) return this.chunks[0];
    const merged = Buffer.concat(this.chunks, this.bufferedBytes);
    this.chunks = [merged];
    return merged;
  }

  feed(chunk) {
    const messages = [];
    if (chunk && chunk.length) {
      const input = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      this.chunks.push(input);
      this.bufferedBytes += input.length;
    }
    if (this.bufferedBytes > this.maxBufferBytes) {
      this.errors.push('MCP output buffer exceeded ' + this.maxBufferBytes + ' bytes');
      this.chunks = [];
      this.bufferedBytes = 0;
      return messages;
    }
    if (this.bufferedBytes === 0) return messages;
    // 大帧按 chunk 到达时，如果当前首字节是 '{' 且最新 chunk 不含换行符，暂缓合并，避免 O(N²) Buffer.concat。
    if (this.chunks.length > 1) {
      const firstChunk = this.chunks[0];
      let firstByte = 0;
      for (let i = 0; i < firstChunk.length; i += 1) {
        const b = firstChunk[i];
        if (b !== 0x20 && b !== 0x09 && b !== 0x0a && b !== 0x0d) { firstByte = b; break; }
      }
      if (firstByte === 0x7b && this.chunks[this.chunks.length - 1].indexOf(0x0a) === -1) {
        return messages;
      }
    }
    const buf = this.chunks.length === 1 ? this.chunks[0] : Buffer.concat(this.chunks, this.bufferedBytes);
    let offset = 0;
    while (offset < buf.length) {
      // 跳过帧间空白字节。
      let skipped = offset;
      while (skipped < buf.length && (buf[skipped] === 0x20 || buf[skipped] === 0x09 || buf[skipped] === 0x0a || buf[skipped] === 0x0d)) skipped += 1;
      if (skipped >= buf.length) { offset = skipped; break; }
      offset = skipped;
      if (buf[offset] === 0x7b) {
        const nl = buf.indexOf(0x0a, offset);
        if (nl === -1) break;
        const line = buf.subarray(offset, nl).toString('utf8').trim();
        offset = nl + 1;
        if (!line) continue;
        try { messages.push(JSON.parse(line)); } catch (err) { this.errors.push('NDJSON parse error: ' + err.message); }
        continue;
      }
      // Content-Length 头：定位空行结束的头部区。
      const crlfEnd = buf.indexOf('\r\n\r\n', offset, 'latin1');
      const lfEnd = buf.indexOf('\n\n', offset, 'latin1');
      let headerEnd = -1;
      let bodyStart = -1;
      if (crlfEnd !== -1 && (lfEnd === -1 || crlfEnd <= lfEnd)) { headerEnd = crlfEnd; bodyStart = crlfEnd + 4; }
      else if (lfEnd !== -1) { headerEnd = lfEnd; bodyStart = lfEnd + 2; }
      if (headerEnd === -1) {
        if (buf.length - offset > 16384) { this.errors.push('Invalid MCP frame header'); offset = buf.length; }
        break;
      }
      const header = buf.subarray(offset, headerEnd).toString('latin1');
      const match = /(?:^|\n)content-length\s*:\s*(\d+)/i.exec(header);
      if (!match) { this.errors.push('Unsupported MCP frame header'); offset = bodyStart; continue; }
      const length = Number(match[1]);
      if (!Number.isFinite(length) || length < 0) { this.errors.push('Invalid Content-Length'); offset = bodyStart; continue; }
      if (buf.length < bodyStart + length) break;
      const body = buf.subarray(bodyStart, bodyStart + length).toString('utf8');
      offset = bodyStart + length;
      try { messages.push(JSON.parse(body)); } catch (err) { this.errors.push('Content-Length body parse error: ' + err.message); }
    }
    if (offset >= buf.length) {
      this.chunks = [];
      this.bufferedBytes = 0;
    } else {
      const rest = buf.subarray(offset);
      this.chunks = [rest];
      this.bufferedBytes = rest.length;
    }
    return messages;
  }
}

export function toolResultText(result) {
  if (!result || typeof result !== 'object') return '';
  if (typeof result.text === 'string') return result.text;
  if (Array.isArray(result.content)) {
    const text = result.content.filter((item) => item && item.type === 'text' && typeof item.text === 'string').map((item) => item.text).join('\n');
    if (text) return text;
  }
  if (result.structuredContent !== undefined) {
    try { return JSON.stringify(result.structuredContent); } catch { return ''; }
  }
  return '';
}

function statMtimeMs(file) {
  try { return fs.statSync(file).mtimeMs; } catch { return null; }
}

function fingerprint(panel) {
  const env = panel.env || {};
  const ordered = Object.keys(env).sort().map((key) => [key, env[key]]);
  return JSON.stringify([
    panel.title, panel.icon, panel.command, panel.args, ordered, panel.cwd || null,
    panel.resourceUri, panel.resourceUriFallback || null, panel.initTool, panel.initArgs || {},
    panel.bridgeFile || null, Number.isFinite(panel.order) ? panel.order : 100,
    panel.enabled !== false, panel.manifestSource || 'builtin',
  ]);
}

function delayError(message, code) {
  const err = new Error(message);
  err.code = code;
  return err;
}

export const DEFAULT_SHARED_BRIDGE_WAIT_MS = 2500;
export const DEFAULT_SHARED_BRIDGE_RETRY_MS = 100;
export const DEFAULT_SHARED_BRIDGE_PROBE_INTERVAL_MS = 500;
export const DEFAULT_BRIDGE_PROBE_TIMEOUT_MS = 600;

export class McpStdioPool extends EventEmitter {
  constructor(options = {}) {
    super();
    this.panels = Array.isArray(options.panels) ? options.panels : [];
    this.env = options.env || process.env;
    this.spawnImpl = options.spawnImpl || spawn;
    this.log = options.log || (() => {});
    this.requestTimeoutMs = options.requestTimeoutMs || DEFAULT_REQUEST_TIMEOUT_MS;
    this.restartBaseMs = options.restartBaseMs === undefined ? DEFAULT_RESTART_BASE_MS : options.restartBaseMs;
    this.restartMaxMs = options.restartMaxMs === undefined ? DEFAULT_RESTART_MAX_MS : options.restartMaxMs;
    this.snapshotTtlMs = options.snapshotTtlMs || DEFAULT_SNAPSHOT_TTL_MS;
    this.forceStdio = options.forceStdio === true || this.env.AGY_NATIVE_PANELS_FORCE_STDIO === '1';
    this.sharedBridgeWaitMs = options.sharedBridgeWaitMs === undefined ? DEFAULT_SHARED_BRIDGE_WAIT_MS : Math.max(0, Number(options.sharedBridgeWaitMs) || 0);
    this.sharedBridgeRetryMs = options.sharedBridgeRetryMs === undefined ? DEFAULT_SHARED_BRIDGE_RETRY_MS : Math.max(1, Number(options.sharedBridgeRetryMs) || 1);
    this.sharedBridgeProbeIntervalMs = options.sharedBridgeProbeIntervalMs === undefined
      ? (options.sharedBridgePollMs === undefined ? DEFAULT_SHARED_BRIDGE_PROBE_INTERVAL_MS : Math.max(1, Number(options.sharedBridgePollMs) || 1))
      : Math.max(0, Number(options.sharedBridgeProbeIntervalMs) || 0);
    this.sharedBridgeProbeMaxIntervalMs = options.sharedBridgeProbeMaxIntervalMs === undefined
      ? Math.max(this.sharedBridgeProbeIntervalMs, 5000)
      : Math.max(this.sharedBridgeProbeIntervalMs, Number(options.sharedBridgeProbeMaxIntervalMs) || 0);
    this.bridgeProbeTimeoutMs = options.bridgeProbeTimeoutMs || DEFAULT_BRIDGE_PROBE_TIMEOUT_MS;
    this.entries = new Map();
    this.closed = false;
    this.closePromise = null;
    this._closeController = new AbortController();
    this._knownSecrets = new Set();
    this._waitCancels = new Set();
  }

  _log(message) {
    try { this.log(this._redact(String(message))); } catch { /* 日志回调失败不影响进程池 */ }
  }

  _rememberSecret(token) {
    if (typeof token !== 'string' || token.length < 8) return;
    this._knownSecrets.add(token);
    if (this._knownSecrets.size > 64) {
      const oldest = this._knownSecrets.values().next().value;
      this._knownSecrets.delete(oldest);
    }
  }

  _redact(value) {
    let text = value === undefined || value === null ? '' : String(value);
    if (!text) return text;
    for (const secret of this._knownSecrets) {
      if (secret && text.includes(secret)) text = text.split(secret).join('[redacted]');
    }
    return text;
  }

  _redactDeep(value, depth = 0) {
    if (depth > 5 || value === null || value === undefined) return value;
    if (typeof value === 'string') return this._redact(value);
    if (Array.isArray(value)) return value.map((item) => this._redactDeep(item, depth + 1));
    if (typeof value === 'object') {
      const copy = {};
      for (const [key, item] of Object.entries(value)) copy[key] = this._redactDeep(item, depth + 1);
      return copy;
    }
    return value;
  }

  _sanitizeError(err) {
    if (!err || typeof err !== 'object') return err;
    try { if (typeof err.message === 'string') err.message = this._redact(err.message); } catch { /* 只读属性 */ }
    if (err instanceof RpcError) {
      try { err.rpcMessage = this._redact(String(err.rpcMessage || '')); } catch { /* 只读属性 */ }
      if (typeof err.data === 'string') err.data = this._redact(err.data);
      else if (err.data && typeof err.data === 'object') err.data = this._redactDeep(err.data);
    }
    return err;
  }

  _entryFor(panelId) {
    const panel = this.panels.find((item) => item.id === panelId);
    if (!panel) throw new Error('Unknown panel: ' + panelId);
    let entry = this.entries.get(panelId);
    if (!entry) {
      entry = {
        id: panelId,
        panel,
        fingerprint: fingerprint(panel),
        child: null,
        generation: 0,
        nextId: 1,
        pending: new Map(),
        parser: new JsonRpcFrameParser(),
        initPromise: null,
        busyPromise: null,
        upgradePromise: null,
        phase: 'idle',
        initialized: false,
        transport: 'idle',
        bridge: null,
        bridgePid: null,
        bridgeRefreshPromise: null,
        bridgeEpoch: 0,
        sharedPollTimer: null,
        sharedPollMisses: 0,
        sharedFallbackActive: false,
        sharedProbeCount: 0,
        sharedUpgrades: 0,
        sharedFallbacks: 0,
        html: null,
        htmlMtimeMs: null,
        snapshot: null,
        initSnapshot: null,
        snapshotAt: 0,
        tools: [],
        failures: 0,
        spawnCount: 0,
        restartTimer: null,
        restartAt: 0,
        lastError: null,
        lastErrorAt: 0,
        stderrTail: '',
        readyAt: 0,
        lastLatencyMs: null,
      };
      this.entries.set(panelId, entry);
    }
    return entry;
  }

  _childAlive(entry) {
    const child = entry.child;
    return Boolean(child && child.exitCode === null && child.signalCode === null && !child.killed);
  }

  _isAlive(entry) {
    if (entry.transport === 'shared-http') return Boolean(entry.bridge);
    if (entry.transport === 'stdio') return this._childAlive(entry);
    return false;
  }

  _canUseShared(entry) {
    return !this.closed && !this.forceStdio && Boolean(entry.panel && entry.panel.bridgeFile);
  }

  _clearSharedTransport(entry) {
    entry.bridge = null;
    entry.bridgePid = null;
    entry.bridgeRefreshPromise = null;
    if (entry.transport === 'shared-http') entry.transport = 'idle';
  }

  _clearSessionCaches(entry) {
    entry.html = null;
    entry.htmlMtimeMs = null;
    entry.snapshot = null;
    entry.initSnapshot = null;
    entry.snapshotAt = 0;
    entry.tools = [];
  }

  _stopSharedPoll(entry) {
    if (entry.sharedPollTimer) {
      clearTimeout(entry.sharedPollTimer);
      entry.sharedPollTimer = null;
    }
    entry.sharedPollMisses = 0;
  }

  _killChild(entry) {
    const child = entry.child;
    entry.child = null;
    entry.generation += 1;
    entry.initialized = false;
    if (!child) return;
    try { child.stdin?.end?.(); } catch { /* stdin 可能已关闭 */ }
    try { if (child.exitCode === null && child.signalCode === null) child.kill('SIGTERM'); } catch { /* 进程可能已退出 */ }
  }

  _spawnChild(entry) {
    if (this.closed) throw delayError('MCP pool is closed', 'POOL_CLOSED');
    const panel = entry.panel;
    // 私有 stdio 子进程必须带隔离标记，阻止上游再次启动共享桥并覆盖主 MCP 的描述文件。
    const env = { ...this.env, ...(panel.env || {}), AGY_NATIVE_PANELS_STDIO_CHILD: '1' };
    const child = this.spawnImpl(panel.command, panel.args, {
      cwd: panel.cwd || undefined,
      env,
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
      shell: false,
    });
    entry.generation += 1;
    const gen = entry.generation;
    entry.child = child;
    entry.parser = new JsonRpcFrameParser();
    entry.initialized = false;
    entry.transport = 'stdio';
    entry.bridge = null;
    entry.bridgePid = null;
    entry.bridgeRefreshPromise = null;
    entry.phase = 'starting';
    entry.spawnCount += 1;
    entry.stderrTail = '';
    if (!child || !child.stdout || !child.stdin) throw new Error('Spawn implementation returned no stdio pipes for ' + entry.id);
    child.stdout.on('data', (chunk) => this._onStdout(entry, gen, chunk));
    if (child.stderr) child.stderr.on('data', (chunk) => this._onStderr(entry, gen, chunk));
    child.stdin.on('error', (err) => this._onStdinError(entry, gen, err));
    child.on('error', (err) => this._onExit(entry, gen, null, null, err));
    child.on('exit', (code, signal) => this._onExit(entry, gen, code, signal, null));
    return child;
  }

  _onStdout(entry, gen, chunk) {
    if (entry.generation !== gen) return;
    let messages;
    try { messages = entry.parser.feed(chunk); } catch (err) { entry.lastError = this._redact('MCP parser failure: ' + err.message); return; }
    for (const message of messages) {
      if (!message || typeof message !== 'object') continue;
      if (message.id !== undefined && message.id !== null && entry.pending.has(message.id)) {
        const waiter = entry.pending.get(message.id);
        entry.pending.delete(message.id);
        clearTimeout(waiter.timer);
        if (message.error) waiter.reject(this._sanitizeError(new RpcError(message.error.code, message.error.message || 'Unknown error', message.error.data)));
        else waiter.resolve(message.result);
      } else if (message.method) {
        // 上游主动请求（如 sampling/createMessage）超出本宿主能力，直接回错误；通知忽略。
        if (message.id !== undefined && message.id !== null) {
          try { this._write(entry, { jsonrpc: '2.0', id: message.id, error: { code: -32601, message: 'Client method not supported' } }); } catch { /* 进程已退出 */ }
        }
      }
    }
  }

  _onStderr(entry, gen, chunk) {
    if (entry.generation !== gen) return;
    entry.stderrTail = (entry.stderrTail + chunk.toString('utf8')).slice(-4000);
  }

  _onStdinError(entry, gen, err) {
    if (entry.generation !== gen) return;
    this._failPending(entry, delayError('MCP stdin error: ' + err.message, 'TRANSPORT'));
  }

  _failPending(entry, error) {
    for (const [id, waiter] of entry.pending) {
      clearTimeout(waiter.timer);
      entry.pending.delete(id);
      waiter.reject(error);
    }
  }

  _write(entry, message) {
    const child = entry.child;
    if (!child || !child.stdin || child.stdin.destroyed || child.stdin.writableEnded) {
      throw delayError('MCP process for ' + entry.id + ' is not running', 'TRANSPORT');
    }
    const line = encodeJsonRpcFrame(message, 'ndjson');
    try { child.stdin.write(line); } catch (err) { throw delayError('MCP write failed for ' + entry.id + ': ' + err.message, 'TRANSPORT'); }
  }

  _requestStdio(entry, method, params, timeoutMs = this.requestTimeoutMs) {
    return new Promise((resolve, reject) => {
      const id = entry.nextId;
      entry.nextId += 1;
      const timer = setTimeout(() => {
        entry.pending.delete(id);
        reject(delayError('MCP request timeout after ' + timeoutMs + 'ms: ' + entry.id + ' ' + method, 'TIMEOUT'));
      }, timeoutMs);
      if (typeof timer.unref === 'function') timer.unref();
      entry.pending.set(id, { resolve, reject, timer, method });
      try {
        this._write(entry, { jsonrpc: '2.0', id, method, params: params || {} });
      } catch (err) {
        clearTimeout(timer);
        entry.pending.delete(id);
        reject(err);
      }
    });
  }

  _request(entry, method, params, timeoutMs = this.requestTimeoutMs) {
    if (entry.transport === 'shared-http') return this._sharedRequest(entry, method, params, timeoutMs);
    return this._requestStdio(entry, method, params, timeoutMs);
  }

  _notify(entry, method, params) {
    // 上游共享桥只接受带 id 的 JSON-RPC 请求，不转发 MCP 通知。
    if (entry.transport === 'shared-http') return;
    this._write(entry, { jsonrpc: '2.0', method, params: params || {} });
  }

  async _probeBridge(file) {
    const bridge = await probeSharedBridge(file, { timeoutMs: this.bridgeProbeTimeoutMs, signal: this._closeController.signal });
    if (bridge) this._rememberSecret(bridge.token);
    return bridge;
  }

  _waitMs(ms) {
    if (this.closed || ms <= 0) return Promise.resolve();
    return new Promise((resolve) => {
      let timer = null;
      let settled = false;
      const finish = () => {
        if (settled) return;
        settled = true;
        if (timer) clearTimeout(timer);
        this._waitCancels.delete(finish);
        resolve();
      };
      this._waitCancels.add(finish);
      timer = setTimeout(finish, ms);
      if (typeof timer.unref === 'function') timer.unref();
    });
  }

  async _selectSharedBridge(entry) {
    const deadline = Date.now() + this.sharedBridgeWaitMs;
    while (!this.closed) {
      const bridge = await this._probeBridge(entry.panel.bridgeFile);
      entry.sharedProbeCount += 1;
      if (bridge) return bridge;
      if (this.closed) return null;
      const remaining = deadline - Date.now();
      if (remaining <= 0) return null;
      await this._waitMs(Math.min(this.sharedBridgeRetryMs, remaining));
    }
    return null;
  }

  async _refreshBridgeForEntry(entry) {
    if (entry.bridgeRefreshPromise) return entry.bridgeRefreshPromise;
    const task = (async () => {
      const bridge = await this._probeBridge(entry.panel.bridgeFile);
      if (!bridge || this.closed || entry.transport !== 'shared-http') return null;
      entry.bridge = bridge;
      entry.bridgePid = bridge.pid;
      entry.bridgeEpoch += 1;
      return bridge;
    })();
    entry.bridgeRefreshPromise = task;
    task.finally(() => { if (entry.bridgeRefreshPromise === task) entry.bridgeRefreshPromise = null; }).catch(() => {});
    return task;
  }

  async _sharedRequest(entry, method, params, timeoutMs = this.requestTimeoutMs) {
    let lastError = null;
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const bridge = entry.bridge;
      if (!bridge || entry.transport !== 'shared-http') {
        throw delayError('Shared bridge unavailable for ' + entry.id, 'SHARED_HTTP_UNAVAILABLE');
      }
      const id = entry.nextId;
      entry.nextId += 1;
      try {
        const response = await sendSharedRpc(bridge, { jsonrpc: '2.0', id, method, params: params || {} }, { timeoutMs, signal: this._closeController.signal });
        if (response.error) throw new RpcError(response.error.code, response.error.message || 'Unknown error', response.error.data);
        if (!Object.prototype.hasOwnProperty.call(response, 'result')) throw delayError('Shared bridge returned no JSON-RPC result', 'SHARED_HTTP_PROTOCOL');
        if (response.id !== id) throw delayError('Shared bridge returned a mismatched or missing JSON-RPC id', 'SHARED_HTTP_PROTOCOL');
        return response.result;
      } catch (err) {
        const error = this._sanitizeError(err);
        if (error instanceof RpcError) throw error;
        lastError = error;
        if (attempt === 0 && isSharedTransportError(error)) {
          const refreshed = await this._refreshBridgeForEntry(entry);
          if (refreshed) continue;
        }
        throw error;
      }
    }
    throw lastError || new Error('Shared bridge request failed');
  }

  _recordFailure(entry, err) {
    entry.failures += 1;
    entry.lastError = this._redact(String(err && err.message || err));
    entry.lastErrorAt = Date.now();
    entry.initialized = false;
    entry.phase = 'error';
  }

  _scheduleRestart(entry) {
    if (this.closed || entry.restartTimer || !entry.panel.enabled) return;
    const delay = computeRestartDelay(entry.failures, this.restartBaseMs, this.restartMaxMs);
    entry.restartAt = Date.now() + delay;
    entry.restartTimer = setTimeout(() => {
      entry.restartTimer = null;
      entry.restartAt = 0;
      if (this.closed || !entry.panel.enabled) return;
      this._beginInit(entry).catch((err) => this._log('MCP restart failed for ' + entry.id + ': ' + String(err && err.message || err)));
    }, delay);
    if (typeof entry.restartTimer.unref === 'function') entry.restartTimer.unref();
  }

  _onExit(entry, gen, code, signal, spawnError) {
    if (entry.generation !== gen || entry.exitedGeneration === gen) return;
    entry.exitedGeneration = gen;
    const reason = spawnError ? 'spawn error: ' + spawnError.message : 'exited (code=' + code + ', signal=' + signal + ')';
    entry.child = null;
    entry.initialized = false;
    entry.transport = 'idle';
    entry.bridge = null;
    entry.bridgePid = null;
    this._stopSharedPoll(entry);
    this._clearSessionCaches(entry);
    this._failPending(entry, delayError('MCP process for ' + entry.id + ' ' + reason, 'TRANSPORT'));
    if (this.closed) return;
    this._recordFailure(entry, new Error('MCP process for ' + entry.id + ' ' + reason));
    this.emit('invalidated', { panelId: entry.id, reason: entry.lastError });
    this._scheduleRestart(entry);
  }

  _invalidate(entry, reason) {
    if (this.closed) return;
    const wasShared = entry.transport === 'shared-http';
    if (!entry.child && !wasShared && entry.restartTimer) return;
    const rawText = typeof reason === 'string' ? reason : String(reason && reason.message || reason);
    const errText = this._redact(rawText);
    this._failPending(entry, delayError('MCP session invalidated for ' + entry.id + ': ' + errText, 'INVALIDATED'));
    this._stopSharedPoll(entry);
    this._killChild(entry);
    entry.pending.clear();
    this._clearSharedTransport(entry);
    entry.transport = 'idle';
    this._clearSessionCaches(entry);
    this._recordFailure(entry, new Error(errText));
    this.emit('invalidated', { panelId: entry.id, reason: errText });
    this._scheduleRestart(entry);
  }

  _beginInit(entry, options = {}) {
    if (entry.initPromise) return entry.initPromise;
    if (this.closed) return Promise.reject(delayError('MCP pool is closed', 'POOL_CLOSED'));
    if (entry.restartTimer) { clearTimeout(entry.restartTimer); entry.restartTimer = null; entry.restartAt = 0; }
    const p = this._initSession(entry, options);
    entry.initPromise = p;
    p.finally(() => { if (entry.initPromise === p) entry.initPromise = null; }).catch(() => {});
    return p;
  }

  async _initSession(entry, options = {}) {
    const startedAt = Date.now();
    let allowShared = options.allowShared === undefined ? !entry.sharedFallbackActive : Boolean(options.allowShared);
    if (options.preloadedBridge) {
      entry.bridge = options.preloadedBridge;
      entry.bridgePid = options.preloadedBridge.pid;
      entry.transport = 'shared-http';
    }
    for (let round = 0; ; round += 1) {
      let usedShared = false;
      try {
        if (this.closed) throw delayError('MCP pool is closed', 'POOL_CLOSED');
        entry.pending.clear();
        if (entry.transport === 'shared-http' && entry.bridge) {
          usedShared = true;
        } else {
          let bridge = null;
          if (allowShared && this._canUseShared(entry)) bridge = await this._selectSharedBridge(entry);
          if (this.closed) throw delayError('MCP pool is closed', 'POOL_CLOSED');
          if (bridge) {
            entry.transport = 'shared-http';
            entry.bridge = bridge;
            entry.bridgePid = bridge.pid;
            entry.initialized = false;
            entry.phase = 'starting';
            entry.sharedFallbackActive = false;
            usedShared = true;
          } else {
            entry.transport = 'idle';
            entry.bridge = null;
            entry.bridgePid = null;
            entry.bridgeRefreshPromise = null;
            if (this._canUseShared(entry)) entry.sharedFallbackActive = true;
            this._spawnChild(entry);
            usedShared = false;
          }
        }
        if (usedShared) this._stopSharedPoll(entry);
        const panel = entry.panel;
        await this._request(entry, 'initialize', {
          protocolVersion: '2024-11-05',
          capabilities: {},
          clientInfo: { name: PLUGIN_ID, version: PLUGIN_VERSION },
        });
        if (!usedShared) this._notify(entry, 'notifications/initialized', {});
        // 并行获取 HTML 资源、工具清单与初始化工具快照，保持请求顺序同时消除串行往返耗时。
        const [resource, listed, rawSnapshot] = await Promise.all([
          this._request(entry, 'resources/read', { uri: panel.resourceUri }),
          this._request(entry, 'tools/list', {}).catch(() => null),
          this._request(entry, 'tools/call', { name: panel.initTool, arguments: panel.initArgs || {} }),
        ]);
        const contents = resource && Array.isArray(resource.contents) ? resource.contents : [];
        const first = contents[0];
        const html = first && typeof first.text === 'string' ? this._redact(first.text) : '';
        if (!html.trim() || !/<[a-z!]/i.test(html)) throw new Error('resources/read returned no HTML for ' + panel.id + ' (' + panel.resourceUri + ')');
        if (!rawSnapshot || typeof rawSnapshot !== 'object' || rawSnapshot.isError) {
          throw new Error('initTool ' + panel.initTool + ' failed: ' + this._redact(toolResultText(rawSnapshot).slice(0, 300)));
        }
        const snapshot = this._redactDeep(rawSnapshot);
        const tools = listed && Array.isArray(listed.tools) ? this._redactDeep(listed.tools) : [];
        entry.html = html;
        entry.htmlMtimeMs = statMtimeMs(panel.args[0]);
        entry.snapshot = snapshot;
        entry.initSnapshot = snapshot;
        entry.snapshotAt = Date.now();
        entry.tools = tools;
        entry.readyAt = Date.now();
        entry.phase = 'ready';
        entry.initialized = true;
        entry.failures = 0;
        entry.lastError = null;
        entry.lastLatencyMs = Date.now() - startedAt;
        if (usedShared) {
          entry.sharedFallbackActive = false;
          if (options.preloadedBridge) entry.sharedUpgrades += 1;
          this._stopSharedPoll(entry);
        } else if (this._canUseShared(entry)) {
          this._scheduleSharedPoll(entry);
        }
        this.emit('ready', { panelId: entry.id, ms: entry.lastLatencyMs, htmlBytes: html.length, snapshotAt: entry.snapshotAt, transport: entry.transport });
        return;
      } catch (rawErr) {
        const err = this._sanitizeError(rawErr);
        if (this.closed) throw err;
        const wasShared = usedShared && isSharedTransportError(err);
        this._failPending(entry, delayError('MCP session failed for ' + entry.id + ': ' + err.message, 'INVALIDATED'));
        entry.pending.clear();
        if (wasShared && round === 0 && allowShared && this._canUseShared(entry)) {
          this._stopSharedPoll(entry);
          this._clearSharedTransport(entry);
          entry.transport = 'idle';
          entry.initialized = false;
          entry.sharedFallbackActive = true;
          this._clearSessionCaches(entry);
          allowShared = false;
          this._log('shared bridge unavailable for ' + entry.id + '; using private stdio');
          continue;
        }
        this._stopSharedPoll(entry);
        this._killChild(entry);
        this._clearSharedTransport(entry);
        entry.transport = 'idle';
        entry.initialized = false;
        this._clearSessionCaches(entry);
        entry.phase = 'error';
        this._recordFailure(entry, err);
        this._scheduleRestart(entry);
        throw err;
      }
    }
  }

  _ensureReady(entry, options = {}) {
    if (this.closed) return Promise.reject(delayError('MCP pool is closed', 'POOL_CLOSED'));
    if (entry.initialized && this._isAlive(entry) && entry.html) return Promise.resolve();
    if (entry.initPromise) return entry.initPromise;
    if (entry.restartTimer) { clearTimeout(entry.restartTimer); entry.restartTimer = null; entry.restartAt = 0; }
    return this._beginInit(entry, options);
  }

  _scheduleSharedPoll(entry) {
    if (this.closed || this.forceStdio || !entry.panel.bridgeFile || entry.transport !== 'stdio' || !entry.initialized || entry.sharedPollTimer) return;
    if (!(this.sharedBridgeProbeIntervalMs > 0)) return;
    const base = this.sharedBridgeProbeIntervalMs;
    const maxDelay = Math.max(base, this.sharedBridgeProbeMaxIntervalMs || 5000);
    const delay = Math.min(maxDelay, base * Math.pow(2, Math.min(6, entry.sharedPollMisses || 0)));
    entry.sharedPollTimer = setTimeout(() => {
      entry.sharedPollTimer = null;
      if (this.closed || entry.transport !== 'stdio' || !entry.initialized) return;
      this._tryUpgradeToShared(entry).then((upgraded) => {
        if (upgraded || this.closed || entry.transport !== 'stdio' || !entry.initialized) return;
        entry.sharedPollMisses = Math.min(6, (entry.sharedPollMisses || 0) + 1);
        this._scheduleSharedPoll(entry);
      }).catch((err) => {
        this._log('shared bridge probe failed for ' + entry.id + ': ' + String(err && err.message || err));
        entry.sharedPollMisses = Math.min(6, (entry.sharedPollMisses || 0) + 1);
        this._scheduleSharedPoll(entry);
      });
    }, delay);
    if (typeof entry.sharedPollTimer.unref === 'function') entry.sharedPollTimer.unref();
  }

  async _tryUpgradeToShared(entry) {
    if (this.closed || this.forceStdio || !entry.panel || !entry.panel.enabled || !entry.panel.bridgeFile) return false;
    if (entry.transport !== 'stdio' || !entry.initialized || !this._childAlive(entry)) return false;
    if (entry.upgradePromise) return entry.upgradePromise;
    const task = (async () => {
      const bridge = await this._probeBridge(entry.panel.bridgeFile);
      entry.sharedProbeCount += 1;
      if (!bridge || this.closed || entry.transport !== 'stdio' || !entry.initialized || !entry.panel.enabled) return false;
      this._stopSharedPoll(entry);
      this._killChild(entry);
      this._clearSessionCaches(entry);
      entry.transport = 'shared-http';
      entry.bridge = bridge;
      entry.bridgePid = bridge.pid;
      entry.bridgeEpoch += 1;
      entry.sharedFallbackActive = false;
      entry.phase = 'starting';
      try {
        await this._initSession(entry, { allowShared: true, preloadedBridge: bridge });
        return entry.transport === 'shared-http' && entry.initialized;
      } catch (err) {
        this._log('shared bridge upgrade failed for ' + entry.id + ': ' + String(err && err.message || err));
        return false;
      }
    })();
    entry.upgradePromise = task;
    entry.initPromise = task;
    task.finally(() => {
      if (entry.upgradePromise === task) entry.upgradePromise = null;
      if (entry.initPromise === task) entry.initPromise = null;
    }).catch(() => {});
    return task;
  }

  async probeSharedBridges() {
    const tasks = [];
    for (const entry of this.entries.values()) {
      if (entry.transport === 'stdio' && entry.initialized && entry.panel.enabled && entry.panel.bridgeFile && !this.forceStdio) {
        tasks.push(this._tryUpgradeToShared(entry));
      }
    }
    await Promise.all(tasks);
    return this.statusAll();
  }

  async checkSharedBridges() {
    return this.probeSharedBridges();
  }

  async _fallbackToStdio(entry, reason) {
    if (this.closed || entry.transport !== 'shared-http') return;
    entry.sharedFallbacks += 1;
    entry.sharedFallbackActive = true;
    this._stopSharedPoll(entry);
    this._failPending(entry, delayError('Shared bridge failed for ' + entry.id + ': ' + this._redact(String(reason && reason.message || reason)), 'SHARED_HTTP_UNAVAILABLE'));
    this._clearSharedTransport(entry);
    entry.transport = 'idle';
    entry.initialized = false;
    this._clearSessionCaches(entry);
    entry.phase = 'starting';
    await this._ensureReady(entry, { allowShared: false });
  }

  async prewarm(panelId) {
    const entry = this._entryFor(panelId);
    if (!entry.panel.enabled) return this.status(panelId);
    if (entry.initialized && this._isAlive(entry)) return this.status(panelId);
    try {
      await this._ensureReady(entry);
    } catch { /* 状态里保留 lastError，按退避自动重试 */ }
    return this.status(panelId);
  }

  async startAll() {
    const results = {};
    const tasks = [];
    for (const panel of this.panels) {
      if (!panel.enabled) { results[panel.id] = this.status(panel.id); continue; }
      tasks.push(this.prewarm(panel.id).then((status) => { results[panel.id] = status; }));
    }
    await Promise.all(tasks);
    return results;
  }

  async callTool(panelId, name, args = {}, options = {}) {
    const entry = this._entryFor(panelId);
    if (!entry.panel.enabled) throw new Error('Panel is disabled: ' + panelId);
    if (typeof name !== 'string' || !name) throw new Error('Tool name is required');
    const timeoutMs = options.timeoutMs || this.requestTimeoutMs;
    const startedAt = Date.now();
    let lastError = null;
    for (let attempt = 0; attempt < 2; attempt += 1) {
      try {
        await this._ensureReady(entry);
        const result = this._redactDeep(await this._request(entry, 'tools/call', { name, arguments: args && typeof args === 'object' ? args : {} }, timeoutMs));
        if (result && typeof result === 'object') {
          entry.snapshot = result;
          entry.snapshotAt = Date.now();
          entry.lastLatencyMs = Date.now() - startedAt;
          this.emit('snapshot', { panelId, result, reason: 'tool', name });
        }
        return result;
      } catch (rawErr) {
        const err = this._sanitizeError(rawErr);
        lastError = err;
        if (err instanceof RpcError) throw err;
        if (this.closed) throw err;
        if (entry.transport === 'shared-http' && attempt === 0) {
          try { await this._fallbackToStdio(entry, err); } catch (fallbackErr) { throw this._sanitizeError(fallbackErr); }
          continue;
        }
        if (attempt === 0) { this._invalidate(entry, err); continue; }
        throw err;
      }
    }
    throw lastError || new Error('callTool failed');
  }

  async callRaw(panelId, method, params = {}, options = {}) {
    const entry = this._entryFor(panelId);
    if (!entry.panel.enabled) throw new Error('Panel is disabled: ' + panelId);
    const timeoutMs = options.timeoutMs || this.requestTimeoutMs;
    for (let attempt = 0; attempt < 2; attempt += 1) {
      try {
        await this._ensureReady(entry);
        return this._redactDeep(await this._request(entry, method, params, timeoutMs));
      } catch (rawErr) {
        const err = this._sanitizeError(rawErr);
        if (err instanceof RpcError) throw err;
        if (this.closed) throw err;
        if (entry.transport === 'shared-http' && attempt === 0) {
          try { await this._fallbackToStdio(entry, err); } catch (fallbackErr) { throw this._sanitizeError(fallbackErr); }
          continue;
        }
        if (attempt === 0) { this._invalidate(entry, err); continue; }
        throw err;
      }
    }
    throw new Error('callRaw failed');
  }

  isHtmlStale(panelId) {
    const entry = this.entries.get(panelId);
    if (!entry || !entry.initialized) return false;
    const scriptFile = entry.panel.args && entry.panel.args[0];
    if (!scriptFile) return false;
    const current = statMtimeMs(scriptFile);
    if (current === null) return false;
    if (entry.htmlMtimeMs === null) { entry.htmlMtimeMs = current; return false; }
    return current !== entry.htmlMtimeMs;
  }

  isSnapshotStale(panelId, maxAgeMs = this.snapshotTtlMs) {
    const entry = this.entries.get(panelId);
    if (!entry || !entry.snapshotAt) return true;
    return Date.now() - entry.snapshotAt >= maxAgeMs;
  }

  // 同步取缓存：切回面板可立即拿到旧 HTML 与最新快照，过期刷新交给 refreshPanel 异步完成。
  openPanelData(panelId) {
    if (this.closed) return null;
    const entry = this.entries.get(panelId);
    if (!entry || !entry.html) return null;
    return {
      panelId,
      html: entry.html,
      resourceUri: entry.panel.resourceUri,
      snapshot: entry.snapshot,
      initSnapshot: entry.initSnapshot,
      snapshotAt: entry.snapshotAt,
      stale: this.isSnapshotStale(panelId),
      phase: entry.phase,
    };
  }

  async refreshPanel(panelId, options = {}) {
    const entry = this._entryFor(panelId);
    if (!entry.panel.enabled) throw new Error('Panel is disabled: ' + panelId);
    if (entry.busyPromise) return entry.busyPromise;
    const task = (async () => {
      if (!this.forceStdio && entry.panel.bridgeFile && entry.transport === 'stdio' && entry.initialized) {
        await this._tryUpgradeToShared(entry);
      }
      let handledSharedFailure = false;
      for (;;) {
        await this._ensureReady(entry);
        const changed = this.isHtmlStale(panelId);
        if (options.forceHtml || changed) {
          const reason = changed ? 'HTML source mtime changed' : 'forced HTML refresh';
          this._invalidate(entry, reason);
          await this._ensureReady(entry);
          return { panelId, htmlChanged: true, snapshot: entry.snapshot, snapshotAt: entry.snapshotAt, phase: entry.phase, transport: entry.transport };
        }
        let result;
        try {
          result = this._redactDeep(await this._request(entry, 'tools/call', { name: entry.panel.initTool, arguments: entry.panel.initArgs || {} }));
        } catch (rawErr) {
          const err = this._sanitizeError(rawErr);
          if (err instanceof RpcError) throw err;
          if (this.closed) throw err;
          if (entry.transport === 'shared-http' && !handledSharedFailure) {
            handledSharedFailure = true;
            await this._fallbackToStdio(entry, err);
            continue;
          }
          this._invalidate(entry, err);
          throw err;
        }
        if (!result || typeof result !== 'object' || result.isError) throw new Error('initTool refresh failed: ' + this._redact(toolResultText(result).slice(0, 300)));
        entry.snapshot = result;
        entry.initSnapshot = result;
        entry.snapshotAt = Date.now();
        this.emit('snapshot', { panelId, result, reason: 'refresh' });
        return { panelId, htmlChanged: false, snapshot: result, snapshotAt: entry.snapshotAt, phase: entry.phase, transport: entry.transport };
      }
    })();
    entry.busyPromise = task;
    task.finally(() => { if (entry.busyPromise === task) entry.busyPromise = null; }).catch(() => {});
    return task;
  }

  status(panelId) {
    const entry = this.entries.get(panelId);
    if (!entry) {
      const panel = this.panels.find((item) => item.id === panelId);
      return {
        id: panelId, enabled: panel ? Boolean(panel.enabled) : false, phase: 'idle', ready: false,
        pid: null, childPid: null, bridgePid: null, transport: 'idle', initialized: false, hasHtml: false,
        htmlBytes: 0, snapshotAt: 0, htmlMtimeMs: null, restarts: 0, failures: 0, lastError: null,
        lastErrorAt: 0, readyAt: 0, lastLatencyMs: null, spawnCount: 0, nextRestartAt: 0, pendingRequests: 0,
      };
    }
    const transport = ['shared-http', 'stdio', 'idle'].includes(entry.transport) ? entry.transport : 'idle';
    const childAlive = this._childAlive(entry);
    const sharedActive = transport === 'shared-http' && Boolean(entry.bridge);
    const alive = transport === 'shared-http' ? sharedActive : (transport === 'stdio' ? childAlive : false);
    const childPid = transport === 'stdio' && childAlive && entry.child ? entry.child.pid || null : null;
    return {
      id: entry.id,
      enabled: Boolean(entry.panel.enabled),
      phase: entry.phase,
      ready: Boolean(entry.initialized && alive),
      initialized: entry.initialized && alive,
      transport,
      pid: childPid,
      childPid,
      bridgePid: sharedActive ? entry.bridgePid || null : null,
      hasHtml: Boolean(entry.html),
      htmlBytes: entry.html ? entry.html.length : 0,
      snapshotAt: entry.snapshotAt || 0,
      htmlMtimeMs: entry.htmlMtimeMs,
      failures: entry.failures,
      restarts: Math.max(0, entry.spawnCount - 1),
      spawnCount: entry.spawnCount,
      nextRestartAt: entry.restartTimer ? entry.restartAt : 0,
      lastError: entry.lastError ? this._redact(entry.lastError) : null,
      lastErrorAt: entry.lastErrorAt,
      readyAt: entry.readyAt || 0,
      lastLatencyMs: entry.lastLatencyMs,
      pendingRequests: entry.pending.size,
      stderrTail: this._redact(entry.stderrTail || ''),
      sharedFallbacks: entry.sharedFallbacks,
      sharedUpgrades: entry.sharedUpgrades,
    };
  }

  statusAll() {
    return this.panels.map((panel) => {
      const info = this.status(panel.id);
      delete info.stderrTail;
      return info;
    });
  }

  // 面板定义或启停配置变化时更新：停用的进程立即清理，变更的进程重建。
  updatePanels(nextPanels) {
    this.panels = Array.isArray(nextPanels) ? nextPanels : [];
    for (const panel of this.panels) {
      const entry = this.entries.get(panel.id);
      if (entry) {
        if (!panel.enabled) {
          this._evict(entry, 'panel disabled');
          entry.panel = panel;
          entry.fingerprint = fingerprint(panel);
        } else if (entry.fingerprint !== fingerprint(panel)) {
          this._evict(entry, 'panel definition changed');
          entry.panel = panel;
          entry.fingerprint = fingerprint(panel);
        } else entry.panel = panel;
      }
    }
    for (const id of [...this.entries.keys()]) {
      if (!this.panels.some((panel) => panel.id === id)) this._evict(this.entries.get(id), 'panel removed');
    }
  }

  _evict(entry, reason) {
    if (entry.restartTimer) { clearTimeout(entry.restartTimer); entry.restartTimer = null; entry.restartAt = 0; }
    this._stopSharedPoll(entry);
    this._failPending(entry, delayError('MCP panel evicted: ' + reason, 'EVICTED'));
    this._killChild(entry);
    entry.pending.clear();
    this._clearSharedTransport(entry);
    entry.transport = 'idle';
    entry.initialized = false;
    this._clearSessionCaches(entry);
    entry.phase = 'idle';
    entry.failures = 0;
    entry.lastError = null;
    entry.lastErrorAt = 0;
    entry.spawnCount = 0;
    entry.lastLatencyMs = null;
    entry.stderrTail = '';
    entry.sharedFallbackActive = false;
    entry.bridgeEpoch += 1;
  }

  async close(options = {}) {
    if (this.closePromise) return this.closePromise;
    this.closed = true;
    try { this._closeController.abort(); } catch { /* 已中止 */ }
    for (const cancel of [...this._waitCancels]) { try { cancel(); } catch { /* 已清理 */ } }
    this._waitCancels.clear();
    const timeoutMs = options.timeoutMs || 1500;
    this.closePromise = (async () => {
      const waits = [];
      for (const entry of this.entries.values()) {
        if (entry.restartTimer) { clearTimeout(entry.restartTimer); entry.restartTimer = null; entry.restartAt = 0; }
        this._stopSharedPoll(entry);
        this._clearSharedTransport(entry);
        entry.transport = 'idle';
        entry.bridgeEpoch += 1;
        this._failPending(entry, delayError('MCP pool is closed', 'POOL_CLOSED'));
        entry.pending.clear();
        const child = entry.child;
        entry.child = null;
        entry.generation += 1;
        entry.initialized = false;
        entry.phase = 'closed';
        entry.html = null;
        entry.snapshot = null;
        entry.initSnapshot = null;
        if (!child) continue;
        waits.push(new Promise((resolve) => {
          let settled = false;
          const finish = () => { if (!settled) { settled = true; resolve(); } };
          try { child.once('exit', finish); child.once('close', finish); child.once('error', finish); } catch { /* 已退出 */ }
          try { child.stdin?.end?.(); } catch { /* ignore */ }
          try { if (child.exitCode === null && child.signalCode === null) child.kill('SIGTERM'); } catch { /* ignore */ }
          const hardTimer = setTimeout(() => {
            if (settled) return;
            try {
              if (child.exitCode === null && child.signalCode === null) {
                if (process.platform === 'win32' && child.pid) spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
                else child.kill('SIGKILL');
              }
            } catch { /* ignore */ }
            finish();
          }, Math.min(600, timeoutMs));
          if (typeof hardTimer.unref === 'function') hardTimer.unref();
          child.once('close', () => clearTimeout(hardTimer));
          child.once('exit', () => clearTimeout(hardTimer));
        }));
      }
      if (waits.length) {
        await Promise.race([Promise.all(waits), new Promise((resolve) => { const t = setTimeout(resolve, timeoutMs); if (typeof t.unref === 'function') t.unref(); })]);
      }
      this.entries.clear();
      this.removeAllListeners();
    })();
    return this.closePromise;
  }
}
