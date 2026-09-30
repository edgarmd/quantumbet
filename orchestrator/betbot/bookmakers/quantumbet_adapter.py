"""Adaptador que conecta el orquestador de Telegram con el motor de Playdoit (quantumbet HTTP).

Por que esto no es una subclase de BookmakerAdapter (Playwright + selectores CSS manuales en
data/selectors/playdoit.json): el motor de quantumbet ya resuelve evento/mercado/seleccion y arma
el cupon hablando directo con el SDK de Altenar que Playdoit embebe, sin necesitar selectores ni
sesion propia en este proceso (ver quantumbet/README.md y docs/diseno/05-integracion.md). Implementa
la misma interfaz que BookmakerAdapter para que orchestrator.py no necesite saber cual de las dos usa.

Limitacion conocida (ver quantumbet/PROGRESO.md, "Prioridad 2"): el motor limpia el cupon en cada
`prepare()`, asi que solo soporta apuestas de una sola seleccion. Un parlay/doble se rechaza aqui
como mismatch en vez de intentarlo — mismo principio que "nunca sustituir una seleccion por otra
parecida": mejor abortar con una razon clara que arriesgar dinero real en una automatizacion parcial.
"""
from __future__ import annotations

import re
import unicodedata
import uuid
from typing import Optional

import httpx

from betbot.bookmakers.base import SessionExpiredError
from betbot.config import settings
from betbot.odds import odds_drift_pct, parse_odds
from betbot.schemas import Leg, LegMatchResult, SubmitResult


class QuantumbetMappingError(Exception):
    """La apuesta interpretada no se pudo traducir a un BetRequest de quantumbet con confianza."""


_SPORT_MAP = {
    "futbol": "soccer",
    "soccer": "soccer",
    "football": "soccer",
    "baloncesto": "basketball",
    "basquetbol": "basketball",
    "basketball": "basketball",
    "nba": "basketball",
    "futbol americano": "american_football",
    "nfl": "american_football",
    "american football": "american_football",
    "beisbol": "baseball",
    "baseball": "baseball",
    "mlb": "baseball",
    "hockey": "ice_hockey",
    "hockey sobre hielo": "ice_hockey",
    "nhl": "ice_hockey",
    "ice hockey": "ice_hockey",
    "tenis": "tennis",
    "tennis": "tennis",
}

_OVER_WORDS = ("over", "mas de", "más de")
_UNDER_WORDS = ("under", "menos de")
_DRAW_WORDS = ("empate", "draw", " tie ")
_EVENT_SEPARATORS = (" vs. ", " vs ", " v. ", " @ ", " - ", " – ")


def _norm(s: str) -> str:
    stripped = "".join(c for c in unicodedata.normalize("NFD", s) if unicodedata.category(c) != "Mn")
    return f" {stripped.lower().strip()} "


def _map_sport(raw: str) -> str:
    key = _norm(raw)
    for k, v in _SPORT_MAP.items():
        if f" {k} " in key or key.strip() == k:
            return v
    raise QuantumbetMappingError(f"deporte no reconocido para quantumbet: {raw!r}")


def _map_market_kind(market_raw: str, selection_norm: str, has_line: bool) -> str:
    m = _norm(market_raw)
    if "prop" in m:
        raise QuantumbetMappingError("apuestas de jugador (props) no estan en el catalogo de mercados de quantumbet")
    is_total = any(w in selection_norm for w in _OVER_WORDS) or any(w in selection_norm for w in _UNDER_WORDS) or "total" in m
    if is_total:
        return "team_total" if ("equipo" in m or "team" in m) else "total"
    if "doble oportunidad" in m or "double chance" in m:
        return "double_chance"
    if "ambos anotan" in m or "btts" in m or "gg/ng" in m:
        return "btts"
    if "empate no apuesta" in m or "draw no bet" in m:
        return "draw_no_bet"
    if "handicap" in m or "hándicap" in market_raw.lower() or "spread" in m or has_line:
        return "handicap"
    if "moneyline" in m or "ganador" in m or "gana" in m or "1x2" in m or "resultado" in m:
        return "moneyline"
    raise QuantumbetMappingError(f"mercado no reconocido para quantumbet: {market_raw!r}")


