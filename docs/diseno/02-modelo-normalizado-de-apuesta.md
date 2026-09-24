# 02 · Modelo normalizado de apuesta (`BetRequest` v1)

El motor recibe una estructura independiente de Telegram. Esquema ejecutable: `src/model/bet.ts` (zod);
JSON Schema exportable con `npm run prepare-bet -- --print-schema`.

## Qué información hace falta realmente (derivado de la investigación)

| Necesidad detectada | Campo | Por qué |
|---|---|---|
| El deporte filtra e-sports homónimos y define el catálogo de mercados | `sport` | "Manchester City" existe en fútbol, e-fútbol, Volta… |
| Equipos tal como los escribe el tip | `event.home/away` o `event.participants` | Muchos tips nombran **solo** al equipo apostado ("Yankees -1.5") |
| Equipo de la selección | `selection.team` | El lado (local/visita) se resuelve por equipo, no por el orden del nombre (`"Visitante @ Local"` en EE.UU.) |
| Liga (opcional) | `league` | Desempata homónimos ("Guadalajara" Liga MX vs Segunda B) y femenil/Sub-21 |
| Fecha/hora (opcional) | `event.startTime` | Desempata dobles jornadas (MLB) y eventos repetidos |
| En vivo (opcional) | `event.live` | Prioriza candidatos live / prematch |
| Tipo de mercado **semántico**, no el nombre de Playdoit | `market.kind` | Los nombres dependen de `culture` y del deporte; los `typeId` dependen del deporte |
| Periodo | `market.period` | 1ª mitad, cuartos, 1er set… (mismo typeId para Q1/Q2/Q3 → se distingue por periodo) |
| Lado de la selección | `selection.side` | Se mapea a `odd.typeId` (1/2/3, 12/13, 1714/1715, 74/76, 9/10/11) |
| Línea | `selection.line` | Cada línea es un `oddId` distinto; la línea principal está en el índice, las alternativas requieren detalle |
| Cuota del tip | `odds` (americano o decimal) | Para detectar cambio de cuota y aplicar política |
| Política de precio | `pricePolicy` | La decide la estrategia (otra máquina), el motor la aplica |
| Monto | `stake.amount` | Decidido por gestión monetaria |
| Atajos si el origen ya conoce IDs | `hints.eventId`, `hints.oddId` | Reintentos y re-preparaciones sin resolver |
| Correlación y latencia extremo a extremo | `requestId`, `receivedAt` | Medir desde la recepción del tip |

## Definición

```ts
interface BetRequest {
  version: 1;
  requestId: string;                    // único; idempotencia y correlación de logs
  receivedAt?: string;                  // ISO-8601: cuándo llegó el tip (latencia extremo a extremo)
  sport: 'soccer' | 'basketball' | 'american_football' | 'baseball' | 'ice_hockey' | 'tennis';
  league?: string;                      // "Liga MX", "NFL", "Premier League"
  event: {
    home?: string;                      // como aparece en el tip
    away?: string;
    participants?: string[];            // si no hay orientación (o solo 1 equipo)
    startTime?: string;                 // ISO-8601
    live?: boolean;
  };
  market: {
    kind: 'moneyline' | 'match_result' | 'double_chance' | 'draw_no_bet'
        | 'total' | 'handicap' | 'btts' | 'team_total';
    period?: 'full_game' | 'regulation' | 'first_half' | 'second_half'
           | 'q1' | 'q2' | 'q3' | 'q4' | 'first_period' | 'first_set';   // defecto: full_game
    team?: 'home' | 'away';             // solo team_total (o usar selection.team)
  };
  selection: {
    side: 'home' | 'away' | 'draw' | 'over' | 'under' | 'yes' | 'no'
        | 'home_or_draw' | 'home_or_away' | 'draw_or_away';
    team?: string;                      // equipo nombrado en el tip (resuelve home/away)
    line?: number;                      // 2.5 · -1.5 (hándicap desde el punto de vista de la selección)
  };
  odds?: { format: 'american' | 'decimal'; value: number };        // -110 · 1.91
  pricePolicy?: { mode: 'any' | 'min_decimal' | 'max_drop_pct'; value?: number };
  stake?: { amount: number; currency?: 'MXN' };
  hints?: { eventId?: number; oddId?: number; champId?: number };
  source?: { channel?: string; messageId?: string; rawText?: string };  // solo trazabilidad
}
```

### Semántica de `market.kind` por deporte

