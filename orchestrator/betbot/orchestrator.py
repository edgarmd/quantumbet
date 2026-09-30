"""Punto de entrada: conecta Telegram -> interpretacion -> validacion -> confirmacion/riesgo ->
navegador -> verificacion del cupon -> ejecucion. Cada apuesta se procesa de forma aislada: un
error en una NO detiene el monitoreo de las demas, pero SI detiene esa apuesta especifica en la
etapa donde ocurrio (nunca continua a ciegas a la siguiente accion sobre la misma apuesta).
"""
from __future__ import annotations

import asyncio
import time
from typing import Optional

from betbot import db, interpreter, staking
from betbot.bookmakers import SelectorsNotConfigured, SessionExpiredError, get_adapter
from betbot.confirmation import ConfirmationManager
from betbot.config import settings
from betbot.logging_utils import log
from betbot.schemas import BetStatus, SlipSnapshot, StructuredBet
from betbot.staking import RiskBlocked
from betbot.telegram_listener import TelegramMonitor, looks_like_bet_text

SUPPLEMENT_WINDOW_SECONDS = 180


class Orchestrator:
    def __init__(self, confirmation: ConfirmationManager):
        self.confirmation = confirmation
        self._recent_bets: dict[str, tuple[StructuredBet, float]] = {}

    async def handle_unit(
        self, channel_id: str, message_ids: list[int], image_paths: list[str], text: Optional[str]
    ) -> None:
        try:
            if not image_paths and text and not looks_like_bet_text(text):
                recent = self._recent_bets.get(channel_id)
                if recent and (time.time() - recent[1]) <= SUPPLEMENT_WINDOW_SECONDS and recent[0].status == BetStatus.NEEDS_CONFIRMATION:
                    await self._supplement_bet(channel_id, recent[0], message_ids, text)
                else:
                    log.info(f"[orchestrator] mensaje ignorado (no parece apuesta ni complemento): {text[:80]!r}")
                return

            bet = interpreter.interpret_and_validate(image_paths, text, message_ids)
            await self._process_bet(channel_id, bet)
        except Exception as e:
            log.error(f"[orchestrator] error inesperado procesando mensaje del canal: {e}")
            await self.confirmation.notify(f"❌ Error interpretando un mensaje nuevo del canal: {e}")

    async def _supplement_bet(self, channel_id: str, existing: StructuredBet, message_ids: list[int], extra_text: str) -> None:
        combined_text = f"{existing.raw_text or ''}\n{extra_text}".strip()
        log.info(f"[orchestrator] complementando apuesta {existing.id} con texto adicional")
        updated = interpreter.interpret_and_validate(
            existing.image_paths, combined_text, existing.source_message_ids + message_ids
        )
        updated.id = existing.id  # mismo registro logico, interpretacion actualizada
        await self._process_bet(channel_id, updated)

    async def _process_bet(self, channel_id: str, bet: StructuredBet) -> None:
        bet.bookmaker = settings.default_bookmaker
        db.save_bet(bet)
        db.log_action(bet.id, "interpreted", bet.model_dump())
        self._recent_bets[channel_id] = (bet, time.time())

        eligible_auto = (
            settings.auto_execute
            and not bet.ambiguity_reasons
            and bet.overall_confidence >= settings.min_confidence_auto
        )
        if eligible_auto:
            try:
                staking.check_risk_gates(bet.bookmaker)
            except RiskBlocked as e:
                eligible_auto = False
                bet.ambiguity_reasons.append(f"Auto-ejecucion bloqueada por riesgo: {e.reason}")

        if eligible_auto:
            bet.status = BetStatus.CONFIRMED
            db.save_bet(bet)
            await self.confirmation.notify(
                f"🤖 Confianza alta ({bet.overall_confidence:.0%}) y dentro de limites de riesgo — "
                f"ejecutando automaticamente:\n\n{bet.summary_text()}"
            )
            await self.execute_bet(bet)
            return

        decision = await self.confirmation.request_confirmation(bet)
        if decision is True:
            bet.status = BetStatus.CONFIRMED
            db.save_bet(bet)
            await self.execute_bet(bet)
        elif decision is False:
            bet.status = BetStatus.REJECTED
            db.save_bet(bet)
            db.log_action(bet.id, "rejected_by_user", {})
        else:
            bet.status = BetStatus.EXPIRED
            db.save_bet(bet)
            db.log_action(bet.id, "expired", {})

    async def execute_bet(self, bet: StructuredBet) -> None:
        bet.status = BetStatus.EXECUTING
        db.save_bet(bet)
        db.log_action(bet.id, "executing_start", {"bookmaker": bet.bookmaker})

        try:
            adapter = get_adapter(bet.bookmaker)
        except (SelectorsNotConfigured, ValueError) as e:
            await self._fail_bet(bet, "adapter_init", str(e))
            return

        try:
            await adapter.open()
        except SessionExpiredError as e:
            await self._fail_bet(bet, "session_expired", str(e))
            return
        except Exception as e:
            await self._fail_bet(bet, "browser_open", str(e))
            return

        try:
            leg_results = []
            for i, leg in enumerate(bet.legs):
                r = await adapter.search_and_select_leg(leg, i)
                leg_results.append(r)
                db.log_action(bet.id, f"leg_{i}_selected", r.model_dump())
                if not r.found or r.mismatch_reasons:
                    await self._abort_mismatch(bet, adapter, leg_results)
                    return

            balance = await adapter.get_balance()
            stake = staking.compute_stake(bet.bookmaker, balance)
            bet.stake_amount = stake
            await adapter.set_stake(stake)

            screenshot, raw_text = await adapter.capture_slip()
            slip = SlipSnapshot(leg_results=leg_results, stake_entered=stake, screenshot_path=screenshot, raw_slip_text=raw_text)
            db.log_action(bet.id, "slip_captured", slip.model_dump())

            if slip.has_mismatch():
                await self._abort_mismatch(bet, adapter, leg_results, screenshot)
                return

            result = await adapter.submit()
            db.log_action(bet.id, "submit_result", result.model_dump())

            if result.stopped_before_submit:
                bet.status = BetStatus.STOPPED_FOR_REVIEW
                db.save_bet(bet)
                await self.confirmation.notify(
                    f"🟠 Cupon armado y verificado en {bet.bookmaker} (monto {stake}), pero "
                    f"STOP_BEFORE_FINAL_SUBMIT esta activo: entra tu a confirmarlo manualmente en el "
                    f"navegador, o desactiva ese flag en .env una vez que hayas validado los selectores.",
                    screenshot_path=result.confirmation_screenshot_path,
                )
            elif result.submitted:
                bet.status = BetStatus.PLACED
                db.save_bet(bet)
                await self.confirmation.notify(
                    f"✅ Apuesta colocada en {bet.bookmaker}. Monto: {stake}. "
                    f"Ticket: {result.bookmaker_ticket_id or 'N/D'}",
                    screenshot_path=result.confirmation_screenshot_path,
                )
            else:
                await self._fail_bet(bet, "submit_failed", result.error or "error desconocido al enviar")
        except RiskBlocked as e:
            bet.status = BetStatus.RISK_BLOCKED
            db.save_bet(bet)
            db.log_action(bet.id, "risk_blocked", {"reason": e.reason})
            await self.confirmation.notify(
                f"⛔️ Apuesta NO ejecutada — bloqueada por gestion de riesgo: {e.reason}\n\n{bet.summary_text()}"
            )
        except Exception as e:
            await self._fail_bet(bet, "execution_exception", str(e))
        finally:
            await adapter.close()

    async def _abort_mismatch(self, bet: StructuredBet, adapter, leg_results, screenshot: Optional[str] = None) -> None:
        if screenshot is None:
            try:
                screenshot, _ = await adapter.capture_slip()
            except Exception:
                screenshot = None
        bet.status = BetStatus.VERIFICATION_MISMATCH
        db.save_bet(bet)
        reasons = [r for leg_r in leg_results for r in leg_r.mismatch_reasons]
        not_found = [leg_r.leg_index for leg_r in leg_results if not leg_r.found]
        db.log_action(bet.id, "verification_mismatch", {"reasons": reasons, "not_found_legs": not_found})
        await self.confirmation.notify(
            f"🛑 ABORTADO — lo que ofrece {bet.bookmaker} NO coincide exactamente con la apuesta "
            f"original. Nunca se sustituye una seleccion por otra parecida.\n\n"
            f"Motivos: {'; '.join(reasons) or 'seleccion no encontrada'}\n\n{bet.summary_text()}",
            screenshot_path=screenshot,
        )

    async def _fail_bet(self, bet: StructuredBet, stage: str, error: str) -> None:
        bet.status = BetStatus.FAILED
        db.save_bet(bet)
        db.log_action(bet.id, f"failed_{stage}", {"error": error})
        log.error(f"[orchestrator] apuesta {bet.id} fallo en etapa '{stage}': {error}")
        await self.confirmation.notify(f"❌ Error procesando apuesta (etapa: {stage}): {error}\n\n{bet.summary_text()}")


async def main() -> None:
    orchestrator_holder: dict[str, Orchestrator] = {}

    async def _on_unit(channel_id: str, message_ids: list[int], image_paths: list[str], text: Optional[str]) -> None:
        await orchestrator_holder["instance"].handle_unit(channel_id, message_ids, image_paths, text)

    monitor = TelegramMonitor(on_unit=_on_unit)
    confirmation = ConfirmationManager(monitor.client)
    confirmation.register_handlers()
    orchestrator_holder["instance"] = Orchestrator(confirmation)

    log.info("[orchestrator] iniciando sistema 24/7...")
    await monitor.run_forever()


if __name__ == "__main__":
    asyncio.run(main())
