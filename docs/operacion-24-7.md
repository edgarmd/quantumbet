# Operación 24/7

QuantumBet corre como **servicio de macOS** (LaunchAgent de `launchd`): arranca solo al iniciar sesión, se
reinicia si el proceso se cae y avisa por el bot.

```bash
tools/service.sh install    # una vez (detén antes cualquier `npm start` manual)
tools/service.sh status     # estado de launchd + qb status
tools/service.sh logs       # seguir los logs
tools/service.sh restart    # tras `git pull`
tools/service.sh stop | start | uninstall
```

## Qué sigue funcionando y qué no

| Situación | ¿Sigue leyendo canales y avisando? |
|---|---|
| Pantalla bloqueada (Ctrl+Cmd+Q) o protector de pantalla | **Sí** |
| Pantalla apagada por inactividad | **Sí**: el proceso impide el reposo del sistema por inactividad (`caffeinate -ims -w <pid>`) |
| Cerrar sesión de usuario / reiniciar la Mac | Se detiene; vuelve solo al iniciar sesión otra vez |
| **Tapa cerrada** (sin monitor externo) | **No**: macOS duerme el equipo aunque haya `caffeinate` |
| Sin internet | Reintenta solo; el bot avisa cuando no puede leer y cuando se recupera |
| Apagada | No |

Recomendado para dejarla días sola: **conectada a la corriente, tapa abierta** (o cerrada con monitor
externo), y en Ajustes del Sistema → Batería → Opciones activar "Evitar el reposo automático con el
adaptador de corriente cuando la pantalla está apagada". Alternativa avanzada (bajo tu responsabilidad, la
cambias tú): `sudo pmset -a disablesleep 1` permite cerrar la tapa sin que duerma (`sudo pmset -a
disablesleep 0` para volver).

## Qué te llega al bot

- `🟢 QuantumBet conectado y monitoreando` en cada arranque (también tras un reinicio automático: si lo
  ves sin haber hecho nada, el servicio se recuperó solo de una caída).
- `⚠️ … con problemas desde las HH:MM` una sola vez si algo se queda roto (lectura de Telegram > 2 min,
  navegador de Playdoit > 10 min) y `✅ … se recuperó` cuando vuelve.
- `🟢 QuantumBet sigue activo` todos los días a las 9:00 (`QB_HEARTBEAT_HOUR`) con el estado completo.
- `/estado` en cualquier momento: tiempo encendido, última lectura de canales, motor, navegador.

## Lectura de canales

Dos caminos, con deduplicación: las actualizaciones que empuja Telegram y una **lectura periódica** de
cada canal monitoreado cada `TG_POLL_MS` (20 s) con `messages.GetHistory(min_id)` (solo lectura, ≤ 1
petición/s). La lectura periódica existe porque el 2026-10-01 cuatro picks de un canal nunca llegaron por
las actualizaciones empujadas. Un pick que se lee con más de 15 min de antigüedad (sistema apagado o
reiniciando) no se prepara solo: si tiene menos de 3 h llega como `🕒 Pick atrasado` con botones.

## Si el repositorio vive en `~/Documents` (o `~/Desktop`) — 2026-10-08

macOS protege esas carpetas (TCC). Un servicio de launchd que lee el código ahí:

1. **No puede abrir sus archivos de log dentro de esa carpeta** (el propio `launchd` los abre y falla con `EX_CONFIG`/78): por eso
   `tools/service.sh` ahora escribe `service.out.log` y `service.err.log` en `~/Library/Logs/quantumbet/` (`tools/service.sh logs` los sigue).
2. **`node` se queda bloqueado en el primer acceso** hasta que alguien le concede permiso: aparece un aviso de macOS ("«node» quiere
   acceder a archivos de la carpeta Documentos") o se le da *Acceso total al disco* a
   `~/.nvm/versions/node/v22.22.2/bin/node` en Ajustes del Sistema → Privacidad y seguridad. Es una sola vez. Un servicio "corriendo" sin
   escribir nada en el log casi siempre es esto.
3. La alternativa que lo evita todo: dejar el repositorio fuera de esas carpetas (p. ej. `~/quantumbet`).

## Guardia cada 7 h y control desde la otra Mac — 2026-11-18

**Guardia** (`com.quantumbet.guardia`, se instala sola con `tools/service.sh install|start|restart`): un segundo LaunchAgent
mínimo que corre `qb guardia` cada 7 h con prioridad baja (si la Mac dormía, corre al despertar). El servicio deja una señal de
vida cada minuto en `data/.pulso.json`; la guardia la lee desde fuera y:

| Ve | Hace |
|---|---|
| Todo bien, o avisos que el servicio ya atiende (Playdoit, Novibet) | Nada, en silencio (solo una línea en `~/Library/Logs/quantumbet/guardia.log`) |
| Servicio apagado sin que tú lo detuvieras | Lo levanta y te avisa `🛡️ Guardia … lo levanté y ya responde ✅` |
| Proceso vivo pero colgado (sin señal de vida > 10 min) o sin leer Telegram > 30 min | Lo reinicia y te avisa |
| Detenido a mano (`tools/service.sh stop`, deja `data/.detenido`) o el mando lo tiene la otra Mac | Nada: respeta tu decisión |
| No vuelve tras el intento | `❌ no responde` por el bot |

A mano: `tools/service.sh guardia` (revisa y recupera) · `tools/service.sh guardia --solo-ver` (solo dice qué haría).

**Control desde la otra Mac** (`tools/remoto.sh`, por SSH: sin servidores ni puertos nuevos, nada corriendo de más):

```bash
tools/remoto.sh estado | detener | iniciar | reiniciar | guardia | logs | probar
```

Preparación (una vez, la haces tú):
1. En la Mac **que corre el servicio**: Ajustes del Sistema → General → Compartir → **Inicio de sesión remoto** ✔, «Permitir
   acceso a: Solo estos usuarios» = tu usuario, y en ⓘ activar **«Permitir acceso total al disco a los usuarios remotos»** (el
   proyecto vive en `~/Documents`, que macOS protege).
2. En la **otra Mac**: `ssh-copy-id tu_usuario@<Nombre>.local` (el nombre sale de `scutil --get LocalHostName` en la primera) y en su
   `.env`: `QB_REMOTO=tu_usuario@<Nombre>.local` (y `QB_REMOTO_REPO=` si el proyecto no está en `Documents/Programas/quantumbet`).
3. `tools/remoto.sh probar` → `✓ Conexión lista` y `✓ Puede leer el proyecto allá`.

Funciona en la misma red (casa/oficina). Fuera de ella hace falta una VPN personal (p. ej. Tailscale) y usar su nombre en
`QB_REMOTO`. Es simétrico: con lo mismo al revés, cada Mac controla a la otra. `iniciar` toma el mando (la otra se apaga sola en
≤1 min, como siempre); si `launchctl` no deja arrancar desde SSH, se lo delega a la guardia, que vive en la sesión gráfica.
