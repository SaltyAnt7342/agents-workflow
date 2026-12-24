#!/usr/bin/env node
// Synchronize live model catalogs across Antigravity, Codex, and DSH,
// compute the optimal role routing table, and idempotently update
// .tasks/MODEL_ROUTING.{json,md}, SKILL.md managed block, and DSH subagent-codex.
//
// Usage:
//   node antigravity-bridge/sync-models.mjs              # dry-run report to stdout
//   node antigravity-bridge/sync-models.mjs --apply      # write routing files & sync configs if changed
//   node antigravity-bridge/sync-models.mjs --apply --quiet
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  DEFAULT_CODEX_MODELS_CACHE,
  DEFAULT_DSH_PATCH_PATH,
  DEFAULT_MODEL_CATALOG_CACHE,
  loadCachedAntigravityCatalog,
  parseAntigravityCatalog,
  readCodexCatalog,
  readDshModelInfo,
  resolveAntigravitySelection,
  resolveCodexSelection,
  saveCachedAntigravityCatalog,
} from './model-router.mjs';

const BRIDGE_DIR = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_WORKSPACE_ROOT = path.resolve(BRIDGE_DIR, '..');
export const DEFAULT_GEMINI_SKILL_PATH = path.join(homedir(), '.gemini', 'config', 'skills', 'dsh-dispatch', 'SKILL.md');

export const MANAGED_START = '<!-- AUTO_MODEL_ROUTING:START -->';
export const MANAGED_END = '<!-- AUTO_MODEL_ROUTING:END -->';

function writeIfChanged(filePath, nextContent) {
  const prev = existsSync(filePath) ? readFileSync(filePath, 'utf8') : null;
  if (prev === nextContent) return false;
  mkdirSync(path.dirname(filePath), { recursive: true });
  writeFileSync(filePath, nextContent, 'utf8');
  return true;
}

export function buildRoutingManifest({ antigravityCatalog, codexCatalog, dshInfo }) {
  const agRoles = {
    decompose: resolveAntigravitySelection({ role: 'decompose', catalog: antigravityCatalog }),
    g1Signer: resolveAntigravitySelection({ role: 'g1-signer', catalog: antigravityCatalog }),
    g2Signer: resolveAntigravitySelection({ role: 'g2-signer', catalog: antigravityCatalog }),
    g3Signer: resolveAntigravitySelection({ role: 'g3-signer', catalog: antigravityCatalog }),
    orchestratorCarbon: resolveAntigravitySelection({ role: 'orchestrator-carbon', catalog: antigravityCatalog }),
    orchestratorNeon: resolveAntigravitySelection({ role: 'orchestrator-neon', catalog: antigravityCatalog }),
  };

  const codexRoles = {
    review: resolveCodexSelection({ role: 'review', catalog: codexCatalog }),
    recheck: resolveCodexSelection({ role: 'recheck', catalog: codexCatalog }),
    coding: resolveCodexSelection({ role: 'coding', catalog: codexCatalog }),
    arbiter: resolveCodexSelection({ role: 'arbiter', catalog: codexCatalog }),
  };

  const deprecations = (antigravityCatalog?.deprecatedModels || []).map((m) => ({
    engine: 'antigravity',
    modelId: m.modelId,
    label: m.label,
    tagTitle: m.tagTitle,
    tagDescription: m.tagDescription,
    replacement: resolveAntigravitySelection({ model: m.modelId, catalog: antigravityCatalog }).model,
  }));

  const precursors = (antigravityCatalog?.activeModels || [])
    .filter((m) => m.isPrecursor)
    .map((m) => ({
      engine: 'antigravity',
      modelId: m.modelId,
      label: m.label,
      tagDescription: m.tagDescription,
      preferredReplacement: resolveAntigravitySelection({
        role: m.capability === 'fast-execution' ? 'g1-signer' : m.capability === 'deep-reasoning' ? 'g2-signer' : 'g3-signer',
        catalog: antigravityCatalog,
      }).model,
    }));

  const activeAntigravity = (antigravityCatalog?.activeModels || []).map((m) => ({
    modelId: m.modelId,
    label: m.label,
    series: m.series,
    capability: m.capability,
    effort: m.effort,
    isOrchestrator: m.isOrchestrator,
  }));

  const activeCodex = (codexCatalog?.models || []).filter(m => m.slug === codexRoles.coding.model).map((m) => ({
    slug: m.slug,
    displayName: m.displayName,
    priority: m.priority,
    lineage: m.lineage,
    supportedReasoningLevels: m.supportedReasoningLevels,
  }));

  return {
    schemaVersion: 1,
    policy: 'auto-role-routing',
    roles: {
      antigravity: {
        decompose: agRoles.decompose.model,
        g1Signer: agRoles.g1Signer.model,
        g2Signer: agRoles.g2Signer.model,
        g3Signer: agRoles.g3Signer.model,
        orchestratorHard: agRoles.orchestratorCarbon.model,
        orchestratorLocalClosure: agRoles.orchestratorNeon.model,
      },
      codex: {
        codingAndReview: codexRoles.coding.model,
        reviewReasoningEffort: codexRoles.review.reasoningEffort,
        recheckReasoningEffort: codexRoles.recheck.reasoningEffort,
        codingReasoningEffort: codexRoles.coding.reasoningEffort,
        arbiter: codexRoles.arbiter.model,
        arbiterReasoningEffort: codexRoles.arbiter.reasoningEffort,
      },
      dsh: {
        throughput: dshInfo.model,
        throughputCanonical: dshInfo.canonicalName,
        provider: dshInfo.provider,
        longContext: dshInfo.longContextModel,
      },
    },
    deprecations,
    precursors,
    discovered: {
      antigravitySource: antigravityCatalog?.source || 'offline-baseline',
      antigravityActive: activeAntigravity,
      codexSource: codexCatalog?.source || 'fallback',
      codexTopModels: activeCodex,
    },
  };
}

