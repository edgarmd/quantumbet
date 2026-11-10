#!/bin/zsh
# QuantumBet as a macOS background service (launchd LaunchAgent) — 24/7 with automatic restart.
#
#   tools/service.sh install    create the LaunchAgent and start it (also at every login)
#   tools/service.sh status     launchd state + `qb status`
#   tools/service.sh logs       follow the service and engine logs
#   tools/service.sh restart    restart now (e.g. after `git pull`)
#   tools/service.sh stop       stop (and do not restart until `start`)
#   tools/service.sh start      start again after `stop`
#   tools/service.sh uninstall  stop and remove the LaunchAgent
#
# The process itself keeps the Mac from idle-sleeping (caffeinate -w <pid>, see src/cli/commands.ts).
# Needs the repo to be readable by node under launchd: if the repo lives in ~/Documents, macOS asks ONCE to let `node` access it
# (or grant Full Disk Access to node). A locked screen does not stop it. Closing the lid on battery DOES put the Mac to sleep: see
# docs/operacion-24-7.md.
set -euo pipefail

LABEL="com.quantumbet.run"
REPO="$(cd "$(dirname "$0")/.." && pwd)"
PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"
# launchd itself opens these files: it is not allowed inside ~/Documents / ~/Desktop (macOS privacy), so they live here
SVC_LOGS="$HOME/Library/Logs/quantumbet"
DOMAIN="gui/$(id -u)"
NODE="$(command -v node || true)"

die() { print -u2 "✗ $*"; exit 1; }

# encender a mano = este equipo toma el mando: el QuantumBet de otro equipo se apaga solo en ≤1 min (src/service/leader.ts)
take_over() { mkdir -p "$REPO/data" && : > "$REPO/data/.tomar-mando"; }

others_running() {
  # a manual `npm start` / `qb run` would share the Telegram session and the Playdoit profile
  pgrep -f "$REPO/node_modules/.bin/tsx src/cli/qb.ts run|$REPO/bin/qb.mjs run" | grep -v "^$$\$" || true
}

write_plist() {
  [[ -n "$NODE" ]] || die "node no está en el PATH (nvm use 22)"
  local major; major="$("$NODE" -p 'process.versions.node.split(".")[0]')"
  (( major >= 22 )) || die "se necesita Node 22+ (actual $("$NODE" -v))"
  mkdir -p "$HOME/Library/LaunchAgents" "$REPO/logs" "$SVC_LOGS"
  cat > "$PLIST" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>$LABEL</string>
  <key>ProgramArguments</key>
  <array>
    <string>$NODE</string>
    <string>$REPO/bin/qb.mjs</string>
    <string>run</string>
  </array>
  <key>WorkingDirectory</key><string>$REPO</string>
  <key>EnvironmentVariables</key>
  <dict>
    <key>PATH</key><string>$(dirname "$NODE"):/usr/local/bin:/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin</string>
    <key>HOME</key><string>$HOME</string>
  </dict>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>ThrottleInterval</key><integer>30</integer>
  <key>ProcessType</key><string>Interactive</string>
  <key>LimitLoadToSessionType</key><string>Aqua</string>
  <key>StandardOutPath</key><string>$SVC_LOGS/service.out.log</string>
  <key>StandardErrorPath</key><string>$SVC_LOGS/service.err.log</string>
</dict>
</plist>
EOF
  plutil -lint "$PLIST" >/dev/null || die "plist inválido: $PLIST"
}

loaded() { launchctl print "$DOMAIN/$LABEL" >/dev/null 2>&1; }

# the plist stores absolute paths: if the repo was moved since `install`, rewrite it and reload so launchd does not
# keep relaunching a path that no longer exists
fix_moved() {
  [[ -f "$PLIST" ]] || return 0
  grep -qF "<string>$REPO/bin/qb.mjs</string>" "$PLIST" && return 0
  print "↻ El proyecto cambió de carpeta: actualizo el servicio a $REPO"
  loaded && launchctl bootout "$DOMAIN/$LABEL" 2>/dev/null || true
  write_plist
}

case "${1:-status}" in
  install)
    [[ -z "$(others_running)" ]] || die "hay un 'npm start' / 'qb run' corriendo a mano: deténlo (Ctrl+C) antes de instalar el servicio"
    write_plist
    loaded && launchctl bootout "$DOMAIN/$LABEL" 2>/dev/null || true
    take_over
    launchctl bootstrap "$DOMAIN" "$PLIST"
    launchctl enable "$DOMAIN/$LABEL"
    print "✓ Servicio instalado y arrancado ($PLIST). Arranca solo en cada inicio de sesión y se reinicia si se cae."
    print "  Logs: tools/service.sh logs · Estado: tools/service.sh status"
    ;;
  start)
    [[ -f "$PLIST" ]] || die "no está instalado: tools/service.sh install"
    fix_moved
    take_over
    loaded || launchctl bootstrap "$DOMAIN" "$PLIST"
    launchctl kickstart "$DOMAIN/$LABEL"
    print "✓ Arrancado (este equipo toma el mando: si QuantumBet está prendido en otro, se apaga solo en ≤1 min)"
    ;;
  stop)
    loaded && launchctl bootout "$DOMAIN/$LABEL" && print "✓ Detenido (no se reinicia hasta 'tools/service.sh start')" || print "No estaba corriendo"
    ;;
  restart)
    fix_moved
    take_over
    loaded || launchctl bootstrap "$DOMAIN" "$PLIST" 2>/dev/null || die "no está cargado: tools/service.sh start"
    launchctl kickstart -k "$DOMAIN/$LABEL"
    print "✓ Reiniciado"
    ;;
  uninstall)
    loaded && launchctl bootout "$DOMAIN/$LABEL" || true
    rm -f "$PLIST"
    print "✓ Servicio eliminado"
    ;;
  status)
    if loaded; then
      launchctl print "$DOMAIN/$LABEL" | grep -E "^\s+(state|pid|last exit code|runs) " | sed 's/^\s*/  /'
    else
      print "  servicio no cargado"
    fi
    cd "$REPO" && "$NODE" bin/qb.mjs status 2>/dev/null || true
    ;;
  logs)
    cd "$REPO" && tail -n 40 -F "$SVC_LOGS/service.out.log" "$SVC_LOGS/service.err.log" "logs/engine-$(date +%F).log"
    ;;
  *)
    die "uso: tools/service.sh install|start|stop|restart|status|logs|uninstall"
    ;;
esac
