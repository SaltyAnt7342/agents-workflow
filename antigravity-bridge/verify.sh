#!/bin/sh
# Smoke-test both directions of the bridge.
#   - DSH -> Antigravity: needs the Antigravity app running.
#   - Antigravity -> DSH: needs DSH credentials (or the account patch below).
set -u
here=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)

echo "== 1/2 tools/list (both MCP servers) =="
node "$here/mcp-test-client.mjs" "$here/dsh-mcp-server.mjs" list | head -5
node "$here/mcp-test-client.mjs" "$here/antigravity-mcp-server.mjs" list | head -5

echo
echo "== 2/2 DSH -> Antigravity (live) =="
node "$here/mcp-test-client.mjs" "$here/antigravity-mcp-server.mjs" call antigravity_task \
  '{"prompt":"Reply with exactly BRIDGE_ALIVE and nothing else.","model":"flash_lite","title":"bridge verify"}'

echo
echo "== optional: Antigravity -> DSH (live) =="
echo "  DSH_PATCH=$here/headless-account.patch.yml \\"
echo "  node $here/mcp-test-client.mjs $here/dsh-mcp-server.mjs call dsh_task '{\"prompt\":\"say DSH_ALIVE\"}'"