export function renderRoutingMarkdown(manifest) {
  const r = manifest.roles;
  const g1Active = (manifest.discovered?.antigravityActive || []).find((m) => m.modelId === r.antigravity.g1Signer);
  const offloadName = g1Active?.series && g1Active.series !== 'other'
    ? g1Active.series.charAt(0).toUpperCase() + g1Active.series.slice(1)
    : r.antigravity.g1Signer;
  const lines = [
    '# 动态模型路由表（自动生成）',
    '',
    '> 由 `antigravity-bridge/sync-models.mjs` 根据本机实时模型目录（Antigravity `GetCascadeModelConfigData`、`~/.codex/models_cache.json`、DSH 配置）自动生成与更新。',
    '> 调用桥接时优先传语义 `role`（或 `model="auto"`），GPT仅选最新可见Astra，最低6.3，不回退。',
    '',
    '## 当前最优角色路由',
    '',
    '| 协作角色 | 执行方 | 当前选用模型 | 说明 |',
    '| :--- | :--- | :--- | :--- |',
    `| 拆单 / 探索 / G1 签署 | Antigravity | \`${r.antigravity.g1Signer}\` | 极速高性价比执行档 |`,
    `| 边界清晰的简单任务 | Antigravity | \`${r.antigravity.orchestratorLocalClosure}\` | Neon 主脑 + ${offloadName} 分流 |`,
    `| 复杂任务定向与验收 | Antigravity | \`${r.antigravity.orchestratorHard}\` | Carbon 主脑 + ${offloadName} 分流 |`,
    `| G2 签署 / 深推理 | Antigravity | \`${r.antigravity.g2Signer}\` | Deep reasoning 平衡档 |`,
    `| G3 高危终审 / 架构仲裁 | Antigravity | \`${r.antigravity.g3Signer}\` | Long-horizon 顶配（替代 Argon） |`,
    `| 高吞吐编码 / 门禁 / 扇出 | DSH | \`${r.dsh.throughputCanonical}\`（\`${r.dsh.throughput}\`） | \`${r.dsh.provider}\` 账号池 |`,
    `| 1M 长文档综合 | DSH | \`${r.dsh.longContext}\` | 超长上下文提炼 |`,
    `| 复杂执行 | Codex | \`${r.codex.codingAndReview}\`（\`${r.codex.codingReasoningEffort}\`） | 仅最新Astra |`,
    `| 常规审查 / 局部复核 | Codex | ${r.codex.codingAndReview} | ${r.codex.reviewReasoningEffort} / ${r.codex.recheckReasoningEffort} |`,
    `| 死锁仲裁 | Codex | \`${r.codex.arbiter}\`（\`${r.codex.arbiterReasoningEffort}\`） | 仅限疑难仲裁 |`,
  ];

  if (manifest.deprecations.length > 0) {
    lines.push('', '## 已探测退场 / 替换映射', '');
    lines.push('| 退场模型 | 状态提示 | 自动替换目标 |');
    lines.push('| :--- | :--- | :--- |');
    for (const d of manifest.deprecations) {
      lines.push(`| \`${d.modelId}\` | ${d.tagTitle || 'Deprecated'}${d.tagDescription ? `（${d.tagDescription}）` : ''} | \`${d.replacement}\` |`);
    }
  }

  if (manifest.precursors?.length > 0) {
    lines.push('', '## 已探测前代模型（自动让位于继任型号）', '');
    lines.push('| 前代模型 | 状态提示 | 默认路由选用 |');
    lines.push('| :--- | :--- | :--- |');
    for (const p of manifest.precursors) {
      lines.push(`| \`${p.modelId}\` | ${p.tagDescription || 'Precursor'} | \`${p.preferredReplacement}\` |`);
    }
  }

  lines.push('');
  return lines.join('\n');
}

