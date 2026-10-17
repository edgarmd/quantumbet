"""Proveedor de la Fase 4: SofaScore (cifras, xG, goleadores, H2H) + FotMob (clima, bajas con motivo, árbitro) — ambos gratis y NO oficiales.

Regla del usuario: si un dato no existe en la fuente, «N/D»; nunca se estima ni se rellena. Una fuente que falla no tumba la
corrida: lo que dependía de ella queda en N/D y la razón va en `notas` (sección «Fuentes y datos faltantes» del markdown).
"""
from __future__ import annotations

import logging
from datetime import datetime, timezone

from ..estadisticas import ND, Contexto, EstadisticasEquipo, EstadisticasPartido, JugadorClave
from .fotmob import ContextoFotMob, FotMob
from .nombres import fold, puntaje
from .sofascore import Bajas, Evento, FormaEquipo, SofaScore
from .web import LectorWeb

log = logging.getLogger("fkg_scout.stats")
NOMBRE = "SofaScore + FotMob (gratis, no oficiales)"


def _equipo(f: FormaEquipo | None) -> EstadisticasEquipo:
    if not f or not f.n:
        return EstadisticasEquipo()
    c = f.con_dato
    nota = f"SofaScore · últimos {f.n} partidos (todas las competiciones) · con dato: xG {c.get('xg', 0)}/{f.n}, tiros {c.get('tiros', 0)}/{f.n}, córners {c.get('corners', 0)}/{f.n}, posesión {c.get('posesion', 0)}/{f.n}"
    def v(x):  # noqa: ANN001
        return ND if x is None else x
    return EstadisticasEquipo(
        partidos_completos_90d=f.completos_90d, partidos_analizados=f.n,
        goles_favor=v(f.goles_favor), goles_contra=v(f.goles_contra), tiros_totales=v(f.tiros), tiros_a_puerta=v(f.a_puerta),
        corners_favor=v(f.corners_favor), corners_contra=v(f.corners_contra), posesion=v(f.posesion), xg=v(f.xg), fuente=nota,
    )


def _unir_bajas(equipo: str, fuentes: list[tuple[str, list[tuple[str, str]]]]) -> list[JugadorClave]:
    """Une las listas de las fuentes sin repetir al mismo jugador (los nombres cambian de acento/orden entre fuentes)."""
    out: list[tuple[str, str, set[str]]] = []
    for fuente, lista in fuentes:
        for nombre, tipo in lista:
            previo = next((o for o in out if puntaje(nombre, o[0]) >= 0.6 or fold(nombre) == fold(o[0])), None)
            if previo:
                previo[2].add(fuente)
            else:
                out.append((nombre, tipo, {fuente}))
    return [JugadorClave(nombre=f"{n} · {equipo}", dato=t, fuente=" + ".join(sorted(fs))) for n, t, fs in out]


def _top(equipo: str, lista: list[tuple[str, dict]], clave: str, formato: str, xg_por_jugador: dict[str, float] | None = None) -> list[JugadorClave]:
    out: list[JugadorClave] = []
    for nombre, st in lista:
        pj = st.get("appearances")
        if st.get(clave) in (None, 0) or not pj:
            continue
        xg = (xg_por_jugador or {}).get(nombre)
        dato = formato.format(n=st[clave], pj=pj, por=st[clave] / pj) + (f", xG {xg:.1f}" if xg is not None else "")  # el xG solo si la fuente lo trae (no se rellena con 0)
        out.append(JugadorClave(nombre=f"{nombre} · {equipo}", dato=dato, fuente="SofaScore"))
    return out


MIN_MINUTOS_90 = 270  # los «por 90'» solo cuentan con ≥3 partidos de minutos: con menos, un gol en 40 minutos dispara la tasa


def _marcar_impacto(est: EstadisticasPartido) -> None:
    """Una baja pesa más si es de los máximos goleadores/tiradores a puerta de su equipo."""
    clave = [p.nombre.split(" · ")[0] for p in est.goleadores + est.rematadores]
    for b in est.bajas:
        if b.nombre != "Ninguna reportada" and any(puntaje(b.nombre.split(" · ")[0], k) >= 0.6 for k in clave):
            b.impacto = "jugador clave: entre los máximos goleadores/tiradores a puerta de su equipo"


