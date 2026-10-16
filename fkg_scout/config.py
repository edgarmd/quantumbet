"""Configuración de FKG Scout: variables de entorno (.env) + config/filtro.yaml.

Secretos (keys de proveedor de estadísticas, token del scout-server) van en `.env`, nunca en código,
siguiendo el mismo mecanismo que ya usa quantumbet (python-dotenv + variables con prefijo propio).
"""
from __future__ import annotations

from pathlib import Path
from typing import Any

import yaml
from pydantic import Field
from pydantic_settings import BaseSettings, SettingsConfigDict

REPO_ROOT = Path(__file__).resolve().parent.parent
DEFAULT_FILTRO_PATH = REPO_ROOT / "config" / "filtro.yaml"
DEFAULT_SALIDAS_DIR = REPO_ROOT / "salidas"
DEFAULT_CACHE_DIR = REPO_ROOT / "data" / "fkg_scout_cache"


class Settings(BaseSettings):
    """Variables de entorno. Prefijo FKG_ para no chocar con las QB_ del motor de apuestas."""

    model_config = SettingsConfigDict(env_file=REPO_ROOT / ".env", env_file_encoding="utf-8", extra="ignore")

    # Límite HTTP de solo lectura expuesto por quantumbet (src/service/scout-server.ts, `npm run scout:serve`)
    scout_server_url: str = Field(default="http://127.0.0.1:8788", alias="FKG_SCOUT_SERVER_URL")
    scout_server_token: str | None = Field(default=None, alias="FKG_SCOUT_SERVER_TOKEN")
    scout_server_timeout_s: float = Field(default=30.0, alias="FKG_SCOUT_SERVER_TIMEOUT_S")

    # Proveedor de estadísticas (Fase 4). Por omisión (vacío) = «web-gratis»: SofaScore + FotMob, gratis y no oficiales, elegidos tras
    # medirlos (docs/jornada.md §12). «ninguno» deja todo en N/D; «api-football» (de pago) está pendiente de probar.
    stats_provider: str | None = Field(default=None, alias="FKG_STATS_PROVIDER")
    api_football_key: str | None = Field(default=None, alias="API_FOOTBALL_KEY")

    timezone: str = Field(default="America/Mexico_City", alias="FKG_TIMEZONE")
    filtro_path: Path = Field(default=DEFAULT_FILTRO_PATH, alias="FKG_FILTRO_PATH")
    salidas_dir: Path = Field(default=DEFAULT_SALIDAS_DIR, alias="FKG_SALIDAS_DIR")
    cache_dir: Path = Field(default=DEFAULT_CACHE_DIR, alias="FKG_CACHE_DIR")
    log_dir: Path = Field(default=REPO_ROOT / "logs", alias="FKG_LOG_DIR")


def load_filtro_config(path: Path | None = None) -> dict[str, Any]:
    p = path or DEFAULT_FILTRO_PATH
    with open(p, encoding="utf-8") as f:
        return yaml.safe_load(f)


def get_settings() -> Settings:
    return Settings()
