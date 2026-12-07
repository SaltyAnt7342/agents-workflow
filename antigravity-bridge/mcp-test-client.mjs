#!/usr/bin/env node
// Minimal MCP stdio client used to smoke-test the bridge servers without
// involving a real host application.
//
//   node mcp-test-client.mjs <server.mjs> list
//   node mcp-test-client.mjs <server.mjs> call <tool> '<json-args>'
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';

const [serverPath, action, toolName, rawArgs] = process.argv.slice(2);
if (!serverPath || !action) {
  console.error('usage: node mcp-test-client.mjs <server.mjs> list|call [tool] [json-args]');
  process.exit(2);
}

const child = spawn(process.execPath, [serverPath], { stdio: ['pipe', 'pipe', 'inherit'] });
const readline = createInterface({ input: child.stdout });
const pending = new Map();
let nextId = 1;

readline.on('line', (line) => {
  let message;
  try { message = JSON.parse(line); } catch { return; }
  if (message.id && pending.has(message.id)) {
    const resolve = pending.get(message.id);
    pending.delete(message.id);
    resolve(message);
  }
});

function request(method, params) {
  const id = nextId++;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`timeout waiting for ${method}`)), 120_000);
    pending.set(id, (message) => { clearTimeout(timer); resolve(message); });
    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
  });
}

try {
  const init = await request('initialize', {
    protocolVersion: '2025-06-18',
    capabilities: {},
    clientInfo: { name: 'bridge-smoke-test', version: '0.1.0' },
  });
  console.log('initialize ->', JSON.stringify(init.result));
  child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' })}\n`);

  if (action === 'list') {
    const listed = await request('tools/list', {});
    console.log('tools/list ->', JSON.stringify(listed.result, null, 2));
  } else if (action === 'call') {
    if (!toolName) throw new Error('call needs a tool name');
    const args = rawArgs ? JSON.parse(rawArgs) : {};
    const called = await request('tools/call', { name: toolName, arguments: args });
    console.log('tools/call ->', JSON.stringify(called.result ?? called.error, null, 2));
  } else {
    throw new Error(`unknown action: ${action}`);
  }
  child.stdin.end();
  child.kill('SIGTERM');
} catch (error) {
  console.error('test failed:', error.message);
  child.kill('SIGKILL');
  process.exit(1);
}