export function renderSkillManagedBlock(manifest) {
  const r = manifest.roles;
  return [
    MANAGED_START,
    '### 自动同步路由快照（由 `sync-models.mjs` 自动维护，勿手改此区块）',
    '',
    `- **Antigravity**：拆单/G1=\`${r.antigravity.g1Signer}\` ｜ 简单任务=\`${r.antigravity.orchestratorLocalClosure}\` ｜ 复杂任务定向=\`${r.antigravity.orchestratorHard}\` ｜ G2=\`${r.antigravity.g2Signer}\` ｜ G3/终审/仲裁=\`${r.antigravity.g3Signer}\``,
    `- **DSH**：全线执行/门禁=\`${r.dsh.throughputCanonical}\`（\`${r.dsh.throughput}\`） ｜ 1M长文档=\`${r.dsh.longContext}\``,
    `- **Codex**：复杂执行=\`${r.codex.codingAndReview}\`（\`${r.codex.codingReasoningEffort}\`） ｜ 常规审查=${r.codex.reviewReasoningEffort} ｜ 局部复核与讨论=${r.codex.recheckReasoningEffort} ｜ 死锁仲裁=\`${r.codex.arbiter}\`（\`${r.codex.arbiterReasoningEffort}\`）`,
    `- **动态调用**：\`antigravity_task\` 支持 \`role\`（\`g1-signer\` / \`g2-signer\` / \`g3-signer\` / \`orchestrator\` / \`orchestrator-neon\`），\`codex_task\` 支持 \`role\`（coding / review / recheck / discussion / hard-logic / arbiter）与 \`model: "auto"\`，退场模型（如 \`argon\`）会自动路由至最优替代。`,
    MANAGED_END,
  ].join('\n');
}

export function updateSkillManagedBlock(skillPath, manifest) {
  if (!existsSync(skillPath)) return false;
  const content = readFileSync(skillPath, 'utf8');
  const startIdx = content.indexOf(MANAGED_START);
  const endIdx = content.indexOf(MANAGED_END);
  if (startIdx === -1 || endIdx === -1 || endIdx < startIdx) return false;

  const replacement = renderSkillManagedBlock(manifest);
  const next = content.slice(0, startIdx) + replacement + content.slice(endIdx + MANAGED_END.length);
  if (next === content) return false;
  writeFileSync(skillPath, next, 'utf8');
  return true;
}

