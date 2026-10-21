"""Cliente HTTP contra el límite de solo lectura de quantumbet (src/service/scout-server.ts).

FKG Scout nunca abre un navegador ni importa Playwright: todo pasa por este cliente HTTP, que solo
sabe hacer GET contra un puñado de rutas de lectura. No hay ningún método aquí que pueda colocar una
apuesta porque el servidor del otro lado tampoco expone esa ruta (ver scout-server.ts: solo GET, 404
en cualquier otra cosa). Reintentos con backoff vía tenacity — mismo espíritu que AltenarClient
(timeout + 2 reintentos) pero en Python.
"""
from __future__ import annotations

from datetime import datetime, timezone
from typing import Any, Literal

import httpx
from pydantic import BaseModel
from tenacity import retry, retry_if_exception_type, stop_after_attempt, wait_exponential

from .config import Settings

Fuente = Literal["novibet", "playdoit"]


class Selection(BaseModel):
    code: str | None = None
    caption: str | None = None
    instance_caption: str | None = None
    price: float | None = None
    odds_text: str | None = None
    is_available: bool = True


class Market(BaseModel):
    market_id: int
    sysname: str
    caption: str | None = None
    raw_caption: str | None = None  # título completo (en mercados de jugador trae el nombre: «Frank Boya - Remates a puerta»)
    statistic: float | None = None  # el «Prom.» que Novibet muestra junto al mercado
    group_caption: str | None = None
    filter_alias: str | None = None
    line: float | None = None  # solo Playdoit (sv); Novibet trae la línea en instance_caption
    selections: list[Selection] = []


class Match(BaseModel):
    """Forma unificada de un partido, venga de Novibet o de Playdoit (ver `fuente`)."""

    fuente: Fuente
    event_id: str
    home: str
    away: str
    competition: str | None = None
    region: str | None = None
    start_utc: datetime | None = None
    num_markets: int | None = None
    competition_ordering: int | None = None  # nativo de Novibet; None en Playdoit
    sportradar_match_id: int | None = None
    tournament_round: str | None = None

    @property
    def nombre(self) -> str:
        return f"{self.home} vs {self.away}"


class MatchMarkets(BaseModel):
    fuente: Fuente
    event_id: str
    home: str | None = None
    away: str | None = None
    tournament_round: str | None = None
    markets: list[Market] = []


RETRYABLE = (httpx.TransportError, httpx.TimeoutException)


class ScoutServerError(RuntimeError):
    def __init__(self, status: int, body: Any):
        self.status = status
        self.body = body
        super().__init__(f"scout-server HTTP {status}: {body}")


