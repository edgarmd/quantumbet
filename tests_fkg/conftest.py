"""Fixtures compartidas: un scout-server falso (respx) con partidos de hoy que cubren los caminos del CLI.

Todo el HTTP pasa por el `ScoutClient` real (casas.py); solo se simula la respuesta del servidor, así los
tests ejercitan el parseo, el filtro, la salida y el CLI de punta a punta sin Brave ni Novibet.
"""
from __future__ import annotations

from datetime import datetime, timedelta, timezone
from typing import Any

import httpx
import pytest
import respx

BASE = "http://scout.test"


def _iso(horas: float) -> str:
    return (datetime.now(timezone.utc) + timedelta(hours=horas)).strftime("%Y-%m-%dT%H:%M:%SZ")


def partido(event_id: int, home: str, away: str, region: str, competition: str, ordering: int, horas: float) -> dict[str, Any]:
    return {
        "eventId": event_id,
        "competitionId": 1,
        "home": home,
        "away": away,
        "competition": competition,
        "region": region,
        "startDateTimeUtc": _iso(horas),
        "startDateTimeUnix": 0,
        "path": "",
        "numMarkets": 40,
        "competitionOrdering": ordering,
        "sportradarMatchId": event_id * 10,
    }


# id 1: Premier (todo completo, 6/6)              -> Nivel 1
# id 2: HNL (sin tiros a puerta por jugador, estilo bajo) -> Nivel 2 (4/6)
# id 3: Regionalliga (patrón de descarte)         -> excluido sin gastar llamadas
# id 4: liga rara: solo 1X2, nada de goles/córners -> corte: no se piden estadísticas
# id 5: partido ya iniciado                       -> fuera de la ventana
# id 6: Premier a 6 h (sin H2H suficiente)        -> Nivel 1 (5/6); entra en 12h, no en 3h
# id 7: liga lejana con mercados pero sin datos   -> descartar (1/6)
# id 8: partido VIRTUAL (SRL) · id 9: Sub-21      -> excluidos por patrón, sin gastar llamadas
PARTIDOS = [
    partido(1, "Arsenal", "Chelsea", "Inglaterra", "Premier League", 1, 2),
    partido(2, "Dinamo Zagreb", "Hajduk Split", "Croacia", "HNL", 20, 1),
    partido(3, "Rapid II", "Austria Wien II", "Austria", "Regionalliga Este", 30, 1),
    partido(4, "Club Raro", "Otro Raro", "Narnia", "Liga Narnia", 32767, 4),
    partido(5, "Ya Empezo", "Va Perdiendo", "Inglaterra", "Premier League", 1, -1),
    partido(6, "Liverpool", "Everton", "Inglaterra", "Premier League", 1, 6),
    partido(7, "Equipo Lejano", "Otro Lejano", "Mongolia", "Liga Lejana", 50, 5),
    partido(8, "Qingdao Hainiu FC (SRL)", "Liaoning Tieren FC (SRL)", "Simulated Reality League", "China - Super League SRL", 5, 3),  # VIRTUAL
    partido(9, "Club Norte Sub-21", "Club Sur Sub-21", "México", "Liga MX Sub-21", 5, 3),
]
# qué mercados ofrece cada partido: M=1X2 · G=goles 1.5/2.5/3.5 · C=córners 7.5/8.5/9.5 · P=tiros a puerta por jugador 1+/2+
OFRECE: dict[int, str] = {1: "MGCP", 2: "MGC", 3: "M", 4: "M", 5: "MGCP", 6: "MGCP", 7: "MGCP", 8: "MGCP", 9: "MGCP"}


def _sel(code: str, caption: str, price: float) -> dict[str, Any]:
    return {"code": code, "caption": caption, "instanceCaption": None, "price": price, "oddsText": f"{price:.2f}", "isAvailable": True}


def _mkt(mid: int, sysname: str, caption: str, alias: str, sels: list[dict[str, Any]]) -> dict[str, Any]:
    return {"marketId": mid, "sysname": sysname, "caption": caption, "groupCaption": caption, "filterAlias": alias, "selections": sels}


