"""Proveedor de estadísticas (Fase 4) — interfaz + placeholder honesto mientras no se elige uno real.

Regla del usuario: si un dato no existe en la fuente, se escribe "N/D"; nunca se estima ni se rellena.
Cada bloque indica de qué fuente salió (o que no se consultó ninguna todavía).
"""
from __future__ import annotations

from dataclasses import dataclass, field
from typing import Protocol

ND = "N/D"


@dataclass
class EstadisticasEquipo:
    goles_favor: float | str = ND
    goles_contra: float | str = ND
    tiros_totales: float | str = ND
    tiros_a_puerta: float | str = ND
    corners_favor: float | str = ND
    corners_contra: float | str = ND
    posesion: float | str = ND
    xg: float | str = ND
    # criterio 1 (cobertura): de los últimos partidos, cuántos son de los últimos ~90 días Y traen tiros, a puerta y córners
    partidos_completos_90d: int | None = None
    partidos_analizados: int | None = None
    fuente: str = ND


@dataclass
class JugadorClave:
    nombre: str
    dato: str
    fuente: str = ND
    # solo para bajas: qué pesa la ausencia (p. ej. «jugador clave: goleador principal»); vacío = no se sabe o no es clave
    impacto: str = ""


@dataclass
class Contexto:
    jornada: str | None = None
    posicion_local: str | int = ND
    posicion_visitante: str | int = ND
    descanso_local_dias: int | str = ND
    descanso_visitante_dias: int | str = ND
    h2h: str = ND
    h2h_total: int | None = None  # enfrentamientos previos que la fuente reporta (criterio 4)
    clima: str = ND
    arbitro: str = ND  # el árbitro mueve los mercados de tarjetas y penales
    sede: str = ND
    fuente: str = ND


@dataclass
class EstadisticasPartido:
    local: EstadisticasEquipo = field(default_factory=EstadisticasEquipo)
    visitante: EstadisticasEquipo = field(default_factory=EstadisticasEquipo)
    goleadores: list[JugadorClave] = field(default_factory=list)
    rematadores: list[JugadorClave] = field(default_factory=list)
    cornereros: list[JugadorClave] = field(default_factory=list)
    bajas: list[JugadorClave] = field(default_factory=list)
    alineaciones_confirmadas: bool | None = None
    # ¿alguna fuente publica ya una alineación (prevista o confirmada) para AMBOS equipos? (criterio 2)
    alineaciones_previstas: bool | None = None
    contexto: Contexto = field(default_factory=Contexto)
    # fracción 0..1 de campos con dato real; None = ningún proveedor configurado todavía
    cobertura: float | None = None
    # avisos de las fuentes (qué falló, qué no se publica): salen en «Fuentes y datos faltantes»
    notas: list[str] = field(default_factory=list)
    # ids internos de la fuente para pedir más detalle SOLO de los partidos que entran a la jornada (enriquecer)
    refs: dict = field(default_factory=dict)


class ProveedorEstadisticas(Protocol):
    def obtener(self, home: str, away: str, competicion: str, fecha_iso: str) -> EstadisticasPartido: ...


class SinProveedor:
    """Placeholder mientras la Fase 4 no elige proveedor real: todo N/D, cobertura=None (no penaliza
    el filtro — ver fkg_scout/filtro.py)."""

    def obtener(self, home: str, away: str, competicion: str, fecha_iso: str) -> EstadisticasPartido:
        return EstadisticasPartido(cobertura=None)
