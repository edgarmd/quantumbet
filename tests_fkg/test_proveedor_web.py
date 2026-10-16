"""Fase 4: proveedor de estadísticas SofaScore + FotMob, con respuestas REALES recortadas (tests_fkg/fixtures/web/) servidas por un
lector web falso. Nada toca la red ni el navegador: se prueba el emparejamiento de nombres, los promedios, la unión de bajas, el
reparto de fuentes y qué pasa cuando una fuente falla.
"""
from __future__ import annotations

import json
import re
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

import httpx
import pytest
from typer.testing import CliRunner

from fkg_scout.cli import app
from fkg_scout.config import Settings
from fkg_scout.estadisticas import ND, SinProveedor
from fkg_scout.proveedores import crear_proveedor
from fkg_scout.proveedores.combinado import ProveedorWebGratis
from fkg_scout.proveedores.fotmob import FotMob
from fkg_scout.proveedores.nombres import puntaje
from fkg_scout.proveedores.sofascore import SofaScore

FX = Path(__file__).parent / "fixtures" / "web"
runner = CliRunner()
INICIO = datetime(2026, 10, 18, 13, 0, tzinfo=timezone.utc)  # Hajduk Split – Varaždin (HNL)


def fx(nombre: str) -> Any:
    return json.loads((FX / nombre).read_text(encoding="utf-8"))


class WebFalsa:
    """Responde por ruta con lo grabado; lo que no está grabado es un 404 (como el sitio real cuando no tiene el dato)."""

    def __init__(self, caidos: set[str] | None = None, sin_bajas: bool = False) -> None:
        self.llamadas: list[tuple[str, str]] = []
        self.caidos = caidos or set()
        self.sin_bajas = sin_bajas
        self.stats = fx("ss_event_statistics.json")

    def __call__(self, sitio: str, ruta: str) -> tuple[int, Any]:
        self.llamadas.append((sitio, ruta))
        if sitio in self.caidos:
            raise RuntimeError(f"{sitio} caído")
        if sitio == "sofascore":
            if ruta.startswith("/api/v1/search/all?q="):
                q = ruta.split("q=")[1].lower()
                return 200, fx("ss_search_hajduk.json") if "hajduk" in q else fx("ss_search_varazdin.json") if "vara" in q else {"results": []}
            if ruta == "/api/v1/team/2036/events/next/0":
                return 200, fx("ss_team_next_hajduk.json")
            if ruta in ("/api/v1/team/2036/events/last/0", "/api/v1/team/231380/events/last/0"):
                # para la visita se reutiliza la misma lista (sus partidos no traen su id: cuenta como visitante en todos); solo importa que haya datos
                return 200, fx("ss_team_last_hajduk.json")
            if re.fullmatch(r"/api/v1/event/\d+/statistics", ruta):
                return 200, self.stats
            m = re.fullmatch(r"/api/v1/event/(\d+)", ruta)
            if m:
                return 200, fx("ss_event_hajduk.json")
            if ruta.endswith("/lineups"):
                d = fx("ss_lineups_hajduk.json")
                if self.sin_bajas:
                    d["home"]["missingPlayers"], d["away"]["missingPlayers"] = [], []
                return 200, d
            if ruta.endswith("/h2h"):
                return 200, fx("ss_h2h_hajduk.json")
            if ruta.endswith("/pregame-form"):
                return 200, fx("ss_pregame_form.json")
            if "/top-players/overall" in ruta:
                return 200, fx("ss_top_players.json")
            return 404, None
        if sitio == "fotmob":
            if ruta.startswith("/api/data/matches?date="):
                return 200, fx("fm_matches_day.json")
            if ruta == "/api/data/matchDetails?matchId=5765939":
                return 200, fx("fm_matchdetails_hajduk.json")
            return 404, None
        return 404, None


# ── nombres ──────────────────────────────────────────────────────────────────────────────────────────────────
def test_nombres_mismo_equipo_distinto_escrito():
    assert puntaje("Club Necaxa", "Necaxa") >= 0.9
    assert puntaje("CSD Defensa y Justicia", "Defensa y Justicia") >= 0.5
    assert puntaje("NK Rudeš", "NK Rudes") >= 0.9  # acentos
    assert puntaje("Eintracht Frankfurt", "Eintracht Frankfurt") == 1.0
    assert puntaje("HNK Hajduk Split", "Hajduk Split") >= 0.9


def test_nombres_filiales_y_juveniles_no_son_el_equipo_principal():
    assert puntaje("Club Necaxa", "Necaxa U21") == 0.0
    assert puntaje("Hajduk Split", "Hajduk Split II") == 0.0
    assert puntaje("Rapid Wien", "Rapid Wien II") == 0.0
    assert puntaje("Rapid Wien II", "Rapid Wien II") == 1.0  # si lo escrito TAMBIÉN es el filial, sí coincide
    assert puntaje("Atlas", "Pumas UNAM") == 0.0


