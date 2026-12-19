#!/usr/bin/env node
// Send one message into an EXISTING Antigravity conversation and wait for the
// agent's next final answer.
//
//   node conversation-chat.mjs <conversationId> <messageFile> [timeoutSeconds]
//
// The bridge's dispatchTask() always starts a new conversation; this script
// uses `agentapi send-message` for the existing one and then polls the
// trajectory for the newly appended planner response.
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { discoverLanguageServer } from './lib.mjs';

const SERVICE = 'exa.language_server_pb.LanguageServerService';
const AGENTAPI = process.env.AGENTAPI_BIN
  || path.join(homedir(), '.gemini', 'antigravity', 'bin', 'agentapi');

const [conversationId, messageFile, timeoutArg] = process.argv.slice(2);
if (!conversationId || !messageFile) {
  console.error('usage: node conversation-chat.mjs <conversationId> <messageFile> [timeoutSeconds]');
  process.exit(2);
}
const timeoutSec = Number(timeoutArg || 900);
const content = readFileSync(messageFile, 'utf8');

const { address, csrf } = await discoverLanguageServer();
const rpc = async (method, body) => {
  const response = await fetch(`http://${address}/${SERVICE}/${method}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-codeium-csrf-token': csrf },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(60_000),
  });
  const text = await response.text();
  if (!response.ok) throw new Error(`${method} HTTP ${response.status}: ${text.slice(0, 300)}`);
  return text ? JSON.parse(text) : {};
};
const steps = async () => (await rpc('GetCascadeTrajectorySteps', { cascadeId: conversationId })).steps ?? [];
const lastAnswer = (list) => {
  const responses = list.filter(
    (step) => step.type === 'CORTEX_STEP_TYPE_PLANNER_RESPONSE' && step.status === 'CORTEX_STEP_STATUS_DONE',
  );
  const planner = responses.at(-1)?.plannerResponse ?? {};
  return planner.modifiedResponse || planner.response || null;
};

const before = await steps();
const beforeLen = before.length;
const beforeLast = lastAnswer(before);
console.log(`[chat] conversation has ${beforeLen} steps; sending ${content.length} chars...`);

execFileSync(AGENTAPI, ['send-message', conversationId, content], {
  encoding: 'utf8',
  env: { ...process.env, ANTIGRAVITY_LS_ADDRESS: address, ANTIGRAVITY_CSRF_TOKEN: csrf },
  timeout: 120_000,
});

const deadline = Date.now() + timeoutSec * 1000;
let announced = false;
while (Date.now() < deadline) {
  await new Promise((resolve) => setTimeout(resolve, 2000));
  let list;
  try { list = await steps(); } catch { continue; }
  if (list.length <= beforeLen) continue;
  const fresh = list.slice(beforeLen);
  if (!announced) {
    console.log(`[chat] new steps: ${fresh.map((s) => String(s.type || '?').replace('CORTEX_STEP_TYPE_', '')).join(', ')}`);
    announced = true;
  }
  const userIndex = fresh.findIndex(
    (step) => step.type === 'CORTEX_STEP_TYPE_USER_INPUT' || step.type === 'CORTEX_STEP_TYPE_SYSTEM_MESSAGE',
  );
  if (userIndex < 0) continue;
  const answered = fresh
    .slice(userIndex + 1)
    .some((step) => step.type === 'CORTEX_STEP_TYPE_PLANNER_RESPONSE' && step.status === 'CORTEX_STEP_STATUS_DONE');
  if (!answered) continue;

  // Let the turn settle, then re-read so we print the final version.
  await new Promise((resolve) => setTimeout(resolve, 4000));
  const settled = lastAnswer(await steps());
  if (settled && settled !== beforeLast) {
    console.log('\n===== ANTIGRAVITY =====\n');
    console.log(settled);
    process.exit(0);
  }
}
console.error(`[chat] timed out after ${timeoutSec}s waiting for Antigravity's reply`);
process.exit(1);
