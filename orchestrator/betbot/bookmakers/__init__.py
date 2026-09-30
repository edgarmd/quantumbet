from typing import Union

from betbot.bookmakers.base import BookmakerAdapter, SelectorsNotConfigured, SessionExpiredError
from betbot.bookmakers.quantumbet_adapter import QuantumbetPlaydoitAdapter
from betbot.config import settings

BOOKMAKER_URLS = {
    "playdoit": "https://playdoit.mx",
    # Draftea publica su sportsbook operativa bajo una ruta/subdominio que no es publicamente
    # inspeccionable sin sesion (ver README) — ajustar aqui si al loguearte ves otra URL base.
    "draftea": "https://www.draftea.mx",
}


def get_adapter(bookmaker: str) -> Union[BookmakerAdapter, QuantumbetPlaydoitAdapter]:
    bookmaker = bookmaker.lower()
    if bookmaker not in BOOKMAKER_URLS:
        raise ValueError(f"Casa de apuestas no soportada: {bookmaker!r} (validas: {list(BOOKMAKER_URLS)})")

    if bookmaker == "playdoit" and settings.use_quantumbet_for_playdoit:
        return QuantumbetPlaydoitAdapter()

    storage_state = settings.playdoit_storage_state if bookmaker == "playdoit" else settings.draftea_storage_state

    return BookmakerAdapter(
        name=bookmaker,
        base_url=BOOKMAKER_URLS[bookmaker],
        storage_state_path=storage_state,
        selectors_path=f"data/selectors/{bookmaker}.json",
    )


__all__ = [
    "get_adapter", "BOOKMAKER_URLS", "BookmakerAdapter", "QuantumbetPlaydoitAdapter",
    "SessionExpiredError", "SelectorsNotConfigured",
]
