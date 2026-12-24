#!/usr/bin/env node
// One-shot headless Codex CLI for DSH (or any shell).
//
//   node codex-dispatch.mjs "review src/auth.ts and list real bugs"
//   node codex-dispatch.mjs --role=arbiter --reasoning=xhigh --read-only "minimal repro: ..."
//   node codex-dispatch.mjs --write --reasoning=high --cwd=/path/to/repo "implement X and run the tests"
//   node codex-dispatch.mjs --json ...
import { runCodex, DEFAULT_SANDBOX } from './codex-lib.mjs';

const argv = process.argv.slice(2);
const options = { sandbox: DEFAULT_SANDBOX, json: false };
const words = [];

for (const arg of argv) {
  if (arg === '--json') options.json = true;
  else if (arg === '--write') options.sandbox = 'workspace-write';
  else if (arg === '--read-only') options.sandbox = 'read-only';
  else if (arg.startsWith('--prompt=')) options.prompt = arg.slice('--prompt='.length);
  else if (arg.startsWith('--cwd=')) options.cwd = arg.slice('--cwd='.length);
  else if (arg.startsWith('--model=')) options.model = arg.slice('--model='.length);
  else if (arg.startsWith('--reason=')) options.escalationReason = arg.slice('--reason='.length);
  else if (arg.startsWith('--role=')) options.role = arg.slice('--role='.length);
  else if (arg.startsWith('--reasoning=')) options.reasoningEffort = arg.slice('--reasoning='.length);
  else if (arg.startsWith('--reasoning-effort=')) options.reasoningEffort = arg.slice('--reasoning-effort='.length);
  else if (arg.startsWith('--sandbox=')) options.sandbox = arg.slice('--sandbox='.length);
  else if (arg.startsWith('--timeout=')) options.timeoutMs = Number(arg.slice('--timeout='.length)) * 1000;
  else if (arg.startsWith('--resume=')) options.resume = arg.slice('--resume='.length);
  else words.push(arg);
}

const prompt = options.prompt ?? words.join(' ').trim();
if (!prompt) {
  console.error('usage: node codex-dispatch.mjs [--role=coding|review|recheck|discussion|hard-logic|arbiter|auto] [--model=auto|...] [--reasoning=low|medium|high|xhigh] [--reason=TEXT] [--read-only|--write] [--cwd=DIR] [--timeout=SECONDS] [--resume=last|ID] [--json] <prompt>');
  process.exit(2);
}

try {
  const result = await runCodex({ ...options, prompt });
  if (options.json) {
    console.log(JSON.stringify(result, null, 2));
  } else {
    console.log(`[codex threadId=${result.threadId}]`);
    console.log(result.answer);
  }
} catch (error) {
  console.error(`codex-dispatch: ${error instanceof Error ? error.message : error}`);
  if (error?.result?.answer) console.error(`--- last message ---\n${error.result.answer}`);
  process.exit(1);
}
