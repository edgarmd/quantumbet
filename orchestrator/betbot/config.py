from pathlib import Path

from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_file=".env", env_file_encoding="utf-8", extra="ignore")

    # Telegram
    tg_api_id: int
    tg_api_hash: str
    tg_phone: str
    tg_session_name: str = "betbot_session"
    tg_channels: str
    tg_admin_chat: str = "me"

    # Interpretation
    anthropic_api_key: str
    anthropic_model: str = "claude-sonnet-5"

    # Bookmaker
    default_bookmaker: str = "playdoit"
    playdoit_storage_state: str = "data/playdoit_storage_state.json"
    draftea_storage_state: str = "data/draftea_storage_state.json"
    browser_headless: bool = True

    # Motor de Playdoit (quantumbet, hermano de este repo bajo orchestrator/): resuelve evento/mercado/
    # cupon via el SDK de Altenar en vez de selectores CSS manuales. Solo cubre apuestas de una
    # seleccion (ver quantumbet/PROGRESO.md); Draftea sigue en el camino viejo (selectores manuales).
    use_quantumbet_for_playdoit: bool = True
    quantumbet_http_url: str = "http://127.0.0.1:8787"
    quantumbet_http_token: str = ""

    # Bankroll / risk (hard limits, see staking.py — not bypassable by AUTO_EXECUTE)
    bankroll_fallback: float = 1000.0
    stake_pct_per_bet: float = 2.0
    max_stake_abs: float = 0.0
    daily_stop_loss_pct: float = 8.0
    weekly_stop_loss_pct: float = 20.0
    consecutive_loss_pause: int = 3

    # Execution mode
    auto_execute: bool = True
    min_confidence_auto: float = 0.9
    odds_drift_tolerance_pct: float = 3.0
    stop_before_final_submit: bool = True

    # Paths
    db_path: str = "data/betbot.sqlite3"
    log_dir: str = "logs"
    screenshot_dir: str = "logs/screenshots"
    images_dir: str = "data/images"

    @property
    def tg_channel_list(self) -> list[str | int]:
        """@usuario, link o id numerico (-100...). El id no caduca: es la forma recomendada
        (python scripts/list_channels.py lo muestra para cada canal del que ya eres miembro)."""
        out: list[str | int] = []
        for c in (x.strip() for x in self.tg_channels.split(",")):
            if c:
                out.append(int(c) if c.lstrip("-").isdigit() else c)
        return out

    def ensure_dirs(self) -> None:
        for p in (self.log_dir, self.screenshot_dir, self.images_dir, Path(self.db_path).parent):
            Path(p).mkdir(parents=True, exist_ok=True)


settings = Settings()
settings.ensure_dirs()
