---
description: Dónde quedamos y seguir — resume el trabajo reciente y continúa con lo pendiente
---

Vas a retomar el trabajo en QuantumBet. Esto no es un proyecto nuevo: ya hay mucho hecho. Haz esto, en orden:

## 1. Reconstruir dónde quedamos

- `git log --oneline -15` (qué se hizo últimamente) y `git status` (¿algo sin commitear de una sesión anterior? si hay
  cambios sin commitear, no los descartes — pregunta o sigue sobre ellos, nunca los pierdas).
- Lee `docs/pendiente.md` completo: es la lista viva de lo que falta. **Es la fuente de verdad de qué sigue**, no un
  archivo fechado — puede estar desactualizado si alguien resolvió algo sin anotarlo, así que si algo de la sección
  "Abierto" ya parece resuelto en el código, confírmalo (grep/Read) antes de darlo por hecho.
- Si acabas de arrancar la sesión y no tienes ya el contexto del repo en la conversación, dale una leída rápida a
  `docs/GUIA.md` para refrescar qué hace el proyecto en general.

## 2. Contar en un mensaje corto

Dile al usuario, en español, en pocas líneas:
- Los últimos 3-5 commits (una línea cada uno, en tus palabras, no solo el oneline crudo).
- Qué queda abierto según `docs/pendiente.md` §Abierto.

No hace falta que sea exhaustivo ni que repitas el detalle del doc — es solo para orientar antes de seguir.

## 3. Seguir con lo pendiente

Toma el primer ítem de `docs/pendiente.md` §Abierto y avanza en él de verdad (no solo lo describas). Si tiene varias
piezas, resuélvelas en orden razonable. Si llegas a un punto donde:

- **falta una decisión que solo el usuario puede tomar** (p. ej. una pregunta que depende de preferencia, o un cambio de
  alto riesgo / difícil de revertir / que mueve dinero real — colocar apuestas, prender flags de colocación, aceptar
  bonos, tocar `.env` de producción), **pregunta antes de avanzar** — no lo decidas solo. Las reglas fijas del proyecto
  (nunca bonos, el clic final siempre humano salvo la única excepción ya implementada y documentada en
  `docs/apostar-con-el-bot.md`) no se negocian ni se reinterpretan.
- **falta información que solo el usuario tiene** (p. ej. la lista exacta de los 4 picks mal leídos de la auditoría
  doble, que nunca quedó en un archivo), dile exactamente qué te falta y por qué no lo puedes reconstruir solo.
- **no hay nada abierto** en `docs/pendiente.md`, dilo y pregunta qué sigue — no inventes trabajo.

Para cualquier cambio de código: termina con `npm run typecheck && npm test` en verde antes de darlo por bueno (el
proyecto no tiene suite e2e que se corra sola — no la dispares salvo que te lo pidan).

## 4. Dejar la lista al día

Actualiza `docs/pendiente.md` para reflejar lo que avanzaste: mueve lo resuelto a "Hecho recientemente" con una línea de
qué cambió y dónde, deja lo que sigue abierto en "Abierto" con el estado real, y agrega cualquier pendiente nuevo que
hayas descubierto en el camino. Es una lista viva — no crees un archivo fechado nuevo (`ultimo_hoy.md` y similares se
retiraron a propósito por redundantes; no los revivas).
