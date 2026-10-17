"""El formato de tu «oro»: cuotas en decimal, solo los mercados relevantes (con el «Prom.» de Novibet), jugadores por equipo,
por 90', últimos 5 cruces, impacto de las bajas y un archivo por partido listo para pegar en tu prompt."""
from __future__ import annotations

import re
from datetime import datetime, timezone
from pathlib import Path

import pytest

from fkg_scout.casas import Market, Match, MatchMarkets, Selection
from fkg_scout.criterios import Evaluacion
from fkg_scout.estadisticas import Contexto, EstadisticasEquipo, EstadisticasPartido, JugadorClave
from fkg_scout.filtro import ResultadoFiltro
from fkg_scout.proveedores.combinado import ProveedorWebGratis
from fkg_scout.salida import CorridaResultado, PartidoProcesado, escribir_salida, render_markdown, render_partido
from tests_fkg.test_proveedor_web import INICIO, WebFalsa, fx


def sel(code: str, caption: str, price: float) -> Selection:
    return Selection(code=code, caption=caption, price=price, odds_text="-137")  # el feed trae oddsText AMERICANO: no debe salir


def mkt(i: int, sysname: str, caption: str, sels: list[Selection], **kw) -> Market:
    return Market(market_id=i, sysname=sysname, caption=caption, selections=sels, **kw)


MERCADOS = MatchMarkets(fuente="novibet", event_id="1", tournament_round="Jornada 8", markets=[
    mkt(1, "SOCCER_MATCH_RESULT_PRELIVE", "Resultado final 🚀", [sel("1", "Kiel", 4.0), sel("X", "Empate", 3.8), sel("2", "Hertha", 1.8)]),
    mkt(12, "SOCCER_UNDER_OVER", "Goles Más/Menos de (adicional) 🚀", [sel("O", "Más de 3.5", 2.10), sel("U", "Menos de 3.5", 1.67)]),
    mkt(11, "SOCCER_UNDER_OVER_PRELIVE", "Goles Más/Menos de 🚀", [sel("O", "Más de 2.5", 1.46), sel("U", "Menos de 2.5", 2.65)], statistic=2.8),
    mkt(10, "SOCCER_UNDER_OVER", "Goles Más/Menos de (adicional) 🚀", [sel("O", "Más de 0.5", 1.001), sel("U", "Menos de 0.5", 13.25)]),
    mkt(20, "SOCCER_CORNERS_UNDER_OVER", "Córners Más/Menos de 🚀", [sel("O", "Más de 9.5", 1.53), sel("U", "Menos de 9.5", 2.40)], statistic=10.3),
    mkt(30, "SOCCER_TEAM_TO_WIN_CORNER_N", "(1)º Córner", [sel("1", "Kiel", 1.79), sel("X", "No Córners", 501.0), sel("2", "Hertha", 1.90)]),
    mkt(40, "SOCCER_PLAYER_SHOTSONTARGET_UNDER_OVER", "Remates a puerta", [sel("27", "1+", 2.15)], raw_caption="Fabian Reese - Remates a puerta 🚀"),
    mkt(41, "SOCCER_PLAYER_SHOTSONTARGET_UNDER_OVER", "Remates a puerta", [sel("27", "2+", 6.10)], raw_caption="Fabian Reese - Remates a puerta 🚀"),
    mkt(42, "SOCCER_PLAYER_SHOTSONTARGET_UNDER_OVER", "Remates a puerta", [sel("28", "1+", 1.50)], raw_caption="Suplente Desconocido - Remates a puerta 🚀"),
    mkt(50, "SOCCER_PLAYER_CARD", "Tarjeta", [sel("9", "Sí", 3.0)]),  # no es de los relevantes: no sale
])


def equipo(**kw) -> EstadisticasEquipo:
    base = dict(goles_favor=1.0, goles_contra=1.6, tiros_totales=10.4, tiros_a_puerta=3.5, corners_favor=4.2, corners_contra=5.8, posesion=47.0, xg=1.15, fuente="SofaScore · test")
    base.update(kw)
    return EstadisticasEquipo(**base)


