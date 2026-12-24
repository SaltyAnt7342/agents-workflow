import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  parseAntigravityCatalog,
  parseCodexCatalog,
  resolveAntigravitySelection,
  resolveCodexSelection,
} from './model-router.mjs';
import { MANAGED_END, MANAGED_START, syncModels } from './sync-models.mjs';

const BRIDGE_DIR = path.dirname(fileURLToPath(import.meta.url));
const tempDir = mkdtempSync(path.join(tmpdir(), 'model-router-test-'));

after(() => {
  rmSync(tempDir, { recursive: true, force: true });
});

const SAMPLE_ANTIGRAVITY_RPC = {
  clientModelConfigs: [
    {
      label: 'Gemini 4 Neon (High)',
      modelId: 'gemini-4-neon-high',
      tagTitle: 'New',
      tagDescription: 'For most deep reasoning and complex problems',
      quotaInfo: { remainingFraction: 0.96 },
    },
    {
      label: 'Gemini 4 Neon (Medium)',
      modelId: 'gemini-4-neon-medium',
      tagTitle: 'New',
      tagDescription: 'For most deep reasoning and complex problems',
      quotaInfo: { remainingFraction: 0.96 },
    },
    {
      label: 'Gemini 4 Carbon (High)',
      modelId: 'gemini-4-carbon-high',
      tagTitle: 'New',
      tagDescription: 'For your hardest, long-horizon tasks',
      quotaInfo: { remainingFraction: 0.96 },
    },
    {
      label: 'Gemini 4 Carbon (Medium)',
      modelId: 'gemini-4-carbon-medium',
      tagTitle: 'New',
      tagDescription: 'For your hardest, long-horizon tasks',
      quotaInfo: { remainingFraction: 0.96 },
    },
    {
      label: 'Gemini 4 Carbon (Low)',
      modelId: 'gemini-4-carbon-low',
      tagTitle: 'New',
      tagDescription: 'For your hardest, long-horizon tasks',
      quotaInfo: { remainingFraction: 0.96 },
    },
    {
      label: 'Gemini 4 Argon (High)',
      modelId: 'gemini-4-argon-high',
      tagTitle: 'Leaving Soon',
      tagDescription: 'The original Gemini 4 model for advanced workflows. Leaving on Nov 30.',
      quotaInfo: { remainingFraction: 0.96 },
    },
    {
      label: 'Gemini 4 Hydrogen (High)',
      modelId: 'gemini-4-hydrogen-high',
      tagTitle: 'New',
      tagDescription: 'For speed and efficiency in execution tasks',
      quotaInfo: { remainingFraction: 0.96 },
    },
    {
      label: 'Orchestrator (Neon)',
      modelId: 'gemini-pro-orchestrator-neon',
      tagTitle: 'New',
      tagDescription: 'Neon that may offload routine steps to Hydrogen. Same Neon-level quality, fewer tokens used.',
      quotaInfo: { remainingFraction: 0.96 },
    },
    {
      label: 'Orchestrator (Carbon)',
      modelId: 'gemini-pro-orchestrator',
      tagTitle: 'New',
      tagDescription: 'Carbon that may offload routine steps to Hydrogen. Same Carbon-level quality, fewer tokens used.',
      quotaInfo: { remainingFraction: 0.96 },
    },
    {
      label: 'Orchestrator (Argon)',
      modelId: 'gemini-pro-orchestrator-argon',
      tagTitle: 'New',
      tagDescription: 'Argon that may offload routine steps to Hydrogen. Same Argon-level quality, fewer tokens used.',
      quotaInfo: { remainingFraction: 0.96 },
    },
    {
      label: 'Claude Opus 5.5 (High)',
      modelId: 'claude-opus-5-5-high',
      tagTitle: 'New',
      quotaInfo: { remainingFraction: 1 },
    },
  ],
  clientModelSorts: [
    {
      name: 'Recommended',
      groups: [
        {
          modelLabels: [
            'Gemini 4 Neon (High)',
            'Gemini 4 Carbon (High)',
            'Gemini 4 Argon (High)',
            'Gemini 4 Hydrogen (High)',
            'Orchestrator (Neon)',
            'Orchestrator (Carbon)',
          ],
        },
      ],
    },
  ],
};

