"""Los 6 criterios del usuario (su prompt de «análisis profundo») con umbrales y veredicto exactos."""
from __future__ import annotations

from dataclasses import asdict

import pytest

from fkg_scout.casas import Market, MatchMarkets, Selection
from fkg_scout.config import load_filtro_config
from fkg_scout.criterios import Evaluacion, evaluacion_cortada, evaluar, evaluar_mercados, nivel_de, sin_mercados_minimos
from fkg_scout.estadisticas import Contexto, EstadisticasEquipo, EstadisticasPartido, JugadorClave


@pytest.fixture(scope="module")
def cfg():
    return load_filtro_config()["criterios"]


def sel(code: str, caption: str, price: float = 1.9) -> Selection:
    return Selection(code=code, caption=caption, price=price)


def mkt(i: int, sysname: str, sels: list[Selection]) -> Market:
    return Market(market_id=i, sysname=sysname, caption=sysname, selections=sels)


def mercados(goles=(1.5, 2.5, 3.5), corners=(7.5, 8.5, 9.5), sot=(1, 2), r1x2=(2.5, 3.4, 2.9), ou25=(1.9, 1.95)) -> MatchMarkets:
    ms = [mkt(1, "SOCCER_MATCH_RESULT_PRELIVE", [sel("1", "L", r1x2[0]), sel("X", "E", r1x2[1]), sel("2", "V", r1x2[2])])]
    for i, ln in enumerate(goles):
        p = ou25 if ln == 2.5 else (1.9, 1.95)
        ms.append(mkt(10 + i, "SOCCER_UNDER_OVER_PRELIVE" if ln == 2.5 else "SOCCER_UNDER_OVER", [sel("O", f"Más de {ln}", p[0]), sel("U", f"Menos de {ln}", p[1])]))
    for i, ln in enumerate(corners):
        ms.append(mkt(20 + i, "SOCCER_CORNERS_UNDER_OVER", [sel("O", f"Más de {ln}", 1.9), sel("U", f"Menos de {ln}", 1.9)]))
    if sot:
        ms.append(mkt(30, "SOCCER_PLAYER_SHOTSONTARGET_UNDER_OVER", [sel(f"{n}+", f"{n}+", 2.0) for n in sot]))
    return MatchMarkets(fuente="novibet", event_id="1", markets=ms)


def equipo(gf=1.6, gc=1.4, cf=5.5, cc=5.0, completos=8) -> EstadisticasEquipo:
    return EstadisticasEquipo(goles_favor=gf, goles_contra=gc, tiros_totales=13.0, tiros_a_puerta=4.5, corners_favor=cf, corners_contra=cc, posesion=50.0, xg=1.4, partidos_completos_90d=completos, partidos_analizados=10)


def stats(**kw) -> EstadisticasPartido:
    base = dict(
        local=equipo(), visitante=equipo(), alineaciones_previstas=True,
        goleadores=[JugadorClave("Goleador Local · A", "7 goles")], rematadores=[JugadorClave("Tirador Visita · B", "14 a puerta")],
        bajas=[JugadorClave("Ninguna reportada", "—")],
        contexto=Contexto(posicion_local=3, posicion_visitante=9, descanso_local_dias=6, descanso_visitante_dias=5, h2h_total=6, clima="18 °C", fuente="x"),
    )
    base.update(kw)
    return EstadisticasPartido(**base)


def ev(st=None, mm=None, cfg_=None) -> Evaluacion:
    return evaluar("A", "B", mm or mercados(), st or stats(), cfg_)


def crit(e: Evaluacion, nombre: str):
    return next(c for c in e.criterios if c.nombre == nombre)


# ── veredicto (tus umbrales) ─────────────────────────────────────────────────────────────────────────────────
def test_umbrales_del_veredicto(cfg):
    assert [nivel_de(n, cfg) for n in range(7)] == ["descartar", "descartar", "descartar", "cautela", "cautela", "profundo", "profundo"]


def test_todo_en_orden_es_6_de_6_y_nivel_1(cfg):
    e = ev(cfg_=cfg)
    assert (e.puntaje, e.nivel, e.resumen) == (6, "profundo", "6/6 ✅")
    assert e.veredicto == "VALE LA PENA ANALIZAR EN PROFUNDIDAD"