# ── SofaScore ────────────────────────────────────────────────────────────────────────────────────────────────
def test_sofascore_encuentra_el_partido_por_equipo_rival_y_hora():
    ss = SofaScore(WebFalsa())
    ev = ss.encontrar_evento("Hajduk Split", "NK Varaždin", INICIO)
    assert ev is not None and ev.local_id == 2036 and ev.visita_id == 231380
    assert ev.torneo_id and ev.temporada_id


def test_sofascore_no_confunde_si_la_hora_no_coincide():
    assert SofaScore(WebFalsa()).encontrar_evento("Hajduk Split", "NK Varaždin", datetime(2026, 10, 25, 13, 0, tzinfo=timezone.utc)) is None
    assert SofaScore(WebFalsa()).encontrar_evento("Hajduk Split", "Dinamo Zagreb", INICIO) is None  # otro rival


def test_sofascore_forma_promedia_solo_lo_que_hay_y_orienta_local_visita():
    web = WebFalsa()
    ss = SofaScore(web)
    f = ss.forma(2036, INICIO, n=10)
    ult = fx("ss_team_last_hajduk.json")["events"][:10]
    assert f.n == 10
    gf = sum(e["homeScore"]["current"] if e["homeTeam"]["id"] == 2036 else e["awayScore"]["current"] for e in ult) / 10
    ga = sum(e["awayScore"]["current"] if e["homeTeam"]["id"] == 2036 else e["homeScore"]["current"] for e in ult) / 10
    assert f.goles_favor == round(gf, 2) and f.goles_contra == round(ga, 2)
    # la misma estadística (local 18 tiros / visita 16) se aplica a los 10 partidos: el promedio depende de cuántos jugó de local
    k = sum(1 for e in ult if e["homeTeam"]["id"] == 2036)
    assert f.tiros == round((k * 18 + (10 - k) * 16) / 10, 2)
    assert f.xg == pytest.approx((k * 1.60 + (10 - k) * 2.93) / 10, abs=0.01)
    assert f.con_dato["xg"] == 10 and f.corners_favor is not None and f.posesion is not None


def test_sofascore_forma_ignora_partidos_posteriores_a_la_fecha():
    ss = SofaScore(WebFalsa())
    antes = datetime(2026, 9, 1, tzinfo=timezone.utc)
    f = ss.forma(2036, antes, n=10)
    assert f.n < 10  # los más recientes quedan fuera: no se usa información del futuro del partido


def test_sofascore_sin_estadisticas_deja_none_no_ceros():
    web = WebFalsa()
    web.stats = {"statistics": []}
    f = SofaScore(web).forma(2036, INICIO, n=10)
    assert f.n == 10 and f.tiros is None and f.xg is None and f.con_dato["tiros"] == 0
    assert f.goles_favor is not None  # el marcador sí está


def test_sofascore_contexto_bajas_h2h_y_forma():
    ss = SofaScore(WebFalsa())
    ev = ss.encontrar_evento("Hajduk Split", "NK Varaždin", INICIO)
    c = ss.contexto(ev)
    assert ("Roko Brajković", "baja") in c.local
    assert any(tipo == "duda" for _, tipo in c.visita)
    assert c.alineacion_confirmada is False
    assert c.h2h and set(c.h2h) == {"homeWins", "draws", "awayWins"}
    assert c.posicion_local == 17 and c.posicion_visita == 6


def _web_china():
    """Superliga China real: Novibet escribe «Qingdao Hainiu vs Liaoning Shenyang Urban FC»; SofaScore, «Liaoning Tieren FC»."""
    ini = int(datetime(2026, 10, 17, 11, 35, tzinfo=timezone.utc).timestamp())
    evento = {"id": 15552649, "startTimestamp": ini, "status": {"type": "notstarted"}, "homeTeam": {"id": 34695, "name": "Qingdao Hainiu"}, "awayTeam": {"id": 221240, "name": "Liaoning Tieren FC"},
              "homeScore": {}, "awayScore": {}, "tournament": {"uniqueTournament": {"id": 649, "name": "Chinese Super League"}}, "season": {"id": 1}, "roundInfo": {"round": 28}}
    def web(sitio, ruta):
        if sitio != "sofascore":
            return 404, None
        if ruta.startswith("/api/v1/search/all?q=Qingdao"):
            return 200, {"results": [{"type": "team", "entity": {"id": 34695, "name": "Qingdao Hainiu", "sport": {"slug": "football"}, "gender": "M"}}]}
        if ruta.startswith("/api/v1/search/all?q=Liaoning"):
            return 200, {"results": [{"type": "team", "entity": {"id": 221240, "name": "Liaoning Tieren FC", "sport": {"slug": "football"}, "gender": "M"}}]}
        if ruta in ("/api/v1/team/34695/events/next/0", "/api/v1/team/221240/events/next/0"):
            return 200, {"events": [evento]}
        return 404, None
    return web, datetime.fromtimestamp(ini, tz=timezone.utc)


