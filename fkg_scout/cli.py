"""CLI de FKG Scout.

  fkg-scout listar [--ventana hoy|12h|3h|manana|pasado]
  fkg-scout run [--ventana ...] [--max 15] [--partidos id1,id2] [--no-interactivo]
  fkg-scout refrescar-cuotas <archivo.json>

Solo lectura: todo pasa por ScoutClient (HTTP) contra el boundary de solo lectura de quantumbet
(`npm run scout:serve`). Este CLI no sabe abrir un navegador ni tocar un cupón.
"""
from __future__ import annotations

import json
import unicodedata
from concurrent.futures import ThreadPoolExecutor, as_completed
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Optional

import typer
from rich.console import Console
from rich.table import Table

from .casas import Match, MatchMarkets, ScoutClient, ScoutServerError
from .config import get_settings, load_filtro_config
from .proveedores import crear_proveedor
from .criterios import NIVELES, Evaluacion, evaluacion_cortada, evaluar, evaluar_mercados, sin_mercados_minimos
from .estadisticas import EstadisticasPartido
from .filtro import ResultadoFiltro, _descarte_por_patron, nivel_de_liga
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


@app.command()
def listar(ventana: str = typer.Option("hoy", help=f"una de: {', '.join(MENU_ORDEN)}")) -> None:
    """Lista los partidos de la ventana, ordenados por popularidad real de Novibet."""
    dia, cutoff = _resolver_ventana(ventana)
    settings = get_settings()
    with ScoutClient(settings) as client:
        matches = client.partidos_novibet(dia)
    vigentes = _partidos_vigentes(matches, cutoff)
    pool, _ = _candidatos(vigentes, load_filtro_config(settings.filtro_path), "destacados", 10**6)  # sin los excluidos por patrón (femenil, juveniles, virtuales SRL…)
    t = Table(title=f"Novibet — fútbol — ventana '{ventana}' ({len(vigentes)} partidos vigentes, {len(pool)} destacados por Novibet)")
    t.add_column("#", justify="right")
    t.add_column("Partido")
    t.add_column("Liga")
    t.add_column("Hora UTC")
    t.add_column("Ordering", justify="right")
    for i, m in enumerate(pool, 1):
        t.add_row(str(i), m.nombre, f"{m.region or '?'} - {m.competition or '?'}", str(m.start_utc), str(m.competition_ordering))
    console.print(t)


@dataclass
class Evaluado:
    """Un partido ya medido contra los 6 criterios: lo que se leyó de Novibet y de las fuentes de estadísticas, y el veredicto."""

    match: Match
    mercados: MatchMarkets
    stats: EstadisticasPartido
    evaluacion: Evaluacion


def _fold(t: str | None) -> str:
    return unicodedata.normalize("NFD", t or "").encode("ascii", "ignore").decode().lower().strip()


def _solo_principales(pool: list[Match], principales: tuple[list[Match], list[tuple[str | None, str]]]) -> list[Match]:
    """Los de la ventana que Novibet tiene como principales: los del carrusel «Partidos Populares de Fútbol» (en su orden) y luego
    los de sus «Competiciones populares» (Liga MX, Champions, Premier…), por hora."""
    populares, comps = principales
    orden = {p.event_id: i for i, p in enumerate(populares)}
    ligas = {(_fold(r), _fold(c)) for r, c in comps}
    elegidos = [m for m in pool if m.event_id in orden or (_fold(m.region), _fold(m.competition)) in ligas]
    fin = datetime.max.replace(tzinfo=timezone.utc)
    return sorted(elegidos, key=lambda m: (orden.get(m.event_id, 10**6), m.start_utc or fin))


def _candidatos(vigentes: list[Match], cfg: dict, modo: str, max_evaluar: int, principales: tuple[list[Match], list[tuple[str | None, str]]] | None = None) -> tuple[list[Match], list[tuple[Match, str]]]:
    """(a evaluar, excluidos por patrón). Los excluidos (femenil, juveniles, amateur…) no gastan ninguna llamada."""
    excluidos: list[tuple[Match, str]] = []
    pool: list[Match] = []
    for m in vigentes:
        patron = _descarte_por_patron(f"{m.region or ''} {m.competition or ''} {m.home} {m.away}", cfg)  # también equipos: «(SRL)», «Sub 19»…
        if patron:
            excluidos.append((m, f'excluido por patrón de liga: "{patron}"'))
        else:
            pool.append(m)
    if modo == "principales" and principales is not None:
        pool = _solo_principales(pool, principales)
    elif modo == "destacados":
        pool = _pool_candidatos(pool)
    else:  # todos, por popularidad nativa de Novibet y luego por hora
        pool = sorted(pool, key=lambda m: (m.competition_ordering if m.competition_ordering is not None else 999999, m.start_utc or datetime.max.replace(tzinfo=timezone.utc)))
    return pool[:max_evaluar], excluidos


