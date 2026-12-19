#!/usr/bin/env bash
# Manage the macOS launchd background service for agents-workflow feishu-gateway.
# Usage:
#   scripts/feishu-service.sh install     # generate plist, bootstrap & start background service
#   scripts/feishu-service.sh start       # start installed service
#   scripts/feishu-service.sh stop        # gracefully stop service (SIGTERM)
#   scripts/feishu-service.sh restart     # stop & start service
#   scripts/feishu-service.sh status      # show launchd & lark-cli bus status
#   scripts/feishu-service.sh logs        # tail recent stdout/stderr logs
#   scripts/feishu-service.sh uninstall   # bootout & remove plist
#   scripts/feishu-service.sh print-plist # print launchd plist to stdout (no side effects)
set -euo pipefail

SCRIPT_PATH="$0"
while [ -L "$SCRIPT_PATH" ]; do
  SCRIPT_DIR="$(cd "$(dirname "$SCRIPT_PATH")" && pwd)"
  LINK_TARGET="$(readlink "$SCRIPT_PATH")"
  case "$LINK_TARGET" in
    /*) SCRIPT_PATH="$LINK_TARGET" ;;
    *) SCRIPT_PATH="$SCRIPT_DIR/$LINK_TARGET" ;;
  esac
done
ROOT="$(cd "$(dirname "$SCRIPT_PATH")/.." && pwd)"

LABEL="com.agents-workflow.feishu-gateway"
UID_NUM="$(id -u)"
DOMAIN="gui/$UID_NUM"
SERVICE_TARGET="$DOMAIN/$LABEL"
PLIST_DIR="$HOME/Library/LaunchAgents"
PLIST_PATH="$PLIST_DIR/$LABEL.plist"
LOG_DIR="$HOME/.agents-workflow/logs"
OUT_LOG="$LOG_DIR/feishu-gateway.out.log"
ERR_LOG="$LOG_DIR/feishu-gateway.err.log"

resolve_node() {
  if [ -n "${NODE_BIN:-}" ] && [ -x "$NODE_BIN" ]; then
    printf '%s\n' "$NODE_BIN"
    return
  fi
  if command -v node >/dev/null 2>&1; then
    command -v node
    return
  fi
  for candidate in /usr/local/bin/node /opt/homebrew/bin/node; do
    if [ -x "$candidate" ]; then
      printf '%s\n' "$candidate"
      return
    fi
  done
  echo "[feishu-service] error: node binary not found" >&2
  exit 1
}

xml_escape() {
  printf '%s' "$1" | sed -e 's/&/\&amp;/g' -e 's/</\&lt;/g' -e 's/>/\&gt;/g'
}

render_plist() {
  local node_bin
  node_bin="$(resolve_node)"
  local service_path="$HOME/.local/bin:/usr/local/bin:/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin"
  cat <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>$(xml_escape "$LABEL")</string>
  <key>ProgramArguments</key>
  <array>
    <string>$(xml_escape "$node_bin")</string>
    <string>$(xml_escape "$ROOT/antigravity-bridge/feishu-gateway.mjs")</string>
  </array>
  <key>WorkingDirectory</key>
  <string>$(xml_escape "$ROOT")</string>
  <key>EnvironmentVariables</key>
  <dict>
    <key>HOME</key>
    <string>$(xml_escape "$HOME")</string>
    <key>PATH</key>
    <string>$(xml_escape "$service_path")</string>
  </dict>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <dict>
    <key>SuccessfulExit</key>
    <false/>
  </dict>
  <key>ThrottleInterval</key>
  <integer>10</integer>
  <key>StandardOutPath</key>
  <string>$(xml_escape "$OUT_LOG")</string>
  <key>StandardErrorPath</key>
  <string>$(xml_escape "$ERR_LOG")</string>
</dict>
</plist>
PLIST
}

require_macos() {
  if [ "$(uname -s)" != "Darwin" ]; then
    echo "[feishu-service] launchd service management requires macOS (Darwin)" >&2
    exit 1
  fi
}

ACTION="${1:-status}"

case "$ACTION" in
  print-plist)
    render_plist
    ;;
  install)
    require_macos
    mkdir -p "$PLIST_DIR" "$LOG_DIR"
    "$(resolve_node)" "$ROOT/antigravity-bridge/feishu-gateway.mjs" --check >/dev/null
    render_plist > "$PLIST_PATH"
    launchctl bootout "$SERVICE_TARGET" >/dev/null 2>&1 || true
    launchctl bootstrap "$DOMAIN" "$PLIST_PATH"
    launchctl kickstart -k "$SERVICE_TARGET" >/dev/null 2>&1 || true
    echo "[feishu-service] installed and started $LABEL"
    echo "  plist: $PLIST_PATH"
    echo "  logs : $OUT_LOG"
    ;;
  start)
    require_macos
    if [ ! -f "$PLIST_PATH" ]; then
      echo "[feishu-service] not installed yet; run '$0 install' first" >&2
      exit 1
    fi
    if ! launchctl print "$SERVICE_TARGET" >/dev/null 2>&1; then
      launchctl bootstrap "$DOMAIN" "$PLIST_PATH"
    fi
    launchctl kickstart "$SERVICE_TARGET"
    echo "[feishu-service] started $LABEL"
    ;;
  stop)
    require_macos
    if launchctl print "$SERVICE_TARGET" >/dev/null 2>&1; then
      launchctl kill SIGTERM "$SERVICE_TARGET" >/dev/null 2>&1 || true
    fi
    echo "[feishu-service] sent SIGTERM to $LABEL"
    ;;
  restart)
    require_macos
    if [ ! -f "$PLIST_PATH" ]; then
      echo "[feishu-service] not installed yet; run '$0 install' first" >&2
      exit 1
    fi
    if ! launchctl print "$SERVICE_TARGET" >/dev/null 2>&1; then
      launchctl bootstrap "$DOMAIN" "$PLIST_PATH"
    fi
    launchctl kickstart -k "$SERVICE_TARGET"
    echo "[feishu-service] restarted $LABEL"
    ;;
  status)
    require_macos
    if launchctl print "$SERVICE_TARGET" >/dev/null 2>&1; then
      launchctl print "$SERVICE_TARGET" | awk '/state =|pid =|last exit code =/'
    else
      echo "launchd service $LABEL: not loaded"
    fi
    if command -v lark-cli >/dev/null 2>&1; then
      lark-cli event status --json 2>/dev/null || true
    fi
    ;;
  logs)
    if [ ! -f "$OUT_LOG" ] && [ ! -f "$ERR_LOG" ]; then
      echo "[feishu-service] no logs yet under $LOG_DIR"
      exit 0
    fi
    tail -n 60 "$OUT_LOG" "$ERR_LOG" 2>/dev/null || true
    ;;
  uninstall)
    require_macos
    launchctl bootout "$SERVICE_TARGET" >/dev/null 2>&1 || true
    rm -f "$PLIST_PATH"
    echo "[feishu-service] uninstalled $LABEL"
    ;;
  *)
    echo "usage: $0 install|start|stop|restart|status|logs|uninstall|print-plist" >&2
    exit 2
    ;;
esac
