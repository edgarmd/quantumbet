"""Lista los canales y grupos de los que tu cuenta YA es miembro, con su id numerico.

Uso:
    python scripts/list_channels.py              # todos los canales y grupos (archivados incluidos)
    python scripts/list_channels.py picks vip    # solo los que contienen ese texto en el nombre

Al final imprime una linea TG_CHANNELS=... lista para pegar en .env con los ids mostrados.

SOLO LECTURA: usa la sesion existente (no pide codigo; si no hay sesion, termina) y solo lee la
lista de dialogos. No se une, no sale, no marca como leido, no envia nada. El id (-100...) no
caduca: no hace falta el link de invitacion de un canal del que ya eres miembro.

Detén el bot antes de correrlo: comparten el archivo .session (SQLite) y dos procesos a la vez
pueden dar "database is locked".
"""
from __future__ import annotations

import asyncio
import sys
import unicodedata
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from telethon import TelegramClient  # noqa: E402
from telethon.tl.types import Channel, Chat  # noqa: E402

from betbot.config import settings  # noqa: E402


def fold(text: str) -> str:
    return "".join(c for c in unicodedata.normalize("NFD", text) if unicodedata.category(c) != "Mn").lower()


async def main(query: str) -> None:
    client = TelegramClient(settings.tg_session_name, settings.tg_api_id, settings.tg_api_hash)
    await client.connect()
    try:
        if not await client.is_user_authorized():
            sys.exit("No hay sesion de Telegram autorizada: corre primero el bot una vez para iniciar sesion.")
        monitored = {str(c) for c in settings.tg_channel_list}
        rows = []
        async for d in client.iter_dialogs():  # archivados incluidos (sin filtro de carpeta)
            e = d.entity
            if not isinstance(e, (Channel, Chat)):
                continue
            kind = "canal" if isinstance(e, Channel) and e.broadcast else "grupo"
            username = f"@{e.username}" if getattr(e, "username", None) else ""
            if query and query not in fold(f"{d.name} {username}"):
                continue
            mark = "●" if str(d.id) in monitored or username in monitored else " "
            rows.append((mark, str(d.id), kind, "archivado" if d.archived else "", username, d.name))
    finally:
        await client.disconnect()

    for r in rows:
        print(f"{r[0]} {r[1]:>16}  {r[2]:<5}  {r[3]:<9}  {r[4]:<24}  {r[5]}")
    print(f"\n{len(rows)} chats · ● = ya en TG_CHANNELS")
    if rows:
        print("\nTG_CHANNELS=" + ",".join(r[1] for r in rows))


if __name__ == "__main__":
    asyncio.run(main(fold(" ".join(sys.argv[1:]))))