def test_sofascore_nombres_distintos_del_rival_se_confirma_por_equipo_ancla_y_hora():
    web, ini = _web_china()
    ss = SofaScore(web)
    ev = ss.encontrar_evento("Qingdao Hainiu", "Liaoning Shenyang Urban FC", ini)
    assert ev is not None and ev.id == 15552649
    assert ss.aviso and "Liaoning Tieren FC" in ss.aviso  # se avisa que las fuentes llaman distinto al rival


def test_sofascore_ancla_exacta_pero_rival_sin_nada_en_comun_no_se_acepta():
    web, ini = _web_china()
    assert SofaScore(web).encontrar_evento("Qingdao Hainiu", "Real Madrid", ini) is None


def test_sofascore_repite_la_busqueda_sin_fc_cuando_el_club_no_aparece_con_el_nombre_tal_cual():
    ini = datetime(2026, 10, 17, 11, 0, tzinfo=timezone.utc)
    evento = {"id": 1, "startTimestamp": int(ini.timestamp()), "status": {"type": "notstarted"}, "homeTeam": {"id": 474992, "name": "Dalian Yingbo FC"}, "awayTeam": {"id": 281331, "name": "Shenzhen Peng City"}}
    consultas: list[str] = []

    def web(sitio, ruta):
        if ruta.startswith("/api/v1/search/all?q="):
            consultas.append(ruta.split("q=")[1])
            if ruta.endswith("q=shenzhen%20peng%20city"):  # solo sin «FC» aparece (como en la fuente real)
                return 200, {"results": [{"type": "team", "entity": {"id": 281331, "name": "Shenzhen Peng City", "sport": {"slug": "football"}, "gender": "M"}}]}
            return 200, {"results": []}
        if ruta == "/api/v1/team/281331/events/next/0":
            return 200, {"events": [evento]}
        return 404, None

    ev = SofaScore(web).encontrar_evento("Dalian Young Boy FC", "Shenzhen Peng City FC", ini)
    assert ev is not None and ev.id == 1
    assert any(c.startswith("Shenzhen%20Peng%20City%20FC") for c in consultas) and "shenzhen%20peng%20city" in consultas


def test_goleadores_traen_xg_solo_si_la_fuente_lo_da():
    e = ProveedorWebGratis(WebFalsa()).obtener("Hajduk Split", "NK Varaždin", "HNL", INICIO.isoformat())
    carranza = next(g for g in e.goleadores if "Carranza" in g.nombre)  # el top-players grabado es el de Necaxa; el xG sale de la categoría expectedGoals
    assert "xG 7.8" in carranza.dato and "7 goles en 10 PJ" in carranza.dato
    assert all("xG 0.0" not in g.dato for g in e.goleadores)


# ── FotMob ───────────────────────────────────────────────────────────────────────────────────────────────────
def test_fotmob_encuentra_el_partido_con_los_dos_equipos():
    fm = FotMob(WebFalsa())
    assert fm.encontrar_partido("Hajduk Split", "NK Varaždin", INICIO) == 5765939
    assert fm.encontrar_partido("Hajduk Split", "Rijeka", INICIO) is None  # un solo equipo coincide: no es ese partido


def test_fotmob_contexto_clima_bajas_con_motivo_y_arbitro():
    c = FotMob(WebFalsa()).contexto(5765939)
    assert c is not None
    assert ("Roko Brajković", "lesión") in c.bajas_local
    assert any(n.startswith("Iúri Tavares") for n, _ in c.bajas_visita)
    assert c.clima and "21 °C" in c.clima and "pronóstico" in c.clima
    assert c.arbitro == "Dario Bel" and "amarillas" in (c.arbitro_stats or "") and "penales" in (c.arbitro_stats or "")
    assert c.goleador_local and c.goleador_local[0] == "Michele Šego" and c.goleador_local[1] == 4
    assert c.alineacion_confirmada is False  # lineupType 'lastStarting11' = prevista, no confirmada


