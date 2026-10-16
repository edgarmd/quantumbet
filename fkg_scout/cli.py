"""CLI de FKG Scout.

  fkg-scout listar [--ventana hoy|12h|3h|manana|pasado]
  fkg-scout run [--ventana ...] [--max 15] [--partidos id1,id2] [--no-interactivo]
  fkg-scout refrescar-cuotas <archivo.json>

Solo lectura: todo pasa por ScoutClient (HTTP) contra el boundary de solo lectura de quantumbet
(`npm run scout:serve`). Este CLI no sabe abrir un navegador ni tocar un cupón.
"""
from __future__ import annotations

import json
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Optional

import typer
from rich.console import Console
from rich.table import Table

from .casas import Match, MatchMarkets, ScoutClient, ScoutServerError
from .config import get_settings, load_filtro_config
from .proveedores import crear_proveedor
from .filtro import ResultadoFiltro, clasificar
from .salida import CorridaResultado, PartidoDescartado, PartidoProcesado, escribir_salida

app = typer.Typer(add_completion=False, help="FKG Scout — recopilación de datos para apuestas de fútbol (solo lectura, nunca coloca).")
console = Console()

VENTANAS: dict[str, tuple[int, Optional[timedelta]]] = {
    "3h": (0, timedelta(hours=3)),
    "12h": (0, timedelta(hours=12)),
    "hoy": (0, None),
    "manana": (1, None),
    "mañana": (1, None),
    "pasado": (2, None),
    "pasado-manana": (2, None),
}
MENU_ORDEN = ["hoy", "12h", "3h", "manana", "pasado"]


def _resolver_ventana(nombre: str) -> tuple[int, Optional[timedelta]]:
    key = nombre.strip().lower()
    if key not in VENTANAS:
        raise typer.BadParameter(f"ventana desconocida: {nombre!r} (usa una de: {', '.join(MENU_ORDEN)})")
    return VENTANAS[key]


def _elegir_ventana_interactivo() -> str:
    console.print("\n[bold]¿Qué ventana quieres revisar?[/bold]")
    for i, v in enumerate(MENU_ORDEN, 1):
        console.print(f"  {i}. {v}")
    while True:
        resp = typer.prompt("Elige un número", default="1")
        if resp.strip().isdigit() and 1 <= int(resp) <= len(MENU_ORDEN):
            return MENU_ORDEN[int(resp) - 1]
        console.print("[red]opción inválida[/red]")


def _partidos_vigentes(matches: list[Match], cutoff: Optional[timedelta]) -> list[Match]:
    now = datetime.now(timezone.utc)
    limite = now + cutoff if cutoff else None
    out = []
    for m in matches:
        if m.start_utc is None or m.start_utc <= now:
            continue  # excluye partidos ya iniciados o sin hora
        if limite and m.start_utc > limite:
            continue
        out.append(m)
    return out


def _pool_candidatos(matches: list[Match]) -> list[Match]:
    """Los que Novibet mismo destaca (competition_ordering explícito) — ~20-30 partidos, igual que ve
    el usuario a mano en 'Populares Primero'. Si ninguno trae ordering explícito, usa todos (defensivo)."""
    destacados = [m for m in matches if m.competition_ordering is not None and m.competition_ordering < 32767]
    pool = destacados or matches
    return sorted(pool, key=lambda m: (m.competition_ordering if m.competition_ordering is not None else 999999, m.start_utc or datetime.max.replace(tzinfo=timezone.utc)))


def _tabla_clasificados(clasificados: list[tuple[Match, ResultadoFiltro]]) -> None:
    t = Table(title="Partidos clasificados (Fase 2)")
    t.add_column("#", justify="right")
    t.add_column("Partido")
    t.add_column("Liga")
    t.add_column("Score", justify="right")
    t.add_column("Clasificación")
    t.add_column("Motivo", overflow="fold")
    for i, (m, f) in enumerate(clasificados, 1):
        color = {"profundo": "green", "cautela": "yellow", "descartar": "red"}[f.clasificacion]
        t.add_row(str(i), m.nombre, f"{m.region or '?'} - {m.competition or '?'}", f"{f.score:.0f}", f"[{color}]{f.clasificacion}[/{color}]", f.motivo)
    console.print(t)