def _find_team(selection_norm: str, participants: list[str]) -> Optional[str]:
    for p in participants:
        if _norm(p).strip() in selection_norm:
            return p
    return None


def _split_event(event: str) -> list[str]:
    for sep in _EVENT_SEPARATORS:
        if sep in event:
            return [p.strip() for p in event.split(sep, 1)]
    raise QuantumbetMappingError(f"no se pudieron separar los dos participantes del evento: {event!r}")


def leg_to_bet_request(leg: Leg, request_id: str, stake: Optional[float]) -> dict:
    if not leg.sport:
        raise QuantumbetMappingError("falta 'sport' en la apuesta interpretada")
    sport = _map_sport(leg.sport)

    participants = list(leg.participants) if len(leg.participants) >= 2 else _split_event(leg.event)
    if len(participants) < 2:
        raise QuantumbetMappingError(f"no se identificaron los dos participantes en {leg.event!r}")
    home, away = participants[0], participants[1]

    selection_norm = _norm(leg.selection)
    line_value: Optional[float] = None
    if leg.line:
        m = re.search(r"[+-]?\d+(\.\d+)?", leg.line)
        if not m:
            raise QuantumbetMappingError(f"no se pudo interpretar la linea {leg.line!r}")
        line_value = float(m.group(0))

    market_kind = _map_market_kind(leg.market, selection_norm, line_value is not None)

    team_name: Optional[str] = None
    if market_kind in ("total", "team_total"):
        side = "over" if any(w in selection_norm for w in _OVER_WORDS) else "under" if any(w in selection_norm for w in _UNDER_WORDS) else None
        if side is None:
            raise QuantumbetMappingError(f"no se pudo determinar over/under en {leg.selection!r}")
    elif any(w in selection_norm for w in _DRAW_WORDS):
        side = "draw"
    else:
        team_name = _find_team(selection_norm, participants)
        if team_name is None:
            raise QuantumbetMappingError(
                f"la seleccion {leg.selection!r} no menciona a ninguno de los participantes {participants!r}; "
                f"no se adivina (mismo principio de 'nunca sustituir una seleccion por otra parecida')"
            )
        # Mejor esfuerzo nada mas: si esto no coincide con la orientacion real del sitio, el motor de
        # quantumbet lo corrige el solo a partir de selection.team (ver effectiveSide en engine.ts) y
        # deja constancia en un warning — el nombre del equipo, no este side, es lo que manda.
        side = "home" if _norm(team_name).strip() == _norm(home).strip() else "away"

    try:
        odds_decimal, _ = parse_odds(leg.odds_raw)
    except ValueError as e:
        raise QuantumbetMappingError(str(e)) from e

    bet_request: dict = {
        "version": 1,
        "requestId": request_id,
        "sport": sport,
        "event": {"home": home, "away": away},
        "market": {"kind": market_kind},
        "selection": {"side": side},
        "odds": {"format": "decimal", "value": odds_decimal},
        "pricePolicy": {"mode": "max_drop_pct", "value": settings.odds_drift_tolerance_pct},
    }
    if leg.competition:
        bet_request["league"] = leg.competition
    if team_name:
        bet_request["selection"]["team"] = team_name
    if line_value is not None:
        bet_request["selection"]["line"] = line_value
    if stake is not None:
        bet_request["stake"] = {"amount": stake}
    return bet_request


def _new_request_id(prefix: str) -> str:
    return f"betbot-{prefix}-{uuid.uuid4().hex[:10]}"


def _describe_failure(prep: dict) -> str:
    err = prep.get("error") or {}
    return f"quantumbet {prep.get('status', 'FAILED')}: {err.get('message', 'sin detalle')} (stage {err.get('stage', '?')})"


