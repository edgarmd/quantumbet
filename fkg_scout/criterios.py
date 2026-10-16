"""Los 6 criterios del filtro del usuario (su prompt de «análisis profundo»), aplicados con datos reales y de forma determinista.

Cada criterio es ✅/❌ y trae una nota con lo que se midió. Veredicto por número de ✅ (umbrales editables en config/filtro.yaml):
  ≥ 5 → 🟢 Nivel 1 «VALE LA PENA ANALIZAR EN PROFUNDIDAD»
  3-4 → 🟡 Nivel 2 «ANALIZAR CON CAUTELA»
  ≤ 2 → 🔴 «DESCARTAR»

Las preguntas de cada criterio que ningún dato permite responder (estilo «claro y consistente», certeza de alineación >80 %, contexto
«comparable» del H2H, derbi, viaje) NO se inventan: se marcan «no medible» y no cuentan a favor ni en contra. Lo demás usa las
mismas cifras que el markdown (SofaScore + FotMob para equipos/contexto, Novibet para mercados). Documentación: docs/jornada.md §13.
"""
from __future__ import annotations

import re
from dataclasses import dataclass, field
from typing import Any

from .casas import Market, MatchMarkets
from .estadisticas import ND, EstadisticasPartido
from .proveedores.nombres import puntaje as _parecido

NIVELES = {"profundo": ("🟢", "Nivel 1", "VALE LA PENA ANALIZAR EN PROFUNDIDAD", "✅"), "cautela": ("🟡", "Nivel 2", "ANALIZAR CON CAUTELA", "⚠️"), "descartar": ("🔴", "Nivel 3", "DESCARTAR", "❌")}
NOMBRES = ["Cobertura estadística", "Estabilidad de alineación", "Estilo definido", "Historial", "Mercados", "Factores externos"]


@dataclass
class Criterio:
    nombre: str
    cumple: bool
    nota: str
    # preguntas del criterio: (pregunta, True/False/None) — None = no medible con los datos disponibles
    preguntas: list[tuple[str, bool | None]] = field(default_factory=list)


@dataclass
class Evaluacion:
    criterios: list[Criterio] = field(default_factory=list)
    puntaje: int = 0
    total: int = 6
    nivel: str = "descartar"  # profundo | cautela | descartar
    veredicto: str = ""
    # si no se llegó a evaluar todo (p. ej. sin mercados de goles/córners no se piden estadísticas), por qué
    corte: str | None = None

    @property
    def marca(self) -> str:
        return NIVELES[self.nivel][3]

    @property
    def resumen(self) -> str:
        return f"{self.puntaje}/{self.total} {self.marca}"

    def porque(self) -> str:
        """«¿Por qué superó el filtro?» en una línea: qué cumple y qué no."""
        if self.corte:
            return self.corte
        si = [c.nombre.lower() for c in self.criterios if c.cumple]
        no = [f"{c.nombre.lower()} ({c.nota})" for c in self.criterios if not c.cumple]
        partes = []
        if si:
            partes.append("Cumple: " + ", ".join(si))
        if no:
            partes.append("No cumple: " + "; ".join(no))
        return ". ".join(partes) + "."

    @classmethod
    def desde_dict(cls, d: dict[str, Any] | None) -> "Evaluacion | None":
        if not d:
            return None
        return cls(
            criterios=[Criterio(nombre=c["nombre"], cumple=c["cumple"], nota=c["nota"], preguntas=[tuple(p) for p in c.get("preguntas", [])]) for c in d.get("criterios", [])],
            puntaje=d["puntaje"], total=d.get("total", 6), nivel=d["nivel"], veredicto=d.get("veredicto", ""), corte=d.get("corte"),
        )


def nivel_de(puntaje: int, cfg: dict[str, Any]) -> str:
    v = cfg.get("veredicto", {})
    return "profundo" if puntaje >= int(v.get("profundo", 5)) else "cautela" if puntaje >= int(v.get("cautela", 3)) else "descartar"


def _num(x: Any) -> float | None:
    return x if isinstance(x, (int, float)) and not isinstance(x, bool) else None


def _decide(preguntas: list[tuple[str, bool | None]]) -> bool:
    """✅ si todas las preguntas MEDIBLES se cumplen (y hay al menos una medible)."""
    medibles = [v for _, v in preguntas if v is not None]
    return bool(medibles) and all(medibles)


