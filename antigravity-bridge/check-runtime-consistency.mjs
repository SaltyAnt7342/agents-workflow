#!/usr/bin/env node
// Verify live loaded three-party configs (Antigravity SKILL copy/symlink, main & secondary
// workspaces, DSH desktop cordis.patch.yml, and Codex ~/.codex/config.toml) have zero stale
// GPT models, role-effort drift, or split-brain bridge paths.
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { DEFAULT_DSH_PATCH_PATH, readCodexCatalog, resolveCodexSelection } from './model-router.mjs';
import { DEFAULT_GEMINI_SKILL_PATH, MANAGED_END, MANAGED_START, renderSkillManagedBlock } from './sync-models.mjs';

const BRIDGE_DIR = path.dirname(fileURLToPath(import.meta.url));
export const DEFAULT_MAIN_WORKSPACE = path.resolve(BRIDGE_DIR, '..');
export const DEFAULT_SECONDARY_WORKSPACE = path.join(homedir(), 'Documents', 'deepseek-harness', 'default-workspace');
export const DEFAULT_CODEX_CONFIG_TOML = path.join(homedir(), '.codex', 'config.toml');

const FORBIDDEN_OLD_GPT_RE = /\bgpt-6\.[012]-(?:sol|astra)\b|\bgpt-\d+\.\d+-sol\b/i;

function extractManagedBlock(text) {
  const s = text.indexOf(MANAGED_START);
  const e = text.indexOf(MANAGED_END);
  if (s === -1 || e === -1 || e < s) return null;
  return text.slice(s, e + MANAGED_END.length);
}

