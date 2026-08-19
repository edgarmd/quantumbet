"""Motor generico de automatizacion de navegador para una casa de apuestas.

Por que un solo motor generico en vez de una subclase por casa: Playdoit y Draftea tienen toda
su interfaz de busqueda/mercados/cupon detras de login (y Playdoit ademas bloquea trafico que no
parece venir de Mexico), asi que hoy no hay ninguna diferencia de comportamiento CONOCIDA entre
ellas que justifique codigo separado — solo difieren en URL y en los selectores CSS, que viven en
data/selectors/<casa>.json. Ese archivo se genera con `playwright codegen` sobre una sesion real
(ver scripts/codegen_<casa>.py y README.md). Adivinar selectores para un sitio de apuestas reales
seria irresponsable: un selector equivocado puede seleccionar la apuesta incorrecta sin que nadie
lo note.

Mientras STOP_BEFORE_FINAL_SUBMIT=true (default), el motor arma el cupon completo y se detiene
justo antes del boton final — asi los selectores se pueden validar sin arriesgar dinero real.
"""
from __future__ import annotations

import json
import re
from pathlib import Path
from typing import Optional

from playwright.async_api import Browser, BrowserContext, Page, TimeoutError as PlaywrightTimeoutError, async_playwright

from betbot.config import settings
from betbot.logging_utils import log
from betbot.odds import odds_drift_pct, parse_odds
from betbot.schemas import Leg, LegMatchResult, SubmitResult


class SessionExpiredError(Exception):
    pass


class SelectorsNotConfigured(Exception):
    pass