def partido(criterios: Evaluacion | None = None) -> PartidoProcesado:
    st = EstadisticasPartido(
        local=equipo(), visitante=equipo(goles_favor=2.1, goles_contra=1.3, corners_favor=5.6, corners_contra=4.1),
        goleadores=[JugadorClave("Luca Schuler · Hertha", "0.62 goles/90'", "SofaScore"), JugadorClave("Fabian Reese · Hertha", "0.45 goles/90'", "SofaScore"), JugadorClave("Phil Harres · Kiel", "0.35 goles/90'", "SofaScore")],
        rematadores=[JugadorClave("Fabian Reese · Hertha", "1.63 a puerta/90'", "SofaScore")],
        bajas=[JugadorClave("Luca Schuler · Hertha", "lesión", "FotMob + SofaScore", impacto="jugador clave: entre los máximos goleadores/tiradores a puerta de su equipo"), JugadorClave("Zec · Kiel", "duda", "SofaScore")],
        alineaciones_confirmadas=False, alineaciones_previstas=True,
        contexto=Contexto(jornada="Jornada 8", posicion_local=17, posicion_visitante=1, descanso_local_dias=7, descanso_visitante_dias=7, h2h="Últimos 5 cruces (sin amistosos; SofaScore): Kiel 2 V · 1 E · Hertha 2 V", h2h_total=5, clima="12 °C · FotMob", arbitro="Árbitro X", sede="Estadio Y", fuente="SofaScore + FotMob"),
        cobertura=0.9,
    )
    m = Match(fuente="novibet", event_id="1", home="Holstein Kiel", away="Hertha Berlin", competition="2. Bundesliga", region="Alemania", start_utc=datetime(2026, 10, 17, 16, 30, tzinfo=timezone.utc))
    return PartidoProcesado(match=m, filtro=ResultadoFiltro("profundo", 5.0, "criterios 5/6"), mercados=MERCADOS, stats=st, criterios=criterios)


def test_las_cuotas_salen_en_decimal_y_nunca_en_americano():
    md = render_partido(partido(), 1)
    assert "Más de 2.5: 1.46 | Menos de 2.5: 2.65" in md
    assert "Más de 0.5: 1.001 | Menos de 0.5: 13.25" in md  # 1.001 no se redondea a 1.00
    assert "No Córners: 501.00" in md
    assert "-137" not in md and not re.search(r"[+-]\d{3}\b\s*\|", md)  # nada de americano (el feed trae oddsText en americano)


def test_solo_salen_los_mercados_relevantes_y_con_el_prom_de_novibet():
    md = render_partido(partido(), 1)
    assert "* Goles Más/Menos de (Prom.: 2.8):" in md and "* Córners Más/Menos de (Prom.: 10.3):" in md
    assert "Resultado final" not in md and "Tarjeta" not in md  # 1X2 y tarjetas no están en el «oro»
    assert "🚀" not in md  # sin emojis
    # líneas en orden ascendente dentro del mismo grupo
    i0, i25, i35 = (md.index(x) for x in ("Más de 0.5:", "Más de 2.5:", "Más de 3.5:"))
    assert i0 < i25 < i35
    assert "* (1)º Córner:" in md and "Kiel: 1.79 | No Córners: 501.00 | Hertha: 1.90" in md


def test_remates_a_puerta_solo_de_los_jugadores_clave_agrupados_por_jugador():
    md = render_partido(partido(), 1)
    assert "Fabian Reese: 1+: 2.15 | 2+: 6.10" in md
    assert "Suplente Desconocido" not in md  # no es jugador clave


def test_todos_vuelca_todo_en_decimal():
    md = render_markdown(CorridaResultado(fecha=datetime.now(timezone.utc), ventana="hoy", partidos_listados=1, procesados=[partido()]), {"mercados": "todos"})
    assert "Resultado final" in md and "Tarjeta" in md
    assert "-137" not in md


def test_seccion_1_suma_los_corners_y_la_2_agrupa_por_equipo_con_impacto_de_bajas():
    md = render_partido(partido(), 1)
    assert "Holstein Kiel: 4.2 a favor / 5.8 en contra (Promedio total: 10.0)" in md
    assert "Hertha Berlin: 5.6 a favor / 4.1 en contra (Promedio total: 9.7)" in md
    assert "    * Hertha: Luca Schuler (0.62 goles/90'), Fabian Reese (0.45 goles/90')" in md
    assert "    * Kiel: Phil Harres (0.35 goles/90')" in md
    assert "Luca Schuler (Hertha): lesión — ⚠ jugador clave" in md and "Zec (Kiel): duda" in md
    assert "Jugadores con más córners generados: N/D" in md  # honesto: ninguna fuente gratuita
    assert "previstas, no confirmadas aún" in md
    assert "Historial (H2H): Últimos 5 cruces" in md