test('Carbon aliases and roles map cleanly and replace retiring Argon models', () => {
  const catalog = parseAntigravityCatalog(SAMPLE_ANTIGRAVITY_RPC);

  assert.equal(resolveAntigravitySelection({ model: 'carbon', catalog }).model, 'gemini-4-carbon-high');
  assert.equal(resolveAntigravitySelection({ model: 'carbon-medium', catalog }).model, 'gemini-4-carbon-medium');
  assert.equal(resolveAntigravitySelection({ model: 'orchestrator', catalog }).model, 'gemini-pro-orchestrator');
  assert.equal(resolveAntigravitySelection({ model: 'orchestrator-carbon', catalog }).model, 'gemini-pro-orchestrator');
  assert.equal(resolveAntigravitySelection({ model: 'orchestrator-neon', catalog }).model, 'gemini-pro-orchestrator-neon');

  // Legacy Argon aliases & raw retiring IDs migrate to Carbon
  const argonAlias = resolveAntigravitySelection({ model: 'argon', catalog });
  assert.equal(argonAlias.model, 'gemini-4-carbon-high');
  assert.equal(argonAlias.migratedFrom, 'argon');

  const rawArgon = resolveAntigravitySelection({ model: 'gemini-4-argon-high', catalog });
  assert.equal(rawArgon.model, 'gemini-4-carbon-high');
  assert.equal(rawArgon.migratedFrom, 'gemini-4-argon-high');

  const rawOrchArgon = resolveAntigravitySelection({ model: 'gemini-pro-orchestrator-g1-pro', catalog });
  assert.equal(rawOrchArgon.model, 'gemini-pro-orchestrator');
  assert.equal(rawOrchArgon.migratedFrom, 'gemini-pro-orchestrator-g1-pro');

  // Exact override preserves raw ID
  assert.equal(resolveAntigravitySelection({ model: 'gemini-4-argon-high', exact: true, catalog }).model, 'gemini-4-argon-high');

  // Role routing never auto-picks Claude cold-backup pool
  assert.equal(resolveAntigravitySelection({ role: 'g1-signer', catalog }).model, 'gemini-4-hydrogen-high');
  assert.equal(resolveAntigravitySelection({ role: 'g2-signer', catalog }).model, 'gemini-4-neon-medium');
  assert.equal(resolveAntigravitySelection({ role: 'g3-signer', catalog }).model, 'gemini-4-carbon-high');
  assert.equal(resolveAntigravitySelection({ role: 'orchestrator-hard', catalog }).model, 'gemini-pro-orchestrator');
  assert.equal(resolveAntigravitySelection({ role: 'local-closure', catalog }).model, 'gemini-pro-orchestrator-neon');

  // Explicit cold-backup request still works
  assert.equal(resolveAntigravitySelection({ model: 'opus', catalog }).model, 'claude-opus-5-5-high');
});

test('Antigravity router automatically adopts newly released higher-generation models and skips zero-quota', () => {
  const futureRpc = structuredClone(SAMPLE_ANTIGRAVITY_RPC);
  futureRpc.clientModelConfigs.push(
    {
      label: 'Gemini 4.5 Titanium (High)',
      modelId: 'gemini-4.5-titanium-high',
      tagTitle: 'New',
      tagDescription: 'For your hardest, long-horizon tasks',
      quotaInfo: { remainingFraction: 1 },
    },
    {
      label: 'Gemini 5 Hydrogen (High)',
      modelId: 'gemini-5-hydrogen-high',
      tagTitle: 'New',
      tagDescription: 'For speed and efficiency in execution tasks',
      quotaInfo: { remainingFraction: 1 },
    },
  );
  const catalog = parseAntigravityCatalog(futureRpc);

  // Dynamic shorthand alias created automatically for brand-new series
  assert.equal(resolveAntigravitySelection({ model: 'titanium', catalog }).model, 'gemini-4.5-titanium-high');
  // Roles promote higher-generation active models automatically
  assert.equal(resolveAntigravitySelection({ role: 'g3-signer', catalog }).model, 'gemini-4.5-titanium-high');
  assert.equal(resolveAntigravitySelection({ role: 'g1-signer', catalog }).model, 'gemini-5-hydrogen-high');

  // Zero-quota model is skipped in favor of healthy fallback
  futureRpc.clientModelConfigs.find((m) => m.modelId === 'gemini-4.5-titanium-high').quotaInfo.remainingFraction = 0;
  const quotaAwareCatalog = parseAntigravityCatalog(futureRpc);
  assert.equal(resolveAntigravitySelection({ role: 'g3-signer', catalog: quotaAwareCatalog }).model, 'gemini-4-carbon-high');
});

