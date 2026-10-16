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
TODAS = ["MAIN", "GOALS", "CORNERS", "HALVES", "PLAYERS", "PLAYER_SPECIALS"]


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


# id 1: Premier (nivel 1, todas las categorías)  -> profundo
# id 2: HNL (nivel "1-2", solo MAIN+GOALS)       -> cautela
# id 3: Regionalliga (patrón de descarte)        -> descartar
# id 4: liga rara sin prioridad (ordering 32767) -> fuera del pool de destacados
# id 5: partido ya iniciado                      -> fuera de la ventana
# id 6: Premier a 6 h                            -> entra en 12h, no en 3h
PARTIDOS = [
    partido(1, "Arsenal", "Chelsea", "Inglaterra", "Premier League", 1, 2),
    partido(2, "Dinamo Zagreb", "Hajduk Split", "Croacia", "HNL", 20, 1),
    partido(3, "Rapid II", "Austria Wien II", "Austria", "Regionalliga Este", 30, 1),
    partido(4, "Club Raro", "Otro Raro", "Narnia", "Liga Narnia", 32767, 4),
    partido(5, "Ya Empezo", "Va Perdiendo", "Inglaterra", "Premier League", 1, -1),
    partido(6, "Liverpool", "Everton", "Inglaterra", "Premier League", 1, 6),
]
ALIAS_POR_EVENTO: dict[int, list[str]] = {
    1: TODAS,
    2: ["MAIN", "GOALS"],
    3: ["MAIN"],
    4: ["MAIN"],
    5: TODAS,
    6: TODAS,
}


def mercados(event_id: int, price: float) -> dict[str, Any]:
    markets = []
    for i, alias in enumerate(ALIAS_POR_EVENTO[event_id]):
        markets.append(
            {
                "marketId": event_id * 100 + i,
                "sysname": f"{alias}_MKT",
                "caption": f"Mercado {alias}",
                "groupCaption": f"Grupo {alias}",
                "filterAlias": alias,
                "selections": [
                    {"code": "1", "caption": "Local", "instanceCaption": None, "price": price, "oddsText": f"{price:.2f}", "isAvailable": True},
                    {"code": "2", "caption": "Visita", "instanceCaption": None, "price": price + 1, "oddsText": f"{price + 1:.2f}", "isAvailable": True},
                ],
            }
        )
    return {"eventId": event_id, "aliases": TODAS, "tournamentRound": "Jornada 9", "markets": markets}


class ScoutFalso:
    """Estado mutable del servidor falso: tests que cambian `precio` entre llamadas simulan cuotas que se mueven."""

    def __init__(self, router: respx.MockRouter) -> None:
        self.router = router
        self.precio = 1.90
        self.mercados_con_error: set[int] = set()
        router.get("/scout/novibet/partidos").mock(side_effect=self._partidos)
        router.get("/scout/novibet/mercados").mock(side_effect=self._mercados)

    def _partidos(self, request: httpx.Request) -> httpx.Response:
        return httpx.Response(200, json={"dia": 0, "count": len(PARTIDOS), "matches": PARTIDOS})

    def _mercados(self, request: httpx.Request) -> httpx.Response:
        eid = int(request.url.params["eventId"])
        if eid in self.mercados_con_error:
            return httpx.Response(502, json={"error": "Target page, context or browser has been closed"})
        return httpx.Response(200, json=mercados(eid, self.precio))

    def llamadas(self) -> list[httpx.Request]:
        return [c.request for c in self.router.calls]


@pytest.fixture
def scout(monkeypatch: pytest.MonkeyPatch, tmp_path):
    monkeypatch.setenv("FKG_SCOUT_SERVER_URL", BASE)
    monkeypatch.setenv("FKG_SALIDAS_DIR", str(tmp_path / "salidas"))
    monkeypatch.delenv("FKG_SCOUT_SERVER_TOKEN", raising=False)
    # los tests de la CLI viejos esperan N/D en estadísticas: sin proveedor, determinista y sin tocar /scout/web
    monkeypatch.setenv("FKG_STATS_PROVIDER", "ninguno")
    with respx.mock(base_url=BASE, assert_all_called=False) as router:
        yield ScoutFalso(router)
