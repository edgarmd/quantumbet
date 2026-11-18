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
#   tools/service.sh guardia [--solo-ver]   run the 7-hourly guard check now (src/service/guard.ts)
#
# Guard: a second, tiny LaunchAgent (com.quantumbet.guardia) runs `qb guardia` every 7 h: if the service is off without you having
# stopped it, or alive but hung (no life signal in data/.pulso.json), it brings it back and tells you through the bot. `stop` leaves
# data/.detenido so the guard leaves it off; `start`/`restart` remove it. Remote control from the other Mac: tools/remoto.sh.
#
# The process itself keeps the Mac from idle-sleeping (caffeinate -w <pid>, see src/cli/commands.ts).
# Needs the repo to be readable by node under launchd: if the repo lives in ~/Documents, macOS asks ONCE to let `node` access it
# (or grant Full Disk Access to node). A locked screen does not stop it. Closing the lid on battery DOES put the Mac to sleep: see
# docs/operacion-24-7.md.
set -euo pipefail

LABEL="com.quantumbet.run"
GUARD_LABEL="com.quantumbet.guardia"
GUARD_EVERY_S=25200   # 7 h
REPO="$(cd "$(dirname "$0")/.." && pwd)"
PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"
GUARD_PLIST="$HOME/Library/LaunchAgents/$GUARD_LABEL.plist"
# launchd itself opens these files: it is not allowed inside ~/Documents / ~/Desktop (macOS privacy), so they live here
SVC_LOGS="$HOME/Library/Logs/quantumbet"
DOMAIN="gui/$(id -u)"
NODE="$(command -v node || true)"
# por SSH (sin nvm cargado) se usa el node con el que se instaló el servicio
[[ -z "$NODE" && -f "$PLIST" ]] && NODE="$(plutil -extract ProgramArguments.0 raw "$PLIST" 2>/dev/null || true)"

die() { print -u2 "✗ $*"; exit 1; }

# encender a mano = este equipo toma el mando: el QuantumBet de otro equipo se apaga solo en ≤1 min (src/service/leader.ts)
take_over() { mkdir -p "$REPO/data" && : > "$REPO/data/.tomar-mando" && rm -f "$REPO/data/.detenido"; }
# detenido a propósito: la guardia no lo levanta hasta `start`
mark_stopped() { mkdir -p "$REPO/data" && : > "$REPO/data/.detenido"; }

# la guardia: revisa cada 7 h con prioridad baja (no compite con nada); se instala/actualiza sola con install/start/restart
guard_plist() {
  cat <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>$GUARD_LABEL</string>
  <key>ProgramArguments</key>
  <array>
    <string>$NODE</string>
    <string>$REPO/bin/qb.mjs</string>
    <string>guardia</string>
  </array>
  <key>WorkingDirectory</key><string>$REPO</string>
  <key>EnvironmentVariables</key>
  <dict>
    <key>PATH</key><string>$(dirname "$NODE"):/usr/local/bin:/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin</string>
    <key>HOME</key><string>$HOME</string>
  </dict>
  <key>StartInterval</key><integer>$GUARD_EVERY_S</integer>
  <key>RunAtLoad</key><false/>
  <key>ProcessType</key><string>Background</string>
  <key>LowPriorityIO</key><true/>
  <key>Nice</key><integer>10</integer>
  <key>StandardOutPath</key><string>$SVC_LOGS/guardia.log</string>
  <key>StandardErrorPath</key><string>$SVC_LOGS/guardia.log</string>
</dict>
</plist>
EOF
}

ensure_guard() {
  [[ -n "$NODE" ]] || return 0
  local want; want="$(guard_plist)"
  mkdir -p "$HOME/Library/LaunchAgents" "$SVC_LOGS"
  if [[ ! -f "$GUARD_PLIST" || "$(cat "$GUARD_PLIST")" != "$want" ]]; then
    print -r -- "$want" > "$GUARD_PLIST"
    launchctl bootout "$DOMAIN/$GUARD_LABEL" 2>/dev/null || true
  fi
  launchctl print "$DOMAIN/$GUARD_LABEL" >/dev/null 2>&1 || launchctl bootstrap "$DOMAIN" "$GUARD_PLIST" 2>/dev/null || true
}

# arrancar el servicio aunque launchctl bootstrap no se pueda desde aquí (p. ej. por SSH desde la otra Mac): la guardia, que vive en
# la sesión gráfica, ve «.tomar-mando» y lo arranca ella
boot_service() {
  launchctl bootstrap "$DOMAIN" "$PLIST" 2>/dev/null && return 0
  launchctl kickstart "$DOMAIN/$GUARD_LABEL" 2>/dev/null && { print "  (arranque delegado a la guardia)"; return 0; }
  return 1
}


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
    ensure_guard
    print "✓ Servicio instalado y arrancado ($PLIST). Arranca solo en cada inicio de sesión y se reinicia si se cae."
    print "  Logs: tools/service.sh logs · Estado: tools/service.sh status"
    ;;
  start)
    [[ -f "$PLIST" ]] || die "no está instalado: tools/service.sh install"
    fix_moved
    take_over
    ensure_guard
    if loaded; then launchctl kickstart "$DOMAIN/$LABEL"; else boot_service || die "no pude arrancarlo desde aquí"; fi
    print "✓ Arrancado (este equipo toma el mando: si QuantumBet está prendido en otro, se apaga solo en ≤1 min)"
    ;;
  stop)
    mark_stopped
    loaded && launchctl bootout "$DOMAIN/$LABEL" && print "✓ Detenido (no se reinicia ni lo levanta la guardia hasta 'tools/service.sh start')" || print "No estaba corriendo (queda marcado como detenido)"
    ;;
  restart)
    fix_moved
    take_over
    ensure_guard
    if loaded; then launchctl kickstart -k "$DOMAIN/$LABEL"; else boot_service || die "no pude arrancarlo desde aquí"; fi
    print "✓ Reiniciado"
    ;;
  uninstall)
    loaded && launchctl bootout "$DOMAIN/$LABEL" || true
    launchctl bootout "$DOMAIN/$GUARD_LABEL" 2>/dev/null || true
    rm -f "$PLIST" "$GUARD_PLIST"
    print "✓ Servicio y guardia eliminados"
    ;;
  status)
    if loaded; then
      launchctl print "$DOMAIN/$LABEL" | grep -E "^\s+(state|pid|last exit code|runs) " | sed 's/^\s*/  /'
    else
      print "  servicio no cargado$([[ -f "$REPO/data/.detenido" ]] && print ' (detenido a mano)')"
    fi
    if launchctl print "$DOMAIN/$GUARD_LABEL" >/dev/null 2>&1; then
      print "  guardia: activa (cada $((GUARD_EVERY_S / 3600)) h) · última revisión: $(tail -n 1 "$SVC_LOGS/guardia.log" 2>/dev/null | cut -c1-170)"
    else
      print "  guardia: no instalada (tools/service.sh restart la instala)"
    fi
    cd "$REPO" && "$NODE" bin/qb.mjs status 2>/dev/null || true
    ;;
  guardia)
    shift
    cd "$REPO" && "$NODE" bin/qb.mjs guardia "$@"
    ;;
  logs)
    cd "$REPO" && tail -n 40 -F "$SVC_LOGS/service.out.log" "$SVC_LOGS/service.err.log" "logs/engine-$(date +%F).log"
    ;;
  *)
    die "uso: tools/service.sh install|start|stop|restart|status|logs|guardia|uninstall"
    ;;
esac
