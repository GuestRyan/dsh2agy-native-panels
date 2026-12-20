import http from 'node:http';
import crypto from 'node:crypto';

const WS_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
const MAX_MESSAGE_BYTES = 64 * 1024 * 1024;
const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '::1', '[::1]']);

function encodeClientFrame(opcode, payload, fin = true) {
  const length = payload.length;
  let header;
  if (length < 126) {
    header = Buffer.allocUnsafe(2);
    header[1] = 0x80 | length;
  } else if (length <= 0xffff) {
    header = Buffer.allocUnsafe(4);
    header[1] = 0x80 | 126;
    header.writeUInt16BE(length, 2);
  } else {
    header = Buffer.allocUnsafe(10);
    header[1] = 0x80 | 127;
    header.writeBigUInt64BE(BigInt(length), 2);
  }
  header[0] = (fin ? 0x80 : 0) | opcode;
  const mask = crypto.randomBytes(4);
  const masked = Buffer.allocUnsafe(length);
  for (let i = 0; i < length; i += 1) masked[i] = payload[i] ^ mask[i & 3];
  return Buffer.concat([header, mask, masked]);
}

/** 零依赖的本地回环 WebSocket 客户端，为没有原生全局 WebSocket 的 Node 20 补齐 CDP 传输。 */
export class NodeLoopbackWebSocket {
  static CONNECTING = 0;
  static OPEN = 1;
  static CLOSING = 2;
  static CLOSED = 3;

  constructor(url) {
    this.url = String(url);
    const parsed = new URL(this.url);
    if (parsed.protocol !== 'ws:' || !LOOPBACK_HOSTS.has(parsed.hostname)) throw new Error('NodeLoopbackWebSocket only supports ws:// loopback endpoints');
    if (parsed.username || parsed.password) throw new Error('NodeLoopbackWebSocket does not accept URL credentials');
    this.CONNECTING = 0; this.OPEN = 1; this.CLOSING = 2; this.CLOSED = 3;
    this.readyState = 0;
    this.binaryType = 'arraybuffer';
    this._listeners = new Map();
    this._recv = Buffer.alloc(0);
    this._fragmentOpcode = null;
    this._fragments = [];
    this._fragmentBytes = 0;
    this._closeInfo = null;
    this._closeEmitted = false;
    this._closeTimer = null;
    this._errorEmitted = false;
    this.socket = null;
    this._request = null;
    this._connect(parsed);
  }

  _connect(parsed) {
    const key = crypto.randomBytes(16).toString('base64');
    const expectedAccept = crypto.createHash('sha1').update(key + WS_GUID).digest('base64');
    const req = http.request({
      hostname: parsed.hostname.replace(/^\[|\]$/g, ''), port: parsed.port || 80,
      path: parsed.pathname + parsed.search, method: 'GET', agent: false,
      headers: { Connection: 'Upgrade', Upgrade: 'websocket', 'Sec-WebSocket-Key': key, 'Sec-WebSocket-Version': '13' },
    });
    this._request = req;
    let upgraded = false;
    req.on('upgrade', (response, socket, head) => {
      upgraded = true; this._request = null; req.setTimeout(0); req.removeAllListeners('timeout');
      const accept = String(response.headers['sec-websocket-accept'] || '');
      const connection = String(response.headers.connection || '').toLowerCase().split(',').map((part) => part.trim());
      if (response.statusCode !== 101 || accept !== expectedAccept || String(response.headers.upgrade || '').toLowerCase() !== 'websocket' || !connection.includes('upgrade')) {
        socket.destroy(); this._failConnect(new Error('Invalid WebSocket upgrade response')); return;
      }
      this.socket = socket; this.readyState = 1; socket.setNoDelay(true);
      socket.on('data', (chunk) => this._onData(chunk));
      socket.on('error', (err) => this._emitError(err));
      socket.on('close', () => this._finalize(this._closeInfo ? this._closeInfo.code : 1006, this._closeInfo ? this._closeInfo.reason : ''));
      this._emit('open', { type: 'open' });
      if (head && head.length && this.readyState === 1) this._onData(head);
    });
    req.on('response', (response) => { response.resume(); this._failConnect(new Error('WebSocket upgrade rejected with HTTP ' + response.statusCode)); });
    req.on('error', (err) => { if (!upgraded) this._failConnect(err); });
    req.setTimeout(10000, () => req.destroy(new Error('WebSocket connect timeout')));
    req.end();
  }