test('Codex router requires latest Astra for every role from models_cache', () => {
  const mockCache = parseCodexCatalog({
    models: [
      { slug: 'gpt-reserve', visibility: 'hide', priority: 0, supported_reasoning_levels: [{ effort: 'high' }] },
      { slug: 'gpt-6.3-sol', display_name: 'GPT-6.3-Sol', visibility: 'list', priority: 1, supported_reasoning_levels: [{ effort: 'high' }, { effort: 'xhigh' }] },
      { slug: 'gpt-6.3-astra', display_name: 'GPT-6.3-Astra', visibility: 'list', priority: 2, supported_reasoning_levels: [{ effort: 'low' }, { effort: 'medium' }, { effort: 'high' }, { effort: 'xhigh' }] },
      { slug: 'gpt-6.2-sol', display_name: 'GPT-6.2-Sol', visibility: 'list', priority: 3, supported_reasoning_levels: [{ effort: 'high' }] },
    ],
  });

  const coding = resolveCodexSelection({ role: 'coding', catalog: mockCache });
  assert.equal(coding.model, 'gpt-6.3-astra');
  assert.equal(coding.reasoningEffort, 'high');

  const arbiter = resolveCodexSelection({ role: 'arbiter', catalog: mockCache });
  assert.equal(arbiter.model, 'gpt-6.3-astra');
  assert.equal(arbiter.reasoningEffort, 'xhigh');

  const upgraded = resolveCodexSelection({ model: 'gpt-6.2-sol', autoUpgrade: true, catalog: mockCache });
  assert.equal(upgraded.model, 'gpt-6.3-astra');
  assert.equal(upgraded.upgradedFrom, 'gpt-6.2-sol');
});

test('syncModels idempotently writes MODEL_ROUTING.{json,md}, SKILL managed block, and DSH subagent-codex', async () => {
  const ws = path.join(tempDir, 'ws');
  mkdirSync(path.join(ws, '.tasks'), { recursive: true });
  mkdirSync(path.join(ws, '.agents', 'skills', 'dsh-dispatch'), { recursive: true });

  const skillPath = path.join(ws, '.agents', 'skills', 'dsh-dispatch', 'SKILL.md');
  writeFileSync(skillPath, `# Skill\n\n${MANAGED_START}\nstale\n${MANAGED_END}\n`, 'utf8');

  const codexCachePath = path.join(tempDir, 'models_cache.json');
  writeFileSync(codexCachePath, JSON.stringify({
    models: [
      { slug: 'gpt-6.3-sol', display_name: 'GPT-6.3-Sol', visibility: 'list', priority: 1, supported_reasoning_levels: [{ effort: 'high' }] },
      { slug: 'gpt-6.3-astra', display_name: 'GPT-6.3-Astra', visibility: 'list', priority: 2, supported_reasoning_levels: [{ effort: 'low' }, { effort: 'medium' }, { effort: 'high' }, { effort: 'xhigh' }] },
    ],
  }), 'utf8');

  const dshPatchPath = path.join(tempDir, 'cordis.patch.yml');
  writeFileSync(dshPatchPath, '- id: subagent-codex\n  name: "@deepseek-ai/dsh-subagent-codex"\n  config:\n    model: gpt-6.2-sol\n', 'utf8');

  const first = await syncModels({
    apply: true,
    workspaceRoot: ws,
    codexCachePath,
    dshPatchPath,
    antigravityRaw: SAMPLE_ANTIGRAVITY_RPC,
  });
  assert.equal(first.changed.length, 4);

  const routingJson = JSON.parse(readFileSync(path.join(ws, '.tasks', 'MODEL_ROUTING.json'), 'utf8'));
  assert.equal(routingJson.roles.antigravity.g3Signer, 'gemini-4-carbon-high');
  assert.equal(routingJson.roles.antigravity.orchestratorHard, 'gemini-pro-orchestrator');
  assert.equal(routingJson.roles.codex.codingAndReview, 'gpt-6.3-astra');
  assert.equal(routingJson.roles.codex.arbiter, 'gpt-6.3-astra');
  assert.ok(readFileSync(skillPath, 'utf8').includes('gemini-4-carbon-high'));
  assert.ok(readFileSync(dshPatchPath, 'utf8').includes('model: gpt-6.3-astra'));

  // Second run with no changes must be a complete no-op
  const second = await syncModels({
    apply: true,
    workspaceRoot: ws,
    codexCachePath,
    dshPatchPath,
    antigravityRaw: SAMPLE_ANTIGRAVITY_RPC,
  });
  assert.equal(second.changed.length, 0);
});