class BookmakerAdapter:
    def __init__(self, name: str, base_url: str, storage_state_path: str, selectors_path: str):
        self.name = name
        self.base_url = base_url
        self.storage_state_path = storage_state_path
        self.selectors_path = selectors_path
        self.selectors = self._load_selectors()

        self._playwright = None
        self.browser: Optional[Browser] = None
        self.context: Optional[BrowserContext] = None
        self.page: Optional[Page] = None

    def _load_selectors(self) -> dict:
        path = Path(self.selectors_path)
        if not path.exists():
            raise SelectorsNotConfigured(
                f"Faltan selectores para '{self.name}' en {self.selectors_path}. "
                f"Ver README.md seccion 'Configurar una casa de apuestas nueva'."
            )
        return json.loads(path.read_text(encoding="utf-8"))

    async def open(self) -> None:
        if not Path(self.storage_state_path).exists():
            raise SessionExpiredError(
                f"No hay sesion guardada para '{self.name}' ({self.storage_state_path}). "
                f"Corre scripts/login_capture.py --site {self.name} primero (login manual, una vez)."
            )
        self._playwright = await async_playwright().start()
        self.browser = await self._playwright.chromium.launch(headless=settings.browser_headless)
        self.context = await self.browser.new_context(storage_state=self.storage_state_path)
        self.page = await self.context.new_page()
        await self.page.goto(self.base_url, wait_until="domcontentloaded")
        await self._assert_logged_in()

    async def close(self) -> None:
        try:
            if self.context:
                await self.context.close()
            if self.browser:
                await self.browser.close()
            if self._playwright:
                await self._playwright.stop()
        except Exception as e:
            log.warning(f"[{self.name}] error cerrando navegador: {e}")

    async def screenshot(self, tag: str) -> str:
        path = str(Path(settings.screenshot_dir) / f"{self.name}_{tag}_{id(self)}.png")
        assert self.page is not None
        await self.page.screenshot(path=path, full_page=True)
        return path

    async def _assert_logged_in(self) -> None:
        indicator = self.selectors.get("logged_in_indicator")
        if not indicator:
            log.warning(f"[{self.name}] 'logged_in_indicator' no configurado; no se puede verificar sesion")
            return
        try:
            await self.page.wait_for_selector(indicator, timeout=8000)
        except PlaywrightTimeoutError:
            raise SessionExpiredError(
                f"[{self.name}] la sesion guardada parece expirada (no se encontro '{indicator}'). "
                f"Corre scripts/login_capture.py --site {self.name} de nuevo."
            )

    async def get_balance(self) -> Optional[float]:
        sel = self.selectors.get("balance_element")
        if not sel:
            return None
        try:
            text = await self.page.locator(sel).first.inner_text(timeout=5000)
            digits = re.sub(r"[^\d.]", "", text)
            return float(digits) if digits else None
        except Exception as e:
            log.warning(f"[{self.name}] no se pudo leer saldo en vivo: {e}")
            return None

    async def search_and_select_leg(self, leg: Leg, leg_index: int) -> LegMatchResult:
        result = LegMatchResult(leg_index=leg_index, found=False)
        try:
            await self.page.fill(self.selectors["search_input"], leg.event)
            await self.page.wait_for_timeout(800)  # debounce de resultados dinamicos

            result_sel = self.selectors["search_result_item"].format(query=leg.event)
            await self.page.locator(result_sel).first.click(timeout=10000)

            if "market_tab_template" in self.selectors:
                market_sel = self.selectors["market_tab_template"].format(market=leg.market)
                await self.page.locator(market_sel).first.click(timeout=8000)

            selection_sel = self.selectors["selection_button_template"].format(
                selection=leg.selection, line=leg.line or ""
            )
            selection_locator = self.page.locator(selection_sel).first
            odds_text = (await selection_locator.inner_text(timeout=8000)).strip()
            await selection_locator.click()

            result.found = True
            result.odds_found_raw = odds_text
            result.selection_label_found = odds_text
            try:
                result.odds_found_decimal, _ = parse_odds(odds_text)
            except ValueError:
                result.mismatch_reasons.append(f"Momio encontrado no interpretable: {odds_text!r}")

            if leg.odds_decimal and result.odds_found_decimal:
                drift = odds_drift_pct(leg.odds_decimal, result.odds_found_decimal)
                if drift > settings.odds_drift_tolerance_pct:
                    result.mismatch_reasons.append(
                        f"Momio cambio {drift:.1f}% (recibido {leg.odds_raw} -> encontrado {odds_text})"
                    )
        except Exception as e:
            result.mismatch_reasons.append(f"No se pudo localizar/seleccionar en la casa: {e}")
            log.error(f"[{self.name}] error en leg {leg_index} ({leg.event}): {e}")
        return result

    async def set_stake(self, amount: float) -> None:
        await self.page.fill(self.selectors["stake_input"], str(amount))

    async def capture_slip(self) -> tuple[str, Optional[str]]:
        """Screenshot + texto crudo del cupon YA armado, para verificacion y auditoria."""
        screenshot = await self.screenshot("cupon")
        raw_text = None
        slip_container = self.selectors.get("slip_container")
        if slip_container:
            try:
                raw_text = await self.page.locator(slip_container).inner_text(timeout=5000)
            except Exception:
                pass
        return screenshot, raw_text

    async def submit(self) -> SubmitResult:
        screenshot, _ = await self.capture_slip()
        if settings.stop_before_final_submit:
            log.info(f"[{self.name}] STOP_BEFORE_FINAL_SUBMIT activo: cupon armado, no se envia.")
            return SubmitResult(submitted=False, stopped_before_submit=True, confirmation_screenshot_path=screenshot)
        try:
            await self.page.locator(self.selectors["submit_button"]).first.click(timeout=10000)
            await self.page.wait_for_timeout(1500)
            ticket_id = None
            if "ticket_id_element" in self.selectors:
                try:
                    ticket_id = await self.page.locator(self.selectors["ticket_id_element"]).first.inner_text(timeout=8000)
                except Exception:
                    pass
            final_screenshot = await self.screenshot("confirmacion")
            return SubmitResult(
                submitted=True, stopped_before_submit=False,
                confirmation_screenshot_path=final_screenshot, bookmaker_ticket_id=ticket_id,
            )
        except Exception as e:
            return SubmitResult(
                submitted=False, stopped_before_submit=False, error=str(e), confirmation_screenshot_path=screenshot
            )
