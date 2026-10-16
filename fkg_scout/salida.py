"""Salida (Fase 5): markdown + JSON equivalente, con el formato exacto pedido por el usuario."""
from __future__ import annotations

import json
from dataclasses import asdict, dataclass, field
from datetime import datetime
from pathlib import Path
from typing import Any
from zoneinfo import ZoneInfo

from .casas import Match, MatchMarkets
from .estadisticas import EstadisticasPartido
from .filtro import ResultadoFiltro

CDMX = ZoneInfo("America/Mexico_City")


@dataclass
class PartidoProcesado:
    match: Match
    filtro: ResultadoFiltro
    mercados: MatchMarkets
    stats: EstadisticasPartido


@dataclass
class PartidoDescartado:
    match: Match
    motivo: str


@dataclass
class CorridaResultado:
    fecha: datetime
    ventana: str
    partidos_listados: int
    procesados: list[PartidoProcesado] = field(default_factory=list)
    descartados: list[PartidoDescartado] = field(default_factory=list)


def _hora_cdmx(dt_utc) -> str:
    if dt_utc is None:
        return "N/D"
    return dt_utc.astimezone(CDMX).strftime("%I:%M %p").lstrip("0") + " CDMX"


def _fmt(v: Any) -> str:
    if v is None:
        return "N/D"
    if isinstance(v, float):
        return f"{v:.1f}"
    return str(v)


def _bloque_mercados(mm: MatchMarkets) -> list[str]:
    lineas: list[str] = []
    por_sysname: dict[str, list] = {}
    for m in mm.markets:
        por_sysname.setdefault(m.sysname, []).append(m)
    if not mm.markets:
        lineas.append("* (sin mercados disponibles de ninguna fuente)")
        return lineas
    for sysname, items in por_sysname.items():
        caption = items[0].caption or sysname
        fuentes = {it.filter_alias for it in items if it.filter_alias} or {"?"}
        marcador = "" if mm.fuente == "novibet" else " [Playdoit]"
        lineas.append(f"* **{caption}**{marcador}:")
        for it in items:
            sels = " | ".join(f"{s.caption or s.code}: {s.odds_text or s.price}" for s in it.selections)
            linea = f"    * {it.group_caption + ' — ' if it.group_caption and it.group_caption != caption else ''}{sels}"
            lineas.append(linea)
        void = fuentes  # solo para que quede documentada la fuente de este bloque, sin ensuciar la salida
        del void
    return lineas