export function checkRuntimeConsistency({
  workspaceRoot = DEFAULT_MAIN_WORKSPACE,
  secondaryWorkspaceRoot = DEFAULT_SECONDARY_WORKSPACE,
  geminiSkillPath = DEFAULT_GEMINI_SKILL_PATH,
  dshPatchPath = DEFAULT_DSH_PATCH_PATH,
  codexConfigPath = DEFAULT_CODEX_CONFIG_TOML,
  codexCachePath = undefined,
} = {}) {
  const errors = [];
  const checked = [];

  const catalog = readCodexCatalog(codexCachePath);
  const expectedCodexModel = resolveCodexSelection({ role: 'coding', catalog }).model;

  // 1. Main workspace MODEL_ROUTING.json & SKILL.md
  const mainRoutingPath = path.join(workspaceRoot, '.tasks', 'MODEL_ROUTING.json');
  checked.push(mainRoutingPath);
  let manifest = null;
  if (!existsSync(mainRoutingPath)) {
    errors.push(`missing main MODEL_ROUTING.json: ${mainRoutingPath}`);
  } else {
    manifest = JSON.parse(readFileSync(mainRoutingPath, 'utf8'));
    const c = manifest?.roles?.codex || {};
    if (c.codingAndReview !== expectedCodexModel || c.arbiter !== expectedCodexModel) {
      errors.push(`main MODEL_ROUTING.json codex model mismatch: got ${c.codingAndReview}/${c.arbiter}, expected ${expectedCodexModel}`);
    }
    if (FORBIDDEN_OLD_GPT_RE.test(JSON.stringify(c))) {
      errors.push(`main MODEL_ROUTING.json contains retired GPT model: ${JSON.stringify(c)}`);
    }
    const expectedEfforts = {
      reviewReasoningEffort: 'medium',
      recheckReasoningEffort: 'low',
      codingReasoningEffort: 'high',
      arbiterReasoningEffort: 'xhigh',
    };
    for (const [k, v] of Object.entries(expectedEfforts)) {
      if (c[k] !== v) errors.push(`main MODEL_ROUTING.json ${k}=${c[k]}, expected ${v}`);
    }
  }

  const mainSkillPath = path.join(workspaceRoot, '.agents', 'skills', 'dsh-dispatch', 'SKILL.md');
  checked.push(mainSkillPath);
  let mainSkillText = '';
  if (!existsSync(mainSkillPath)) {
    errors.push(`missing main SKILL.md: ${mainSkillPath}`);
  } else {
    mainSkillText = readFileSync(mainSkillPath, 'utf8');
    if (FORBIDDEN_OLD_GPT_RE.test(mainSkillText)) {
      errors.push(`main SKILL.md contains retired GPT model reference`);
    }
    if (manifest) {
      const expectedBlock = renderSkillManagedBlock(manifest);
      const actualBlock = extractManagedBlock(mainSkillText);
      if (actualBlock !== expectedBlock) {
        errors.push(`main SKILL.md managed routing block is out of sync with MODEL_ROUTING.json`);
      }
    }
  }

  // 2. Loaded Antigravity SKILL (~/.gemini/config/skills/dsh-dispatch/SKILL.md)
  if (geminiSkillPath) {
    checked.push(geminiSkillPath);
    if (!existsSync(geminiSkillPath)) {
      errors.push(`missing loaded Gemini SKILL.md: ${geminiSkillPath}`);
    } else {
      const geminiText = readFileSync(geminiSkillPath, 'utf8');
      if (FORBIDDEN_OLD_GPT_RE.test(geminiText)) {
        errors.push(`loaded Gemini SKILL.md contains retired GPT model reference`);
      }
      if (mainSkillText && geminiText !== mainSkillText) {
        errors.push(`loaded Gemini SKILL.md drifted from main workspace SKILL.md`);
      }
    }
  }

  // 3. Secondary workspace (DSH default-workspace), if present
  if (secondaryWorkspaceRoot && existsSync(secondaryWorkspaceRoot)) {
    const secRoutingPath = path.join(secondaryWorkspaceRoot, '.tasks', 'MODEL_ROUTING.json');
    if (existsSync(secRoutingPath)) {
      checked.push(secRoutingPath);
      const secManifest = JSON.parse(readFileSync(secRoutingPath, 'utf8'));
      const sc = secManifest?.roles?.codex || {};
      if (sc.codingAndReview !== expectedCodexModel || FORBIDDEN_OLD_GPT_RE.test(JSON.stringify(sc))) {
        errors.push(`secondary MODEL_ROUTING.json drifted: ${JSON.stringify(sc)}`);
      }
    }
    const secSkillPath = path.join(secondaryWorkspaceRoot, '.agents', 'skills', 'dsh-dispatch', 'SKILL.md');
    if (existsSync(secSkillPath)) {
      checked.push(secSkillPath);
      const secSkill = readFileSync(secSkillPath, 'utf8');
      if (FORBIDDEN_OLD_GPT_RE.test(secSkill)) {
        errors.push(`secondary SKILL.md contains retired GPT model reference`);
      }
      if (mainSkillText && secSkill !== mainSkillText) {
        errors.push(`secondary SKILL.md drifted from main workspace SKILL.md`);
      }
    }
  }

  // 4. DSH desktop cordis.patch.yml
  if (dshPatchPath && existsSync(dshPatchPath)) {
    checked.push(dshPatchPath);
    const patchText = readFileSync(dshPatchPath, 'utf8');
    const m = /id:\s*subagent-codex[\s\S]*?config:\s*\n\s*model:\s*([^\s#\n]+)/.exec(patchText);
    if (!m) {
      errors.push(`subagent-codex model missing in ${dshPatchPath}`);
    } else if (m[1] !== expectedCodexModel) {
      errors.push(`DSH subagent-codex model is ${m[1]}, expected ${expectedCodexModel}`);
    }
  }

  // 5. Codex ~/.codex/config.toml bridge path & non-Sol top-level check
  if (codexConfigPath && existsSync(codexConfigPath)) {
    checked.push(codexConfigPath);
    const toml = readFileSync(codexConfigPath, 'utf8');
    const topModel = /^\s*model\s*=\s*"([^"]+)"/m.exec(toml);
    if (topModel && FORBIDDEN_OLD_GPT_RE.test(topModel[1])) {
      errors.push(`Codex global config.toml uses retired model ${topModel[1]}`);
    }
    const dshBlock = /\[mcp_servers\.dsh\][\s\S]*?(?=\n\[|$)/.exec(toml);
    if (dshBlock) {
      const expectedBridge = path.join(path.resolve(workspaceRoot), 'antigravity-bridge', 'dsh-mcp-server.mjs');
      if (!dshBlock[0].includes(expectedBridge)) {
        errors.push(`Codex config.toml [mcp_servers.dsh] does not point to canonical bridge ${expectedBridge}`);
      }
    }
  }

  return { ok: errors.length === 0, expectedCodexModel, checked, errors };
}

const isCli = process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;
if (isCli) {
  const result = checkRuntimeConsistency();
  if (result.ok) {
    console.log(`runtime consistency OK (${result.checked.length} targets verified, codex=${result.expectedCodexModel})`);
  } else {
    console.error('runtime consistency FAILED:');
    for (const err of result.errors) console.error(`  - ${err}`);
    process.exit(1);
  }
}