class QuantumbetPlaydoitAdapter:
    """Misma interfaz que BookmakerAdapter (open/get_balance/search_and_select_leg/set_stake/
    capture_slip/submit/close), pero respaldada por POST /v1/bets/prepare del motor de quantumbet
    en vez de un navegador con selectores CSS manuales."""

    name = "playdoit"

    def __init__(self) -> None:
        self._client: Optional[httpx.AsyncClient] = None
        self._leg: Optional[Leg] = None
        self._final_result: Optional[dict] = None

    async def open(self) -> None:
        headers = {"Authorization": f"Bearer {settings.quantumbet_http_token}"} if settings.quantumbet_http_token else {}
        self._client = httpx.AsyncClient(base_url=settings.quantumbet_http_url, timeout=15.0, headers=headers)
        try:
            r = await self._client.get("/v1/health")
            r.raise_for_status()
        except httpx.HTTPError as e:
            raise SessionExpiredError(
                f"quantumbet no responde en {settings.quantumbet_http_url}: corre 'npm run serve' en el repo de quantumbet. ({e})"
            )

    async def close(self) -> None:
        if self._client:
            try:
                await self._client.post("/v1/betslip/clear")
            except httpx.HTTPError:
                pass
            await self._client.aclose()

    async def get_balance(self) -> Optional[float]:
        return None  # quantumbet no expone saldo; betbot usa BANKROLL_FALLBACK / el ultimo saldo guardado

    async def search_and_select_leg(self, leg: Leg, leg_index: int) -> LegMatchResult:
        result = LegMatchResult(leg_index=leg_index, found=False)
        if leg_index > 0:
            result.mismatch_reasons.append(
                "quantumbet solo soporta apuestas de una seleccion (el motor limpia el cupon en cada "
                "prepare()); esta apuesta es un parlay/doble y no se automatiza todavia — ver PROGRESO.md"
            )
            return result

        self._leg = leg
        try:
            payload = leg_to_bet_request(leg, _new_request_id(f"leg{leg_index}"), stake=None)
        except QuantumbetMappingError as e:
            result.mismatch_reasons.append(f"no se pudo traducir la apuesta al formato de quantumbet: {e}")
            return result

        prep = await self._prepare(payload)
        if prep.get("status") != "READY":
            result.mismatch_reasons.append(_describe_failure(prep))
            return result

        sel = prep["resolved"]["selection"]
        result.found = True
        result.odds_found_decimal = sel["priceDecimal"]
        result.odds_found_raw = str(sel["priceAmerican"])
        result.selection_label_found = sel["name"]
        if leg.odds_decimal:
            drift = odds_drift_pct(leg.odds_decimal, sel["priceDecimal"])
            if drift > settings.odds_drift_tolerance_pct:
                result.mismatch_reasons.append(
                    f"Momio cambio {drift:.1f}% (recibido {leg.odds_raw} -> encontrado {sel['priceAmerican']})"
                )
        return result

    async def set_stake(self, amount: float) -> None:
        assert self._leg is not None, "search_and_select_leg debe correr antes de set_stake"
        payload = leg_to_bet_request(self._leg, _new_request_id("stake"), stake=amount)
        self._final_result = await self._prepare(payload)

    async def capture_slip(self) -> tuple[Optional[str], Optional[str]]:
        if not self._final_result:
            return None, None
        betslip = self._final_result.get("betslip") or {}
        lines = [f"{s['event']} — {s['name']} @ {s['priceDecimal']}" for s in betslip.get("selections", [])]
        if betslip.get("stake"):
            lines.append(f"Monto: {betslip['stake']}")
        return None, "\n".join(lines) if lines else None

    async def submit(self) -> SubmitResult:
        if not self._final_result or self._final_result.get("status") != "READY":
            return SubmitResult(
                submitted=False, stopped_before_submit=False,
                error=_describe_failure(self._final_result or {}),
            )
        # Principio de diseno de quantumbet (ver su README): el motor NUNCA confirma el cupon. Queda
        # armado y verificado en la ventana de Playdoit; el clic final siempre lo hace un humano —
        # coincide exactamente con el flujo STOP_BEFORE_FINAL_SUBMIT que ya tenia betbot.
        return SubmitResult(submitted=False, stopped_before_submit=True)

    async def _prepare(self, payload: dict) -> dict:
        assert self._client is not None
        r = await self._client.post("/v1/bets/prepare", json=payload)
        if r.status_code >= 500:
            r.raise_for_status()
        return r.json()
