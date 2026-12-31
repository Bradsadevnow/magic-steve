// The table's MCP server for apps that start a program instead of calling an address, such as Claude Desktop.
//   node tools/mcp.mjs [--port 3741]
// It only carries messages to the running table and back. The seats, the keys and the rules are all there (mcp-seat.mjs).
import readline from 'node:readline';

const at = process.argv.indexOf('--port'), url = `http://127.0.0.1:${at > 0 ? process.argv[at + 1] : 3741}/mcp`;
const say = message => process.stdout.write(`${JSON.stringify(message)}\n`);

readline.createInterface({ input: process.stdin }).on('line', async line => {
  if (!line.trim()) return;
  let id = null;
  try {
    id = JSON.parse(line).id ?? null;
    const res = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' }, body: line });
    if (res.status !== 202) say(await res.json());
  } catch (error) {
    if (id != null) say({ jsonrpc: '2.0', id, error: { code: -32603, message: error instanceof SyntaxError ? 'That isn’t JSON.' : `The table isn’t answering at ${url}. Is Magic Steve running?` } });
  }
});
