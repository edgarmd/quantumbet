"""Monitoreo 24/7 del canal de Telegram.

Responsabilidad de este modulo: SOLO transporte — detectar mensajes nuevos, agrupar
albums (varias imagenes de una misma apuesta), descargar imagenes, deduplicar, y entregar
"unidades de mensaje" ya ensambladas al callback que registre el orquestador. La decision de
si algo es una apuesta nueva, un complemento de una apuesta reciente, o algo irrelevante,
vive en orchestrator.py — este modulo no interpreta contenido.
"""
from __future__ import annotations

import asyncio
import re
from pathlib import Path
from typing import Awaitable, Callable, Optional

from telethon import TelegramClient, events
from telethon.errors import SessionPasswordNeededError

from betbot import db
from betbot.config import settings
from betbot.logging_utils import log

MediaGroupBuffer = dict[str, dict]

ALBUM_FLUSH_DELAY_SECONDS = 2.5

OnUnitCallback = Callable[[str, list[int], list[str], Optional[str]], Awaitable[None]]


class TelegramMonitor:
    def __init__(self, on_unit: OnUnitCallback):
        self.client = TelegramClient(settings.tg_session_name, settings.tg_api_id, settings.tg_api_hash)
        self.on_unit = on_unit
        self._pending_groups: MediaGroupBuffer = {}
        self._lock = asyncio.Lock()
        self._handlers_registered = False

    def register_handlers(self) -> None:
        """Registra el handler UNA sola vez (usa filtro por username/id, no requiere estar
        conectado todavia). Evita duplicar el procesamiento de mensajes tras cada reconexion."""
        if self._handlers_registered:
            return
        self._handlers_registered = True

        @self.client.on(events.NewMessage(chats=settings.tg_channel_list))
        async def _handler(event):
            await self._handle_message(event, str(event.chat_id))

    async def start(self) -> None:
        await self.client.start(phone=lambda: settings.tg_phone)
        me = await self.client.get_me()
        log.info(f"[telegram] conectado como {me.username or me.id}")

        # Lectura de dialogos (solo lectura): llena la cache de entidades de la sesion para que los
        # ids numericos (-100...) se resuelvan sin link de invitacion. Un link caducado falla aunque
        # sigas siendo miembro; el id nunca caduca. NUNCA salir/volver a unirse para "arreglarlo".
        await self.client.get_dialogs()
        for channel in settings.tg_channel_list:
            try:
                entity = await self.client.get_entity(channel)
                log.info(f"[telegram] monitoreando canal '{channel}' (id={entity.id}) 24/7")
            except Exception as e:
                log.error(
                    f"[telegram] no se pudo resolver el canal '{channel}': {e}. "
                    "Usa su id numerico en TG_CHANNELS: `python scripts/list_channels.py` lista "
                    "todos los canales de los que ya eres miembro (no hace falta el link)."
                )

        await self._notify_admin_startup()

    async def run_forever(self) -> None:
        """Supervisor con reconexion automatica. Nunca deja morir el proceso por un error de red."""
        self.register_handlers()
        backoff = 5
        while True:
            try:
                await self.start()
                await self.client.run_until_disconnected()
                log.warning("[telegram] desconectado, reintentando...")
            except SessionPasswordNeededError:
                log.error("[telegram] la cuenta tiene verificacion en dos pasos; configura TG_PHONE/2FA manualmente")
                raise
            except Exception as e:
                log.error(f"[telegram] error de conexion: {e}. Reintentando en {backoff}s")
                await asyncio.sleep(backoff)
                backoff = min(backoff * 2, 300)
                continue
            backoff = 5

    async def _handle_message(self, event, channel_id: str) -> None:
        message = event.message
        if db.already_processed(channel_id, message.id):
            return

        grouped_id = str(message.grouped_id) if message.grouped_id else None
        db.mark_processed(channel_id, message.id, grouped_id, linked_bet_id=None)

        image_path: Optional[str] = None
        if message.photo:
            image_path = str(Path(settings.images_dir) / f"{channel_id}_{message.id}.jpg")
            await message.download_media(file=image_path)

        text = message.text or None

        if grouped_id:
            await self._buffer_album(channel_id, grouped_id, message.id, image_path, text)
        else:
            images = [image_path] if image_path else []
            await self.on_unit(channel_id, [message.id], images, text)

    async def _buffer_album(
        self, channel_id: str, grouped_id: str, message_id: int, image_path: Optional[str], text: Optional[str]
    ) -> None:
        async with self._lock:
            entry = self._pending_groups.get(grouped_id)
            if entry is None:
                entry = {"channel_id": channel_id, "message_ids": [], "images": [], "text": None}
                self._pending_groups[grouped_id] = entry
                asyncio.create_task(self._flush_album_after_delay(grouped_id))

            entry["message_ids"].append(message_id)
            if image_path:
                entry["images"].append(image_path)
            if text and not entry["text"]:
                entry["text"] = text

    async def _flush_album_after_delay(self, grouped_id: str) -> None:
        await asyncio.sleep(ALBUM_FLUSH_DELAY_SECONDS)
        async with self._lock:
            entry = self._pending_groups.pop(grouped_id, None)
        if entry is None:
            return
        await self.on_unit(entry["channel_id"], entry["message_ids"], entry["images"], entry["text"])

    async def _notify_admin_startup(self) -> None:
        try:
            await self.client.send_message(
                settings.tg_admin_chat,
                "🟢 betbot conectado y monitoreando el canal 24/7.\n"
                "Comandos: /estado /pausar /reanudar",
            )
        except Exception as e:
            log.warning(f"[telegram] no se pudo notificar arranque al admin chat: {e}")


BET_KEYWORD_PATTERN = re.compile(
    r"\b(momio|cuota|moneyline|money\s*line|handicap|hándicap|over|under|parlay|parley|combinada|"
    r"doble|straight|ml\b|hcp\b|total\b)\b",
    re.IGNORECASE,
)
ODDS_PATTERN = re.compile(r"[+-]\d{2,4}\b|\b\d\.\d{2,3}\b")


def looks_like_bet_text(text: str) -> bool:
    if not text or len(text.strip()) < 3:
        return False
    return bool(BET_KEYWORD_PATTERN.search(text) or ODDS_PATTERN.search(text))