test('MCP servers list updated schemas with semantic roles and Carbon support', () => {
  for (const server of ['antigravity-mcp-server.mjs', 'codex-mcp-server.mjs']) {
    const res = spawnSync(process.execPath, ['mcp-test-client.mjs', server, 'list'], {
      cwd: BRIDGE_DIR,
      env: { ...process.env, ANTIGRAVITY_NO_AUTO_SYNC: '1' },
      encoding: 'utf8',
      timeout: 10000,
    });
    assert.equal(res.status, 0, res.stderr);
    const parsed = JSON.parse(res.stdout.split('tools/list -> ')[1]);
    const props = parsed.tools[0].inputSchema.properties;
    assert.ok(props.role, `${server} should expose semantic role parameter`);
  }
});

test('Helium (unversioned modelId) supersedes Hydrogen precursor for fast-execution roles and Markdown sync', async () => {
  const heliumRpc = {
    clientModelConfigs: [
      {
        label: 'Gemini Neon (High)',
        modelId: 'gemini-4-neon-high',
        tagTitle: 'New',
        tagDescription: 'For most deep reasoning and complex problems',
        quotaInfo: { remainingFraction: 0.5 },
      },
      {
        label: 'Gemini Neon (Medium)',
        modelId: 'gemini-4-neon-medium',
        tagTitle: 'New',
        tagDescription: 'For most deep reasoning and complex problems',
        quotaInfo: { remainingFraction: 0.5 },
      },
      {
        label: 'Gemini Carbon (High)',
        modelId: 'gemini-4-carbon-high',
        tagDescription: 'For your hardest, long-horizon tasks',
        quotaInfo: { remainingFraction: 0.5 },
      },
      {
        label: 'Gemini Helium (High)',
        modelId: 'gemini-helium-high',
        tagTitle: 'New',
        tagDescription: 'For speed and efficiency in execution tasks',
        quotaInfo: { remainingFraction: 0.5 },
      },
      {
        label: 'Gemini Helium (XHigh)',
        modelId: 'gemini-helium-xhigh',
        tagTitle: 'New',
        tagDescription: 'For speed and efficiency in execution tasks',
        quotaInfo: { remainingFraction: 0.5 },
      },
      {
        label: 'Gemini Hydrogen (High)',
        modelId: 'gemini-4-hydrogen-high',
        tagDescription: 'The precursor to Helium for speed and efficiency',
        quotaInfo: { remainingFraction: 0.5 },
      },
      {
        label: 'Orchestrator (Neon)',
        modelId: 'gemini-pro-orchestrator-neon',
        tagTitle: 'New',
        tagDescription: 'Neon that may offload routine steps to Helium. Same Neon-level quality, fewer tokens used.',
        quotaInfo: { remainingFraction: 0.5 },
      },
      {
        label: 'Orchestrator (Carbon)',
        modelId: 'gemini-pro-orchestrator',
        tagTitle: 'New',
        tagDescription: 'Carbon that may offload routine steps to Helium. Same Carbon-level quality, fewer tokens used.',
        quotaInfo: { remainingFraction: 0.5 },
      },
    ],
    clientModelSorts: [
      {
        name: 'Recommended',
        groups: [
          {
            modelLabels: [
              'Gemini Neon (High)',
              'Gemini Carbon (High)',
              'Gemini Helium (High)',
              'Gemini Hydrogen (High)',
              'Orchestrator (Neon)',
              'Orchestrator (Carbon)',
            ],
          },
        ],
      },
    ],
  };

  const catalog = parseAntigravityCatalog(heliumRpc);
  assert.equal(resolveAntigravitySelection({ model: 'helium', catalog }).model, 'gemini-helium-high');
  assert.equal(resolveAntigravitySelection({ model: 'helium-xhigh', catalog }).model, 'gemini-helium-xhigh');
  assert.equal(resolveAntigravitySelection({ role: 'g1-signer', catalog }).model, 'gemini-helium-high');
  assert.equal(resolveAntigravitySelection({ role: 'decompose', catalog }).model, 'gemini-helium-high');
  assert.equal(resolveAntigravitySelection({ role: 'auto', catalog }).model, 'gemini-helium-high');
  // Explicit hydrogen remains callable
  assert.equal(resolveAntigravitySelection({ model: 'hydrogen', catalog }).model, 'gemini-4-hydrogen-high');

  // If Helium quota is exhausted, fallback picks healthy Hydrogen
  const exhaustedRpc = structuredClone(heliumRpc);
  exhaustedRpc.clientModelConfigs.find((m) => m.modelId === 'gemini-helium-high').quotaInfo.remainingFraction = 0;
  exhaustedRpc.clientModelConfigs.find((m) => m.modelId === 'gemini-helium-xhigh').quotaInfo.remainingFraction = 0;
  assert.equal(resolveAntigravitySelection({ role: 'g1-signer', catalog: parseAntigravityCatalog(exhaustedRpc) }).model, 'gemini-4-hydrogen-high');

  // Future Gemini 5 Hydrogen still beats Helium when non-precursor
  const futureRpc = structuredClone(heliumRpc);
  futureRpc.clientModelConfigs.push({
    label: 'Gemini 5 Hydrogen (High)',
    modelId: 'gemini-5-hydrogen-high',
    tagTitle: 'New',
    tagDescription: 'For speed and efficiency in execution tasks',
    quotaInfo: { remainingFraction: 1 },
  });
  assert.equal(resolveAntigravitySelection({ role: 'g1-signer', catalog: parseAntigravityCatalog(futureRpc) }).model, 'gemini-5-hydrogen-high');

  // Offline fallbacks default to Helium and GPT-6.3-Astra
  assert.equal(resolveAntigravitySelection({ role: 'g1-signer', catalog: null }).model, 'gemini-helium-high');
  assert.equal(resolveCodexSelection({ role: 'arbiter', catalog: { source: 'fallback', models: [] } }).model, 'gpt-6.3-astra');

  // Markdown sync reflects Helium offload and lists precursor
  const ws = path.join(tempDir, 'ws-helium');
  mkdirSync(path.join(ws, '.tasks'), { recursive: true });
  await syncModels({
    apply: true,
    workspaceRoot: ws,
    antigravityRaw: heliumRpc,
    codexCachePath: path.join(tempDir, 'nonexistent-codex.json'),
    dshPatchPath: path.join(tempDir, 'nonexistent-dsh.yml'),
    syncDshPatch: false,
  });
  const md = readFileSync(path.join(ws, '.tasks', 'MODEL_ROUTING.md'), 'utf8');
  assert.ok(md.includes('gemini-helium-high'));
  assert.ok(md.includes('Helium 分流'));
  assert.ok(!md.includes('Hydrogen 分流'));
  assert.ok(md.includes('已探测前代模型'));
});

