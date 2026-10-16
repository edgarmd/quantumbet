"""Filtro determinista (Fase 2): puntuación configurable en config/filtro.yaml, sin IA.

Cada componente del score se puede verificar a mano desde `motivo`. Si un componente no tiene datos
todavía (p. ej. cobertura estadística antes de elegir proveedor en la Fase 4), se excluye del cálculo
en vez de inventarle un valor — el score se re-normaliza sobre lo que sí hay, y `motivo` lo dice.
"""
from __future__ import annotations

import math
import unicodedata
from dataclasses import dataclass, field
from typing import Any

from .casas import Match, MatchMarkets

Clasificacion = str  # "profundo" | "cautela" | "descartar"


def _norm(s: str) -> str:
    s = unicodedata.normalize("NFD", s or "")
    s = "".join(c for c in s if unicodedata.category(c) != "Mn")
    return s.strip().lower()


@dataclass
class ResultadoFiltro:
    clasificacion: Clasificacion
    score: float
    motivo: str
    componentes: dict[str, float] = field(default_factory=dict)


def _tier_lookup(cfg: dict[str, Any]) -> dict[str, str]:
    lookup: dict[str, str] = {}
    for tier, ligas in cfg["niveles_liga"].items():
        if tier == "descartar":
            continue
        for nombre in ligas:
            lookup[_norm(nombre)] = str(tier)
    return lookup


def _descarte_por_patron(competicion: str, cfg: dict[str, Any]) -> str | None:
    patrones = cfg["niveles_liga"].get("descartar", {}).get("patrones", [])
    comp_norm = _norm(competicion)
    for p in patrones:
        if _norm(p) in comp_norm:
            return p
    return None


def nivel_de_liga(region: str, competicion: str, competition_ordering: int | None, cfg: dict[str, Any]) -> tuple[str | None, float]:
    """(tier, puntos). tier=None si la liga no está listada explícitamente (se interpola por
    `competition_ordering`, la señal de popularidad nativa de Novibet — ver docs/novibet.md §7)."""
    lookup = _tier_lookup(cfg)
    tier = lookup.get(_norm(f"{region} - {competicion}")) or lookup.get(_norm(competicion))
    # YAML parsea `1:` y `2:` como int pero `"1-2":` como str, y `_tier_lookup` devuelve siempre str:
    # sin normalizar las claves, los niveles 1 y 2 puntuaban 0 y solo "1-2" sumaba.
    pesos = {str(k): v for k, v in cfg["pesos"]["nivel_liga"].items()}
    if tier:
        return tier, float(pesos.get(tier, 0))
    max_pts = float(cfg.get("liga_no_listada_puntaje_max", 10))
    if competition_ordering is None or competition_ordering >= 32767:
        return None, 0.0
    pts = max_pts * math.exp(-competition_ordering / 40)
    return None, round(min(max_pts, pts), 1)


def profundidad_mercados(categorias_presentes: set[str], cfg: dict[str, Any]) -> tuple[float, list[str]]:
    relevantes: list[str] = cfg["categorias_mercado_relevantes"]
    presentes = [c for c in relevantes if c in categorias_presentes]
    peso = float(cfg["pesos"]["profundidad_mercados"])
    if not relevantes:
        return 0.0, presentes
    return round(peso * (len(presentes) / len(relevantes)), 1), presentes


def clasificar(match: Match, markets: MatchMarkets, cobertura_estadistica: float | None, cfg: dict[str, Any]) -> ResultadoFiltro:
    descarte_patron = _descarte_por_patron(match.competition or "", cfg)
    if descarte_patron:
        return ResultadoFiltro("descartar", 0.0, f'excluido por patrón de liga: "{descarte_patron}"')

    componentes: dict[str, float] = {}
    pesos_max: dict[str, float] = {}
    notas: list[str] = []

    tier, pts_liga = nivel_de_liga(match.region or "", match.competition or "", match.competition_ordering, cfg)
    componentes["nivel_liga"] = pts_liga
    pesos_max["nivel_liga"] = max(float(v) for v in cfg["pesos"]["nivel_liga"].values())

    categorias_presentes = {m.filter_alias for m in markets.markets if m.filter_alias}
    pts_prof, presentes = profundidad_mercados(categorias_presentes, cfg)
    componentes["profundidad_mercados"] = pts_prof
    pesos_max["profundidad_mercados"] = float(cfg["pesos"]["profundidad_mercados"])

    if cobertura_estadistica is None:
        notas.append("cobertura estadística: proveedor de la Fase 4 aún no elegido — no contó para este score")
    else:
        pts_cov = float(cfg["pesos"]["cobertura_estadistica"]) * cobertura_estadistica
        componentes["cobertura_estadistica"] = round(pts_cov, 1)
        pesos_max["cobertura_estadistica"] = float(cfg["pesos"]["cobertura_estadistica"])

    total_pts = sum(componentes.values())
    total_max = sum(pesos_max.values()) or 1.0
    score = round(100 * total_pts / total_max, 1)

    umbrales = cfg["umbrales"]
    if score >= umbrales["profundo"]:
        clasificacion: Clasificacion = "profundo"
    elif score >= umbrales["cautela"]:
        clasificacion = "cautela"
    else:
        clasificacion = "descartar"

    partes = [
        f"liga {tier or 'no listada'} ({componentes['nivel_liga']:.0f}/{pesos_max['nivel_liga']:.0f})",
        f"mercados {len(presentes)}/{len(cfg['categorias_mercado_relevantes'])} categorías ({componentes['profundidad_mercados']:.0f}/{pesos_max['profundidad_mercados']:.0f})",
    ]
    if "cobertura_estadistica" in componentes:
        partes.append(f"stats {componentes['cobertura_estadistica']:.0f}/{pesos_max['cobertura_estadistica']:.0f}")
    motivo = f"score {score:.0f}/100 — " + "; ".join(partes)
    if notas:
        motivo += " — " + "; ".join(notas)
    return ResultadoFiltro(clasificacion, score, motivo, componentes)
