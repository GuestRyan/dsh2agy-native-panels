import fs from 'node:fs';
import http from 'node:http';

// 共享桥只允许未加密的本机回环地址。令牌仅放在 Authorization 请求头中，不进入 URL。
export const DEFAULT_BRIDGE_PROBE_TIMEOUT_MS = 600;
export const DEFAULT_BRIDGE_RPC_TIMEOUT_MS = 20000;
const MAX_RESPONSE_BYTES = 32 * 1024 * 1024;
const SHARED_HTTP_AGENT = new http.Agent({
  keepAlive: true,
  keepAliveMsecs: 15000,
  maxSockets: 16,
  maxFreeSockets: 8,
  scheduling: 'lifo',
});

export class SharedTransportError extends Error {
  constructor(message, code, status = null) {
    super(message);
    this.name = 'SharedTransportError';
    this.code = code;
    this.status = status;
  }
}

export function isSharedTransportError(err) {
  return err instanceof SharedTransportError;
}

export function isAllowedBridgeUrl(value) {
  if (typeof value !== 'string') return false;
  const match = /^http:\/\/(127\.0\.0\.1|\[::1\]):(\d{1,5})$/.exec(value);
  if (!match) return false;
  const port = Number(match[2]);
  return Number.isInteger(port) && port >= 1 && port <= 65535;
}

export function parseBridgeDescriptor(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  if (!isAllowedBridgeUrl(raw.url)) return null;
  if (typeof raw.token !== 'string' || raw.token.length < 8 || raw.token.length > 4096) return null;
  if (typeof raw.pid !== 'number' || !Number.isInteger(raw.pid) || raw.pid <= 0) return null;
  return { url: raw.url, token: raw.token, pid: raw.pid };
}

export function readBridgeDescriptor(file) {
  if (!file || typeof file !== 'string') return null;
  try {
    const raw = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
    return parseBridgeDescriptor(raw);
  } catch { return null; }
}

function sharedHttpJson(options) {
  const { origin, token, method, path, body, timeoutMs, signal } = options;
  const match = /^http:\/\/(127\.0\.0\.1|\[::1\]):(\d{1,5})$/.exec(origin);
  if (!match) return Promise.reject(new SharedTransportError('Shared bridge address rejected', 'SHARED_HTTP_ADDRESS'));
  if (signal && signal.aborted) return Promise.reject(new SharedTransportError('Shared bridge request cancelled', 'SHARED_HTTP_ABORTED'));
  const host = match[1] === '[::1]' ? '::1' : match[1];
  const payload = body === undefined ? null : Buffer.from(JSON.stringify(body), 'utf8');
  const headers = { Accept: 'application/json', Authorization: 'Bearer ' + token };
  if (payload) { headers['Content-Type'] = 'application/json'; headers['Content-Length'] = String(payload.length); }
  return new Promise((resolve, reject) => {
    let settled = false;
    let req = null;
    let timer = null;
    const finish = (err, value) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      if (signal) signal.removeEventListener('abort', onAbort);
      if (err) reject(err); else resolve(value);
    };
    const onAbort = () => {
      finish(new SharedTransportError('Shared bridge request cancelled', 'SHARED_HTTP_ABORTED'));
      try { req?.destroy(); } catch { /* 已结束 */ }
    };
    if (signal) signal.addEventListener('abort', onAbort, { once: true });
    try {
      req = http.request({ host, port: Number(match[2]), path, method, headers, agent: SHARED_HTTP_AGENT }, (res) => {
        const chunks = [];
        let bytes = 0;
        res.on('data', (chunk) => {
          bytes += chunk.length;
          if (bytes > MAX_RESPONSE_BYTES) { finish(new SharedTransportError('Shared bridge response is too large', 'SHARED_HTTP_PROTOCOL')); try { req.destroy(); } catch { /* 已结束 */ } return; }
          chunks.push(chunk);
        });
        res.on('error', (err) => finish(new SharedTransportError('Shared bridge response failed (' + String(err.code || 'stream') + ')', 'SHARED_HTTP_UNAVAILABLE')));
        res.on('end', () => {
          // 空闲保活套接字不阻止 Node 进程退出。
          try { res.socket?.unref?.(); } catch { /* ignore */ }
          if (settled) return;
          const status = res.statusCode || 0;
          if (status === 401) { finish(new SharedTransportError('Shared bridge authentication failed (401)', 'SHARED_HTTP_AUTH', 401)); return; }
          if (status < 200 || status >= 300) { finish(new SharedTransportError('Shared bridge returned HTTP ' + status, 'SHARED_HTTP_STATUS', status)); return; }
          const text = Buffer.concat(chunks).toString('utf8');
          try { const parsed = JSON.parse(text); finish(null, parsed); }
          catch { finish(new SharedTransportError('Shared bridge returned invalid JSON', 'SHARED_HTTP_PROTOCOL', status)); }
        });
      });
      req.on('socket', (socket) => { try { socket.ref?.(); } catch { /* ignore */ } });
    } catch (err) {
      finish(new SharedTransportError('Shared bridge transport setup failed (' + String(err.code || 'request') + ')', 'SHARED_HTTP_UNAVAILABLE'));
      return;
    }
    req.on('error', (err) => {
      finish(new SharedTransportError('Shared bridge transport error (' + String(err.code || 'network') + ')', 'SHARED_HTTP_UNAVAILABLE'));
    });
    timer = setTimeout(() => {
      finish(new SharedTransportError('Shared bridge request timeout after ' + timeoutMs + 'ms', 'SHARED_HTTP_TIMEOUT'));
      try { req.destroy(); } catch { /* 已结束 */ }
    }, timeoutMs);
    if (typeof timer.unref === 'function') timer.unref();
    if (payload) req.end(payload); else req.end();
  });
}

// 读取并验证主桥描述文件，再用 Bearer 令牌请求 /health。任何失败都表示主桥当前不可用。
export async function probeSharedBridge(file, options = {}) {
  const descriptor = readBridgeDescriptor(file);
  if (!descriptor) return null;
  const timeoutMs = options.timeoutMs || DEFAULT_BRIDGE_PROBE_TIMEOUT_MS;
  try {
    const health = await sharedHttpJson({ origin: descriptor.url, token: descriptor.token, method: 'GET', path: '/health', timeoutMs, signal: options.signal });
    if (!health || typeof health !== 'object' || health.ok !== true) return null;
    return { url: descriptor.url, token: descriptor.token, pid: descriptor.pid, healthPid: Number.isInteger(health.pid) ? health.pid : null };
  } catch { return null; }
}

export async function sendSharedRpc(bridge, message, options = {}) {
  if (!bridge || !isAllowedBridgeUrl(bridge.url)) throw new SharedTransportError('Shared bridge is not configured', 'SHARED_HTTP_ADDRESS');
  const timeoutMs = options.timeoutMs || DEFAULT_BRIDGE_RPC_TIMEOUT_MS;
  const response = await sharedHttpJson({ origin: bridge.url, token: bridge.token, method: 'POST', path: '/rpc', body: message, timeoutMs, signal: options.signal });
  if (!response || typeof response !== 'object' || Array.isArray(response)) throw new SharedTransportError('Shared bridge returned an invalid JSON-RPC response', 'SHARED_HTTP_PROTOCOL');
  return response;
}
