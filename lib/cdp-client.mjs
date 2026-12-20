import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { EventEmitter } from 'node:events';
import crypto from 'node:crypto';
import { PLUGIN_ID, PLUGIN_VERSION } from './panel-registry.mjs';
import { NodeLoopbackWebSocket } from './loopback-websocket.mjs';

export function parseDevToolsActivePort(text) {
  const lines = String(text || '').split(/\r?\n/).map((line) => line.trim());
  const port = Number(lines[0]);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('DevToolsActivePort does not contain a valid port');
  return port;
}

export function devToolsActivePortCandidates(env = process.env) {
  const candidates = [];
  for (const key of ['ANTIGRAVITY_CDP_PORT_FILE', 'AGY_BROWSER_ACTIVE_PORT_FILE']) {
    if (env[key]) candidates.push(env[key]);
  }
  if (env.APPDATA) candidates.push(path.join(env.APPDATA, 'Antigravity', 'DevToolsActivePort'));
  const home = env.USERPROFILE || env.HOME || os.homedir();
  if (process.platform === 'darwin') candidates.push(path.join(home, 'Library', 'Application Support', 'Antigravity', 'DevToolsActivePort'));
  else if (process.platform !== 'win32') candidates.push(path.join(env.XDG_CONFIG_HOME || path.join(home, '.config'), 'Antigravity', 'DevToolsActivePort'));
  if (env.APPDATA) candidates.push(path.join(home, 'AppData', 'Roaming', 'Antigravity', 'DevToolsActivePort'));
  return [...new Set(candidates)];
}

export function loadDevToolsActivePort(options = {}) {
  const env = options.env || process.env;
  const tried = [];
  for (const file of devToolsActivePortCandidates(env)) {
    tried.push(file);
    try {
      const port = parseDevToolsActivePort(fs.readFileSync(file, 'utf8'));
      return { port, file };
    } catch { /* 尝试下一个候选路径 */ }
  }
  const err = new Error('DevToolsActivePort was not found; start Antigravity or set ANTIGRAVITY_CDP_PORT_FILE');
  err.tried = tried;
  throw err;
}

const ELECTRON_PAGE_URL = /^https?:\/\/(?:127\.0\.0\.1|localhost):\d+\//;

