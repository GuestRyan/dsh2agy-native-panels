// 测试夹具：最小 MCP stdio 服务器，写入 NDJSON，读取 HTML 文件夹作为资源。
import fs from 'node:fs';
const htmlFile = process.argv[2];
let buffer = '';
let calls = 0;
function send(message) { process.stdout.write(JSON.stringify(message) + '\n'); }
function handle(message) {
  const id = message.id;
  const method = message.method || '';
  if (!method) return;
  if (method === 'notifications/initialized') return;
  if (method === 'initialize') { send({ jsonrpc: '2.0', id, result: { protocolVersion: '2024-11-05', capabilities: { tools: {}, resources: {} }, serverInfo: { name: 'fake-mcp', version: '1.0.0' } } }); return; }
  if (method === 'resources/read') {
    try { const text = fs.readFileSync(htmlFile, 'utf8'); send({ jsonrpc: '2.0', id, result: { contents: [{ uri: message.params && message.params.uri, mimeType: 'text/html', text }] } }); }
    catch (err) { send({ jsonrpc: '2.0', id, error: { code: -32000, message: err.message } }); }
    return;
  }
  if (method === 'tools/list') { send({ jsonrpc: '2.0', id, result: { tools: [{ name: 'init_panel', description: 'init' }, { name: 'echo', description: 'echo' }] } }); return; }
  if (method === 'tools/call') {
    const name = message.params && message.params.name;
    const args = message.params && message.params.arguments || {};
    calls += 1;
    if (name === 'crash') { send({ jsonrpc: '2.0', id, result: { content: [{ type: 'text', text: 'crashing' }], structuredContent: { ok: true } } }); setTimeout(() => process.exit(17), 5); return; }
    if (name === 'echo' || name === 'init_panel') {
      send({ jsonrpc: '2.0', id, result: { content: [{ type: 'text', text: JSON.stringify({ name, args, calls, pid: process.pid }) }], structuredContent: { ok: true, name, args, calls, pid: process.pid } } });
      return;
    }
    send({ jsonrpc: '2.0', id, error: { code: -32601, message: 'Unknown tool: ' + String(name) } });
    return;
  }
  if (id !== undefined) send({ jsonrpc: '2.0', id, error: { code: -32601, message: 'Method not found: ' + method } });
}
process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => {
  buffer += chunk;
  let index;
  while ((index = buffer.indexOf('\n')) !== -1) {
    const line = buffer.slice(0, index).trim();
    buffer = buffer.slice(index + 1);
    if (!line) continue;
    let message; try { message = JSON.parse(line); } catch { continue; }
    handle(message);
  }
});
process.stdin.on('end', () => process.exit(0));
process.on('SIGTERM', () => process.exit(0));