  _failConnect(err) {
    this._request = null; this._emitError(err); this._finalize(1006, '');
  }

  _emitError(err) {
    if (this._errorEmitted) return;
    this._errorEmitted = true;
    this._emit('error', { type: 'error', error: err, message: err && err.message || String(err) });
  }

  _finalize(code, reason) {
    if (this._closeEmitted) return;
    this._closeEmitted = true; this.readyState = 3;
    if (this._closeTimer) { clearTimeout(this._closeTimer); this._closeTimer = null; }
    if (this._request) { const request = this._request; this._request = null; try { request.destroy(); } catch { /* ignore */ } }
    this._emit('close', { type: 'close', code, reason: reason || '', wasClean: code === 1000 });
  }

  addEventListener(type, listener) {
    if (typeof listener !== 'function') return;
    if (!this._listeners.has(type)) this._listeners.set(type, new Set());
    this._listeners.get(type).add(listener);
  }

  removeEventListener(type, listener) { this._listeners.get(type)?.delete(listener); }

  _emit(type, event) {
    const listeners = this._listeners.get(type);
    if (!listeners) return;
    for (const listener of [...listeners]) {
      try { listener(event); } catch { /* 事件回调异常不应终止 WebSocket 读循环 */ }
    }
  }

  _writeFrame(opcode, payload, fin = true) {
    if (!this.socket || this.socket.destroyed) return false;
    try { this.socket.write(encodeClientFrame(opcode, payload, fin)); return true; } catch { return false; }
  }

  _sendClose(code, reason = '') {
    let reasonBytes = Buffer.from(String(reason), 'utf8');
    if (reasonBytes.length > 123) reasonBytes = reasonBytes.subarray(0, 123);
    const payload = Buffer.allocUnsafe(2 + reasonBytes.length);
    payload.writeUInt16BE(Number.isInteger(code) && code >= 1000 && code <= 4999 ? code : 1000, 0);
    reasonBytes.copy(payload, 2);
    this._writeFrame(8, payload);
  }

  _protocolError(message) {
    const err = new Error('WebSocket protocol error: ' + message);
    this._emitError(err); this.readyState = 2; this._sendClose(1002, message);
    const socket = this.socket; this._finalize(1002, message);
    try { socket?.end(); } catch { /* ignore */ }
  }

  _deliver(opcode, payload) {
    if (opcode === 1) this._emit('message', { type: 'message', data: payload.toString('utf8') });
    else if (opcode === 2) {
      const copy = new Uint8Array(payload.length); copy.set(payload);
      this._emit('message', { type: 'message', data: copy.buffer });
    }
  }