def _evaluar_uno(client: ScoutClient, proveedor, m: Match, cfg_criterios: dict) -> Evaluado:
    """Mercados de Novibet → (si hay goles o córners) estadísticas → los 6 criterios. Un fallo no tumba la corrida."""
    try:
        mm = client.mercados_novibet(str(m.event_id))
    except ScoutServerError as e:
        vacio = MatchMarkets(fuente="novibet", event_id=str(m.event_id))
        return Evaluado(m, vacio, EstadisticasPartido(), evaluacion_cortada(vacio, cfg_criterios, f"error al leer mercados: {e}"))
    _, tiene = evaluar_mercados(mm, cfg_criterios)
    if sin_mercados_minimos(tiene):
        return Evaluado(m, mm, EstadisticasPartido(), evaluacion_cortada(mm, cfg_criterios, "Novibet no ofrece mercados de goles ni de córners: no se piden estadísticas"))
    inicio = (m.start_utc or datetime.now(timezone.utc)).isoformat()
    try:
        st = proveedor.obtener(m.home, m.away, m.competition or "", inicio)
    except Exception as e:  # noqa: BLE001 — una fuente rota no debe parar la jornada
        st = EstadisticasPartido(notas=[f"el proveedor de estadísticas falló ({type(e).__name__}: {str(e)[:120]})"])
    return Evaluado(m, mm, st, evaluar(m.home, m.away, mm, st, cfg_criterios, m.competition or ""))


def _evaluar_todos(client: ScoutClient, proveedor, candidatos: list[Match], cfg_criterios: dict, hilos: int = 3) -> list[Evaluado]:
    """Evalúa en paralelo (el servidor atiende una petición a la vez POR SITIO, así que Novibet, SofaScore y FotMob avanzan a la vez)."""
    resultados: dict[int, Evaluado] = {}
    hecho = 0
    with ThreadPoolExecutor(max_workers=hilos) as ex:
        futuros = {ex.submit(_evaluar_uno, client, proveedor, m, cfg_criterios): i for i, m in enumerate(candidatos)}
        for f in as_completed(futuros):
            i = futuros[f]
            resultados[i] = f.result()
            hecho += 1
            e = resultados[i]
            console.print(f"[dim]{hecho}/{len(candidatos)} · {e.match.nombre}: {e.evaluacion.resumen}[/dim]")
    return [resultados[i] for i in range(len(candidatos))]


def _orden_seleccion(e: Evaluado, cfg: dict) -> tuple:
    _, pts_liga = nivel_de_liga(e.match.region or "", e.match.competition or "", e.match.competition_ordering, cfg)
    return (-e.evaluacion.puntaje, -pts_liga, e.match.competition_ordering if e.match.competition_ordering is not None else 999999, e.match.start_utc or datetime.max.replace(tzinfo=timezone.utc))


def _tabla_evaluados(evaluados: list[Evaluado]) -> None:
    t = Table(title="Partidos evaluados con tus 6 criterios")
    t.add_column("#", justify="right")
    t.add_column("Partido")
    t.add_column("Liga")
    t.add_column("Criterios", justify="right")
    t.add_column("Nivel")
    t.add_column("Motivo", overflow="fold")
    for i, e in enumerate(evaluados, 1):
        color = {"profundo": "green", "cautela": "yellow", "descartar": "red"}[e.evaluacion.nivel]
        t.add_row(str(i), e.match.nombre, f"{e.match.region or '?'} - {e.match.competition or '?'}", e.evaluacion.resumen, f"[{color}]{NIVELES[e.evaluacion.nivel][2].title() if e.evaluacion.nivel != 'descartar' else 'descartar'}[/{color}]", e.evaluacion.porque())
    console.print(t)


