"""Acceso al lector web de solo lectura del scout-server (`GET /scout/web`, lista blanca en src/service/scout-web.ts)."""
from __future__ import annotations

from typing import Any, Protocol


class LectorWeb(Protocol):
    def __call__(self, sitio: str, ruta: str) -> tuple[int, Any]:
        """(estado HTTP del sitio, JSON o None). 404 = ese dato no existe para ese partido (normal)."""
        ...
