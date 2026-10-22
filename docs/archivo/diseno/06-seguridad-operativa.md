# 06 · Seguridad operativa

## Nunca confirmar apuestas

Tres capas independientes:

1. **Código**: ningún flujo del motor interactúa con `[class*="PlaceBetButton"]` ni con textos de
   colocación. `SafetyGuard.assertSafeTarget()` se aplica a todo click del fallback UI.
2. **Red** (por defecto, `QB_BLOCK_PLACEMENT=1`): el contexto del navegador aborta **cualquier petición
   no-GET al host `sb2betgateway-*`** (colocación, cashout, cancelación, ajustes de cuenta) y las rutas
   conocidas de colocación en cualquier host de Altenar (`placeWidget`, `placeToto`,
   `WidgetBetOperations/*`, `SkinConfig/*`, `Betslip/reserveBet`). Los **Service Workers están
   bloqueados** en el contexto para que ninguna petición pueda esquivar la interceptación. Cada bloqueo
   queda en el log. Verificado en e2e: la preparación normal no hace ningún no-GET a ese host.
   Con esta capa activa, **tampoco un click manual** en esa ventana puede colocar una apuesta.
   Para confirmar manualmente desde la ventana del motor hay que arrancarlo con `QB_BLOCK_PLACEMENT=0`
   (decisión explícita del usuario).
3. **Tests**: el e2e verifica que no se emitió ninguna petición de colocación.

## Credenciales

- El motor **no gestiona credenciales**. El usuario inicia sesión manualmente con `npm run login`
  en el perfil persistente (`.profile/`, excluido de git).
- No se guardan tokens ni cookies fuera del perfil del navegador.

## Protección anti-bot

- Navegador con ventana; sin técnicas de evasión (sin spoofing de UA/fingerprint, sin parches de
  `navigator.webdriver`, sin resolución de captchas).
- Desafío/bloqueo → error tipado y parada; el usuario decide.
- Frecuencias de refresco del índice alineadas con las del propio widget (no más agresivas).

## Términos de servicio

Las casas de apuestas suelen prohibir herramientas automatizadas; usar este motor puede conllevar
limitación o cierre de la cuenta. El diseño mantiene la confirmación humana, pero el riesgo existe y
es decisión del titular de la cuenta.
