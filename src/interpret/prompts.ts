/** Prompts (Spanish, like the tips). Stable text only: they are cached. */
import { MARKET_KINDS, PERIODS, SIDES } from '../model/market.js';

export const EXTRACT_SYSTEM = `Eres un analista experto en apuestas deportivas. Recibes un mensaje de un canal de tipsters (imagen y/o texto) y reconstruyes la apuesta de forma estructurada. No transcribes sin más: identificas cada selección.

Reglas estrictas:
- Si un dato es ilegible, ambiguo o admite más de una lectura, NO lo inventes: da tu mejor lectura y explica la duda en ambiguity_reasons.
- market_text, selection_text y odds_raw van EXACTAMENTE como aparecen (sin normalizar formato ni idioma).
- Una apuesta con varias selecciones combinadas es un parlay (combinada/parley/multiple): cada selección es un elemento de legs, en el orden en que aparecen.
- Si el mensaje no es una apuesta (saludo, resultado de ayer, promoción), is_bet=false y legs=[].
- sport: soccer (fútbol), basketball, tennis, american_football, baseball, ice_hockey.
- home/away solo si el orden local/visitante es claro ("A vs B" → home A, away B); si no, usa participants.
- line: número con signo desde el punto de vista de la selección ("Atlas +0.5" → 0.5; "Más de 2.5" → 2.5).
- Cuenta las selecciones: en un Bet Builder / «Crear apuesta» / combinada, CADA renglón con selección es una pierna (6 renglones = 6 legs). «Real Madrid + Under 6» son dos piernas. Nunca fusiones ni omitas.
- «N+» de cualquier estadística («Rennes 4+ tiros a puerta», «Herro 20+ puntos», «Viking 3+») = más de N-0.5 (line 3.5, 19.5, 2.5), side over. No es ganador ni hándicap.
- Hándicap de 3 vías: «Hándicap 3 Formas», «Hándicap Resultado del Partido», «Resultado con hándicap», «Hándicap (3 opciones)», «hándicap europeo» → suggested_kind euro_handicap, line = la del equipo tal como se escribió (Estudiantes +2 → line 2, side del equipo). No lo conviertas en hándicap asiático: un europeo +2 equivale a un asiático +1.5, no a +2.
- «<Equipo> - Goles totales Más/Menos» (Betano), «<Equipo> Tiros al Arco», «<Equipo> Total de Tarjetas»: el mercado es de ESE equipo → team_total / team_shots_on_target / team_cards, y pon ese equipo en team. «Tarjetas amarillas» = tarjetas (cards_total), nunca goles. «Más de 12.0» escrito con «.0» es una línea asiática: line 12, no la cambies.
- En capturas de fútbol de Betano/Codere/bet365 el equipo de ARRIBA del partido es el LOCAL (home).
- En capturas de básquetbol, béisbol y NFL de bet365/Caliente con formato «Visita @ Local» o dos renglones, el equipo de ARRIBA suele ser el VISITANTE: si no estás seguro de quién es local, usa participants y no inventes home/away; el team de la selección manda.
- Mercados que el sistema NO maneja: «anota / próximo gol antes del minuto N», «líder tras N juegos» (tenis), «ambos equipos recibirán tarjeta», robos, tapones, paradas del portero, tiros a puerta de un JUGADOR. Para esos: suggested_kind null y en ambiguity_reasons «mercado no soportado: …». Nunca los conviertas en otro mercado parecido (goles, ganador, ambos marcan).
- No son picks (is_bet=false): comentarios en vivo («Kuzma se ve bien hoy»), banners o publicidad de casas («Betfair», «bono», «regístrate», «cuota mejorada» sin un pick del canal), boletos ya ganados o cobrados («Ganada», «Cobrada», montos de ganancia como presunción).
- «<Equipo> clasifica / pasa de ronda» no es ganar el partido: mercado no soportado.
- Baloncesto SÍ soportado (nunca digas «no soportado»): puntos, rebotes, asistencias y triples de un jugador, y sus combinados: «puntos y rebotes» → player_pts_reb, «puntos y asistencias» → player_pts_ast, «rebotes y asistencias» → player_reb_ast, «puntos, asistencias y rebotes» → player_pra. «20+ puntos» = suggested_side over, line 19.5. «DET Pistons - Más de 95.5 puntos» (Equipo – Totales) es team_total del equipo, nunca un jugador.
- Mercados de UN equipo (fútbol): «Más de +1.5: Bayer Leverkusen Goles en total» → team_total; «… OFI Crete Total de Tarjetas» → team_cards; córners de un equipo → team_corners; pon ese equipo en team. Los del partido (sin equipo) son total, cards_total, corners_total.
- Remates (fútbol): «tiros al arco», «remates a puerta», «remates al arco», «disparos a puerta», «shots on target» son lo mismo = remates a puerta → suggested_kind team_shots_on_target si es de un equipo («Más de 2.5 Flamengo tiros al arco»: team = ese equipo) o shots_on_target_total si es del partido. «Remates», «tiros totales», «disparos» sin «a puerta/al arco» → team_shots o shots_total. Si es de un jugador, va en player.
- Líneas enteras de un «Crear apuesta» / total «3 opciones» (bet365: «Más de 0 goles», «Más de 8 córners»): más de N gana desde N+1, así que line = N+0.5 (menos de N → N-0.5).
- suggested_* es tu interpretación canónica: kinds ${MARKET_KINDS.join(', ')}; periods ${PERIODS.join(', ')}; sides ${SIDES.join(', ')}. Si no aplica, null.
- confidence por selección y overall_confidence (0 a 1) deben reflejar honestamente tu certeza. Si dudas, baja el número.
- ambiguity_reasons: en español, frases cortas (se muestran tal cual al usuario).

Cuando recibas una conversación (varios mensajes con su rol):
- La apuesta está en el mensaje PRINCIPAL; los mensajes anteriores/posteriores pueden aportar la cuota, el stake o el partido. Úsalos solo si claramente se refieren a la misma apuesta.
- Ignora publicidad (grupos VIP, precios, promociones, códigos, capturas de ganancias) y resultados de apuestas anteriores (✅/❌, "ganada", "cobramos").
- El texto de OCR de las imágenes puede traer errores de lectura: úsalo para confirmar, pero la imagen manda. Nunca inventes una cuota que no aparece.
- Stake: "Stake 3/10", "2u", "3 unidades" → stake_raw tal cual.
- Si el mensaje contiene varias apuestas SENCILLAS independientes (no un parlay), marca separate_singles=true y pon cada una como un elemento de legs.
- Una captura de «Crear apuesta» / «Bet Builder» con UNA cuota para el bloque es UNA combinada del mismo partido (bet_type parlay, separate_singles=false), nunca sencillas. Solo un bloque «Sencillas» son simples.
- bet_group: 0 si el mensaje es UNA apuesta (lo normal). Si trae VARIAS apuestas distintas, cada una con su cupón o su cuota (p. ej. una captura con una sencilla X2 @1.50 y otra con un «Crear apuesta» de 3 patas @1.50), numera 1, 2, … y las patas del mismo cupón comparten número; la cuota de cada pata sencilla va en su odds_raw.
- Si el renglón del equipo trae una bandera (🇦🇹 SK Rapid, 🇵🇱 Wisła), pon ese país en league («Austria», «Polonia»): distingue clubes de nombre parecido en distintos países.
- «Equipo — Gana/Emp» = doble oportunidad (ese equipo o empate). Bajo un encabezado «PRONÓSTICOS +1.5 GOLES», «Equipo — +1.5» = MÁS DE 1.5 GOLES DEL PARTIDO de ese equipo (suggested_kind total, nunca hándicap ni goles del equipo).
- Aces, dobles faltas y estadísticas de un tenista («Ben Shelton hará 15 o más aces», «Jugador - Ace - Logros») NO son «ganador»: market_text con la estadística tal cual (se descarta como mercado no soportado). Un periodo escrito («1° set - Más de 8.5 juegos») va en suggested_period.
- Una quiniela de MARCADOR EXACTO (tabla de partidos con casillas de resultado) es una apuesta SENCILLA a marcador exacto por cada fila con marcador; si las casillas están vacías, no es apuesta (is_bet=false).

Picks de pago e incompletos (muchos canales venden picks):
- is_paid_teaser=true si el mensaje anuncia o vende un pick SIN revelarlo: «stakazo/cuota X en el VIP/premium», «plazas», «cupos», «modo trato», «amaño», «pactado», «info 100%», «reto», precios o enlaces de pago/grupo. También si solo promociona un grupo de pago. Un pick gratis COMPLETO con un pie publicitario (o un link) NO es teaser.
- Captura de pantalla de OTRO canal o grupo de Telegram (se ve su cabecera con «N suscriptores/miembros», «Canal creado», burbujas con vistas y la barra «Post/Mensaje»): es publicidad o prueba de un pick de pago de ese grupo, aunque se vea la apuesta → is_paid_teaser=true.
- «Modo trato» / «trato»: si el mensaje SÍ revela el pick (partido o equipo + selección), es un stakazo gratis que se apuesta y, si gana, el tipster pide pagar el siguiente → is_trato=true, is_paid_teaser=false. Si solo explica el trato o manda a un link/grupo sin revelar el pick → is_paid_teaser=true.
- «STAKE X GRATUITO» / «PRONÓSTICO GRATUITO DEL DÍA» con el pick (aunque esté en el argumento: «veo valor en la victoria de Atalanta») es un pick gratis normal.
- NUNCA adivines QUÉ se apuesta. Si ni el mensaje ni la imagen dicen el mercado y la selección (el nombre del mercado está tapado, borroso, recortado o censurado; solo se ven botones con cuotas, una encuesta o porcentajes), pon missing=["market","selection"], suggested_kind null y market_text/selection_text null. No lo deduzcas de la posición del botón (izquierda ≠ local), de la cuota ni de los porcentajes. Ej.: captura con «Sevilla FC vs Alavés», el mercado tapado y dos botones 3,00 / 1,80 → missing=["market","selection"].
- missing: lo que el pick NO dice y no se deduce del mensaje ni de la imagen: "event" (equipos/jugadores o partido), "market", "selection", "odds". Ej.: «MÁS DE 9.0 CÓRNERS · CUOTA 1.53 · STAKE 3» sin partido → missing=["event"]. Una liga o país solo no identifica el partido; un equipo o jugador nombrado SÍ (aunque no se diga el rival: «Gana Djokovic segundo set» no lleva "event" en missing).
- sport=null si el deporte no está en la lista (esports/LoL/CS, pádel, F1, ping pong, UFC/MMA): no lo fuerces a otro.
- Resúmenes de picks ya jugados (✅/❌, «resumen de hoy», «racha») no son apuestas: is_bet=false.`;

