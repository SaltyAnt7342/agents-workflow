import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { runCodex } from './codex-lib.mjs';
import {
  computeEffectiveTokens,
  evaluateCodexBackgroundBudget,
  recordCodexUsage,
  usageReport,
} from './codex-usage.mjs';
import { MANAGED_END, MANAGED_START, syncModels } from './sync-models.mjs';
import { checkRuntimeConsistency } from './check-runtime-consistency.mjs';

const BRIDGE_DIR = path.dirname(fileURLToPath(import.meta.url));
const rootTmp = mkdtempSync(path.join(tmpdir(), 'phase1-closure-'));

after(() => {
  rmSync(rootTmp, { recursive: true, force: true });
});

function makeFakeCodex(binDir) {
  const bin = path.join(binDir, 'fake-codex');
  const callsLog = path.join(binDir, 'codex-calls.jsonl');
  writeFileSync(bin, `#!${process.execPath}
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
const args = process.argv.slice(2);
const prompt = args.at(-1) === '-' ? readFileSync(0, 'utf8') : args.at(-1);
appendFileSync(${JSON.stringify(callsLog)}, JSON.stringify({ args, prompt }) + '\\n');
console.log(JSON.stringify({ type: 'thread.started', thread_id: 'thread-closure-1' }));
writeFileSync(args[args.indexOf('-o') + 1], JSON.stringify({
  model: args[args.indexOf('-m') + 1],
  effortArg: args.find((a) => a.startsWith('model_reasoning_effort=')),
  sandbox: args[args.indexOf('-s') + 1],
}));
console.log(JSON.stringify({
  type: 'turn.completed',
  usage: { input_tokens: 1200, cached_input_tokens: 1000, output_tokens: 300, reasoning_output_tokens: 100 },
}));
`, { mode: 0o700 });
  return { bin, callsLog };
}

