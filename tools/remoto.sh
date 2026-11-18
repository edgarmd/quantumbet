#!/bin/zsh
# Controlar el QuantumBet de la OTRA Mac desde esta (por SSH, sin servidores ni puertos extra).
#
#   tools/remoto.sh estado      launchd + qb status + qué haría la guardia (quién tiene el mando)
#   tools/remoto.sh detener     lo apaga allá (y la guardia lo deja apagado)
#   tools/remoto.sh iniciar     lo enciende allá (toma el mando: si estaba prendido aquí, este se apaga solo en ≤1 min)
#   tools/remoto.sh reiniciar   reinicio limpio allá
#   tools/remoto.sh guardia     corre la revisión de la guardia allá ahora (y recupera si hace falta)
#   tools/remoto.sh logs        sigue los logs de allá (Ctrl+C para salir)
#
# Configuración en el .env de ESTA Mac (no se sube a git):
#   QB_REMOTO=usuario@Nombre-de-la-otra-Mac.local     (en la otra Mac: scutil --get LocalHostName)
#   QB_REMOTO_REPO=Documents/Programas/quantumbet     (ruta del proyecto allá, relativa a su carpeta personal; esta es la de siempre)
# Una sola vez: en la otra Mac activar «Inicio de sesión remoto» y desde esta `ssh-copy-id usuario@…` (docs/operacion-24-7.md).
set -euo pipefail

REPO="$(cd "$(dirname "$0")/.." && pwd)"
env_get() { [[ -f "$REPO/.env" ]] && sed -n "s/^$1=//p" "$REPO/.env" | tail -n 1 | tr -d '"'"'" || true; }
HOST="${QB_REMOTO:-$(env_get QB_REMOTO)}"
RREPO="${QB_REMOTO_REPO:-$(env_get QB_REMOTO_REPO)}"
RREPO="${RREPO:-Documents/Programas/quantumbet}"

die() { print -u2 "✗ $*"; exit 1; }
[[ -n "$HOST" ]] || die "falta QB_REMOTO en .env (p. ej. QB_REMOTO=guillermo@Macbook-Pro-Edgar-D.local)"

# llaves SSH, sin contraseña interactiva; si la otra Mac está dormida o fuera de la red, falla rápido
SSH=(ssh -o BatchMode=yes -o ConnectTimeout=8 -o StrictHostKeyChecking=accept-new -o ServerAliveInterval=15)
remote() { "${SSH[@]}" "$@"; }
svc() { remote "$HOST" "cd \"\$HOME/$RREPO\" && zsh tools/service.sh $*"; }

case "${1:-estado}" in
  estado|status)
    print "▸ $HOST"
    svc status
    svc guardia --solo-ver
    ;;
  detener|stop)   svc stop ;;
  iniciar|start)  svc start ;;
  reiniciar|restart) svc restart ;;
  guardia)        svc guardia ;;
  logs)           remote -t "$HOST" "cd \"\$HOME/$RREPO\" && zsh tools/service.sh logs" ;;
  probar|test)
    remote "$HOST" "echo ok" >/dev/null 2>&1 && print "✓ Conexión con $HOST lista" || die "no pude entrar a $HOST por SSH (¿«Inicio de sesión remoto» activado, ssh-copy-id hecho, misma red?)"
    remote "$HOST" "ls \"\$HOME/$RREPO/data\" >/dev/null" 2>/dev/null && print "✓ Puede leer el proyecto allá" || die "entra, pero macOS no deja leer ~/Documents por SSH: en la otra Mac, Inicio de sesión remoto → ⓘ → activar «Permitir acceso total al disco a los usuarios remotos»"
    ;;
  *) die "uso: tools/remoto.sh estado|detener|iniciar|reiniciar|guardia|logs|probar" ;;
esac
