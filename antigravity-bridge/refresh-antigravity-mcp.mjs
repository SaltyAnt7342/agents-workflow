#!/usr/bin/env node
// Ask the running Antigravity IDE to reload its MCP servers and print their state.
import { discoverLanguageServer } from './lib.mjs';

const SERVICE = 'exa.language_server_pb.LanguageServerService';

async function rpc(address, csrf, method, body = {}) {
  const response = await fetch(`http://${address}/${SERVICE}/${method}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-codeium-csrf-token': csrf },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(30_000),
  });
  const text = await response.text();
  if (!response.ok) throw new Error(`${method}: HTTP ${response.status} ${text.slice(0, 300)}`);
  return text ? JSON.parse(text) : {};
}

const { address, csrf } = await discoverLanguageServer();
console.log(`language server: ${address}`);
await rpc(address, csrf, 'RefreshMcpServers', {});
console.log('RefreshMcpServers: ok');
const { states = [] } = await rpc(address, csrf, 'GetMcpServerStates', {});
for (const state of states) {
  const name = state?.spec?.serverName ?? '?';
  const tools = (state?.tools ?? []).map((tool) => tool.name).join(', ') || '(no tools)';
  console.log(`- ${name}: ${state?.status ?? '?'} [${tools}]`);
}