test('syncModels e2e updates standalone Gemini SKILL copy and DSH patch idempotently', async () => {
  const fakeHome = mkdtempSync(path.join(rootTmp, 'home-'));
  const ws = path.join(fakeHome, 'ws');
  const secWs = path.join(fakeHome, 'sec-ws');
  mkdirSync(path.join(ws, '.tasks'), { recursive: true });
  mkdirSync(path.join(ws, '.agents', 'skills', 'dsh-dispatch'), { recursive: true });
  mkdirSync(path.join(secWs, '.tasks'), { recursive: true });
  mkdirSync(path.join(secWs, '.agents', 'skills', 'dsh-dispatch'), { recursive: true });

  const skillTemplate = `# Dispatch Skill\n\nBody rules.\n\n${MANAGED_START}\nold-gpt-6.2-sol\n${MANAGED_END}\n`;
  const wsSkill = path.join(ws, '.agents', 'skills', 'dsh-dispatch', 'SKILL.md');
  const geminiSkill = path.join(fakeHome, 'gemini-skill', 'SKILL.md');
  mkdirSync(path.dirname(geminiSkill), { recursive: true });
  writeFileSync(wsSkill, skillTemplate, 'utf8');
  writeFileSync(geminiSkill, skillTemplate, 'utf8');

  const codexCache = path.join(fakeHome, 'models_cache.json');
  writeFileSync(codexCache, JSON.stringify({
    models: [
      { slug: 'gpt-6.2-sol', visibility: 'list', priority: 1, supported_reasoning_levels: [{ effort: 'high' }] },
      { slug: 'gpt-6.3-astra', visibility: 'list', priority: 2, supported_reasoning_levels: [{ effort: 'low' }, { effort: 'medium' }, { effort: 'high' }, { effort: 'xhigh' }] },
    ],
  }), 'utf8');

  const dshPatch = path.join(fakeHome, 'cordis.patch.yml');
  writeFileSync(dshPatch, '- id: subagent-codex\n  config:\n    model: gpt-6.2-sol\n', 'utf8');

  const codexConfig = path.join(fakeHome, 'config.toml');
  writeFileSync(codexConfig, [
    'model = "gpt-6.3-astra"',
    'model_reasoning_effort = "high"',
    '',
    '[mcp_servers.dsh]',
    `args = ["${path.join(ws, 'antigravity-bridge', 'dsh-mcp-server.mjs')}"]`,
  ].join('\n'), 'utf8');

  const first = await syncModels({
    apply: true,
    workspaceRoot: ws,
    codexCachePath: codexCache,
    dshPatchPath: dshPatch,
    geminiSkillPath: geminiSkill,
    syncGeminiSkill: true,
    antigravityRaw: null,
  });
  assert.equal(first.changed.length, 5, `expected 5 updated files, got ${first.changed}`);
  assert.equal(readFileSync(wsSkill, 'utf8'), readFileSync(geminiSkill, 'utf8'));
  assert.ok(!readFileSync(geminiSkill, 'utf8').includes('gpt-6.2-sol'));
  assert.ok(readFileSync(dshPatch, 'utf8').includes('model: gpt-6.3-astra'));

  // Second run must be strictly idempotent
  const second = await syncModels({
    apply: true,
    workspaceRoot: ws,
    codexCachePath: codexCache,
    dshPatchPath: dshPatch,
    geminiSkillPath: geminiSkill,
    syncGeminiSkill: true,
    antigravityRaw: null,
  });
  assert.equal(second.changed.length, 0);

  // Sync secondary workspace too, then verify runtime consistency passes
  writeFileSync(path.join(secWs, '.agents', 'skills', 'dsh-dispatch', 'SKILL.md'), readFileSync(wsSkill, 'utf8'));
  await syncModels({
    apply: true,
    workspaceRoot: secWs,
    codexCachePath: codexCache,
    dshPatchPath: dshPatch,
    syncDshPatch: false,
    syncGeminiSkill: false,
    antigravityRaw: null,
  });

  const cleanCheck = checkRuntimeConsistency({
    workspaceRoot: ws,
    secondaryWorkspaceRoot: secWs,
    geminiSkillPath: geminiSkill,
    dshPatchPath: dshPatch,
    codexConfigPath: codexConfig,
    codexCachePath: codexCache,
  });
  assert.equal(cleanCheck.ok, true, JSON.stringify(cleanCheck.errors));

  // Inject drift in Gemini copy, DSH patch, and Codex config.toml -> must catch all 3
  writeFileSync(geminiSkill, readFileSync(geminiSkill, 'utf8') + '\n<!-- drift -->\n', 'utf8');
  writeFileSync(dshPatch, '- id: subagent-codex\n  config:\n    model: gpt-6.2-sol\n', 'utf8');
  writeFileSync(codexConfig, 'model = "gpt-6.2-sol"\n[mcp_servers.dsh]\nargs = ["/wrong/dsh-mcp-server.mjs"]\n', 'utf8');

  const drifted = checkRuntimeConsistency({
    workspaceRoot: ws,
    secondaryWorkspaceRoot: secWs,
    geminiSkillPath: geminiSkill,
    dshPatchPath: dshPatch,
    codexConfigPath: codexConfig,
    codexCachePath: codexCache,
  });
  assert.equal(drifted.ok, false);
  assert.ok(drifted.errors.some((e) => e.includes('loaded Gemini SKILL.md drifted')));
  assert.ok(drifted.errors.some((e) => e.includes('DSH subagent-codex model is gpt-6.2-sol')));
  assert.ok(drifted.errors.some((e) => e.includes('retired model gpt-6.2-sol')));
  assert.ok(drifted.errors.some((e) => e.includes('canonical bridge')));
});

