"""FotMob (fuente NO oficial, gratis) — contexto del partido: clima, bajas con motivo, alineación, árbitro y goleadores.

Medido en docs/jornada.md §12: para un partido que aún no se juega trae el pronóstico del clima, la lista de bajas con motivo
(lesión / suspensión) —más completa que la de SofaScore en la HNL—, la alineación prevista, el árbitro con su promedio de
tarjetas y penales, y el máximo goleador de cada equipo. No trae xG en partidos de ligas menores, por eso las cifras salen de
SofaScore. Todo se pide por el lector web del scout-server (el sitio solo responde a un navegador real).
"""
from __future__ import annotations

from dataclasses import dataclass, field
from datetime import date, datetime, timedelta, timezone
from typing import Any

from .nombres import puntaje
from .web import LectorWeb

SITIO = "fotmob"
ZONA = "America/Mexico_City"
_TIPO = {"injury": "lesión", "suspension": "suspensión", "doubtful": "duda", "illness": "enfermedad", "international": "selección", "other": "baja"}
_VIENTO = {"N": "N", "NNE": "NNE", "NE": "NE", "ENE": "ENE", "E": "E", "ESE": "ESE", "SE": "SE", "SSE": "SSE", "S": "S", "SSW": "SSO", "SW": "SO", "WSW": "OSO", "W": "O", "WNW": "ONO", "NW": "NO", "NNW": "NNO"}


@dataclass
class ContextoFotMob:
    bajas_local: list[tuple[str, str]] = field(default_factory=list)
    bajas_visita: list[tuple[str, str]] = field(default_factory=list)
    alineacion_confirmada: bool | None = None
    alineacion_prevista: bool | None = None
    clima: str | None = None
    arbitro: str | None = None
    arbitro_stats: str | None = None
    sede: str | None = None
    goleador_local: tuple[str, int, int] | None = None  # (nombre, goles, partidos)
    goleador_visita: tuple[str, int, int] | None = None


class FotMob:
    def __init__(self, web: LectorWeb) -> None:
        self._web = web
        self._dias: dict[str, list[dict[str, Any]]] = {}

    def _get(self, ruta: str) -> Any | None:
        estado, data = self._web(SITIO, ruta)
        return data if estado == 200 else None

    def _partidos_del_dia(self, dia: date) -> list[dict[str, Any]]:
        clave = dia.strftime("%Y%m%d")
        if clave not in self._dias:
            data = self._get(f"/api/data/matches?date={clave}&timezone={ZONA}") or {}
            self._dias[clave] = [m for lg in data.get("leagues", []) for m in lg.get("matches", [])]
        return self._dias[clave]

    def encontrar_partido(self, local: str, visita: str, inicio: datetime, tolerancia_h: float = 8) -> int | None:
        """El partido del día cuyos DOS equipos coinciden con los nombres escritos y cuya hora cae cerca de la dada."""
        dias = {(inicio + timedelta(hours=h)).date() for h in (-12, 0, 12)}  # la fecha local puede caer en otro día
        mejor: tuple[float, int] | None = None
        for dia in sorted(dias):
            for m in self._partidos_del_dia(dia):
                utc = (m.get("status") or {}).get("utcTime")
                if not utc:
                    continue
                hora = datetime.fromisoformat(utc.replace("Z", "+00:00"))
                if abs(hora - inicio) > timedelta(hours=tolerancia_h):
                    continue
                s = puntaje(local, m["home"]["name"]) * puntaje(visita, m["away"]["name"])
                if s >= 0.25 and (mejor is None or s > mejor[0]):
                    mejor = (s, int(m["id"]))
        return mejor[1] if mejor else None

    def contexto(self, partido_id: int) -> ContextoFotMob | None:
        d = self._get(f"/api/data/matchDetails?matchId={partido_id}")
        if not d:
            return None
        c = d.get("content") or {}
        out = ContextoFotMob()
        ln = c.get("lineup") or {}
        for lado, destino in (("homeTeam", out.bajas_local), ("awayTeam", out.bajas_visita)):
            for p in (ln.get(lado) or {}).get("unavailable", []):
                tipo = (p.get("unavailability") or {}).get("type")
                destino.append((p.get("name", "?"), _TIPO.get(str(tipo), str(tipo or "baja"))))
        if ln:
            out.alineacion_prevista = all(len((ln.get(l) or {}).get("starters", [])) >= 11 for l in ("homeTeam", "awayTeam"))
        if ln.get("lineupType"):
            out.alineacion_confirmada = str(ln["lineupType"]).lower() in ("lineup", "confirmed")
        w = c.get("weather") or {}
        if w.get("temperature") is not None:
            partes = [f"{w['temperature']} °C"]
            if w.get("description"):
                partes.append(str(w["description"]).lower())
            if w.get("windSpeed") is not None:
                partes.append(f"viento {w['windSpeed']} km/h {_VIENTO.get(w.get('windDirectionCardinal', ''), w.get('windDirectionCardinal', '')).strip()}".strip())
            if w.get("precipChance") is not None:
                partes.append(f"prob. de lluvia {w['precipChance']} %")
            if w.get("relativeHumidity") is not None:
                partes.append(f"humedad {w['relativeHumidity']} %")
            out.clima = ", ".join(partes) + (" (pronóstico)" if w.get("apiUsed") == "forecast" else "")
        mf = c.get("matchFacts") or {}
        ib = mf.get("infoBox") or {}
        ref = ib.get("Referee") or {}
        out.arbitro = ref.get("text")
        stats = {s.get("type"): s for s in ref.get("stats", [])}
        if stats:
            partes = []
            if "matches" in stats:
                partes.append(f"{stats['matches']['value']} partidos")
            if "yellowCards" in stats:
                partes.append(f"{stats['yellowCards']['value']} amarillas/partido")
            if "redCards" in stats:
                partes.append(f"{stats['redCards']['value']} rojas")
            if "penalties" in stats:
                partes.append(f"{stats['penalties']['value']} penales")
            out.arbitro_stats = ", ".join(partes) or None
        out.sede = (ib.get("Stadium") or {}).get("name")
        ts = mf.get("topScorers") or {}
        for lado, attr in (("homePlayer", "goleador_local"), ("awayPlayer", "goleador_visita")):
            p = ts.get(lado) or {}
            st = p.get("stats") or {}
            if p.get("fullName") and st.get("goals") is not None:
                setattr(out, attr, (p["fullName"], int(st["goals"]), int(st.get("gamesPlayed") or 0)))
        return out