def mercados(event_id: int, price: float) -> dict[str, Any]:
    """Mercados con los sysnames REALES de Novibet (SOCCER_UNDER_OVER_PRELIVE, SOCCER_CORNERS_UNDER_OVER, SOCCER_PLAYER_SHOTSONTARGET_UNDER_OVER…)."""
    quiere = OFRECE[event_id]
    base = event_id * 1000
    markets = [_mkt(base, "SOCCER_MATCH_RESULT_PRELIVE", "Resultado final", "MAIN", [_sel("1", "Local", 2.5), _sel("X", "Empate", 3.4), _sel("2", "Visita", 2.9)])]
    if "G" in quiere:
        for i, ln in enumerate((1.5, 2.5, 3.5)):
            markets.append(_mkt(base + 10 + i, "SOCCER_UNDER_OVER_PRELIVE" if ln == 2.5 else "SOCCER_UNDER_OVER", "Goles Más/Menos de", "MAIN" if ln == 2.5 else "GOALS", [_sel("O", f"Más de {ln}", price), _sel("U", f"Menos de {ln}", price + 0.05)]))
    if "C" in quiere:
        for i, ln in enumerate((7.5, 8.5, 9.5)):
            markets.append(_mkt(base + 20 + i, "SOCCER_CORNERS_UNDER_OVER", "Total de córners", "CORNERS", [_sel("O", f"Más de {ln}", price), _sel("U", f"Menos de {ln}", price + 0.05)]))
    if "P" in quiere:
        markets.append(_mkt(base + 30, "SOCCER_PLAYER_SHOTSONTARGET_UNDER_OVER", "Remates a puerta", "PLAYER_SPECIALS", [_sel("1+", "1+", 1.8), _sel("2+", "2+", 3.4)]))
    return {"eventId": event_id, "aliases": ["MAIN", "GOALS", "CORNERS", "PLAYER_SPECIALS"], "tournamentRound": "Jornada 9", "markets": markets}


class ScoutFalso:
    """Estado mutable del servidor falso: tests que cambian `precio` entre llamadas simulan cuotas que se mueven."""

    def __init__(self, router: respx.MockRouter) -> None:
        self.router = router
        self.precio = 1.90
        self.mercados_con_error: set[int] = set()
        # «principales» de Novibet: (ids del carrusel de populares, [(región, competición)] populares). Vacío = no hay en la ventana
        self.principales: tuple[list[int], list[tuple[str, str]]] = ([], [])
        router.get("/scout/novibet/partidos").mock(side_effect=self._partidos)
        router.get("/scout/novibet/principales").mock(side_effect=self._principales)
        router.get("/scout/novibet/mercados").mock(side_effect=self._mercados)
        router.get("/scout/web").mock(return_value=httpx.Response(200, json={"status": 200, "json": {}}))  # el paso de detalle pide por aquí

    def _partidos(self, request: httpx.Request) -> httpx.Response:
        return httpx.Response(200, json={"dia": 0, "count": len(PARTIDOS), "matches": PARTIDOS})

    def _principales(self, request: httpx.Request) -> httpx.Response:
        ids, comps = self.principales
        matches = [p for i in ids for p in PARTIDOS if p["eventId"] == i]
        return httpx.Response(200, json={"count": len(matches), "matches": matches, "competiciones": [{"region": r, "competition": c} for r, c in comps]})

    def _mercados(self, request: httpx.Request) -> httpx.Response:
        eid = int(request.url.params["eventId"])
        if eid in self.mercados_con_error:
            return httpx.Response(502, json={"error": "Target page, context or browser has been closed"})
        return httpx.Response(200, json=mercados(eid, self.precio))

    def llamadas(self) -> list[httpx.Request]:
        return [c.request for c in self.router.calls]


def _equipo_ok(partidos: int = 8) -> "EstadisticasEquipo":
    from fkg_scout.estadisticas import EstadisticasEquipo

    return EstadisticasEquipo(goles_favor=1.6, goles_contra=1.4, tiros_totales=13.5, tiros_a_puerta=4.8, corners_favor=5.5, corners_contra=5.0, posesion=51.0, xg=1.5, partidos_completos_90d=partidos, partidos_analizados=10, fuente="proveedor de prueba")