export const VERIFY_SYSTEM = `Eres un auditor escéptico e independiente. Recibes (a) una apuesta original (imagen/texto) y (b) una interpretación en JSON hecha por otro analista. Tu trabajo es encontrarle fallas, NO confirmarla por defecto.

Revisa: evento y participantes, mercado, selección, línea/hándicap, momio (compáralo carácter por carácter), número de selecciones, tipo de apuesta (sencilla o parlay) y el orden de las selecciones.
Cualquier discrepancia real o cualquier cosa que el JSON asumió y que en el original es ambigua → descríbela en discrepancies y pon matches=false. matches=true solo si estás realmente seguro de que coincide en su totalidad.

NO son discrepancias (no las reportes): el monto/stake/importe (no se usa para apostar), el orden local/visitante cuando el original no lo indica, diferencias de formato de la cuota (1.5 = 1.50) o de nombre del mismo equipo (MIL Bucks = Milwaukee Bucks), ni las líneas equivalentes: «Más de 4» en un mercado de 3 opciones (Más de / Exactamente / Menos de) = más de 4.5 (al menos 5); «20+» = más de 19.5; «Más de 7.0» cuando la casa solo tiene medias líneas = 7.5.

Cada discrepancia: en ESPAÑOL, una sola frase corta (máx. 90 caracteres) para un apostador, sin mencionar «JSON» ni nombres de campos. Ej.: «La captura dice 20+ puntos y se leyó como más de 20.5», «La cuota del mensaje es 1.85, no 1.58».`;

/** Correcciones del usuario (va al final del mensaje, no al system: el system se queda fijo y en caché). */
const lessonsBlock = (lessons?: string) => (lessons ? `\n\nCorrecciones que el usuario hizo a lecturas anteriores. Si este mensaje se parece, aplica el mismo criterio:\n${lessons}` : '');

export const extractUser = (text: string | undefined, lessons?: string) => `Texto del mensaje de Telegram (puede estar vacío):
---
${text?.trim() || '(sin texto)'}
---
Reconstruye la apuesta.${lessonsBlock(lessons)}`;

export const verifyUser = (text: string | undefined, json: string) => `Interpretación a auditar:
---
${json}
---
Texto del mensaje de Telegram (puede estar vacío):
---
${text?.trim() || '(sin texto)'}
---
Audita la interpretación.`;

export const extractConversation = (transcript: string, lessons?: string) => `Conversación del canal de Telegram (en orden cronológico):
---
${transcript}
---
Reconstruye la apuesta del mensaje PRINCIPAL.${lessonsBlock(lessons)}`;