# ── 1. cobertura estadística ─────────────────────────────────────────────────────────────────────────────────
def test_cobertura_exige_5_partidos_completos_en_90_dias_de_AMBOS(cfg):
    assert crit(ev(stats(local=equipo(completos=5), visitante=equipo(completos=5)), cfg_=cfg), "Cobertura estadística").cumple
    c = crit(ev(stats(local=equipo(completos=5), visitante=equipo(completos=4)), cfg_=cfg), "Cobertura estadística")
    assert not c.cumple and "4" in c.nota


def test_cobertura_falla_si_faltan_tiros_o_corners(cfg):
    sin = equipo()
    sin.corners_favor = "N/D"
    assert not crit(ev(stats(local=sin), cfg_=cfg), "Cobertura estadística").cumple


# ── 2. estabilidad de alineación ─────────────────────────────────────────────────────────────────────────────
def test_alineacion_una_baja_confirmada_de_jugador_clave_resta(cfg):
    baja = [JugadorClave("Goleador Local · A", "lesión", "FotMob")]
    c = crit(ev(stats(bajas=baja), cfg_=cfg), "Estabilidad de alineación")
    assert not c.cumple and "Goleador Local" in c.nota


def test_alineacion_una_duda_no_resta_pero_se_menciona(cfg):
    duda = [JugadorClave("Goleador Local · A", "duda", "SofaScore")]
    c = crit(ev(stats(bajas=duda), cfg_=cfg), "Estabilidad de alineación")
    assert c.cumple and "dudas" in c.nota


def test_alineacion_baja_de_jugador_no_clave_no_resta(cfg):
    c = crit(ev(stats(bajas=[JugadorClave("Suplente Cualquiera · A", "lesión")]), cfg_=cfg), "Estabilidad de alineación")
    assert c.cumple


def test_alineacion_sin_publicar_falla(cfg):
    assert not crit(ev(stats(alineaciones_previstas=None), cfg_=cfg), "Estabilidad de alineación").cumple


# ── 3. estilo definido ───────────────────────────────────────────────────────────────────────────────────────
@pytest.mark.parametrize("gf,gc,ok", [(1.25, 1.25, False), (1.3, 1.25, True), (1.0, 1.0, False)])
def test_estilo_goles_debe_superar_estrictamente_2_5_en_ambos(cfg, gf, gc, ok):
    assert crit(ev(stats(local=equipo(gf=gf, gc=gc), visitante=equipo(gf=gf, gc=gc)), cfg_=cfg), "Estilo definido").cumple is ok


def test_estilo_corners_deben_superar_8_en_ambos(cfg):
    assert not crit(ev(stats(local=equipo(cf=4.0, cc=4.0)), cfg_=cfg), "Estilo definido").cumple  # 8.0 exacto no basta
    assert crit(ev(stats(local=equipo(cf=4.1, cc=4.0)), cfg_=cfg), "Estilo definido").cumple


def test_estilo_la_pregunta_subjetiva_no_se_inventa(cfg):
    c = crit(ev(cfg_=cfg), "Estilo definido")
    assert ("¿el estilo ofensivo/defensivo es claro y consistente?", None) in c.preguntas


# ── 4. historial ─────────────────────────────────────────────────────────────────────────────────────────────
def test_historial_exige_2_enfrentamientos(cfg):
    ctx = lambda n: Contexto(posicion_local=1, posicion_visitante=2, descanso_local_dias=5, descanso_visitante_dias=5, h2h_total=n, clima="x")  # noqa: E731
    assert not crit(ev(stats(contexto=ctx(1)), cfg_=cfg), "Historial").cumple
    assert crit(ev(stats(contexto=ctx(2)), cfg_=cfg), "Historial").cumple
    assert not crit(ev(stats(contexto=ctx(None)), cfg_=cfg), "Historial").cumple


# ── 5. mercados ──────────────────────────────────────────────────────────────────────────────────────────────
def test_mercados_pide_las_lineas_de_goles_corners_y_tiros_por_jugador(cfg):
    assert crit(ev(mm=mercados(), cfg_=cfg), "Mercados").cumple
    c = crit(ev(mm=mercados(corners=(7.5, 9.5)), cfg_=cfg), "Mercados")
    assert not c.cumple and "sin 8.5" in c.nota
    assert not crit(ev(mm=mercados(goles=(1.5, 2.5)), cfg_=cfg), "Mercados").cumple
    assert not crit(ev(mm=mercados(sot=()), cfg_=cfg), "Mercados").cumple
    assert not crit(ev(mm=mercados(sot=(1,)), cfg_=cfg), "Mercados").cumple  # solo 1+ (0.5): falta 2+ (1.5)