@app.command()
def listar(ventana: str = typer.Option("hoy", help=f"una de: {', '.join(MENU_ORDEN)}")) -> None:
    """Lista los partidos de la ventana, ordenados por popularidad real de Novibet."""
    dia, cutoff = _resolver_ventana(ventana)
    settings = get_settings()
    with ScoutClient(settings) as client:
        matches = client.partidos_novibet(dia)
    vigentes = _partidos_vigentes(matches, cutoff)
    pool = _pool_candidatos(vigentes)
    t = Table(title=f"Novibet — fútbol — ventana '{ventana}' ({len(vigentes)} partidos vigentes, {len(pool)} destacados por Novibet)")
    t.add_column("#", justify="right")
    t.add_column("Partido")
    t.add_column("Liga")
    t.add_column("Hora UTC")
    t.add_column("Ordering", justify="right")
    for i, m in enumerate(pool, 1):
        t.add_row(str(i), m.nombre, f"{m.region or '?'} - {m.competition or '?'}", str(m.start_utc), str(m.competition_ordering))
    console.print(t)


@app.command()
def run(
    ventana: Optional[str] = typer.Option(None, help=f"una de: {', '.join(MENU_ORDEN)}; si se omite, se pregunta"),
    max: int = typer.Option(None, help="máximo de partidos a procesar (default: config/filtro.yaml)"),
    partidos: Optional[str] = typer.Option(None, help="ids de eventId de Novibet separados por coma — se saltan el filtro y la selección interactiva"),
    no_interactivo: bool = typer.Option(False, "--no-interactivo", help="no preguntar nada; usa los defaults de config/filtro.yaml"),
) -> None:
    """Pipeline completo: lista → filtra (Fase 2) → tú eliges → mercados/cuotas (Fase 3) → salida (Fase 5)."""
    settings = get_settings()
    cfg = load_filtro_config(settings.filtro_path)
    if max is None:
        max = int(cfg.get("max_partidos_default", 15))

    if ventana is None:
        ventana = "hoy" if no_interactivo else _elegir_ventana_interactivo()
    dia, cutoff = _resolver_ventana(ventana)

    with ScoutClient(settings) as client:
        console.print(f"[dim]Consultando Novibet (ventana={ventana})…[/dim]")
        matches = client.partidos_novibet(dia)
        vigentes = _partidos_vigentes(matches, cutoff)
        pool = _pool_candidatos(vigentes)
        console.print(f"[dim]{len(vigentes)} partidos vigentes, {len(pool)} destacados por Novibet — clasificando (Fase 2)…[/dim]")

        stats_provider = crear_proveedor(settings, client)
        clasificados: list[tuple[Match, ResultadoFiltro, MatchMarkets]] = []
        for m in pool:
            try:
                mm = client.mercados_novibet(str(m.event_id))
            except ScoutServerError as e:
                console.print(f"[yellow]⚠ {m.nombre}: no se pudieron leer mercados ({e}) — se marca descartar[/yellow]")
                clasificados.append((m, ResultadoFiltro("descartar", 0.0, f"error al leer mercados: {e}"), MatchMarkets(fuente="novibet", event_id=str(m.event_id))))
                continue
            resultado = clasificar(m, mm, None, cfg)
            clasificados.append((m, resultado, mm))

        clasificados.sort(key=lambda t: t[1].score, reverse=True)
        _tabla_clasificados([(m, f) for m, f, _ in clasificados])

        if partidos:
            ids_elegidos = {s.strip() for s in partidos.split(",") if s.strip()}
        elif no_interactivo:
            elegibles = [c for c in clasificados if c[1].clasificacion in ("profundo", "cautela")][:max]
            ids_elegidos = {str(m.event_id) for m, _, _ in elegibles}
        else:
            default_n = [i + 1 for i, (_, f, _) in enumerate(clasificados) if f.clasificacion in ("profundo", "cautela")][:max]
            resp = typer.prompt(f"¿Cuáles proceso? (números separados por coma, 'todos', o enter para el default: {default_n})", default="")
            if not resp.strip():
                elegidos_idx = default_n
            elif resp.strip().lower() == "todos":
                elegidos_idx = list(range(1, len(clasificados) + 1))
            else:
                elegidos_idx = [int(x) for x in resp.split(",") if x.strip().isdigit()]
            ids_elegidos = {str(clasificados[i - 1][0].event_id) for i in elegidos_idx if 1 <= i <= len(clasificados)}

        procesados: list[PartidoProcesado] = []
        descartados: list[PartidoDescartado] = []
        for m, f, mm in clasificados:
            if str(m.event_id) in ids_elegidos:
                console.print(f"[dim]Mercados completos + estadísticas: {m.nombre}…[/dim]")
                st = stats_provider.obtener(m.home, m.away, m.competition or "", (m.start_utc or datetime.now(timezone.utc)).isoformat())
                procesados.append(PartidoProcesado(match=m, filtro=f, mercados=mm, stats=st))
            else:
                # un partido que el filtro SÍ aprobó pero quedó fuera del tope no está "descartado": se dice
                motivo = f.motivo if f.clasificacion == "descartar" else f"no procesado: fuera del tope de {max} partidos ({f.clasificacion}) — {f.motivo}"
                descartados.append(PartidoDescartado(match=m, motivo=motivo))

        # ids pedidos explícitamente que no estaban en el pool de destacados (fuera del filtro a propósito)
        ids_ya = {p.match.event_id for p in procesados}
        faltantes = [i for i in ids_elegidos if i not in ids_ya]
        for eid in faltantes:
            m = next((x for x in vigentes if str(x.event_id) == eid), None)
            if not m:
                console.print(f"[red]eventId {eid} no está en la ventana '{ventana}' — se ignora[/red]")
                continue
            mm = client.mercados_novibet(eid)
            st = stats_provider.obtener(m.home, m.away, m.competition or "", (m.start_utc or datetime.now(timezone.utc)).isoformat())
            procesados.append(PartidoProcesado(match=m, filtro=ResultadoFiltro("profundo", 100.0, "elegido explícitamente por --partidos, fuera del filtro"), mercados=mm, stats=st))

    resultado = CorridaResultado(fecha=datetime.now(timezone.utc), ventana=ventana, partidos_listados=len(vigentes), procesados=procesados, descartados=descartados)
    md_path, json_path = escribir_salida(resultado, settings.salidas_dir)
    console.print(f"\n[green]Listo.[/green] {len(procesados)} procesados, {len(descartados)} descartados.")
    console.print(f"  Markdown: {md_path}")
    console.print(f"  JSON:     {json_path}")