class ScoutClient:
    """Cliente del boundary HTTP. `fuente` por defecto es novibet; se usa playdoit explícitamente
    como respaldo cuando Novibet falla o no tiene el partido/mercado (regla del usuario)."""

    def __init__(self, settings: Settings):
        self._settings = settings
        headers = {"authorization": f"Bearer {settings.scout_server_token}"} if settings.scout_server_token else {}
        self._client = httpx.Client(base_url=settings.scout_server_url, timeout=settings.scout_server_timeout_s, headers=headers)

    def close(self) -> None:
        self._client.close()

    def __enter__(self) -> "ScoutClient":
        return self

    def __exit__(self, *exc: object) -> None:
        self.close()

    @retry(reraise=True, stop=stop_after_attempt(3), wait=wait_exponential(multiplier=0.3, max=3), retry=retry_if_exception_type(RETRYABLE))
    def _get(self, path: str, params: dict[str, Any] | None = None) -> Any:
        r = self._client.get(path, params=params)
        if r.status_code >= 400:
            raise ScoutServerError(r.status_code, _safe_json(r))
        return r.json()

    def salud(self) -> dict[str, Any]:
        return self._get("/scout/health")

    def partidos_novibet(self, dia: int = 0) -> list[Match]:
        """`dia`: 0=hoy, 1=mañana, 2=pasado mañana, etc. (ventana rodante ~24h desde ahora en Novibet)."""
        data = self._get("/scout/novibet/partidos", {"dia": dia})
        return [_match_from_novibet(m) for m in data.get("matches", [])]

    def principales_novibet(self) -> tuple[list[Match], list[tuple[str | None, str]]]:
        """Lo que Novibet considera principal en fútbol: el carrusel «Partidos Populares de Fútbol» (de varios días) y las
        «Competiciones populares» del menú como (región, competición) — ver src/books/novibet/feed.ts."""
        data = self._get("/scout/novibet/principales")
        comps = [(c.get("region"), c["competition"]) for c in data.get("competiciones", []) if c.get("competition")]
        return [_match_from_novibet(m) for m in data.get("matches", [])], comps

    def mercados_novibet(self, event_id: str, alias: str | None = None) -> MatchMarkets:
        params = {"eventId": event_id, **({"alias": alias} if alias else {})}
        data = self._get("/scout/novibet/mercados", params)
        return MatchMarkets(
            fuente="novibet",
            event_id=str(data["eventId"]),
            tournament_round=data.get("tournamentRound"),
            markets=[_market_from_novibet(m) for m in data.get("markets", [])],
        )

    def web(self, sitio: str, ruta: str) -> tuple[int, Any]:
        """Lector web de solo lectura del scout-server (`GET /scout/web`, lista blanca de rutas en scout-web.ts).
        Devuelve (estado HTTP del sitio, JSON o None); 404 = ese dato no existe para ese partido (normal)."""
        data = self._get("/scout/web", {"site": sitio, "path": ruta})
        return int(data.get("status", 0)), data.get("json")

    def partidos_playdoit(self, dias: int = 2) -> list[Match]:
        data = self._get("/scout/playdoit/partidos", {"dias": dias})
        out = []
        for m in data.get("matches", []):
            out.append(
                Match(
                    fuente="playdoit",
                    event_id=str(m["eventId"]),
                    home=m.get("home") or "",
                    away=m.get("away") or "",
                    competition=m.get("league"),
                    region=m.get("category"),
                    start_utc=_parse_dt(m.get("startDateTimeUtc")),
                    num_markets=m.get("numMarkets"),
                )
            )
        return out

    def mercados_playdoit(self, event_id: str) -> MatchMarkets:
        data = self._get("/scout/playdoit/mercados", {"eventId": event_id})
        markets = [
            Market(
                market_id=m["marketId"],
                sysname=f"ALTENAR_TYPE_{m['typeId']}",
                caption=m.get("name"),
                line=m.get("line"),
                selections=[Selection(code=str(s.get("typeId")), caption=s.get("name"), price=s.get("price")) for s in m.get("selections", [])],
            )
            for m in data.get("markets", [])
        ]
        return MatchMarkets(fuente="playdoit", event_id=str(data["eventId"]), home=data.get("home"), away=data.get("away"), markets=markets)


def _market_from_novibet(m: dict[str, Any]) -> Market:
    return Market(
        market_id=m["marketId"],
        sysname=m["sysname"],
        caption=m.get("caption"),
        raw_caption=m.get("rawCaption"),
        statistic=m.get("statistic"),
        group_caption=m.get("groupCaption"),
        filter_alias=m.get("filterAlias"),
        selections=[
            Selection(
                code=s.get("code"),
                caption=s.get("caption"),
                instance_caption=s.get("instanceCaption"),
                price=s.get("price"),
                odds_text=s.get("oddsText"),
                is_available=s.get("isAvailable", True),
            )
            for s in m.get("selections", [])
        ],
    )


def _parse_dt(value: str | None) -> datetime | None:
    if not value:
        return None
    try:
        dt = datetime.fromisoformat(value.replace("Z", "+00:00"))
        return dt if dt.tzinfo else dt.replace(tzinfo=timezone.utc)
    except ValueError:
        return None


def _match_from_novibet(m: dict[str, Any]) -> Match:
    return Match(
        fuente="novibet",
        event_id=str(m["eventId"]),
        home=m.get("home") or "",
        away=m.get("away") or "",
        competition=m.get("competition"),
        region=m.get("region"),
        start_utc=_parse_dt(m.get("startDateTimeUtc")),
        num_markets=m.get("numMarkets"),
        competition_ordering=m.get("competitionOrdering"),
        sportradar_match_id=m.get("sportradarMatchId"),
    )


def _safe_json(r: httpx.Response) -> Any:
    try:
        return r.json()
    except ValueError:
        return r.text[:300]
