"""SofaScore (fuente NO oficial, gratis) — cifras por partido, xG, bajas, H2H y goleadores.

Elegido tras medirlo (docs/jornada.md §12): cubre HNL, Ekstraklasa, 2. Liga de Austria y Superliga China con xG, tiros, córners y
posesión en 7-10 de cada 10 partidos, y sus cifras coinciden con las de ESPN (fuente independiente) en 85-100 % de los casos
(tiros a puerta 26/26, córners 25/26, posesión 25/26, tiros totales 22/26; las diferencias son de ±1).

Todo se pide por el lector web del scout-server (el sitio solo responde a un navegador real). Un dato que la fuente no trae queda
en None → «N/D» en la salida; nada se estima.
"""
from __future__ import annotations

from dataclasses import dataclass, field
from datetime import datetime, timedelta, timezone
from typing import Any
from urllib.parse import quote

from .nombres import mejores, puntaje, tokens
from .web import LectorWeb

SITIO = "sofascore"
CLAVES = {"xg": "expectedGoals", "tiros": "totalShotsOnGoal", "a_puerta": "shotsOnGoal", "corners": "cornerKicks", "posesion": "ballPossession"}


@dataclass
class Evento:
    id: int
    custom_id: str | None
    local_id: int
    visita_id: int
    torneo_id: int | None
    temporada_id: int | None
    inicio: datetime
    ronda: int | None = None
    arbitro: str | None = None
    sede: str | None = None
    ciudad: str | None = None
    coordenadas: tuple[float, float] | None = None


@dataclass
class FormaEquipo:
    """Promedios de los últimos N partidos terminados (todas las competiciones). `con_dato[k]` = en cuántos había ese dato."""

    n: int = 0
    goles_favor: float | None = None
    goles_contra: float | None = None
    tiros: float | None = None
    a_puerta: float | None = None
    corners_favor: float | None = None
    corners_contra: float | None = None
    posesion: float | None = None
    xg: float | None = None
    con_dato: dict[str, int] = field(default_factory=dict)
    descanso_dias: int | None = None
    completos_90d: int = 0  # partidos de los últimos 90 días con tiros, a puerta y córners


@dataclass
class Bajas:
    local: list[tuple[str, str]] = field(default_factory=list)  # (nombre, "lesión/duda/…")
    visita: list[tuple[str, str]] = field(default_factory=list)
    alineacion_confirmada: bool | None = None
    alineacion_prevista: bool | None = None  # ambos equipos con 11 titulares listados (previstos o confirmados)
    h2h: dict[str, int] | None = None  # homeWins / awayWins / draws, tal como los da la fuente
    posicion_local: int | None = None
    posicion_visita: int | None = None
    puntos_local: str | None = None
    puntos_visita: str | None = None


def _ts(ts: int | float) -> datetime:
    return datetime.fromtimestamp(ts, tz=timezone.utc)


def _goles(marcador: dict[str, Any] | None) -> int | None:
    """Goles del partido SIN la tanda de penales. En SofaScore `current` los suma (Boca–Talleres de copa: current 9-8, display 1-1,
    penales 8-7), lo que inflaba el promedio de goles; `display` es el marcador real (con tiempo extra, sin penales)."""
    m = marcador or {}
    for clave in ("display", "normaltime", "current"):
        if m.get(clave) is not None:
            return int(m[clave])
    return None


def _num(x: Any) -> float | None:
    """'61%' → 61.0, '12/20 (60%)' → 12.0, 1.6 → 1.6, None → None."""
    if x is None:
        return None
    try:
        return float(str(x).split("/")[0].split(" ")[0].replace("%", ""))
    except ValueError:
        return None