@app.command("refrescar-cuotas")
def refrescar_cuotas(archivo: Path = typer.Argument(..., help="el .json de una corrida previa (salidas/AAAA-MM-DD_HHMM.json)")) -> None:
    """Vuelve a leer solo las cuotas de los partidos ya procesados en `archivo` (para correr cerca de la hora del partido)."""
    settings = get_settings()
    data = json.loads(archivo.read_text(encoding="utf-8"))
    with ScoutClient(settings) as client:
        procesados: list[PartidoProcesado] = []
        for p in data["procesados"]:
            m = Match.model_validate(p["match"])
            f = ResultadoFiltro(**p["filtro"])
            st_dict = p["stats"]
            from .estadisticas import Contexto, EstadisticasEquipo, EstadisticasPartido, JugadorClave

            st = EstadisticasPartido(
                local=EstadisticasEquipo(**st_dict["local"]),
                visitante=EstadisticasEquipo(**st_dict["visitante"]),
                goleadores=[JugadorClave(**j) for j in st_dict.get("goleadores", [])],
                rematadores=[JugadorClave(**j) for j in st_dict.get("rematadores", [])],
                cornereros=[JugadorClave(**j) for j in st_dict.get("cornereros", [])],
                bajas=[JugadorClave(**j) for j in st_dict.get("bajas", [])],
                alineaciones_confirmadas=st_dict.get("alineaciones_confirmadas"),
                contexto=Contexto(**st_dict["contexto"]),
                cobertura=st_dict.get("cobertura"),
                notas=st_dict.get("notas", []),
            )
            console.print(f"[dim]Refrescando cuotas: {m.nombre}…[/dim]")
            mm = client.mercados_novibet(str(m.event_id))
            procesados.append(PartidoProcesado(match=m, filtro=f, mercados=mm, stats=st))
        descartados = [PartidoDescartado(match=Match.model_validate(d["match"]), motivo=d["motivo"]) for d in data.get("descartados", [])]

    resultado = CorridaResultado(fecha=datetime.now(timezone.utc), ventana=data["ventana"] + " (refrescado)", partidos_listados=data["partidos_listados"], procesados=procesados, descartados=descartados)
    md_path, json_path = escribir_salida(resultado, settings.salidas_dir)
    console.print(f"[green]Cuotas refrescadas.[/green]\n  Markdown: {md_path}\n  JSON:     {json_path}")


if __name__ == "__main__":
    app()