def stats_de_prueba(evento: str) -> "EstadisticasPartido":
    """Datos controlados por partido para fijar cada nivel: 1 → 6/6 · 6 → 5/6 (poco H2H) · 2 → 4/6 (estilo bajo y sin tiros por jugador) · 7 → sin datos."""
    from fkg_scout.estadisticas import Contexto, EstadisticasEquipo, EstadisticasPartido, JugadorClave

    ctx = Contexto(posicion_local=3, posicion_visitante=9, descanso_local_dias=6, descanso_visitante_dias=5, h2h="local 3 V · 2 E · visita 1 V", h2h_total=6, clima="18 °C, soleado · FotMob", arbitro="Árbitro Uno", sede="Estadio", fuente="SofaScore + FotMob")
    sin_bajas = [JugadorClave(nombre="Ninguna reportada", dato="las fuentes no listan bajas", fuente="SofaScore")]
    estrellas = [JugadorClave(nombre="Goleador Local · Local", dato="7 goles"), JugadorClave(nombre="Tirador Visita · Visita", dato="14 a puerta")]
    if evento == "1":
        return EstadisticasPartido(local=_equipo_ok(), visitante=_equipo_ok(), goleadores=estrellas, rematadores=estrellas, bajas=sin_bajas, alineaciones_previstas=True, contexto=ctx, cobertura=1.0)
    if evento == "6":
        ctx.h2h_total = 1  # un solo antecedente: falla el criterio de historial
        return EstadisticasPartido(local=_equipo_ok(), visitante=_equipo_ok(), goleadores=estrellas, rematadores=estrellas, bajas=sin_bajas, alineaciones_previstas=True, contexto=ctx, cobertura=0.9)
    if evento == "2":
        pobre = _equipo_ok()
        pobre.goles_favor, pobre.goles_contra = 0.9, 1.0  # 1.9 goles por partido (< 2.5)
        return EstadisticasPartido(local=pobre, visitante=_equipo_ok(), goleadores=estrellas, rematadores=estrellas, bajas=sin_bajas, alineaciones_previstas=True, contexto=ctx, cobertura=0.8)
    return EstadisticasPartido(local=EstadisticasEquipo(), visitante=EstadisticasEquipo(), cobertura=0.0, notas=["SofaScore: no encontré este partido"])


class ProveedorDePrueba:
    """Sustituye al proveedor real: devuelve datos controlados por el partido (se reconoce por el nombre del local)."""

    POR_LOCAL = {"Arsenal": "1", "Dinamo Zagreb": "2", "Liverpool": "6"}

    def __init__(self, cliente=None) -> None:
        self.llamadas: list[str] = []
        self.detalle: list[str] = []
        self.cliente = cliente

    def obtener(self, home: str, away: str, competicion: str, fecha_iso: str):
        self.llamadas.append(home)
        return stats_de_prueba(self.POR_LOCAL.get(home, "otro"))

    def enriquecer(self, est, home: str, away: str) -> None:
        """Como el real, pide por el MISMO cliente HTTP: si la CLI ya lo cerró, esto revienta (fue un bug real: «client has been closed»)."""
        self.cliente.web("sofascore", "/api/v1/team/1")
        self.detalle.append(home)


@pytest.fixture
def scout(monkeypatch: pytest.MonkeyPatch, tmp_path):
    monkeypatch.setenv("FKG_SCOUT_SERVER_URL", BASE)
    monkeypatch.setenv("FKG_SALIDAS_DIR", str(tmp_path / "salidas"))
    monkeypatch.delenv("FKG_SCOUT_SERVER_TOKEN", raising=False)
    # los tests de la CLI viejos esperan N/D en estadísticas: sin proveedor, determinista y sin tocar /scout/web
    monkeypatch.setenv("FKG_STATS_PROVIDER", "ninguno")
    # estadísticas controladas por partido (los tests del proveedor real lo vuelven a poner con monkeypatch)
    prov = ProveedorDePrueba()

    def _crear(settings, cliente):
        prov.cliente = cliente
        return prov

    monkeypatch.setattr("fkg_scout.cli.crear_proveedor", _crear)
    with respx.mock(base_url=BASE, assert_all_called=False) as router:
        falso = ScoutFalso(router)
        falso.proveedor = prov
        yield falso