class SofaScore:
    def __init__(self, web: LectorWeb) -> None:
        self._web = web
        self.aviso: str | None = None  # observación de la última búsqueda (p. ej. nombres distintos entre fuentes)

    def _get(self, ruta: str) -> Any | None:
        estado, data = self._web(SITIO, ruta)
        return data if estado == 200 else None

    # ── encontrar el partido ────────────────────────────────────────────────────────────────────────────────
    def _equipos(self, nombre: str) -> list[dict[str, Any]]:
        """Equipos de fútbol masculino que se llaman parecido. Si la búsqueda con el nombre tal cual no da ninguno (con «FC» al final
        a veces no aparece el club), se repite con las palabras útiles solas."""
        vistos: list[tuple[str, dict[str, Any]]] = []
        for q in dict.fromkeys([nombre, " ".join(tokens(nombre))]):
            data = self._get(f"/api/v1/search/all?q={quote(q)}")
            for r in (data or {}).get("results", []):
                e = r.get("entity") or {}
                if r.get("type") == "team" and (e.get("sport") or {}).get("slug") == "football" and e.get("gender", "M") == "M":
                    vistos.append((e.get("name", ""), e))
            ok = mejores(nombre, vistos, 0.5)
            if ok:
                return [e for _, e in ok][:4]
        return []

    def encontrar_evento(self, local: str, visita: str, inicio: datetime, tolerancia_h: float = 8) -> Evento | None:
        """Busca el partido por equipo y lo confirma con el rival y la hora (una búsqueda por nombre no basta: «Necaxa» ≠ «Necaxa U21»).

        Si ningún rival coincide por nombre (las casas y SofaScore a veces llaman distinto al mismo club: «Liaoning Shenyang Urban» /
        «Liaoning Tieren»), se acepta el partido del equipo ancla que coincide casi exacto cuando la hora cuadra (un equipo no juega dos
        partidos con horas de diferencia) y el rival comparte alguna palabra con el escrito (si no comparte ninguna, NO se acepta: puede ser otro rival); queda anotado en `aviso`.
        """
        self.aviso = None
        candidatos = [(propio, rival, equipo) for propio, rival in ((local, visita), (visita, local)) for equipo in self._equipos(propio)]
        proximos: dict[int, list[dict[str, Any]]] = {}
        for _, _, equipo in candidatos:
            proximos[equipo["id"]] = (self._get(f"/api/v1/team/{equipo['id']}/events/next/0") or {}).get("events", [])
        for propio, rival, equipo in candidatos:  # 1ª pasada: el rival coincide por nombre
            for ev in proximos[equipo["id"]]:
                rival_ev = next((t for t in (ev["homeTeam"], ev["awayTeam"]) if t["id"] != equipo["id"]), None)
                if rival_ev and puntaje(rival, rival_ev.get("name", "")) >= 0.5 and abs(_ts(ev["startTimestamp"]) - inicio) <= timedelta(hours=tolerancia_h):
                    return self._evento(ev)
        for propio, rival, equipo in candidatos:  # 2ª pasada: ancla exacta + hora
            if puntaje(propio, equipo.get("name", "")) < 0.9:
                continue
            for ev in proximos[equipo["id"]]:
                rival_ev = next((t for t in (ev["homeTeam"], ev["awayTeam"]) if t["id"] != equipo["id"]), None)
                dt = abs(_ts(ev["startTimestamp"]) - inicio)
                if not rival_ev or dt > timedelta(hours=3):
                    continue
                comparten = set(tokens(rival)) & set(tokens(rival_ev.get("name", "")))
                if comparten:
                    self.aviso = f"SofaScore llama «{rival_ev.get('name')}» a «{rival}»: partido confirmado por «{equipo.get('name')}» y la hora"
                    return self._evento(ev)
        return None

    def _evento(self, ev: dict[str, Any]) -> Evento:
        ut = (ev.get("tournament") or {}).get("uniqueTournament") or {}
        return Evento(
            id=ev["id"], custom_id=ev.get("customId"), local_id=ev["homeTeam"]["id"], visita_id=ev["awayTeam"]["id"], torneo_id=ut.get("id"), temporada_id=(ev.get("season") or {}).get("id"),
            inicio=_ts(ev["startTimestamp"]), ronda=(ev.get("roundInfo") or {}).get("round"),
        )

    def detalle_evento(self, ev: Evento) -> Evento:
        """Completa árbitro, sede y coordenadas (para el clima)."""
        d = (self._get(f"/api/v1/event/{ev.id}") or {}).get("event") or {}
        ven = d.get("venue") or {}
        c = ven.get("venueCoordinates") or {}
        ev.arbitro = (d.get("referee") or {}).get("name")
        ev.sede = ven.get("name")
        ev.ciudad = (ven.get("city") or {}).get("name")
        if c.get("latitude") is not None and c.get("longitude") is not None:
            ev.coordenadas = (float(c["latitude"]), float(c["longitude"]))
        return ev

    # ── forma: últimos N partidos con sus estadísticas ──────────────────────────────────────────────────────
    def forma(self, equipo_id: int, antes_de: datetime, n: int = 10) -> FormaEquipo:
        data = self._get(f"/api/v1/team/{equipo_id}/events/last/0") or {}
        fin = [e for e in data.get("events", []) if (e.get("status") or {}).get("type") == "finished" and _ts(e["startTimestamp"]) < antes_de]
        fin.sort(key=lambda e: e["startTimestamp"], reverse=True)
        ultimos = fin[:n]
        out = FormaEquipo(n=len(ultimos), con_dato={k: 0 for k in CLAVES})
        if not ultimos:
            return out
        gf = ga = 0.0
        suma: dict[str, list[float]] = {f"{k}_{lado}": [] for k in CLAVES for lado in ("a_favor", "en_contra")}
        for e in ultimos:
            local = e["homeTeam"]["id"] == equipo_id
            gf += float(_goles(e["homeScore"] if local else e["awayScore"]) or 0)
            ga += float(_goles(e["awayScore"] if local else e["homeScore"]) or 0)
            stats = self._estadisticas(e["id"])
            if (antes_de - _ts(e["startTimestamp"])) <= timedelta(days=90) and all(_num((stats.get(c) or (None, None))[0 if local else 1]) is not None for c in (CLAVES["tiros"], CLAVES["a_puerta"], CLAVES["corners"])):
                out.completos_90d += 1
            for k, clave in CLAVES.items():
                par = stats.get(clave)
                if not par:
                    continue
                mio, rival = _num(par[0] if local else par[1]), _num(par[1] if local else par[0])
                if mio is None:
                    continue
                out.con_dato[k] += 1
                suma[f"{k}_a_favor"].append(mio)
                if rival is not None:
                    suma[f"{k}_en_contra"].append(rival)
        prom = lambda xs: round(sum(xs) / len(xs), 2) if xs else None  # noqa: E731
        out.goles_favor, out.goles_contra = round(gf / len(ultimos), 2), round(ga / len(ultimos), 2)
        out.tiros, out.a_puerta, out.posesion, out.xg = prom(suma["tiros_a_favor"]), prom(suma["a_puerta_a_favor"]), prom(suma["posesion_a_favor"]), prom(suma["xg_a_favor"])
        out.corners_favor, out.corners_contra = prom(suma["corners_a_favor"]), prom(suma["corners_en_contra"])
        out.descanso_dias = max(0, (antes_de - _ts(ultimos[0]["startTimestamp"])).days)
        return out

    def _estadisticas(self, evento_id: int) -> dict[str, tuple[Any, Any]]:
        data = self._get(f"/api/v1/event/{evento_id}/statistics") or {}
        todo = next((p for p in data.get("statistics", []) if p.get("period") == "ALL"), None)
        flat: dict[str, tuple[Any, Any]] = {}
        for g in (todo or {}).get("groups", []):
            for it in g.get("statisticsItems", []):
                flat.setdefault(it["key"], (it.get("homeValue", it.get("home")), it.get("awayValue", it.get("away"))))
        return flat

    # ── contexto: bajas, alineación prevista, H2H, posición ─────────────────────────────────────────────────
    def contexto(self, ev: Evento) -> Bajas:
        out = Bajas()
        lu = self._get(f"/api/v1/event/{ev.id}/lineups") or {}
        tipo = {"missing": "baja", "doubtful": "duda"}
        for lado, destino in (("home", out.local), ("away", out.visita)):
            for m in (lu.get(lado) or {}).get("missingPlayers", []):
                destino.append((m["player"]["name"], tipo.get(m.get("type"), str(m.get("type") or "baja"))))
        if lu:
            out.alineacion_confirmada = lu.get("confirmed")
            out.alineacion_prevista = all(len((lu.get(l) or {}).get("players", [])) >= 11 for l in ("home", "away"))
        h = (self._get(f"/api/v1/event/{ev.id}/h2h") or {}).get("teamDuel")
        if h:
            out.h2h = {k: int(h[k]) for k in ("homeWins", "draws", "awayWins") if k in h}
        pf = self._get(f"/api/v1/event/{ev.id}/pregame-form") or {}
        for lado, attr_pos, attr_pts in (("homeTeam", "posicion_local", "puntos_local"), ("awayTeam", "posicion_visita", "puntos_visita")):
            t = pf.get(lado) or {}
            if t.get("position") is not None:
                setattr(out, attr_pos, int(t["position"]))
            if t.get("value") is not None:
                setattr(out, attr_pts, f"{t['value']} {pf.get('label', 'pts')}")
        return out

    # ── jugadores clave de la temporada del equipo ──────────────────────────────────────────────────────────
    def jugadores(self, equipo_id: int, torneo_id: int | None, temporada_id: int | None) -> dict[str, list[tuple[str, dict[str, Any]]]]:
        if not torneo_id or not temporada_id:
            return {}
        data = self._get(f"/api/v1/team/{equipo_id}/unique-tournament/{torneo_id}/season/{temporada_id}/top-players/overall") or {}
        top = data.get("topPlayers") or {}
        # el id del jugador viaja dentro de las estadísticas (`_jugador_id`) para pedir sus minutos después
        return {k: [(x["player"]["name"], {**(x.get("statistics") or {}), "_jugador_id": x["player"].get("id")}) for x in top.get(k, [])[:3]] for k in ("goals", "shotsOnTarget", "expectedGoals")}

    def jugador_temporada(self, jugador_id: int, torneo_id: int, temporada_id: int) -> dict[str, Any]:
        """Totales de la temporada de un jugador (trae los MINUTOS: con ellos salen goles y tiros a puerta por 90')."""
        return (self._get(f"/api/v1/player/{jugador_id}/unique-tournament/{torneo_id}/season/{temporada_id}/statistics/overall") or {}).get("statistics") or {}

    def h2h(self, custom_id: str | None, antes_de: datetime, n: int = 5) -> list[dict[str, Any]]:
        """Últimos `n` enfrentamientos terminados entre los dos equipos (sin amistosos), el más reciente primero."""
        if not custom_id:
            return []
        data = self._get(f"/api/v1/event/{custom_id}/h2h/events") or {}
        fin = [e for e in data.get("events", []) if (e.get("status") or {}).get("type") == "finished" and _ts(e["startTimestamp"]) < antes_de and "friendl" not in ((e.get("tournament") or {}).get("name", "")).lower() and "amistos" not in ((e.get("tournament") or {}).get("name", "")).lower()]
        fin.sort(key=lambda e: e["startTimestamp"], reverse=True)
        return [{"id": e["id"], "local_id": e["homeTeam"]["id"], "visita_id": e["awayTeam"]["id"], "goles_local": _goles(e.get("homeScore")), "goles_visita": _goles(e.get("awayScore")), "fecha": _ts(e["startTimestamp"]).date().isoformat()} for e in fin[:n]]

    def corners_totales(self, evento_id: int) -> float | None:
        par = self._estadisticas(evento_id).get(CLAVES["corners"])
        a, b = (_num(par[0]), _num(par[1])) if par else (None, None)
        return a + b if a is not None and b is not None else None
