import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { runCodex } from './codex-lib.mjs';

const dir = mkdtempSync(path.join(tmpdir(), 'codex-bridge-test-'));
const fake = path.join(dir, 'fake-codex');
const previousBinary = process.env.CODEX_BIN;
writeFileSync(fake, `#!${process.execPath}
import('node:fs').then(({writeFileSync, readFileSync}) => {
  const args = process.argv.slice(2);
  const prompt = args.at(-1) === '-' ? readFileSync(0, 'utf8') : args.at(-1);
  console.log(JSON.stringify({type:'thread.started',thread_id:'12345678-1234-1234-1234-123456789abc'}));
  if (prompt === 'FAIL') {
    console.log(JSON.stringify({type:'turn.failed',error:{message:'fixture upstream failure'}}));
    process.exitCode = 1;
    return;
  }
  const proxies = Object.fromEntries(['http_proxy','https_proxy','all_proxy','HTTP_PROXY','HTTPS_PROXY','ALL_PROXY'].filter(k=>process.env[k]!==undefined).map(k=>[k,process.env[k]]));
  writeFileSync(args[args.indexOf('-o') + 1], JSON.stringify({args,prompt,proxies}));
  console.log(JSON.stringify({type:'turn.completed',usage:{input_tokens:1}}));
});
`, { mode: 0o700 });
process.env.CODEX_BIN = fake;
after(() => {
  if (previousBinary === undefined) delete process.env.CODEX_BIN;
  else process.env.CODEX_BIN = previousBinary;
  rmSync(dir, { recursive: true, force: true });
});

test('new calls persist, return the session ID, and pass prompts through stdin', async () => {
  const result = await runCodex({ prompt: '--a literal prompt', cwd: dir });
  const { args, prompt } = JSON.parse(result.answer);
  assert.ok(!args.includes('--ephemeral'));
  assert.equal(args.at(-1), '-');
  assert.equal(prompt, '--a literal prompt');
  assert.equal(result.threadId, '12345678-1234-1234-1234-123456789abc');
  assert.equal(result.desktopUrl, 'codex://threads/12345678-1234-1234-1234-123456789abc');
});

test('resume arguments are accepted by the installed CLI parser', async () => {
  for (const resume of ['12345678-1234-1234-1234-123456789abc', 'last']) {
    const result = await runCodex({ prompt: 'continue', cwd: dir, resume, sandbox: 'danger-full-access' });
    const { args } = JSON.parse(result.answer);
    assert.ok(args.indexOf('-C') < args.indexOf('resume'));
    assert.ok(args.indexOf('-s') < args.indexOf('resume'));
    const parsed = spawnSync('/Applications/ChatGPT.app/Contents/Resources/codex-cli/bin/codex', [...args, '--help'], { encoding: 'utf8' });
    assert.equal(parsed.status, 0, parsed.stderr);
    assert.match(parsed.stdout, /Resume a previous session/);
  }
});

test('errors preserve the upstream reason and resumable session ID', async () => {
  await assert.rejects(runCodex({ prompt: 'FAIL', cwd: dir }), (error) => {
    assert.match(error.message, /fixture upstream failure/);
    assert.match(error.message, /12345678-1234-1234-1234-123456789abc/);
    return true;
  });
});

test('invalid permission and timeout options fail before starting a task', async () => {
  await assert.rejects(runCodex({ prompt: 'test', sandbox: 'typo' }), /sandbox/);
  await assert.rejects(runCodex({ prompt: 'test', timeoutMs: -1 }), /timeout/);
});

test('network configuration is inherited without injecting a localhost proxy', async () => {
  const expected = Object.fromEntries(['http_proxy','https_proxy','all_proxy','HTTP_PROXY','HTTPS_PROXY','ALL_PROXY'].filter(k=>process.env[k]!==undefined).map(k=>[k,process.env[k]]));
  const result = await runCodex({ prompt: 'network check', cwd: dir });
  assert.deepEqual(JSON.parse(result.answer).proxies, expected);
});

test('the MCP transport returns answer plus session metadata and configured permissions', () => {
  const result = spawnSync(process.execPath, ['mcp-test-client.mjs', 'codex-mcp-server.mjs', 'call', 'codex_task', JSON.stringify({ prompt: 'MCP check', cwd: dir })], {
    cwd: new URL('.', import.meta.url),
    env: { ...process.env, CODEX_BIN: fake, CODEX_SANDBOX: 'workspace-write', DISPATCH_RUNS_DIR: dir },
    encoding: 'utf8', timeout: 10000,
  });
  assert.equal(result.status, 0, result.stderr);
  const response = JSON.parse(result.stdout.split('tools/call -> ')[1]);
  assert.equal(response.isError, false);
  const data = JSON.parse(response.content[0].text);
  assert.equal(data.threadId, '12345678-1234-1234-1234-123456789abc');
  assert.equal(data.sandbox, 'workspace-write');
  assert.equal(JSON.parse(data.answer).prompt, 'MCP check');
});