# ── mercados de Novibet ─────────────────────────────────────────────────────────────────────────────────────
def _linea(caption: str | None, instance: str | None) -> float | None:
    if instance and re.fullmatch(r"[+-]?\d+(\.\d+)?", instance):
        return float(instance)
    m = re.search(r"(\d+(?:\.\d+)?)\s*$", caption or "")
    return float(m.group(1)) if m else None


def _lineas_total(mm: MatchMarkets, sysnames: tuple[str, ...]) -> set[float]:
    out: set[float] = set()
    for m in mm.markets:
        if m.sysname.removesuffix("_PRELIVE") in sysnames:
            for s in m.selections:
                if s.code in ("O", "U") and (ln := _linea(s.caption, s.instance_caption)) is not None:
                    out.add(ln)
    return out


def _lineas_tiros_jugador(mm: MatchMarkets) -> set[float]:
    """`1+` = más de 0.5, `2+` = más de 1.5 …"""
    out: set[float] = set()
    for m in mm.markets:
        if m.sysname.removesuffix("_PRELIVE") == "SOCCER_PLAYER_SHOTSONTARGET_UNDER_OVER":
            for s in m.selections:
                if (g := re.fullmatch(r"(\d+)\+", (s.caption or s.code or "").strip())) and int(g.group(1)) >= 1:
                    out.add(int(g.group(1)) - 0.5)
    return out


def _margen(mercado: Market | None, codigos: tuple[str, ...]) -> float | None:
    if not mercado:
        return None
    precios = [s.price for s in mercado.selections if s.code in codigos and s.price and s.price > 1]
    return round(sum(1 / p for p in precios) - 1, 4) if len(precios) == len(codigos) else None


def _margenes(mm: MatchMarkets) -> dict[str, float | None]:
    """Margen de la casa (Σ 1/cuota − 1) en el 1X2 y en el total de 2.5 goles: ~5-8 % es normal; mucho más = cuotas «infladas»."""
    r1x2 = next((m for m in mm.markets if m.sysname.removesuffix("_PRELIVE") == "SOCCER_MATCH_RESULT"), None)
    ou25 = next((m for m in mm.markets if m.sysname.removesuffix("_PRELIVE") == "SOCCER_UNDER_OVER" and any(_linea(s.caption, s.instance_caption) == 2.5 for s in m.selections)), None)
    return {"1X2": _margen(r1x2, ("1", "X", "2")), "goles 2.5": _margen(ou25, ("O", "U"))}


def evaluar_mercados(mm: MatchMarkets, cfg: dict[str, Any]) -> tuple[Criterio, dict[str, bool]]:
    c = cfg.get("mercados", {})
    need = {
        "goles": (_lineas_total(mm, ("SOCCER_UNDER_OVER",)), c.get("lineas_goles", [1.5, 2.5, 3.5])),
        "corners": (_lineas_total(mm, ("SOCCER_CORNERS_UNDER_OVER",)), c.get("lineas_corners", [7.5, 8.5, 9.5])),
        "tiros_puerta_jugador": (_lineas_tiros_jugador(mm), c.get("lineas_tiros_puerta_jugador", [0.5, 1.5])),
    }
    etiqueta = {"goles": "goles totales", "corners": "córners totales", "tiros_puerta_jugador": "tiros a puerta por jugador"}
    obligatorios = c.get("obligatorios", ["goles", "corners", "tiros_puerta_jugador"])
    preguntas: list[tuple[str, bool | None]] = []
    decisivas: list[tuple[str, bool | None]] = []  # los mercados no obligatorios informan pero no bloquean
    notas: list[str] = []
    tiene: dict[str, bool] = {}
    for k, (hay, quiero) in need.items():
        ok = all(float(x) in hay for x in quiero)
        tiene[k] = ok
        falta = [x for x in quiero if float(x) not in hay]
        q = (f"¿ofrece {etiqueta[k]} ({', '.join(str(x) for x in quiero)})?", ok)
        preguntas.append(q)
        if k in obligatorios:
            decisivas.append(q)
        notas.append(f"{etiqueta[k]} {'✓' if ok else '✗ sin ' + ', '.join(str(x) for x in falta)}")
    maximos = {"1X2": float(c.get("margen_maximo_1x2", 0.12)), "goles 2.5": float(c.get("margen_maximo_total", 0.10))}
    medidos = {k: v for k, v in _margenes(mm).items() if v is not None}
    if medidos:
        liquidez: tuple[str, bool | None] = (f"¿las cuotas no están infladas (margen 1X2 ≤ {maximos['1X2']:.0%}, total ≤ {maximos['goles 2.5']:.0%})?", all(v <= maximos[k] for k, v in medidos.items()))
        notas.append("margen " + ", ".join(f"{k} {v:.1%}" for k, v in medidos.items()))
    else:
        liquidez = ("¿las cuotas no están infladas?", None)
        notas.append("margen no medible (no hay 1X2 ni total de 2.5)")
    preguntas.append(liquidez)
    decisivas.append(liquidez)
    return Criterio("Mercados", _decide(decisivas), "; ".join(notas), preguntas), tiene


