import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import crypto from 'node:crypto';
import { NodeLoopbackWebSocket } from '../lib/loopback-websocket.mjs';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
function serverFrame(opcode, payload, fin = true) {
  const data = Buffer.isBuffer(payload) ? payload : Buffer.from(String(payload), 'utf8');
  const length = data.length;
  let header;
  if (length < 126) { header = Buffer.from([(fin ? 0x80 : 0) | opcode, length]); }
  else if (length <= 0xffff) { header = Buffer.allocUnsafe(4); header[0] = (fin ? 0x80 : 0) | opcode; header[1] = 126; header.writeUInt16BE(length, 2); }
  else { header = Buffer.allocUnsafe(10); header[0] = (fin ? 0x80 : 0) | opcode; header[1] = 127; header.writeBigUInt64BE(BigInt(length), 2); }
  return Buffer.concat([header, data]);
}
function createFrameReader(onFrame) {
  let buffer = Buffer.alloc(0);
  return (chunk) => {
    buffer = Buffer.concat([buffer, chunk]);
    while (buffer.length >= 2) {
      const b0 = buffer[0]; const b1 = buffer[1]; let length = b1 & 0x7f; let offset = 2;
      if (length === 126) { if (buffer.length < 4) return; length = buffer.readUInt16BE(2); offset = 4; }
      else if (length === 127) { if (buffer.length < 10) return; length = Number(buffer.readBigUInt64BE(2)); offset = 10; }
      const masked = (b1 & 0x80) !== 0; let mask = null;
      if (masked) { if (buffer.length < offset + 4) return; mask = buffer.subarray(offset, offset + 4); offset += 4; }
      if (buffer.length < offset + length) return;
      let payload = Buffer.from(buffer.subarray(offset, offset + length));
      if (mask) for (let i = 0; i < length; i += 1) payload[i] ^= mask[i & 3];
      buffer = buffer.subarray(offset + length);
      onFrame({ fin: Boolean(b0 & 0x80), opcode: b0 & 0x0f, masked, payload });
    }
  };
}
async function waitFor(check, label, timeoutMs = 2500) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) { if (check()) return; await sleep(10); }
  throw new Error('Timed out waiting for ' + label);
}

test('零依赖回环 WebSocket：握手校验、客户端掩码、分片重组、ping/pong、大帧与关闭握手', async (t) => {
  assert.throws(() => new NodeLoopbackWebSocket('ws://example.com/socket'), /loopback/i);
  assert.throws(() => new NodeLoopbackWebSocket('wss://127.0.0.1:9222/devtools/page/1'), /loopback/i);
  assert.throws(() => new NodeLoopbackWebSocket('ws://user:pass@127.0.0.1:9222/x'), /credentials/i);
  const serverFrames = []; let serverSocket = null; let ws = null; let handshake = null; let recvClient = null;
  const server = http.createServer((req, res) => { res.writeHead(404); res.end(); });
  t.after(async () => { try { ws?.close(); } catch { /* ignore */ } try { serverSocket?.destroy(); } catch { /* ignore */ } try { server.closeAllConnections?.(); } catch { /* ignore */ } await new Promise((resolve) => { const timer = setTimeout(resolve, 300); timer.unref?.(); try { server.close(() => { clearTimeout(timer); resolve(); }); } catch { clearTimeout(timer); resolve(); } }); });
  server.on('upgrade', (req, socket) => {
    handshake = req.headers; serverSocket = socket;
    const accept = crypto.createHash('sha1').update(req.headers['sec-websocket-key'] + GUID).digest('base64');
    recvClient = createFrameReader((frame) => {
      serverFrames.push(frame);
      if (frame.opcode === 8 && !socket.destroyed) {
        const reply = Buffer.alloc(2); reply.writeUInt16BE(frame.payload.readUInt16BE(0), 0); socket.write(serverFrame(8, reply)); socket.end();
      }
    });
    socket.on('data', (chunk) => recvClient(chunk));
    socket.on('error', () => {});
    socket.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ' + accept + '\r\n\r\n');
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  ws = new NodeLoopbackWebSocket('ws://127.0.0.1:' + port + '/devtools/page/fixture');
  const opened = []; const messages = []; const pongs = []; const closes = []; const errors = [];
  ws.addEventListener('open', () => opened.push(true));
  ws.addEventListener('message', (event) => messages.push(event.data));
  ws.addEventListener('error', (event) => errors.push(event.message));
  ws.addEventListener('close', (event) => { closes.push(event); pongs.push('closed'); });
  await waitFor(() => opened.length === 1 && serverSocket, 'open handshake');
  assert.equal(handshake.upgrade, 'websocket'); assert.equal(handshake['sec-websocket-version'], '13'); assert.match(handshake['sec-websocket-key'], /^[A-Za-z0-9+/=]{24}$/);
  assert.equal(ws.readyState, 1);
  const bigOutbound = 'c'.repeat(70000);
  ws.send('small'); ws.send('a'.repeat(125)); ws.send('b'.repeat(126)); ws.send(bigOutbound);
  await waitFor(() => serverFrames.filter((frame) => frame.opcode === 1).length === 4, 'masked client frames');
  const clientTexts = serverFrames.filter((frame) => frame.opcode === 1);
  assert.ok(clientTexts.every((frame) => frame.masked && frame.fin), '客户端发出的所有帧必须带掩码');
  assert.deepEqual(clientTexts.map((frame) => frame.payload.toString('utf8')), ['small', 'a'.repeat(125), 'b'.repeat(126), bigOutbound]);
  assert.ok(serverSocket);
  serverSocket.write(serverFrame(9, 'heartbeat'));
  await waitFor(() => serverFrames.some((frame) => frame.opcode === 10), 'pong');
  const pong = serverFrames.find((frame) => frame.opcode === 10);
  assert.equal(pong.masked, true); assert.equal(pong.payload.toString('utf8'), 'heartbeat');
  serverSocket.write(serverFrame(1, Buffer.from('{"method":'), false));
  serverSocket.write(serverFrame(9, 'mid-fragment'));
  serverSocket.write(serverFrame(0, Buffer.from('"ev', 'utf8'), false));
  serverSocket.write(serverFrame(0, Buffer.from('ent","value":"中文"}', 'utf8'), true));
  serverSocket.write(serverFrame(2, Buffer.from([1, 2, 3, 255])));
  const bigInbound = 'x'.repeat(70000); serverSocket.write(serverFrame(1, bigInbound));
  await waitFor(() => messages.length === 3, 'inbound messages');
  assert.equal(messages[0], '{"method":"event","value":"中文"}');
  assert.ok(messages[1] instanceof ArrayBuffer); assert.deepEqual([...new Uint8Array(messages[1])], [1, 2, 3, 255]);
  assert.equal(messages[2], bigInbound);
  assert.equal(errors.length, 0);
  ws.close(1000, 'bye');
  await waitFor(() => closes.length === 1, 'close handshake');
  assert.equal(ws.readyState, 3); assert.equal(closes[0].code, 1000); assert.equal(closes[0].reason, 'bye');
  const closeFrame = serverFrames.find((frame) => frame.opcode === 8);
  assert.ok(closeFrame && closeFrame.masked); assert.equal(closeFrame.payload.readUInt16BE(0), 1000); assert.equal(closeFrame.payload.subarray(2).toString('utf8'), 'bye');
  assert.equal(errors.length, 0);
});