test('phase one: Astra floor, numeric upgrades and scoped effort', () => {
  const catalog = { models: [{slug:'gpt-6.2-astra'}, {slug:'gpt-6.3-sol'}] };
  const route = o => resolveCodexSelection({ catalog, ...o });
  for (const model of ['sol','gpt-6.2-sol','gpt-6.2-astra','auto','gpt-6.3-astra']) {
    assert.equal(route({ model }).model, 'gpt-6.3-astra');
  }
  catalog.models.push({slug:'gpt-6.9-astra'}, {slug:'gpt-6.10-astra'});
  assert.equal(route({role:'review'}).model, 'gpt-6.10-astra');
  for (const [role, expected] of [['review','medium'],['discussion','low'],['recheck','low'],['coding','high'],['arbiter','xhigh'],['hard-logic','high']]) {
    assert.equal(route({role}).reasoningEffort, expected);
  }
  assert.equal(route({sandbox:'read-only'}).reasoningEffort,'medium');
  assert.equal(route({sandbox:'workspace-write'}).reasoningEffort,'high');
  assert.equal(route({role:'review', reasoningEffort:'high'}).reasoningEffort,'medium');
  assert.equal(route({role:'review', reasoningEffort:'high', escalationReason:'cross-module risk'}).reasoningEffort,'high');
  assert.equal(route({role:'review', reasoningEffort:'low'}).reasoningEffort,'low');
  assert.equal(route({role:'recheck', reasoningEffort:'medium'}).reasoningEffort,'medium');
});