# ── el proveedor completo ────────────────────────────────────────────────────────────────────────────────────
def test_proveedor_junta_las_dos_fuentes_y_une_bajas_sin_repetir():
    e = ProveedorWebGratis(WebFalsa()).obtener("Hajduk Split", "NK Varaždin", "HNL", INICIO.isoformat())
    assert e.local.xg != ND and e.local.tiros_totales != ND and e.visitante.goles_favor != ND
    assert "SofaScore" in e.local.fuente and "últimos 10" in e.local.fuente
    brajkovic = [b for b in e.bajas if "Brajković" in b.nombre]
    assert len(brajkovic) == 1, "el mismo jugador aparece en las dos fuentes y debe salir una sola vez"
    assert brajkovic[0].fuente == "FotMob + SofaScore"
    assert any("Pajaziti" in b.nombre and b.fuente == "FotMob" for b in e.bajas)  # solo FotMob lo trae
    assert e.contexto.clima.startswith("21 °C") and e.contexto.arbitro.startswith("Dario Bel")
    assert e.contexto.h2h != ND and "Hajduk Split" in e.contexto.h2h
    assert e.alineaciones_confirmadas is False
    assert 0 < (e.cobertura or 0) <= 1
    assert e.cornereros == [] and any("Córners generados" in n for n in e.notas)  # honesto: ninguna fuente lo da


def test_proveedor_una_fuente_caida_no_tumba_la_corrida():
    e = ProveedorWebGratis(WebFalsa(caidos={"sofascore"})).obtener("Hajduk Split", "NK Varaždin", "HNL", INICIO.isoformat())
    assert e.local.xg == ND and e.local.goles_favor == ND  # las cifras dependían de SofaScore
    assert e.contexto.clima != ND and any("Pajaziti" in b.nombre for b in e.bajas)  # lo de FotMob sigue
    assert any("SofaScore falló" in n for n in e.notas)
    e2 = ProveedorWebGratis(WebFalsa(caidos={"fotmob"})).obtener("Hajduk Split", "NK Varaždin", "HNL", INICIO.isoformat())
    assert e2.local.xg != ND and e2.contexto.clima == ND and any("FotMob falló" in n for n in e2.notas)


def test_proveedor_partido_que_ninguna_fuente_conoce_queda_en_nd():
    e = ProveedorWebGratis(WebFalsa()).obtener("Equipo Raro", "Otro Raro", "Liga X", INICIO.isoformat())
    assert e.local.xg == ND and e.bajas == [] and e.cobertura == 0.0
    assert any("no encontré este partido" in n for n in e.notas)


def test_sin_bajas_reportadas_se_dice_asi_y_no_n_d():
    web = WebFalsa(sin_bajas=True, caidos={"fotmob"})
    e = ProveedorWebGratis(web).obtener("Hajduk Split", "NK Varaždin", "HNL", INICIO.isoformat())
    assert [b.nombre for b in e.bajas] == ["Ninguna reportada"]


def test_fabrica_de_proveedores(monkeypatch):
    class Cli:
        def web(self, s, r): return 404, None
    monkeypatch.delenv("FKG_STATS_PROVIDER", raising=False)
    assert isinstance(crear_proveedor(Settings(), Cli()), ProveedorWebGratis)  # por omisión: gratis
    monkeypatch.setenv("FKG_STATS_PROVIDER", "ninguno")
    assert isinstance(crear_proveedor(Settings(), Cli()), SinProveedor)
    monkeypatch.setenv("FKG_STATS_PROVIDER", "api-football")
    with pytest.raises(NotImplementedError, match="próxima semana"):
        crear_proveedor(Settings(), Cli())
    monkeypatch.setenv("FKG_STATS_PROVIDER", "inventado")
    with pytest.raises(ValueError):
        crear_proveedor(Settings(), Cli())


# ── de punta a punta por el CLI: scout-server falso con /scout/web ────────────────────────────────────────────
def test_cli_run_escribe_estadisticas_reales_en_el_markdown(scout, tmp_path, monkeypatch):
    from tests_fkg.conftest import partido  # type: ignore[import-not-found]

    web = WebFalsa()

    def _web(request: httpx.Request) -> httpx.Response:
        estado, data = web(request.url.params["site"], request.url.params["path"])
        return httpx.Response(200, json={"site": request.url.params["site"], "path": request.url.params["path"], "status": estado, "json": data})

    scout.router.get("/scout/web").mock(side_effect=_web)
    monkeypatch.setenv("FKG_STATS_PROVIDER", "web-gratis")
    from fkg_scout.proveedores import crear_proveedor as _real
    monkeypatch.setattr("fkg_scout.cli.crear_proveedor", _real)  # aquí SÍ se usa el proveedor real (contra la web falsa)
    # un partido de Premier cuyos nombres no existen en las fuentes grabadas: debe quedar N/D y NO romper la corrida
    r = runner.invoke(app, ["run", "--ventana", "hoy", "--partidos", "1"])
    assert r.exit_code == 0, r.output
    md = sorted((tmp_path / "salidas").glob("*.md"))[-1].read_text(encoding="utf-8")
    assert "Árbitro:" in md and "Sede:" in md and "### Fuentes y datos faltantes" in md
    assert "SofaScore: no encontré este partido" in md
    assert partido  # (importado solo para asegurar que las fixtures compartidas siguen disponibles)