def sin_mercados_minimos(tiene: dict[str, bool]) -> bool:
    """Sin goles NI córners no hay nada que apostar de lo que el análisis estudia: no se gastan llamadas de estadísticas."""
    return not tiene.get("goles") and not tiene.get("corners")


# ── el resto de criterios (estadísticas y contexto) ─────────────────────────────────────────────────────────
def _tiene(x: Any) -> bool:
    return x != ND and x is not None


def evaluar(home: str, away: str, mm: MatchMarkets, st: EstadisticasPartido, cfg: dict[str, Any], competicion: str = "") -> Evaluacion:
    cobertura = cfg.get("cobertura", {})
    estilo = cfg.get("estilo", {})
    hist = cfg.get("historial", {})
    crit: list[Criterio] = []
    L, V = st.local, st.visitante

    # 1 ── cobertura estadística
    minimo = int(cobertura.get("min_partidos", 5))
    dias = int(cobertura.get("ventana_dias", 90))
    campos = lambda t: all(_tiene(x) for x in (t.tiros_totales, t.tiros_a_puerta, t.corners_favor))  # noqa: E731
    q1 = campos(L) and campos(V)
    comp_l, comp_v = L.partidos_completos_90d, V.partidos_completos_90d
    q2 = None if comp_l is None or comp_v is None else (comp_l >= minimo and comp_v >= minimo)
    crit.append(Criterio(
        NOMBRES[0], _decide([("tiros, a puerta y córners de ambos", q1), (f"≥{minimo} partidos completos en {dias} días", q2)]),
        (f"tiros/a puerta/córners {'de ambos equipos' if q1 else 'faltan en al menos un equipo'}; partidos completos en {dias} días: {home} {comp_l if comp_l is not None else 'N/D'}, {away} {comp_v if comp_v is not None else 'N/D'} (mín. {minimo})"),
        [("¿hay tiros, tiros a puerta y córners de ambos equipos?", q1), (f"¿≥{minimo} partidos de los últimos {dias} días con estadísticas completas?", q2)],
    ))

    # 2 ── estabilidad de alineación
    previstas = st.alineaciones_previstas
    q1 = bool(st.alineaciones_confirmadas or previstas)  # sin ninguna alineación publicada la respuesta es «no», no «no medible»
    clave = {p.nombre.split(" · ")[0] for p in st.goleadores + st.rematadores}
    # solo cuentan las bajas CONFIRMADAS (baja/lesión/suspensión…); una «duda» se menciona pero no resta
    confirmadas = [b for b in st.bajas if b.nombre != "Ninguna reportada" and b.dato not in ("duda",)]
    dudas = [b for b in st.bajas if b.nombre != "Ninguna reportada" and b.dato == "duda"]
    fuera_clave = [b for b in confirmadas if any(_parecido(b.nombre.split(" · ")[0], k) >= 0.6 for k in clave)]
    q2: bool | None = None if not st.bajas else not fuera_clave
    nota = ("alineación confirmada" if st.alineaciones_confirmadas else "alineación prevista por la fuente (certeza no medible)" if previstas else "sin alineación publicada")
    nota += f"; bajas clave: {', '.join(b.nombre for b in fuera_clave) if fuera_clave else 'ninguna'}" + (f"; dudas: {', '.join(b.nombre for b in dudas)}" if dudas else "") if st.bajas else "; bajas: sin dato"
    crit.append(Criterio(NOMBRES[1], _decide([("alineaciones probables conocidas", q1), ("sin bajas confirmadas de jugadores clave", q2)]), nota, [("¿se conocen las alineaciones probables (>80 % de certeza no medible)?", q1), ("¿sin bajas confirmadas de jugadores clave?", q2)]))

    # 3 ── estilo definido (goles y córners por partido de AMBOS equipos)
    gmin, cmin = float(estilo.get("goles_por_partido", 2.5)), float(estilo.get("corners_por_partido", 8.0))
    def tot(a, b):  # noqa: ANN001
        return round(a + b, 2) if _num(a) is not None and _num(b) is not None else None
    gl, gv = tot(L.goles_favor, L.goles_contra), tot(V.goles_favor, V.goles_contra)
    cl, cv = tot(L.corners_favor, L.corners_contra), tot(V.corners_favor, V.corners_contra)
    q_g = None if gl is None or gv is None else (gl > gmin and gv > gmin)
    q_c = None if cl is None or cv is None else (cl > cmin and cv > cmin)
    crit.append(Criterio(
        NOMBRES[2], bool(q_g) and bool(q_c),
        f"goles por partido (a favor + en contra): {home} {gl if gl is not None else 'N/D'}, {away} {gv if gv is not None else 'N/D'} (mín. >{gmin}); córners: {home} {cl if cl is not None else 'N/D'}, {away} {cv if cv is not None else 'N/D'} (mín. >{cmin}); estilo «claro y consistente» no medible",
        [("¿el estilo ofensivo/defensivo es claro y consistente?", None), (f"¿ambos promedian >{gmin} goles por partido?", q_g), (f"¿ambos promedian >{cmin} córners por partido?", q_c)],
    ))

    # 4 ── historial
    minh = int(hist.get("min_enfrentamientos", 2))
    q1 = None if st.contexto.h2h_total is None else st.contexto.h2h_total >= minh
    crit.append(Criterio(NOMBRES[3], bool(q1), f"enfrentamientos previos: {st.contexto.h2h_total if st.contexto.h2h_total is not None else 'N/D'} (mín. {minh}); «contexto comparable» no medible", [(f"¿al menos {minh} enfrentamientos previos?", q1), ("¿el contexto (local/visitante, competición) es comparable?", None)]))

    # 5 ── mercados (Novibet)
    c5, _ = evaluar_mercados(mm, cfg)
    crit.append(c5)

    # 6 ── factores externos
    c = st.contexto
    q_clima, q_desc, q_pos = _tiene(c.clima.replace(" · FotMob", "")), _tiene(c.descanso_local_dias) and _tiene(c.descanso_visitante_dias), _tiene(c.posicion_local) and _tiene(c.posicion_visitante)
    crit.append(Criterio(
        NOMBRES[5], _decide([("clima", q_clima), ("fatiga (descanso)", q_desc), ("motivación (posición en la tabla)", q_pos)]),
        f"clima {'✓' if q_clima else '✗'}, descanso {'✓' if q_desc else '✗'}, posición/motivación {'✓' if q_pos else '✗'}; viaje y derbi no medibles",
        [("¿hay información de clima?", q_clima), ("¿hay información de fatiga (descanso de ambos)?", q_desc), ("¿hay contexto competitivo (posición de ambos)?", q_pos), ("¿es eliminatoria/derbi?", None)],
    ))

    puntaje = sum(1 for k in crit if k.cumple)
    nivel = nivel_de(puntaje, cfg)
    return Evaluacion(criterios=crit, puntaje=puntaje, nivel=nivel, veredicto=NIVELES[nivel][2])


def evaluacion_cortada(mm: MatchMarkets, cfg: dict[str, Any], motivo: str) -> Evaluacion:
    """Partido que no llegó a evaluarse por completo: solo el criterio de mercados (ya medido), los demás «no evaluado»."""
    c5, _ = evaluar_mercados(mm, cfg) if mm.markets else (Criterio("Mercados", False, "sin mercados de ninguna fuente"), {})
    resto = [Criterio(n, False, "no evaluado") for n in NOMBRES if n != "Mercados"]
    crit = resto[:4] + [c5] + resto[4:]
    return Evaluacion(criterios=crit, puntaje=0, nivel="descartar", veredicto=NIVELES["descartar"][2], corte=motivo)