def _xg(jug: dict) -> dict[str, float]:
    return {n: float(st["expectedGoals"]) for n, st in jug.get("expectedGoals", []) if st.get("expectedGoals") is not None}


class ProveedorWebGratis:
    nombre = NOMBRE

    def __init__(self, web: LectorWeb) -> None:
        self._ss = SofaScore(web)
        self._fm = FotMob(web)

    def obtener(self, home: str, away: str, competicion: str, fecha_iso: str) -> EstadisticasPartido:
        inicio = datetime.fromisoformat(fecha_iso.replace("Z", "+00:00"))
        if inicio.tzinfo is None:
            inicio = inicio.replace(tzinfo=timezone.utc)
        notas: list[str] = []
        ev: Evento | None = None
        forma_l = forma_v = None
        bajas_ss: Bajas | None = None
        jug_l: dict = {}
        jug_v: dict = {}
        try:
            ev = self._ss.encontrar_evento(home, away, inicio)
            if ev is None:
                notas.append("SofaScore: no encontré este partido (nombres o fecha no coinciden)")
            else:
                if self._ss.aviso:
                    notas.append(self._ss.aviso)
                ev = self._ss.detalle_evento(ev)
                forma_l, forma_v = self._ss.forma(ev.local_id, inicio), self._ss.forma(ev.visita_id, inicio)
                bajas_ss = self._ss.contexto(ev)
                jug_l, jug_v = self._ss.jugadores(ev.local_id, ev.torneo_id, ev.temporada_id), self._ss.jugadores(ev.visita_id, ev.torneo_id, ev.temporada_id)
        except Exception as e:  # una fuente que falla no tumba la corrida
            log.warning("SofaScore falló para %s vs %s: %s", home, away, e)
            notas.append(f"SofaScore falló ({type(e).__name__}: {str(e)[:120]}): lo que dependía de esta fuente queda en N/D")

        fm: ContextoFotMob | None = None
        try:
            pid = self._fm.encontrar_partido(home, away, inicio)
            if pid is None:
                notas.append("FotMob: no encontré este partido")
            else:
                fm = self._fm.contexto(pid)
                if fm is None:
                    notas.append("FotMob: no devolvió el detalle del partido")
        except Exception as e:
            log.warning("FotMob falló para %s vs %s: %s", home, away, e)
            notas.append(f"FotMob falló ({type(e).__name__}: {str(e)[:120]}): clima, árbitro y parte de las bajas quedan en N/D")

        local, visita = _equipo(forma_l), _equipo(forma_v)

        # jugadores clave (temporada del equipo en su torneo)
        goleadores = _top(home, jug_l.get("goals", []), "goals", "{n} goles en {pj} PJ", _xg(jug_l)) + _top(away, jug_v.get("goals", []), "goals", "{n} goles en {pj} PJ", _xg(jug_v))
        rematadores = _top(home, jug_l.get("shotsOnTarget", []), "shotsOnTarget", "{n} a puerta en {pj} PJ ({por:.1f} por partido)") + _top(away, jug_v.get("shotsOnTarget", []), "shotsOnTarget", "{n} a puerta en {pj} PJ ({por:.1f} por partido)")
        if not goleadores and fm:
            for equipo, g in ((home, fm.goleador_local), (away, fm.goleador_visita)):
                if g:
                    goleadores.append(JugadorClave(nombre=f"{g[0]} · {equipo}", dato=f"{g[1]} goles en {g[2]} PJ", fuente="FotMob"))

        # bajas: unión de las dos fuentes; vacío ≠ desconocido
        bajas: list[JugadorClave] = []
        if bajas_ss is not None or fm is not None:
            bajas = _unir_bajas(home, [("SofaScore", bajas_ss.local if bajas_ss else []), ("FotMob", fm.bajas_local if fm else [])]) + _unir_bajas(away, [("SofaScore", bajas_ss.visita if bajas_ss else []), ("FotMob", fm.bajas_visita if fm else [])])
            if not bajas:
                bajas = [JugadorClave(nombre="Ninguna reportada", dato="las fuentes no listan bajas", fuente=" + ".join(n for n, x in (("SofaScore", bajas_ss), ("FotMob", fm)) if x is not None))]

        confirmadas = bajas_ss.alineacion_confirmada if bajas_ss and bajas_ss.alineacion_confirmada is not None else (fm.alineacion_confirmada if fm else None)

        previstas = bajas_ss.alineacion_prevista if bajas_ss and bajas_ss.alineacion_prevista is not None else (fm.alineacion_prevista if fm else None)
        if bajas_ss and fm and bajas_ss.alineacion_prevista is False and fm.alineacion_prevista:
            previstas = True
        pos = lambda p, pts: ND if p is None else (f"{p}º ({pts})" if pts else f"{p}º")  # noqa: E731
        h2h = ND
        if bajas_ss and bajas_ss.h2h:
            h = bajas_ss.h2h
            h2h = f"{home} {h.get('homeWins', 0)} V · {h.get('draws', 0)} E · {away} {h.get('awayWins', 0)} V (SofaScore; la fuente no indica cuántos años abarca)"
        ctx = Contexto(
            jornada=f"Jornada {ev.ronda}" if ev and ev.ronda else None,
            posicion_local=pos(bajas_ss.posicion_local, bajas_ss.puntos_local) if bajas_ss else ND,
            posicion_visitante=pos(bajas_ss.posicion_visita, bajas_ss.puntos_visita) if bajas_ss else ND,
            descanso_local_dias=forma_l.descanso_dias if forma_l and forma_l.descanso_dias is not None else ND,
            descanso_visitante_dias=forma_v.descanso_dias if forma_v and forma_v.descanso_dias is not None else ND,
            h2h=h2h,
            h2h_total=sum(bajas_ss.h2h.values()) if bajas_ss and bajas_ss.h2h else None,
            clima=(fm.clima if fm and fm.clima else ND) + (" · FotMob" if fm and fm.clima else ""),
            arbitro=(f"{fm.arbitro}" + (f" ({fm.arbitro_stats})" if fm.arbitro_stats else "") + " · FotMob") if fm and fm.arbitro else (f"{ev.arbitro} · SofaScore" if ev and ev.arbitro else ND),
            sede=(fm.sede if fm and fm.sede else (f"{ev.sede}, {ev.ciudad}" if ev and ev.sede and ev.ciudad else (ev.sede if ev and ev.sede else ND))),
            fuente="SofaScore + FotMob",
        )
        notas.append("Córners generados por jugador: ninguna fuente gratuita lo publica (N/D, no se estima)")

        refs = {"inicio": inicio.isoformat()}
        if ev:
            refs.update({"ss_evento": ev.id, "ss_custom": ev.custom_id, "ss_local": ev.local_id, "ss_visita": ev.visita_id, "torneo": ev.torneo_id, "temporada": ev.temporada_id})
        est = EstadisticasPartido(local=local, visitante=visita, goleadores=goleadores, rematadores=rematadores, cornereros=[], bajas=bajas, alineaciones_confirmadas=confirmadas, alineaciones_previstas=previstas, contexto=ctx, notas=notas, refs=refs)
        _marcar_impacto(est)
        est.cobertura = _cobertura(est)
        return est

    def enriquecer(self, est: EstadisticasPartido, home: str, away: str) -> None:
        """Detalle extra SOLO de los partidos que entran a la jornada (cuesta ~15 llamadas): goles y tiros a puerta por 90' de los jugadores
        clave (con sus minutos) y los últimos 5 cruces con marcadores, goles y córners. Lo que no se pueda leer queda como estaba."""
        r = est.refs
        if not r.get("ss_evento"):
            return
        inicio = datetime.fromisoformat(r["inicio"])
        torneo, temp = r.get("torneo"), r.get("temporada")
        try:
            goleadores: list[JugadorClave] = []
            rematadores: list[JugadorClave] = []
            for equipo, eid in ((home, r["ss_local"]), (away, r["ss_visita"])):
                jug = self._ss.jugadores(eid, torneo, temp)
                xg = _xg(jug)
                cand: dict[int, str] = {}
                for cat in ("goals", "shotsOnTarget"):
                    for nombre, st in jug.get(cat, []):
                        if st.get("_jugador_id"):
                            cand[st["_jugador_id"]] = nombre
                g: list[tuple[float, str, int, int]] = []
                t: list[tuple[float, str, int, int]] = []
                for pid, nombre in cand.items():
                    st = self._ss.jugador_temporada(pid, torneo, temp)
                    mins = st.get("minutesPlayed")
                    if not mins or mins < MIN_MINUTOS_90:
                        continue
                    if st.get("goals"):
                        g.append((st["goals"] / mins * 90, nombre, int(st["goals"]), int(mins)))
                    if st.get("shotsOnTarget"):
                        t.append((st["shotsOnTarget"] / mins * 90, nombre, int(st["shotsOnTarget"]), int(mins)))
                for per90, nombre, n, mins in sorted(g, reverse=True)[:3]:
                    x = xg.get(nombre)
                    goleadores.append(JugadorClave(nombre=f"{nombre} · {equipo}", dato=f"{per90:.2f} goles/90' ({n} en {mins} min" + (f", xG {x:.1f}" if x is not None else "") + ")", fuente="SofaScore"))
                for per90, nombre, n, mins in sorted(t, reverse=True)[:3]:
                    rematadores.append(JugadorClave(nombre=f"{nombre} · {equipo}", dato=f"{per90:.2f} a puerta/90' ({n} en {mins} min)", fuente="SofaScore"))
            if goleadores:
                est.goleadores = goleadores
            if rematadores:
                est.rematadores = rematadores
            est.notas.append(f"Goles y tiros a puerta por 90': solo de jugadores con ≥{MIN_MINUTOS_90} minutos en la temporada del torneo")
            _marcar_impacto(est)
        except Exception as e:  # noqa: BLE001
            log.warning("por-90 falló para %s vs %s: %s", home, away, e)
            est.notas.append(f"No se pudieron calcular los por-90 ({type(e).__name__}); se dejan los totales de la temporada")
        try:
            lista = self._ss.h2h(r.get("ss_custom"), inicio, 5)
            medidos = [m for m in lista if m["goles_local"] is not None and m["goles_visita"] is not None]
            if medidos:
                w = d = l = 0
                marcadores, goles = [], []
                for m in medidos:
                    gh, ga = (m["goles_local"], m["goles_visita"]) if m["local_id"] == r["ss_local"] else (m["goles_visita"], m["goles_local"])
                    marcadores.append(f"{gh}-{ga}")
                    goles.append(gh + ga)
                    w, d, l = w + (gh > ga), d + (gh == ga), l + (gh < ga)
                corners = [c for c in (self._ss.corners_totales(m["id"]) for m in medidos) if c is not None]
                est.contexto.h2h = (
                    f"Últimos {len(medidos)} cruces (sin amistosos; SofaScore): {home} {w} V · {d} E · {away} {l} V; marcadores {home}-{away}: {', '.join(marcadores)}; "
                    f"promedio {sum(goles) / len(goles):.1f} goles" + (f" y {sum(corners) / len(corners):.1f} córners por partido ({len(corners)} con dato)" if corners else " (córners sin dato)")
                )
        except Exception as e:  # noqa: BLE001
            log.warning("H2H falló para %s vs %s: %s", home, away, e)
            est.notas.append(f"No se pudo leer el detalle de los últimos cruces ({type(e).__name__})")


def _cobertura(e: EstadisticasPartido) -> float:
    """Fracción de campos con dato real (no N/D). Informativa: el filtro de la Fase 2 corre antes y no la usa."""
    campos: list[bool] = []
    for t in (e.local, e.visitante):
        campos += [x != ND for x in (t.goles_favor, t.goles_contra, t.tiros_totales, t.tiros_a_puerta, t.corners_favor, t.corners_contra, t.posesion, t.xg)]
    c = e.contexto
    campos += [bool(e.goleadores), bool(e.rematadores), bool(e.bajas), e.alineaciones_confirmadas is not None]
    campos += [x != ND for x in (c.posicion_local, c.posicion_visitante, c.descanso_local_dias, c.descanso_visitante_dias, c.h2h, c.clima.replace(" · FotMob", ""), c.arbitro, c.sede)]
    return round(sum(campos) / len(campos), 2)