export function isAntigravityPageTarget(target) {
  if (!target || target.type !== 'page') return false;
  if (typeof target.webSocketDebuggerUrl !== 'string' || !/^wss?:\/\//.test(target.webSocketDebuggerUrl)) return false;
  if (typeof target.url !== 'string' || !ELECTRON_PAGE_URL.test(target.url)) return false;
  if (/devtools/i.test(target.title || '') || /devtools/i.test(target.url)) return false;
  return true;
}

export function selectMainTarget(targets) {
  if (!Array.isArray(targets)) return null;
  const candidates = targets.filter(isAntigravityPageTarget);
  if (!candidates.length) return null;
  let best = null;
  let bestScore = -Infinity;
  candidates.forEach((target, index) => {
    let score = 0;
    try {
      const parsed = new URL(target.url);
      if (/^\/c\//.test(parsed.pathname)) score += 50;
      if (parsed.hostname === '127.0.0.1') score += 5;
    } catch { /* ignore */ }
    if (/Antigravity/i.test(target.title || '')) score += 15;
    if (target.webSocketDebuggerUrl) score += 1;
    score -= index * 0.001;
    if (score > bestScore) { bestScore = score; best = target; }
  });
  return best;
}

export async function discoverTargetInfo(options = {}) {
  const env = options.env || process.env;
  const fetchImpl = options.fetchImpl || globalThis.fetch;
  const { port, file } = options.port ? { port: options.port, file: null } : loadDevToolsActivePort({ env });
  if (typeof fetchImpl !== 'function') throw new Error('fetch implementation is unavailable');
  let response;
  try {
    response = await fetchImpl('http://127.0.0.1:' + port + '/json/list', { signal: AbortSignal.timeout(options.timeoutMs || 4000) });
  } catch (err) {
    throw new Error('Unable to query Antigravity DevTools endpoint on port ' + port + ': ' + String(err && err.message || err));
  }
  if (!response.ok) throw new Error('Antigravity DevTools endpoint returned HTTP ' + response.status);
  const targets = await response.json();
  const target = selectMainTarget(targets);
  if (!target) throw new Error('No Antigravity main page target is available on port ' + port);
  return { target, port, file, targetCount: Array.isArray(targets) ? targets.length : 0 };
}

export async function discoverMainTarget(options = {}) {
  return (await discoverTargetInfo(options)).target;
}

function eventText(data) {
  if (typeof data === 'string') return Promise.resolve(data);
  if (Buffer.isBuffer(data)) return Promise.resolve(data.toString('utf8'));
  if (data instanceof ArrayBuffer) return Promise.resolve(Buffer.from(data).toString('utf8'));
  if (ArrayBuffer.isView(data)) return Promise.resolve(Buffer.from(data.buffer, data.byteOffset, data.byteLength).toString('utf8'));
  if (data && typeof data.text === 'function') return data.text();
  return Promise.resolve(String(data));
}

// 极简 CDP 客户端：优先使用运行时原生 WebSocket；Node 20 自动改用零依赖回环客户端，事件以 'event' 发出。
export class CdpConnection extends EventEmitter {
  constructor(url, options = {}) {
    super();
    this.url = url;
    this.WebSocketImpl = options.WebSocketImpl || (typeof globalThis.WebSocket === 'function' ? globalThis.WebSocket : NodeLoopbackWebSocket);
    this.log = options.log || (() => {});
    this.ws = null;
    this.nextId = 1;
    this.pending = new Map();
    this.opened = false;
    this.closedByUser = false;
    this.requestTimeoutMs = options.requestTimeoutMs || 15000;
  }

  connect() {
    if (this.ws) return Promise.reject(new Error('CDP connection already created'));
    if (typeof this.WebSocketImpl !== 'function') return Promise.reject(new Error('WebSocket is unavailable in this Node runtime'));
    return new Promise((resolve, reject) => {
      let settled = false;
      const timer = setTimeout(() => { if (settled) return; settled = true; try { ws?.close?.(); } catch { /* ignore */ } reject(new Error('CDP WebSocket connect timeout')); }, this.requestTimeoutMs);
      if (typeof timer.unref === 'function') timer.unref();
      const finish = (fn, value) => { if (settled) return; settled = true; clearTimeout(timer); fn(value); };
      let ws;
      try { ws = new this.WebSocketImpl(this.url); } catch (err) { finish(reject, err); return; }
      this.ws = ws;
      try { ws.binaryType = 'arraybuffer'; } catch { /* ignore */ }
      ws.addEventListener('open', () => {
        if (this.closedByUser) { try { ws.close(); } catch { /* ignore */ } finish(reject, new Error('CDP connection closed during connect')); return; }
        this.opened = true;
        this.emit('open');
        finish(resolve, this);
      });
      ws.addEventListener('message', (event) => { eventText(event.data).then((text) => this._onText(text)).catch((err) => this.log('CDP message decode error: ' + String(err && err.message || err))); });
      ws.addEventListener('error', () => {
        const err = new Error('CDP WebSocket error');
        this.emit('socket-error', err);
        if (!this.opened) finish(reject, err);
      });
      ws.addEventListener('close', (event) => {
        const wasOpen = this.opened;
        this.opened = false;
        this.ws = null;
        const info = { code: event && event.code || 0, reason: event && event.reason || '' };
        this._rejectPending(new Error('CDP connection closed'));
        if (!wasOpen) finish(reject, new Error('CDP WebSocket closed before open'));
        else this.emit('disconnected', info);
      });
    });
  }

  _onText(text) {
    let message;
    try { message = JSON.parse(text); } catch { this.log('CDP received non-JSON frame'); return; }
    if (!message || typeof message !== 'object') return;
    if (message.id !== undefined && this.pending.has(message.id)) {
      const waiter = this.pending.get(message.id);
      this.pending.delete(message.id);
      clearTimeout(waiter.timer);
      if (message.error) waiter.reject(new Error('CDP error ' + (message.error.code || '?') + ': ' + (message.error.message || 'unknown')));
      else waiter.resolve(message.result);
    } else if (message.method) {
      this.emit('event', message);
      this.emit(message.method, message.params || {});
    }
  }

  _rejectPending(error) {
    for (const [id, waiter] of this.pending) { clearTimeout(waiter.timer); this.pending.delete(id); waiter.reject(error); }
  }

  send(method, params = {}, options = {}) {
    return new Promise((resolve, reject) => {
      const ws = this.ws;
      if (this.closedByUser || !ws || ws.readyState !== 1) { reject(new Error('CDP connection is not open')); return; }
      const id = this.nextId;
      this.nextId += 1;
      const timeoutMs = options.timeoutMs || this.requestTimeoutMs;
      const timer = setTimeout(() => { this.pending.delete(id); reject(new Error('CDP request timeout: ' + method)); }, timeoutMs);
      if (typeof timer.unref === 'function') timer.unref();
      this.pending.set(id, { resolve, reject, timer, method });
      try { ws.send(JSON.stringify({ id, method, params })); } catch (err) { clearTimeout(timer); this.pending.delete(id); reject(err); }
    });
  }

  close() {
    if (this.closedByUser) return;
    this.closedByUser = true;
    this.opened = false;
    this._rejectPending(new Error('CDP connection closed by client'));
    const ws = this.ws;
    this.ws = null;
    try { if (ws && (ws.readyState === 0 || ws.readyState === 1)) ws.close(); } catch { /* ignore */ }
  }
}