  _onData(chunk) {
    if (this.readyState !== 1) return;
    this._recv = this._recv.length ? Buffer.concat([this._recv, chunk]) : chunk;
    try {
      while (this.readyState === 1 && this._recv.length >= 2) {
        const b0 = this._recv[0]; const b1 = this._recv[1];
        const fin = (b0 & 0x80) !== 0; const opcode = b0 & 0x0f; const masked = (b1 & 0x80) !== 0;
        if ((b0 & 0x70) !== 0) { this._protocolError('reserved bits set'); return; }
        let length = b1 & 0x7f; let offset = 2;
        if (length === 126) {
          if (this._recv.length < 4) return; length = this._recv.readUInt16BE(2); offset = 4;
        } else if (length === 127) {
          if (this._recv.length < 10) return;
          const big = this._recv.readBigUInt64BE(2);
          if (big > BigInt(MAX_MESSAGE_BYTES)) { this._protocolError('frame too large'); return; }
          length = Number(big); offset = 10;
        }
        if (length > MAX_MESSAGE_BYTES) { this._protocolError('frame too large'); return; }
        const control = opcode >= 8;
        if (control && (!fin || length > 125)) { this._protocolError('invalid control frame'); return; }
        const maskOffset = offset;
        if (masked) offset += 4;
        if (this._recv.length < offset + length) return;
        let payload = this._recv.subarray(offset, offset + length);
        if (masked) {
          const mask = this._recv.subarray(maskOffset, maskOffset + 4);
          const unmasked = Buffer.allocUnsafe(length);
          for (let i = 0; i < length; i += 1) unmasked[i] = payload[i] ^ mask[i & 3];
          payload = unmasked;
        } else if (!control) payload = Buffer.from(payload);
        this._recv = this._recv.subarray(offset + length);
        if (opcode === 9) { this._writeFrame(10, payload); continue; }
        if (opcode === 10) continue;
        if (opcode === 8) {
          let code = 1005; let reason = '';
          if (payload.length === 1) { this._protocolError('invalid close payload'); return; }
          if (payload.length >= 2) { code = payload.readUInt16BE(0); reason = payload.subarray(2).toString('utf8'); }
          this._closeInfo = { code, reason };
          this.readyState = 2; if (!this._closeSent) { this._sendClose(code || 1000, reason || ''); this._closeSent = true; }
          const socket = this.socket; this._finalize(code, reason); try { socket?.end(); } catch { /* ignore */ }
          return;
        }
        if (opcode === 1 || opcode === 2) {
          if (this._fragmentOpcode !== null) { this._protocolError('new data frame during fragmented message'); return; }
          if (fin) { this._deliver(opcode, payload); continue; }
          this._fragmentOpcode = opcode; this._fragments = [payload]; this._fragmentBytes = payload.length; continue;
        }
        if (opcode === 0) {
          if (this._fragmentOpcode === null) { this._protocolError('unexpected continuation frame'); return; }
          this._fragments.push(payload); this._fragmentBytes += payload.length;
          if (this._fragmentBytes > MAX_MESSAGE_BYTES) { this._protocolError('message too large'); return; }
          if (fin) {
            const data = Buffer.concat(this._fragments, this._fragmentBytes); const originalOpcode = this._fragmentOpcode;
            this._fragmentOpcode = null; this._fragments = []; this._fragmentBytes = 0; this._deliver(originalOpcode, data);
          }
          continue;
        }
        this._protocolError('unknown opcode ' + opcode); return;
      }
    } catch (err) { this._protocolError(String(err && err.message || err)); }
  }

  send(data) {
    if (this.readyState !== 1) throw new Error('WebSocket is not open');
    let opcode = 1; let payload;
    if (typeof data === 'string') payload = Buffer.from(data, 'utf8');
    else if (Buffer.isBuffer(data)) { payload = data; opcode = 2; }
    else if (data instanceof ArrayBuffer) { payload = Buffer.from(data); opcode = 2; }
    else if (ArrayBuffer.isView(data)) { payload = Buffer.from(data.buffer, data.byteOffset, data.byteLength); opcode = 2; }
    else payload = Buffer.from(String(data), 'utf8');
    if (!this.socket || this.socket.destroyed) throw new Error('WebSocket transport is closed');
    this.socket.write(encodeClientFrame(opcode, payload));
  }

  close(code = 1000, reason = '') {
    if (this.readyState === 3 || this.readyState === 2) return;
    if (this.readyState === 0) { this._finalize(1006, ''); return; }
    this.readyState = 2; this._closeInfo = { code, reason }; this._closeSent = true;
    const socket = this.socket; this._sendClose(code, reason);
    try { socket?.end(); } catch { /* ignore */ }
    this._closeTimer = setTimeout(() => { try { socket?.destroy(); } catch { /* ignore */ } this._finalize(code, reason); }, 500);
    if (typeof this._closeTimer.unref === 'function') this._closeTimer.unref();
  }
}