@app.command()
def run(
    ventana: Optional[str] = typer.Option(None, help=f"una de: {', '.join(MENU_ORDEN)}; si se omite, se pregunta"),
    max: int = typer.Option(None, help="máximo de partidos a procesar a fondo (default: config/filtro.yaml)"),
    partidos: Optional[str] = typer.Option(None, help="ids de eventId de Novibet separados por coma — se evalúan y se procesan aunque no pasen el filtro"),
    no_interactivo: bool = typer.Option(False, "--no-interactivo", help="no preguntar nada; entran los Nivel 1 y Nivel 2 por puntaje, hasta el máximo"),
    pool: Optional[str] = typer.Option(None, help="principales | todos | destacados — qué partidos evaluar (default: config/filtro.yaml)"),
    mercados: Optional[str] = typer.Option(None, help="relevantes | todos — qué mercados de Novibet salen en la sección 4 (default: config/filtro.yaml)"),
    max_evaluar: int = typer.Option(None, help="tope de partidos a evaluar (default: config/filtro.yaml)"),
) -> None:
    """Pipeline: lista → evalúa CADA partido con tus 6 criterios (mercados + estadísticas reales) → Nivel 1/2/descartar → procesa a fondo → salida."""
    settings = get_settings()
    cfg = load_filtro_config(settings.filtro_path)
    ccfg = cfg.get("criterios", {})
    if max is None:
        max = int(cfg.get("max_partidos_default", 15))
    modo = (pool or cfg.get("pool", {}).get("modo", "todos")).lower()
    if modo not in ("principales", "todos", "destacados"):
        raise typer.BadParameter("--pool: principales | todos | destacados")
    tope_eval = int(max_evaluar if max_evaluar is not None else cfg.get("pool", {}).get("max_evaluar", 60))

    if ventana is None:
        ventana = "hoy" if no_interactivo else _elegir_ventana_interactivo()
    dia, cutoff = _resolver_ventana(ventana)

    with ScoutClient(settings) as client:
        console.print(f"[dim]Consultando Novibet (ventana={ventana})…[/dim]")
        matches = client.partidos_novibet(dia)
        vigentes = _partidos_vigentes(matches, cutoff)
        proveedor = crear_proveedor(settings, client)
        principales = None
        if modo == "principales":
            # los principales de Novibet DEFINEN de qué partidos se piden estadísticas: se salta el paso de seleccionar con los
            # 6 criterios entre decenas de partidos (los criterios se siguen calculando, como información, con los mismos datos)
            try:
                principales = client.principales_novibet()
            except ScoutServerError as e:
                console.print(f"[yellow]No pude leer los partidos principales de Novibet ({e}); uso pool=todos.[/yellow]")
                modo = "todos"
        candidatos, excluidos = _candidatos(vigentes, cfg, modo, tope_eval, principales)
        if modo == "principales" and not candidatos:
            console.print(f"[yellow]Novibet no tiene partidos principales en la ventana '{ventana}'; uso pool=todos con tus 6 criterios.[/yellow]")
            modo = "todos"
            candidatos, excluidos = _candidatos(vigentes, cfg, modo, tope_eval)
        if modo == "principales":
            candidatos = candidatos[:max]
            console.print(f"[dim]{len(vigentes)} partidos vigentes; {len(excluidos)} excluidos por patrón; {len(candidatos)} principales de Novibet (sin el paso de selección: entran todos, hasta {max})…[/dim]")
        else:
            console.print(f"[dim]{len(vigentes)} partidos vigentes; {len(excluidos)} excluidos por patrón; evalúo {len(candidatos)} con tus 6 criterios (pool={modo}, tope {tope_eval})…[/dim]")
        evaluados = _evaluar_todos(client, proveedor, candidatos, ccfg)
        evaluados.sort(key=lambda e: _orden_seleccion(e, cfg))
        _tabla_evaluados(evaluados)

        # ids pedidos explícitamente que no entraron al pool: se evalúan igual (se procesan aunque no pasen el filtro)
        pedidos = {s.strip() for s in partidos.split(",") if s.strip()} if partidos else set()
        ya = {str(e.match.event_id) for e in evaluados}
        for eid in sorted(pedidos - ya):
            m = next((x for x in vigentes if str(x.event_id) == eid), None)
            if not m:
                console.print(f"[red]eventId {eid} no está en la ventana '{ventana}' — se ignora[/red]")
                continue
            evaluados.append(_evaluar_uno(client, proveedor, m, ccfg))

        if modo == "principales":  # entran todos los principales con mercados de goles o córners (los criterios solo informan)
            elegibles = [e for e in evaluados if not e.evaluacion.corte]
        else:
            elegibles = [e for e in evaluados if e.evaluacion.nivel in ("profundo", "cautela")]
        if pedidos:
            elegidos = [e for e in evaluados if str(e.match.event_id) in pedidos]
        elif no_interactivo:
            elegidos = elegibles[:max]
        else:
            default_n = [i + 1 for i, e in enumerate(evaluados) if e in elegibles][:max]
            resp = typer.prompt(f"¿Cuáles proceso a fondo? (números separados por coma, 'todos', o enter para el default: {default_n})", default="")
            if not resp.strip():
                idx = default_n
            elif resp.strip().lower() == "todos":
                idx = list(range(1, len(evaluados) + 1))
            else:
                idx = [int(x) for x in resp.split(",") if x.strip().isdigit()]
            elegidos = [evaluados[i - 1] for i in idx if 1 <= i <= len(evaluados)]

        # detalle extra SOLO de los que entran a la jornada (goles y tiros a puerta por 90', últimos cruces con marcadores).
        # Va DENTRO del `with`: el proveedor pide por el mismo cliente HTTP, que se cierra al salir del bloque.
        if elegidos and hasattr(proveedor, "enriquecer"):
            console.print(f"[dim]Detalle de jugadores y cruces de {len(elegidos)} partidos…[/dim]")
            with ThreadPoolExecutor(max_workers=3) as ex:
                list(ex.map(lambda e: proveedor.enriquecer(e.stats, e.match.home, e.match.away), elegidos))

    elegidos_ids = {str(e.match.event_id) for e in elegidos}
    procesados: list[PartidoProcesado] = []
    descartados: list[PartidoDescartado] = [PartidoDescartado(match=m, motivo=motivo) for m, motivo in excluidos]
    for e in evaluados:
        ev = e.evaluacion
        if str(e.match.event_id) in elegidos_ids:
            expl = f" (elegido con --partidos aunque es {NIVELES[ev.nivel][2].lower()})" if pedidos and ev.nivel == "descartar" else ""
            if modo == "principales" and not pedidos:
                expl = " (entra por ser partido principal de Novibet; los criterios son informativos)"
            filtro = ResultadoFiltro(ev.nivel, float(ev.puntaje), f"criterios {ev.resumen} — {ev.porque()}{expl}")
            procesados.append(PartidoProcesado(match=e.match, filtro=filtro, mercados=e.mercados, stats=e.stats, criterios=ev))
        elif ev.nivel == "descartar":
            descartados.append(PartidoDescartado(match=e.match, motivo=ev.porque(), criterios=ev))
        else:
            descartados.append(PartidoDescartado(match=e.match, motivo=f"no procesado: fuera del tope de {max} partidos ({NIVELES[ev.nivel][2].lower()}) — {ev.porque()}", criterios=ev))

    resultado = CorridaResultado(fecha=datetime.now(timezone.utc), ventana=ventana, partidos_listados=len(vigentes), procesados=procesados, descartados=descartados)
    cfg_salida = {**cfg.get("salida", {}), **({"mercados": mercados} if mercados else {})}
    md_path, json_path = escribir_salida(resultado, settings.salidas_dir, cfg_salida)
    n1 = sum(1 for e in evaluados if e.evaluacion.nivel == "profundo")
    n2 = sum(1 for e in evaluados if e.evaluacion.nivel == "cautela")
    console.print(f"\n[green]Listo.[/green] Evaluados {len(evaluados)}: 🟢 Nivel 1 {n1} · 🟡 Nivel 2 {n2} · 🔴 descartados {len(evaluados) - n1 - n2}. Procesados a fondo: {len(procesados)}.")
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
                alineaciones_previstas=st_dict.get("alineaciones_previstas"),
                notas=st_dict.get("notas", []),
            )
            console.print(f"[dim]Refrescando cuotas: {m.nombre}…[/dim]")
            mm = client.mercados_novibet(str(m.event_id))
            procesados.append(PartidoProcesado(match=m, filtro=f, mercados=mm, stats=st, criterios=Evaluacion.desde_dict(p.get("criterios"))))
        descartados = [PartidoDescartado(match=Match.model_validate(d["match"]), motivo=d["motivo"], criterios=Evaluacion.desde_dict(d.get("criterios"))) for d in data.get("descartados", [])]

    resultado = CorridaResultado(fecha=datetime.now(timezone.utc), ventana=data["ventana"] + " (refrescado)", partidos_listados=data["partidos_listados"], procesados=procesados, descartados=descartados)
    md_path, json_path = escribir_salida(resultado, settings.salidas_dir, load_filtro_config(settings.filtro_path).get("salida"))
    console.print(f"[green]Cuotas refrescadas.[/green]\n  Markdown: {md_path}\n  JSON:     {json_path}")


if __name__ == "__main__":
    app()