def render_markdown(resultado: CorridaResultado) -> str:
    out: list[str] = []
    out.append(f"# FKG Scout — corrida {resultado.fecha.astimezone(CDMX).strftime('%Y-%m-%d %H:%M')} CDMX")
    out.append("")
    out.append(f"* Ventana: **{resultado.ventana}**")
    out.append(f"* Partidos listados: **{resultado.partidos_listados}**")
    out.append(f"* Partidos procesados: **{len(resultado.procesados)}**")
    out.append(f"* Partidos descartados: **{len(resultado.descartados)}**")
    if resultado.descartados:
        out.append("")
        out.append("## No procesados (descartados por el filtro o fuera del tope)")
        for d in resultado.descartados:
            out.append(f"* {d.match.nombre} ({d.match.competition or 'N/D'}) — {d.motivo}")
    out.append("")
    out.append("---")

    for p in resultado.procesados:
        m, f, mm, st = p.match, p.filtro, p.mercados, p.stats
        pais_liga = f"{m.region or 'N/D'} - {m.competition or 'N/D'}"
        # La jornada de Novibet (tournamentRound) es dato de la fuente de cuotas: no hace falta proveedor de stats.
        jornada_txt = st.contexto.jornada or mm.tournament_round
        jornada = f", {jornada_txt}" if jornada_txt else ""
        out.append("")
        out.append(f"## {m.nombre} [{pais_liga}{jornada}] | Hora: {_hora_cdmx(m.start_utc)} | Clasificación filtro: {f.clasificacion}")
        out.append(f"> {f.motivo}")

        out.append("")
        out.append("### 1. DATOS DE EQUIPOS (últimos 10 partidos)")
        out.append(f"* Goles favor/contra por partido:")
        out.append(f"    * {m.home}: {_fmt(st.local.goles_favor)} favor / {_fmt(st.local.goles_contra)} en contra")
        out.append(f"    * {m.away}: {_fmt(st.visitante.goles_favor)} favor / {_fmt(st.visitante.goles_contra)} en contra")
        out.append("* Tiros totales y a puerta por partido:")
        out.append(f"    * {m.home}: {_fmt(st.local.tiros_totales)} tiros totales | {_fmt(st.local.tiros_a_puerta)} a puerta")
        out.append(f"    * {m.away}: {_fmt(st.visitante.tiros_totales)} tiros totales | {_fmt(st.visitante.tiros_a_puerta)} a puerta")
        out.append("* Córners favor/contra por partido:")
        out.append(f"    * {m.home}: {_fmt(st.local.corners_favor)} favor / {_fmt(st.local.corners_contra)} en contra")
        out.append(f"    * {m.away}: {_fmt(st.visitante.corners_favor)} favor / {_fmt(st.visitante.corners_contra)} en contra")
        out.append(f"* Posesión promedio: {m.home} {_fmt(st.local.posesion)} | {m.away} {_fmt(st.visitante.posesion)}")
        out.append(f"* xG promedio: {m.home} {_fmt(st.local.xg)} | {m.away} {_fmt(st.visitante.xg)}")

        out.append("")
        out.append("### 2. JUGADORES CLAVE")
        def _lista(titulo: str, items: list) -> None:
            out.append(f"* {titulo}: " + (", ".join(f"{j.nombre} ({j.dato})" for j in items) if items else "N/D"))
        _lista("Goleadores principales", st.goleadores)
        _lista("Rematadores principales (tiros a puerta/90')", st.rematadores)
        _lista("Córners generados", st.cornereros)
        _lista("Bajas confirmadas", st.bajas)
        out.append(f"* Alineaciones: {'confirmadas' if st.alineaciones_confirmadas else 'no publicadas aún' if st.alineaciones_confirmadas is False else 'N/D'}")

        out.append("")
        out.append("### 3. CONTEXTO DEL PARTIDO")
        out.append(f"* Importancia: posición {m.home} {_fmt(st.contexto.posicion_local)} | posición {m.away} {_fmt(st.contexto.posicion_visitante)} | {jornada_txt or 'N/D'}")
        out.append(f"* Descanso: {m.home} {_fmt(st.contexto.descanso_local_dias)} días | {m.away} {_fmt(st.contexto.descanso_visitante_dias)} días")
        out.append(f"* Historial (H2H): {st.contexto.h2h}")
        out.append(f"* Clima: {st.contexto.clima}")
        out.append(f"* Árbitro: {st.contexto.arbitro}")
        out.append(f"* Sede: {st.contexto.sede}")

        out.append("")
        out.append(f"### 4. MERCADOS Y CUOTAS")
        out.append(f"Fuente: {'Novibet' if mm.fuente == 'novibet' else 'Playdoit (respaldo)'} (capturado {datetime.now(CDMX).strftime('%H:%M')})")
        out.extend(_bloque_mercados(mm))

        out.append("")
        out.append("### Fuentes y datos faltantes")
        if st.contexto.fuente != "N/D":
            out.append(f"* Equipos/jugadores/contexto: {st.contexto.fuente} (gratis, no oficiales)" + (f" · cobertura de datos {st.cobertura * 100:.0f} %" if st.cobertura is not None else ""))
            for nombre, eq in ((m.home, st.local), (m.away, st.visitante)):
                if eq.fuente != "N/D":
                    out.append(f"    * {nombre}: {eq.fuente}")
        else:
            out.append("* Equipos/jugadores/contexto: sin proveedor de estadísticas configurado (FKG_STATS_PROVIDER=ninguno)")
        for nota in st.notas:
            out.append(f"* {nota}")
        out.append(f"* Mercados y cuotas: {mm.fuente}")

        out.append("")
        out.append("---")

    return "\n".join(out) + "\n"


def _to_jsonable(obj: Any) -> Any:
    """`match`/`mercados` son modelos Pydantic (casas.py), no dataclasses: `dataclasses.asdict` los
    deja intactos dentro de la estructura, así que json.dumps necesita este `default` para volverlos
    dict."""
    if isinstance(obj, datetime):
        return obj.isoformat()
    if hasattr(obj, "model_dump"):
        return obj.model_dump(mode="json")
    if hasattr(obj, "__dataclass_fields__"):
        return asdict(obj)
    raise TypeError(f"no sé serializar a JSON un {type(obj)!r}")


def render_json(resultado: CorridaResultado) -> str:
    payload = {
        "fecha": resultado.fecha.isoformat(),
        "ventana": resultado.ventana,
        "partidos_listados": resultado.partidos_listados,
        "procesados": [asdict(p) for p in resultado.procesados],
        "descartados": [asdict(d) for d in resultado.descartados],
    }
    return json.dumps(payload, ensure_ascii=False, indent=2, default=_to_jsonable)


def escribir_salida(resultado: CorridaResultado, salidas_dir: Path) -> tuple[Path, Path]:
    salidas_dir.mkdir(parents=True, exist_ok=True)
    stem = resultado.fecha.astimezone(CDMX).strftime("%Y-%m-%d_%H%M")
    md_path = salidas_dir / f"{stem}.md"
    json_path = salidas_dir / f"{stem}.json"
    md_path.write_text(render_markdown(resultado), encoding="utf-8")
    json_path.write_text(render_json(resultado), encoding="utf-8")
    return md_path, json_path