| kind | Fútbol | NFL / NBA | MLB | NHL | Tenis |
|---|---|---|---|---|---|
| `moneyline` (2 vías; en fútbol = 1X2 sin empate) | 1 (lado home/away) | 219 | 251 | 406 | 186 |
| `match_result` (1X2, 3 vías) | 1 | 60 (solo 1ª mitad) | — | 1 | — |
| `handicap` | 16 (asiático) | 223 | 256 | 410 | 187 (juegos) |
| `total` | 18 | 225 | 258 | 412 | 189 (juegos) |
| `team_total` | 19 / 20 | 227 / 228 | 260 / 261 | 414 / 415 | — |
| `double_chance` | 10 | — | — | 10 | — |
| `draw_no_bet` | 11 | — | — | 11 | — |
| `btts` | 29 | — | — | 29 | — |

Periodos soportados en fútbol: `first_half` (60, 63, 64, 66, 68, 75), `second_half` (83, 85, 86, 88, 90, 95);
NFL/NBA: `first_half` (60, 64, 66, 68), `q1..q4` (235, 302, 303, 236 + nombre del cuarto); NHL: `first_period`
(443, 460, 446); tenis: `first_set` (202, 204). Ver `src/resolver/market-catalog.ts`.

### Cómo se interpreta el lado (home/away)

1. Si `selection.team` identifica claramente a un equipo, **manda el equipo**: fija `home`/`away`, elige
   "equipo o empate" en doble oportunidad y el equipo de `team_total` (ignora `market.team`).
2. Si no, `side` se interpreta en el **marco del tip**: con `event.home`/`event.away` (o un solo equipo
   dado como `home` o `away`) el motor detecta si el feed tiene la orientación invertida y traduce el lado.
3. Con `event.participants` (sin orden) **no hay marco**: `side` se toma literal (local/visitante reales).
   Recomendación: enviar siempre `selection.team` cuando el tip nombra al equipo apostado.

### Convención de líneas

- `total`: `line` = número de la línea (2.5, 43, 221.5).
- `handicap`: `line` **desde el punto de vista de la selección**: "Packers -4.5" → `side: 'home', line: -4.5`;
  "Falcons +4.5" → `side: 'away', line: 4.5`. (En el feed, `market.sv` se refiere al local; el motor lo convierte.)

## Ejemplos

```jsonc
// "Monterrey gana · momio +100 · $200"
{ "version": 1, "requestId": "tg-8812", "sport": "soccer", "league": "Liga MX",
  "event": { "home": "Atlante", "away": "Monterrey" },
  "market": { "kind": "moneyline" }, "selection": { "side": "away", "team": "Monterrey" },
  "odds": { "format": "american", "value": 100 }, "stake": { "amount": 200 } }

// "Yankees -1.5 (+135)"  — solo un equipo nombrado
{ "version": 1, "requestId": "tg-8813", "sport": "baseball", "league": "MLB",
  "event": { "participants": ["Yankees"] },
  "market": { "kind": "handicap" }, "selection": { "side": "home", "team": "Yankees", "line": -1.5 },
  "odds": { "format": "american", "value": 135 } }
//  (si side no coincide con la orientación real, el motor usa `team` y corrige el lado)

// "Over 2.5 goles Xolos vs Atlas 1.72"
{ "version": 1, "requestId": "tg-8814", "sport": "soccer",
  "event": { "home": "Xolos", "away": "Atlas" },
  "market": { "kind": "total" }, "selection": { "side": "over", "line": 2.5 },
  "odds": { "format": "decimal", "value": 1.72 },
  "pricePolicy": { "mode": "max_drop_pct", "value": 3 } }
```

## Resultado (`PrepareResult`)

```ts
interface PrepareResult {
  requestId: string;
  status: 'READY' | 'FAILED' | 'REJECTED';     // REJECTED = política (p. ej. cuota empeoró)
  error?: { code: ErrorCode; message: string; stage: string; retryable: boolean; details?: unknown };
  warnings: { code: string; message: string }[];
  resolved?: {
    event:     { id; name; league; category; sportId; startTime; isLive; home; away; confidence };
    market:    { id; typeId; name; period; line? };
    selection: { oddId; name; side; priceDecimal; priceAmerican; oddStatus };
    tip?:      { priceDecimal; deltaPct };
    source:    { event: 'hint' | 'index' | 'search'; market: 'hint' | 'index' | 'details' };
  };
  betslip?: { selections: [...]; stake?; betType; expanded; loggedIn?; messages: string[];
              method: 'toggle' | 'set_odd_ids' | 'ui' };
  timings: { totalMs; receivedToReadyMs?; stages: Record<string, number>;
             breakdown: { networkMs; waitMs; interactionMs; computeMs } };
  attempts: { retries: number; fallbacks: string[] };
  finishedAt: string;
}
```
