#!/usr/bin/env bash
# Commit whitelisted dispatch-infrastructure paths (README, .gitignore, .agents, .tasks,
# antigravity-bridge, scripts) and push when a remote exists. Separate project/data folders
# (e.g. local project or data folders) are intentionally excluded from this snapshot.
# Usage:
#   scripts/backup.sh --dry-run   # preview files that would be committed
#   scripts/backup.sh             # stage whitelist, commit ONLY whitelist, push if origin exists
set -euo pipefail
cd "$(dirname "$0")/.."

DRY_RUN=false
if [ "${1:-}" = "--dry-run" ] || [ "${1:-}" = "--preview" ]; then
  DRY_RUN=true
elif [ "${1:-}" != "" ]; then
  echo "usage: $0 [--dry-run]" >&2
  exit 2
fi

if ! git rev-parse --git-dir >/dev/null 2>&1; then
  echo "[backup] not a git repository" >&2
  exit 1
fi

WHITELIST=(
  "README.md"
  ".gitignore"
  ".agents"
  ".tasks"
  "antigravity-bridge"
  "scripts"
)

is_whitelisted() {
  local p="$1"
  local w
  for w in "${WHITELIST[@]}"; do
    if [ "$p" = "$w" ] || [[ "$p" == "$w/"* ]]; then
      return 0
    fi
  done
  return 1
}

# Refuse if pre-existing staged files sit outside the whitelist or are git-ignored
OUTSIDE_STAGED=()
while IFS= read -r -d '' staged_path; do
  [ -n "$staged_path" ] || continue
  if ! is_whitelisted "$staged_path" || git check-ignore -q --no-index "$staged_path" 2>/dev/null; then
    OUTSIDE_STAGED+=("$staged_path")
  fi
done < <(git diff --cached --name-only -z)

if [ "${#OUTSIDE_STAGED[@]}" -gt 0 ]; then
  echo "[backup] refusing to run with out-of-whitelist or ignored paths already staged:" >&2
  printf '  - %s\n' "${OUTSIDE_STAGED[@]}" >&2
  exit 1
fi

EXISTING=()
for p in "${WHITELIST[@]}"; do
  if [ -e "$p" ]; then
    EXISTING+=("$p")
  fi
done

if [ "${#EXISTING[@]}" -eq 0 ]; then
  echo "[backup] no whitelisted paths exist"
  exit 0
fi

# Refuse if any tracked file inside whitelist is now ignored by .gitignore and modified/staged
git ls-files -c -i --exclude-standard -- "${EXISTING[@]}" >/dev/null
TRACKED_IGNORED=()
while IFS= read -r -d '' ignored_tracked; do
  [ -n "$ignored_tracked" ] || continue
  if [ -n "$(git status --porcelain -- "$ignored_tracked")" ]; then
    TRACKED_IGNORED+=("$ignored_tracked")
  fi
done < <(git ls-files -c -i --exclude-standard -z -- "${EXISTING[@]}")

if [ "${#TRACKED_IGNORED[@]}" -gt 0 ]; then
  echo "[backup] refusing modified/staged tracked files that are now git-ignored (untrack them first):" >&2
  printf '  - %s\n' "${TRACKED_IGNORED[@]}" >&2
  exit 1
fi

# Never include scratch files larger than 5 MB
MAX_BYTES=$((5 * 1024 * 1024))
OVERSIZED=$(find "${EXISTING[@]}" -type f -size "+${MAX_BYTES}c" 2>/dev/null || true)
if [ -n "$OVERSIZED" ]; then
  echo "[backup] refusing files larger than 5MB in whitelist:" >&2
  echo "$OVERSIZED" >&2
  exit 1
fi

if [ "$DRY_RUN" = true ]; then
  echo "[backup] dry-run whitelist preview:"
  git status --short -- "${EXISTING[@]}"
  exit 0
fi

git add -- "${EXISTING[@]}"

# Re-verify staged diff contains no out-of-whitelist or ignored paths
while IFS= read -r -d '' staged_after; do
  [ -n "$staged_after" ] || continue
  if ! is_whitelisted "$staged_after" || git check-ignore -q --no-index "$staged_after" 2>/dev/null; then
    echo "[backup] refusing to commit unexpected staged path: $staged_after" >&2
    exit 1
  fi
done < <(git diff --cached --name-only -z)

if git diff --cached --quiet -- "${EXISTING[@]}"; then
  echo "[backup] nothing to commit"
  exit 0
fi

git commit -m "chore: snapshot $(date '+%Y-%m-%d %H:%M:%S')" -- "${EXISTING[@]}"
if git remote get-url origin >/dev/null 2>&1; then
  git push
  echo "[backup] pushed to origin"
else
  echo "[backup] committed locally (no remote configured)"
fi
