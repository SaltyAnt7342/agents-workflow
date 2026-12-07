#!/usr/bin/env node
// Dump the trajectory steps of an existing Antigravity conversation.
// usage: node read-conversation.mjs <conversationId> [outFile]
import { writeFileSync } from 'node:fs';
import { discoverLanguageServer } from './lib.mjs';

const SERVICE = 'exa.language_server_pb.LanguageServerService';
const conversationId = process.argv[2];
if (!conversationId) {
  console.error('usage: node read-conversation.mjs <conversationId> [outFile]');
  process.exit(2);
}
const outFile = process.argv[3];

const { address, csrf } = await discoverLanguageServer();
const rpc = async (method, body) => {
  const response = await fetch(`http://${address}/${SERVICE}/${method}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-codeium-csrf-token': csrf },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(60_000),
  });
  const text = await response.text();
  if (!response.ok) throw new Error(`${method} HTTP ${response.status}: ${text.slice(0, 500)}`);
  return text ? JSON.parse(text) : {};
};

const data = await rpc('GetCascadeTrajectorySteps', { cascadeId: conversationId });
const steps = data.steps ?? [];
if (outFile) writeFileSync(outFile, JSON.stringify(steps, null, 2));
console.log(`address=${address} totalSteps=${steps.length}`);
for (let i = 0; i < steps.length; i++) {
  const s = steps[i];
  console.log(`\n--- step ${i} --- type=${s.type} status=${s.status}`);
  console.log(Object.keys(s).join(', '));
}
