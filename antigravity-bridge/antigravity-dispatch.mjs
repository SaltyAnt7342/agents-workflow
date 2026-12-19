#!/usr/bin/env node
// One-shot CLI: dispatch a task to the running Antigravity IDE agent.
//
//   node antigravity-dispatch.mjs "refactor src/auth.ts and run the tests"
//   node antigravity-dispatch.mjs --model=carbon --title="audit" "review the diff"
//   node antigravity-dispatch.mjs --role=g3-signer "sign off R2-DIFF"
//   node antigravity-dispatch.mjs --model=orchestrator --json "implement multi-file feature"
//   node antigravity-dispatch.mjs --json "print the answer as JSON"
//
// This is the simplest way for a DSH agent (or any shell) to hand work to
// Antigravity without registering an MCP server.
import { dispatchTask } from './lib.mjs';

const argv = process.argv.slice(2);
const options = {};
const words = [];
let json = false;

for (const arg of argv) {
  if (arg === '--json') json = true;
  else if (arg === '--exact') options.exact = true;
  else if (arg.startsWith('--model=')) options.model = arg.slice('--model='.length);
  else if (arg.startsWith('--role=')) options.role = arg.slice('--role='.length);
  else if (arg.startsWith('--title=')) options.title = arg.slice('--title='.length);
  else if (arg.startsWith('--timeout=')) options.timeoutMs = Number(arg.slice('--timeout='.length)) * 1000;
  else words.push(arg);
}

const prompt = words.join(' ').trim();
if (!prompt) {
  console.error('usage: node antigravity-dispatch.mjs [--role=g1-signer|g2-signer|g3-signer|orchestrator|orchestrator-neon|auto] [--model=auto|helium|hydrogen|neon|carbon|orchestrator|orchestrator-neon|flash_lite|flash|pro|<model_id>] [--exact] [--title=T] [--timeout=SECONDS] [--json] <prompt>');
  process.exit(2);
}

try {
  const result = await dispatchTask(prompt, options);
  if (json) console.log(JSON.stringify(result, null, 2));
  else console.log(result.answer);
} catch (error) {
  console.error(`antigravity-dispatch: ${error instanceof Error ? error.message : error}`);
  process.exit(1);
}
