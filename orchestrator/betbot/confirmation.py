"""Confirmacion humana + comandos de control (kill switch), sobre el mismo cliente de Telegram.

Regla de diseno: ninguna apuesta se ejecuta sin pasar por aqui, salvo el camino de "auto-ejecucion"
que decide el orquestador — y aun asi, ese camino SIEMPRE manda una notificacion informativa por
este mismo canal antes de tocar el navegador, para que quede auditable y el usuario pueda pausar
a tiempo con /pausar.
"""
from __future__ import annotations

import asyncio
from pathlib import Path
from typing import Optional

from telethon import Button, events

from betbot import staking
from betbot.config import settings
from betbot.logging_utils import log
from betbot.schemas import StructuredBet

DEFAULT_CONFIRMATION_TIMEOUT_SECONDS = 600


class ConfirmationManager:
    def __init__(self, client):
        self.client = client
        self._pending: dict[str, asyncio.Future] = {}
        self._admin_id: Optional[int] = None
        self._registered = False

    def register_handlers(self) -> None:
        if self._registered:
            return
        self._registered = True

        @self.client.on(events.CallbackQuery())
        async def _on_callback(event):
            await self._handle_callback(event)

        @self.client.on(events.NewMessage(pattern=r"^/(estado|pausar|reanudar)(\s+\S+)?\s*$"))
        async def _on_command(event):
            if not await self._is_admin(event):
                return
            await self._handle_command(event)

    async def _resolve_admin_id(self) -> int:
        if self._admin_id is None:
            if settings.tg_admin_chat == "me":
                me = await self.client.get_me()
                self._admin_id = me.id
            else:
                entity = await self.client.get_entity(settings.tg_admin_chat)
                self._admin_id = entity.id
        return self._admin_id

    async def _is_admin(self, event) -> bool:
        admin_id = await self._resolve_admin_id()
        return event.chat_id == admin_id or event.sender_id == admin_id

    async def request_confirmation(
        self, bet: StructuredBet, timeout_seconds: int = DEFAULT_CONFIRMATION_TIMEOUT_SECONDS
    ) -> Optional[bool]:
        """None = expiro sin respuesta (no ejecutar). True/False = decision explicita del usuario."""
        loop = asyncio.get_event_loop()
        future = loop.create_future()
        self._pending[bet.id] = future

        buttons = [[Button.inline("✅ Confirmar", data=f"confirm:{bet.id}"),
                    Button.inline("❌ Rechazar", data=f"reject:{bet.id}")]]
        header = "🟡 Apuesta PENDIENTE de confirmacion" if bet.ambiguity_reasons else "🟡 Apuesta lista, confirma para ejecutar"
        await self.client.send_message(
            settings.tg_admin_chat, f"{header}\n\n{bet.summary_text()}", buttons=buttons
        )

        try:
            return await asyncio.wait_for(future, timeout=timeout_seconds)
        except asyncio.TimeoutError:
            self._pending.pop(bet.id, None)
            await self.client.send_message(
                settings.tg_admin_chat,
                f"⏱️ Apuesta {bet.id} expiro sin confirmacion despues de {timeout_seconds}s. No se ejecuto.",
            )
            return None

    async def _handle_callback(self, event) -> None:
        try:
            data = event.data.decode("utf-8")
            action, bet_id = data.split(":", 1)
        except Exception:
            return

        future = self._pending.pop(bet_id, None)
        if future is None or future.done():
            await event.answer("Ya procesada o expirada.")
            return

        if action == "confirm":
            future.set_result(True)
            await event.answer("Confirmado ✅")
        elif action == "reject":
            future.set_result(False)
            await event.answer("Rechazado ❌")

    async def _handle_command(self, event) -> None:
        parts = event.raw_text.strip().split()
        cmd = parts[0].lower()
        bookmaker = parts[1].lower() if len(parts) > 1 else settings.default_bookmaker

        if cmd == "/pausar":
            staking.pause_manually(bookmaker)
            await event.reply(f"⛔️ Pausado: {bookmaker}. Nada se ejecutara hasta /reanudar {bookmaker}")
        elif cmd == "/reanudar":
            staking.resume_manually(bookmaker)
            await event.reply(f"✅ Reanudado: {bookmaker}")
        elif cmd == "/estado":
            report = "\n\n".join(staking.status_report(bm) for bm in ("playdoit", "draftea"))
            await event.reply(report)

    async def notify(self, text: str, screenshot_path: Optional[str] = None) -> None:
        try:
            if screenshot_path and Path(screenshot_path).exists():
                await self.client.send_file(settings.tg_admin_chat, screenshot_path, caption=text)
            else:
                await self.client.send_message(settings.tg_admin_chat, text)
        except Exception as e:
            log.error(f"[confirmation] no se pudo notificar al admin: {e}")