export function updateDshSubagentCodexModel(dshPatchPath, nextCodexModel) {
  if (!dshPatchPath || !existsSync(dshPatchPath) || !nextCodexModel) return false;
  const content = readFileSync(dshPatchPath, 'utf8');
  const pattern = /(id:\s*subagent-codex[\s\S]*?config:\s*\n\s*model:\s*)([^\s#\n]+)/;
  const match = pattern.exec(content);
  if (!match || match[2] === nextCodexModel) return false;
  const next = content.replace(pattern, `$1${nextCodexModel}`);
  if (next === content) return false;
  writeFileSync(dshPatchPath, next, 'utf8');
  return true;
}

/**
 * Synchronize live model catalogs & update routing artifacts/configs.
 */
export async function syncModels({
  apply = false,
  workspaceRoot = process.env.DISPATCH_WORKSPACE_ROOT || DEFAULT_WORKSPACE_ROOT,
  codexCachePath = DEFAULT_CODEX_MODELS_CACHE,
  dshPatchPath = DEFAULT_DSH_PATCH_PATH,
  geminiSkillPath = DEFAULT_GEMINI_SKILL_PATH,
  catalogCachePath = DEFAULT_MODEL_CATALOG_CACHE,
  antigravityRaw = undefined,
  syncDshPatch = true,
  syncGeminiSkill = undefined,
} = {}) {
  let agCatalog = null;
  if (antigravityRaw !== undefined) {
    agCatalog = antigravityRaw ? parseAntigravityCatalog(antigravityRaw) : null;
  } else {
    try {
      const { fetchAntigravityModelConfig } = await import('./lib.mjs');
      const liveRaw = await fetchAntigravityModelConfig({ timeoutMs: 2500 });
      if (liveRaw) {
        agCatalog = parseAntigravityCatalog(liveRaw);
        if (apply) saveCachedAntigravityCatalog(liveRaw, catalogCachePath);
      }
    } catch {
      // Language server may be offline; fall back to cached catalog
    }
    if (!agCatalog) {
      agCatalog = loadCachedAntigravityCatalog(catalogCachePath);
    }
  }

  const codexCatalog = readCodexCatalog(codexCachePath);
  const dshInfo = readDshModelInfo(dshPatchPath);
  const manifest = buildRoutingManifest({ antigravityCatalog: agCatalog, codexCatalog, dshInfo });

  const changed = [];
  if (apply) {
    const tasksDir = path.join(workspaceRoot, '.tasks');
    const jsonPath = path.join(tasksDir, 'MODEL_ROUTING.json');
    const mdPath = path.join(tasksDir, 'MODEL_ROUTING.md');
    const skillPath = path.join(workspaceRoot, '.agents', 'skills', 'dsh-dispatch', 'SKILL.md');

    if (writeIfChanged(jsonPath, JSON.stringify(manifest, null, 2) + '\n')) changed.push(jsonPath);
    if (writeIfChanged(mdPath, renderRoutingMarkdown(manifest))) changed.push(mdPath);
    if (updateSkillManagedBlock(skillPath, manifest)) changed.push(skillPath);
    const shouldSyncGemini = syncGeminiSkill !== undefined
      ? Boolean(syncGeminiSkill)
      : path.resolve(workspaceRoot) === DEFAULT_WORKSPACE_ROOT;
    if (shouldSyncGemini && geminiSkillPath && existsSync(geminiSkillPath)) {
      const sameRealPath = existsSync(skillPath)
        && realpathSync(geminiSkillPath) === realpathSync(skillPath);
      if (!sameRealPath && updateSkillManagedBlock(geminiSkillPath, manifest)) {
        changed.push(geminiSkillPath);
      }
    }
    if (syncDshPatch && updateDshSubagentCodexModel(dshPatchPath, manifest.roles.codex.codingAndReview)) {
      changed.push(dshPatchPath);
    }
  }

  return { manifest, changed };
}

let backgroundSynced = false;
export function triggerBackgroundModelSync() {
  if (backgroundSynced) return;
  if (process.env.NODE_ENV === 'test' || process.env.ANTIGRAVITY_NO_AUTO_SYNC === '1') return;
  backgroundSynced = true;
  // Run detached in background; never block or fail the caller's MCP request.
  queueMicrotask(() => {
    syncModels({ apply: true }).catch(() => {});
  });
}

const isCli = process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;
if (isCli) {
  const argv = new Set(process.argv.slice(2));
  const apply = argv.has('--apply');
  const quiet = argv.has('--quiet');
  const json = argv.has('--json');
  const result = await syncModels({ apply });
  if (!quiet) {
    if (json) {
      console.log(JSON.stringify(result, null, 2));
    } else {
      const r = result.manifest.roles;
      console.log(`antigravity (${result.manifest.discovered.antigravitySource}): g1=${r.antigravity.g1Signer}, g2=${r.antigravity.g2Signer}, g3=${r.antigravity.g3Signer}, orch=${r.antigravity.orchestratorHard}, orch-neon=${r.antigravity.orchestratorLocalClosure}`);
      console.log(`codex (${result.manifest.discovered.codexSource}): coding=${r.codex.codingAndReview}(${r.codex.codingReasoningEffort}), arbiter=${r.codex.arbiter}(${r.codex.arbiterReasoningEffort})`);
      console.log(`dsh: throughput=${r.dsh.throughputCanonical} (${r.dsh.throughput}), longContext=${r.dsh.longContext}`);
      if (apply) {
        console.log(result.changed.length > 0 ? `updated: ${result.changed.join(', ')}` : 'sync: already up to date');
      }
    }
  }
}