def test_mercados_tiros_por_jugador_puede_ser_informativo_si_se_quita_de_los_obligatorios(cfg):
    laxo = {**cfg, "mercados": {**cfg["mercados"], "obligatorios": ["goles", "corners"]}}
    assert crit(ev(mm=mercados(sot=()), cfg_=laxo), "Mercados").cumple


def test_mercados_cuotas_infladas_no_pasan_la_liquidez(cfg):
    inflado = mercados(r1x2=(2.0, 2.8, 2.4))  # Σ1/p − 1 ≈ 27 %
    c = crit(ev(mm=inflado, cfg_=cfg), "Mercados")
    assert not c.cumple and "margen" in c.nota


def test_mercados_margen_del_1x2_permite_hasta_12_y_el_del_total_hasta_10(cfg):
    # 1X2 con ~11 % de margen: normal en ligas menores, pasa; un total de 2.5 con ~11 % ya no
    r1x2_11 = (2.4, 3.2, 2.8)  # Σ1/p − 1 ≈ 0.1011
    assert crit(ev(mm=mercados(r1x2=r1x2_11), cfg_=cfg), "Mercados").cumple
    assert crit(ev(mm=mercados(ou25=(1.8, 1.9)), cfg_=cfg), "Mercados").cumple  # 1/1.8 + 1/1.9 − 1 ≈ 0.082 → pasa
    assert not crit(ev(mm=mercados(ou25=(1.75, 1.8)), cfg_=cfg), "Mercados").cumple  # ≈ 0.127 → no pasa


def test_sin_goles_ni_corners_se_corta_antes_de_pedir_estadisticas(cfg):
    _, tiene = evaluar_mercados(mercados(goles=(), corners=(), sot=()), cfg)
    assert sin_mercados_minimos(tiene)
    _, tiene2 = evaluar_mercados(mercados(goles=(), corners=(7.5, 8.5, 9.5), sot=()), cfg)
    assert not sin_mercados_minimos(tiene2)  # con córners hay algo que estudiar


# ── 6. factores externos ─────────────────────────────────────────────────────────────────────────────────────
def test_factores_necesita_clima_descanso_y_posicion(cfg):
    base = dict(posicion_local=3, posicion_visitante=9, descanso_local_dias=6, descanso_visitante_dias=5, h2h_total=6, clima="18 °C")
    assert crit(ev(stats(contexto=Contexto(**base)), cfg_=cfg), "Factores externos").cumple
    assert not crit(ev(stats(contexto=Contexto(**{**base, "clima": "N/D"})), cfg_=cfg), "Factores externos").cumple
    assert not crit(ev(stats(contexto=Contexto(**{**base, "descanso_visitante_dias": "N/D"})), cfg_=cfg), "Factores externos").cumple
    assert not crit(ev(stats(contexto=Contexto(**{**base, "posicion_local": "N/D"})), cfg_=cfg), "Factores externos").cumple


# ── casos de conjunto y utilidades ───────────────────────────────────────────────────────────────────────────
def test_un_partido_sin_ningun_dato_de_estadisticas_cae_a_lo_que_si_se_mide(cfg):
    vacio = EstadisticasPartido(cobertura=0.0)
    e = evaluar("A", "B", mercados(), vacio, cfg)
    assert e.puntaje == 1 and e.nivel == "descartar" and crit(e, "Mercados").cumple  # solo los mercados de Novibet cuentan


def test_evaluacion_cortada_deja_el_motivo_y_puntaje_0(cfg):
    e = evaluacion_cortada(mercados(goles=(), corners=(), sot=()), cfg, "Novibet no ofrece mercados de goles ni de córners")
    assert e.puntaje == 0 and e.nivel == "descartar" and e.porque().startswith("Novibet no ofrece")
    assert [c.nombre for c in e.criterios][4] == "Mercados" and len(e.criterios) == 6


def test_porque_resume_lo_que_cumple_y_lo_que_no(cfg):
    e = ev(stats(local=equipo(gf=0.5, gc=0.5)), cfg_=cfg)
    p = e.porque()
    assert p.startswith("Cumple:") and "No cumple:" in p and "estilo definido" in p


def test_la_evaluacion_sobrevive_al_json(cfg):
    e = ev(cfg_=cfg)
    vuelta = Evaluacion.desde_dict(asdict(e))
    assert vuelta is not None and vuelta.puntaje == e.puntaje and [c.nombre for c in vuelta.criterios] == [c.nombre for c in e.criterios]
    assert vuelta.criterios[2].preguntas[0][1] is None  # lo «no medible» también vuelve como None
    assert Evaluacion.desde_dict(None) is None