def test_el_archivo_por_partido_lleva_el_puntaje_en_el_titulo_y_no_la_tabla(tmp_path: Path):
    ev = Evaluacion(puntaje=5, nivel="profundo", veredicto="VALE LA PENA ANALIZAR EN PROFUNDIDAD")
    p = partido(ev)
    r = CorridaResultado(fecha=datetime(2026, 10, 17, 12, tzinfo=timezone.utc), ventana="hoy", partidos_listados=1, procesados=[p])
    md_path, _ = escribir_salida(r, tmp_path)
    archivos = sorted((tmp_path / "2026-10-17_0600").glob("*.md"))
    assert [a.name for a in archivos] == ["01_holstein-kiel-vs-hertha-berlin.md"]
    uno = archivos[0].read_text(encoding="utf-8")
    assert "## 1. Holstein Kiel vs Hertha Berlin [Alemania - 2. Bundesliga, Jornada 8]" in uno and "Puntaje de criterios: 5/6 ✅" in uno
    assert "| Criterio |" not in uno and "Fuentes y datos faltantes" not in uno  # listo para pegar
    todo = md_path.read_text(encoding="utf-8")
    assert "### Evaluación de criterios (tu filtro)" in todo and "Fuentes y datos faltantes" in todo  # el .md completo sí


# ── enriquecer: por 90' con minutos y últimos 5 cruces ───────────────────────────────────────────────────────
class WebConDetalle(WebFalsa):
    def __call__(self, sitio: str, ruta: str):
        if sitio == "sofascore":
            m = re.fullmatch(r"/api/v1/player/(\d+)/unique-tournament/\d+/season/\d+/statistics/overall", ruta)
            if m:
                pid = int(m.group(1))
                if pid == 895591:  # Julián Carranza (real): 823 min, 7 goles, 14 a puerta
                    return 200, fx("ss_player_season_stats.json")
                if pid == 1190294:  # Matías Espíndola: 900 min, 3 goles, 6 a puerta
                    return 200, {"statistics": {"minutesPlayed": 900, "appearances": 10, "goals": 3, "shotsOnTarget": 6}}
                return 200, {"statistics": {"minutesPlayed": 100, "appearances": 2, "goals": 1, "shotsOnTarget": 2}}  # pocos minutos: no cuenta
            if ruta == "/api/v1/event/UNsZN/h2h/events":
                return 200, fx("ss_h2h_events.json")
        return super().__call__(sitio, ruta)


def _est_necaxa() -> EstadisticasPartido:
    return EstadisticasPartido(contexto=Contexto(h2h="viejo"), refs={"ss_evento": 1, "ss_custom": "UNsZN", "ss_local": 1944, "ss_visita": 1949, "torneo": 11621, "temporada": 96191, "inicio": "2026-10-17T01:00:00+00:00"})


def test_enriquecer_calcula_goles_y_tiros_a_puerta_por_90_con_los_minutos():
    est = _est_necaxa()
    ProveedorWebGratis(WebConDetalle()).enriquecer(est, "Club Necaxa", "Atlas FC")
    carranza = next(g for g in est.goleadores if "Carranza" in g.nombre)
    assert carranza.dato.startswith("0.77 goles/90' (7 en 823 min")  # 7 / 823 · 90
    assert "xG 7.8" in carranza.dato
    assert est.goleadores[0].nombre.startswith("Julián Carranza")  # ordenados por tasa
    assert next(g for g in est.goleadores if "Espíndola" in g.nombre).dato.startswith("0.30 goles/90'")
    tirador = next(j for j in est.rematadores if "Carranza" in j.nombre)
    assert tirador.dato.startswith("1.53 a puerta/90' (14 en 823 min)")
    # quien tiene <270 minutos no entra (un gol en 100 minutos daría 0.9/90')
    assert all("Valencia" not in g.nombre and "Torres" not in g.nombre for g in est.goleadores + est.rematadores)
    assert any("≥270 minutos" in n for n in est.notas)