test('codex-usage strips prompts/answers, tracks thread rounds, and enforces background budget without retries', async () => {
  const box = mkdtempSync(path.join(rootTmp, 'budget-'));
  const usageBox = path.join(box, 'codex-usage');
  const { bin, callsLog } = makeFakeCodex(box);
  const budgetFile = path.join(box, 'budget.json');
  writeFileSync(budgetFile, JSON.stringify({
    enabled: true,
    dailyMaxCalls: 2,
    weeklyMaxCalls: 5,
    dailyMaxEffectiveTokens: 1000, // each fake call uses (1200-1000)+300 = 500 effective tokens
    weeklyMaxEffectiveTokens: 5000,
  }), 'utf8');

  // Verify prompt & answer stripping
  recordCodexUsage({
    source: 'unit',
    cwd: box,
    threadId: 't-strip',
    model: 'gpt-6.3-astra',
    role: 'review',
    reasoningEffort: 'medium',
    status: 'completed',
    prompt: 'TOP_SECRET_PROMPT',
    answer: 'TOP_SECRET_ANSWER',
    stderrTail: 'SECRET_STDERR',
    usage: { input_tokens: 100, cached_input_tokens: 80, output_tokens: 30 },
  }, usageBox);

  const files = readdirSync(usageBox);
  assert.equal(files.length, 1);
  const rawSaved = readFileSync(path.join(usageBox, files[0]), 'utf8');
  assert.ok(!rawSaved.includes('TOP_SECRET'));
  assert.ok(!rawSaved.includes('SECRET_STDERR'));
  assert.equal(computeEffectiveTokens({ input_tokens: 1200, cached_input_tokens: 1000, output_tokens: 300 }), 500);

  // Clear box and test live runCodex budget enforcement
  rmSync(usageBox, { recursive: true, force: true });
  const prevEnv = {
    CODEX_BIN: process.env.CODEX_BIN,
    DISPATCH_RUNS_DIR: process.env.DISPATCH_RUNS_DIR,
    CODEX_BUDGET_CONFIG: process.env.CODEX_BUDGET_CONFIG,
  };
  process.env.CODEX_BIN = bin;
  process.env.DISPATCH_RUNS_DIR = box;
  process.env.CODEX_BUDGET_CONFIG = budgetFile;

  try {
    await runCodex({ prompt: 'turn 1', cwd: box, role: 'review' });
    await runCodex({ prompt: 'turn 2', cwd: box, role: 'recheck', resume: 'thread-closure-1' });

    const rows = usageReport(usageBox, 7);
    assert.equal(rows.length, 2);
    assert.equal(rows[0].round, 1);
    assert.equal(rows[1].round, 2);

    // 3rd call exceeds both dailyMaxCalls (2) and dailyMaxEffectiveTokens (1000) -> must reject without spawning CLI
    const spawnedBefore = readFileSync(callsLog, 'utf8').trim().split('\n').length;
    await assert.rejects(
      () => runCodex({ prompt: 'turn 3 should block', cwd: box, role: 'review' }),
      (err) => {
        assert.equal(err.code, 'CODEX_BUDGET_EXCEEDED');
        assert.equal(err.retryable, false);
        assert.match(err.message, /24h calls 2\/2/);
        return true;
      },
    );
    const spawnedAfter = readFileSync(callsLog, 'utf8').trim().split('\n').length;
    assert.equal(spawnedAfter, spawnedBefore, 'blocked call must not spawn Codex CLI');

    const evalState = evaluateCodexBackgroundBudget({ dir: usageBox });
    assert.equal(evalState.allowed, false);
    assert.equal(evalState.daily.calls, 2);
  } finally {
    for (const [k, v] of Object.entries(prevEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
});

test('all entrypoints (MCP, CLI dispatch, Feishu gateway) pass latest Astra and exact role efforts', async () => {
  const box = mkdtempSync(path.join(rootTmp, 'entrypoints-'));
  const { bin } = makeFakeCodex(box);
  const env = {
    ...process.env,
    CODEX_BIN: bin,
    DISPATCH_RUNS_DIR: box,
    CODEX_BUDGET_CONFIG: path.join(box, 'default-budget.json'),
    ANTIGRAVITY_NO_AUTO_SYNC: '1',
  };

  let expectedCalls = 0;

  // 1. CLI entrypoint: role=discussion -> low; legacy model gpt-6.2-sol -> redirected to gpt-6.3-astra
  const cliDiscussion = spawnSync(
    process.execPath,
    ['codex-dispatch.mjs', '--json', '--role=discussion', '--model=gpt-6.2-sol', `--cwd=${box}`, 'discuss idea'],
    { cwd: BRIDGE_DIR, env, encoding: 'utf8', timeout: 10000 },
  );
  assert.equal(cliDiscussion.status, 0, cliDiscussion.stderr);
  const cliOut1 = JSON.parse(cliDiscussion.stdout);
  assert.equal(cliOut1.model, 'gpt-6.3-astra');
  assert.equal(cliOut1.reasoningEffort, 'low');
  assert.equal(JSON.parse(cliOut1.answer).effortArg, 'model_reasoning_effort="low"');
  expectedCalls += 1;

  // 2. CLI entrypoint: role=review with unjustified --reasoning=high -> capped at medium; with --reason -> high
  const cliCapped = spawnSync(
    process.execPath,
    ['codex-dispatch.mjs', '--json', '--role=review', '--reasoning=high', `--cwd=${box}`, 'review diff'],
    { cwd: BRIDGE_DIR, env, encoding: 'utf8', timeout: 10000 },
  );
  assert.equal(cliCapped.status, 0, cliCapped.stderr);
  assert.equal(JSON.parse(cliCapped.stdout).reasoningEffort, 'medium');
  expectedCalls += 1;

  const cliEscalated = spawnSync(
    process.execPath,
    ['codex-dispatch.mjs', '--json', '--role=review', '--reasoning=high', '--reason=security boundary audit', `--cwd=${box}`, 'review auth'],
    { cwd: BRIDGE_DIR, env, encoding: 'utf8', timeout: 10000 },
  );
  assert.equal(cliEscalated.status, 0, cliEscalated.stderr);
  assert.equal(JSON.parse(cliEscalated.stdout).reasoningEffort, 'high');
  expectedCalls += 1;

  // 3. MCP entrypoint: role=recheck -> low; role=review -> medium; role=arbiter -> xhigh
  for (const [role, expectedEffort] of [['recheck', 'low'], ['review', 'medium'], ['arbiter', 'xhigh']]) {
    const mcpRes = spawnSync(
      process.execPath,
      ['mcp-test-client.mjs', 'codex-mcp-server.mjs', 'call', 'codex_task', JSON.stringify({ prompt: `check ${role}`, role, cwd: box })],
      { cwd: BRIDGE_DIR, env, encoding: 'utf8', timeout: 10000 },
    );
    assert.equal(mcpRes.status, 0, mcpRes.stderr);
    const payload = JSON.parse(JSON.parse(mcpRes.stdout.split('tools/call -> ')[1]).content[0].text);
    assert.equal(payload.model, 'gpt-6.3-astra');
    assert.equal(payload.reasoningEffort, expectedEffort);
    assert.equal(JSON.parse(payload.answer).effortArg, `model_reasoning_effort="${expectedEffort}"`);
    expectedCalls += 1;
  }

  // 4. Feishu gateway executor (when present in main repo): default read-only -> review / medium & Astra
  const feishuGatewayPath = path.join(BRIDGE_DIR, 'feishu-gateway.mjs');
  if (existsSync(feishuGatewayPath)) {
    const prevBin = process.env.CODEX_BIN;
    const prevRuns = process.env.DISPATCH_RUNS_DIR;
    const prevBudget = process.env.CODEX_BUDGET_CONFIG;
    process.env.CODEX_BIN = bin;
    process.env.DISPATCH_RUNS_DIR = box;
    process.env.CODEX_BUDGET_CONFIG = path.join(box, 'default-budget.json');
    try {
      const { createDefaultExecutors } = await import('./feishu-gateway.mjs');
      const execs = createDefaultExecutors();
      const feishuRes = await execs.codex({ prompt: 'feishu check', cwd: box, model: 'gpt-6.2-sol' });
      const parsedAnswer = JSON.parse(feishuRes.answer);
      assert.equal(parsedAnswer.model, 'gpt-6.3-astra');
      assert.equal(parsedAnswer.effortArg, 'model_reasoning_effort="medium"');
      expectedCalls += 1;
    } finally {
      if (prevBin === undefined) delete process.env.CODEX_BIN; else process.env.CODEX_BIN = prevBin;
      if (prevRuns === undefined) delete process.env.DISPATCH_RUNS_DIR; else process.env.DISPATCH_RUNS_DIR = prevRuns;
      if (prevBudget === undefined) delete process.env.CODEX_BUDGET_CONFIG; else process.env.CODEX_BUDGET_CONFIG = prevBudget;
    }
  }

  // Verify all calls were recorded in codex-usage with correct sources
  const recorded = usageReport(path.join(box, 'codex-usage'), 7);
  assert.equal(recorded.length, expectedCalls);
});
