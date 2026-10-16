"""Proveedores de estadísticas (Fase 4). Hoy: SofaScore + FotMob, gratis y no oficiales (elegidos tras medirlos: docs/jornada.md §12)."""
from __future__ import annotations

from ..casas import ScoutClient
from ..config import Settings
from ..estadisticas import ProveedorEstadisticas, SinProveedor
from .combinado import ProveedorWebGratis

__all__ = ["crear_proveedor", "ProveedorWebGratis"]


def lector_web(cliente: ScoutClient):
    """Adapta `ScoutClient.web` al protocolo LectorWeb (sitio, ruta) -> (estado, json)."""
    return cliente.web


def crear_proveedor(settings: Settings, cliente: ScoutClient) -> ProveedorEstadisticas:
    """`FKG_STATS_PROVIDER`: «web-gratis» (por omisión) · «ninguno» (todo N/D) · «api-football» (de pago, pendiente de probar)."""
    nombre = (settings.stats_provider or "web-gratis").strip().lower()
    if nombre in ("ninguno", "none", "off", "sin"):
        return SinProveedor()
    if nombre in ("web-gratis", "web", "sofascore", "sofascore+fotmob"):
        return ProveedorWebGratis(lector_web(cliente))
    if nombre in ("api-football", "apifootball"):
        raise NotImplementedError("api-football (de pago) todavía no está conectado: es la prueba de la próxima semana (ver docs/jornada.md, arriba)")
    raise ValueError(f"FKG_STATS_PROVIDER desconocido: {settings.stats_provider!r} (usa web-gratis, ninguno o api-football)")
