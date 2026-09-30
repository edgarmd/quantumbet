"""Login manual, una sola vez por casa de apuestas.

Abre un navegador real (headed), tu inicias sesion normalmente (usuario, contrasena, 2FA si
aplica), y al presionar Enter en esta terminal se guarda la sesion (cookies + storage) para que
el bot la reutilice sin volver a pedirte credenciales.

Uso:
    python scripts/login_capture.py --site playdoit
    python scripts/login_capture.py --site draftea

IMPORTANTE: corre esto DESDE TU COMPUTADORA / tu red normal — Playdoit bloquea (403) trafico que
no parece venir de Mexico. Si la casa cierra la sesion (expira, cambio de contrasena, 2FA), el
bot lo detecta solo (SessionExpiredError) y hay que volver a correr este script.
"""
from __future__ import annotations

import argparse
import asyncio
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from playwright.async_api import async_playwright  # noqa: E402

from betbot.bookmakers import BOOKMAKER_URLS  # noqa: E402
from betbot.config import settings  # noqa: E402


async def main(site: str) -> None:
    storage_path = settings.playdoit_storage_state if site == "playdoit" else settings.draftea_storage_state
    Path(storage_path).parent.mkdir(parents=True, exist_ok=True)

    async with async_playwright() as p:
        browser = await p.chromium.launch(headless=False)
        context = await browser.new_context()
        page = await context.new_page()
        await page.goto(BOOKMAKER_URLS[site])

        print(f"\n>>> Se abrio {BOOKMAKER_URLS[site]} en una ventana de Chromium.")
        print(">>> Inicia sesion normalmente (usuario, contrasena, 2FA si aplica).")
        input(">>> Cuando ya estes DENTRO de tu cuenta, presiona Enter aqui para guardar la sesion...")

        await context.storage_state(path=storage_path)
        await browser.close()
        print(f">>> Sesion guardada en {storage_path}")
        print(">>> Ahora corre `playwright codegen` (ver README) para descubrir los selectores reales")
        print(f">>> y llenar data/selectors/{site}.json a partir de {site}.json.example")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--site", required=True, choices=list(BOOKMAKER_URLS.keys()))
    args = parser.parse_args()
    asyncio.run(main(args.site))