def test_enriquecer_h2h_ultimos_cruces_sin_amistosos_con_marcadores_goles_y_corners():
    est = _est_necaxa()
    ProveedorWebGratis(WebConDetalle()).enriquecer(est, "Club Necaxa", "Atlas FC")
    h = est.contexto.h2h
    assert "Últimos 4 cruces (sin amistosos; SofaScore)" in h  # 3 amistosos y el partido sin jugar quedan fuera
    assert "Club Necaxa 1 V · 1 E · Atlas FC 2 V" in h
    assert "marcadores Club Necaxa-Atlas FC: 0-1, 2-3, 4-0, 0-0" in h  # siempre desde el punto de vista del local de ESTE partido
    assert "promedio 2.5 goles y 8.0 córners por partido (4 con dato)" in h


def test_enriquecer_sin_ids_de_la_fuente_no_toca_nada():
    est = EstadisticasPartido(contexto=Contexto(h2h="viejo"))
    ProveedorWebGratis(WebConDetalle()).enriquecer(est, "A", "B")
    assert est.contexto.h2h == "viejo" and est.goleadores == []


def test_enriquecer_una_fuente_caida_deja_los_totales_y_lo_avisa():
    est = _est_necaxa()
    ProveedorWebGratis(WebConDetalle(caidos={"sofascore"})).enriquecer(est, "Club Necaxa", "Atlas FC")
    assert any("No se pudieron calcular los por-90" in n for n in est.notas)
    assert est.contexto.h2h == "viejo"


def test_obtener_guarda_los_ids_y_marca_el_impacto_de_las_bajas_de_jugadores_clave():
    e = ProveedorWebGratis(WebFalsa()).obtener("Hajduk Split", "NK Varaždin", "HNL", INICIO.isoformat())
    assert e.refs["ss_evento"] and e.refs["ss_custom"] == "LPsFCRb" and e.refs["torneo"] and e.refs["temporada"]


# ── los penales de la tanda no son goles (bug visto con datos reales: Boca–Talleres de copa salía 9-8) ───────────
def _evento(i: int, ts: int, local: dict, visita: dict, torneo: str = "Copa Argentina") -> dict:
    return {"id": i, "startTimestamp": ts, "status": {"type": "finished"}, "tournament": {"name": torneo}, "homeTeam": {"id": 10}, "awayTeam": {"id": 20}, "homeScore": local, "awayScore": visita}


COPA_PENALES = _evento(1, 1_700_000_000, {"current": 9, "display": 1, "normaltime": 1, "penalties": 8}, {"current": 8, "display": 1, "normaltime": 1, "penalties": 7})
LIGA = _evento(2, 1_690_000_000, {"current": 2, "display": 2, "normaltime": 2}, {"current": 1, "display": 1, "normaltime": 1}, "Liga Profesional")
TIEMPO_EXTRA = _evento(3, 1_680_000_000, {"current": 3, "display": 3, "normaltime": 2, "overtime": 1}, {"current": 2, "display": 2, "normaltime": 2, "overtime": 0})


def test_h2h_usa_el_marcador_sin_la_tanda_de_penales():
    from fkg_scout.proveedores.sofascore import SofaScore

    web = lambda sitio, ruta: (200, {"events": [COPA_PENALES, LIGA, TIEMPO_EXTRA]})  # noqa: E731
    cruces = SofaScore(web).h2h("abc123", datetime(2026, 10, 17, tzinfo=timezone.utc))
    assert [(c["goles_local"], c["goles_visita"]) for c in cruces] == [(1, 1), (2, 1), (3, 2)]  # 1-1 (no 9-8) · liga · el tiempo extra sí cuenta


def test_la_forma_del_equipo_no_suma_los_penales_a_goles_a_favor_ni_en_contra():
    from fkg_scout.proveedores.sofascore import SofaScore

    def web(sitio, ruta):
        if "/events/last/" in ruta:
            return 200, {"events": [COPA_PENALES, LIGA]}
        return 404, None  # sin estadísticas por partido: solo importan los goles

    forma = SofaScore(web).forma(10, datetime(2026, 10, 17, tzinfo=timezone.utc), n=10)
    assert forma.goles_favor == pytest.approx((1 + 2) / 2) and forma.goles_contra == pytest.approx((1 + 1) / 2)  # con `current` habría sido (9+2)/2 y (8+1)/2


def test_sin_display_ni_normaltime_se_usa_current():
    from fkg_scout.proveedores.sofascore import _goles

    assert _goles({"current": 3}) == 3 and _goles({}) is None and _goles(None) is None and _goles({"display": 0, "current": 5}) == 0
