"""Escanea el historial reciente de los canales monitoreados (no solo mensajes nuevos), interpreta
cada apuesta con el mismo pipeline de vision que el orquestador en vivo, y para las que son de una
sola seleccion intenta prepararlas en quantumbet — nunca aposta, solo prepara/verifica.

Por que existe: probar el adaptador Leg -> BetRequest solo contra examples/ sinteticos no dice nada
de como hablan los tipsters reales. Esto corre el mapeo contra tips reales para encontrar huecos
del heuristico (nombres de deporte/mercado no reconocidos, etc.) y depurarlos con evidencia real.

Uso: python scripts/backfill_replay.py [max_dias_atras=2]
No corras esto al mismo tiempo que `python -m betbot.orchestrator` (misma sesion de Telegram).

Por que filtra por fecha y no por cantidad de mensajes: las apuestas de tipsters son de un partido
concreto en una fecha concreta — una de hace una semana ya paso y no aplica hoy. Solo lo de hoy (o
1-2 dias, por si el tip es para un partido de pasado manana) es realmente accionable.
"""
from __future__ import annotations

import asyncio
import sys
from datetime import datetime, timedelta, timezone
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from telethon import TelegramClient

from betbot import interpreter
from betbot.bookmakers.quantumbet_adapter import QuantumbetMappingError, QuantumbetPlaydoitAdapter, leg_to_bet_request
from betbot.config import settings
from betbot.schemas import BetType
from betbot.telegram_listener import looks_like_bet_text

MAX_AGE_DAYS = float(sys.argv[1]) if len(sys.argv) > 1 else 2.0
SAFETY_MESSAGE_CAP = 500  # tope duro por canal para no iterar sin fin si un canal esta inactivo


async def fetch_units(client: TelegramClient, channel: str) -> list[dict]:
    """Mismo agrupamiento de albums que telegram_listener.py, pero sobre historial (iter_messages,
    mas reciente primero) acotado a MAX_AGE_DAYS."""
    entity = await client.get_entity(channel)
    cutoff = datetime.now(timezone.utc) - timedelta(days=MAX_AGE_DAYS)
    groups: dict[str, dict] = {}
    singles: list[dict] = []
    async for message in client.iter_messages(entity, limit=SAFETY_MESSAGE_CAP):
        if message.date < cutoff:
            break  # mas reciente primero: ya salimos de la ventana de interes
        if not message.text and not message.photo:
            continue
        image_path = None
        if message.photo:
            image_path = str(Path(settings.images_dir) / f"backfill_{entity.id}_{message.id}.jpg")
            if not Path(image_path).exists():
                await message.download_media(file=image_path)
        gid = str(message.grouped_id) if message.grouped_id else None
        if gid:
            entry = groups.setdefault(gid, {"message_ids": [], "images": [], "text": None, "date": message.date})
            entry["message_ids"].append(message.id)
            if image_path:
                entry["images"].append(image_path)
            if message.text and not entry["text"]:
                entry["text"] = message.text
        else:
            singles.append({
                "message_ids": [message.id], "images": [image_path] if image_path else [],
                "text": message.text, "date": message.date,
            })
    return list(groups.values()) + singles


async def main() -> None:
    client = TelegramClient(settings.tg_session_name, settings.tg_api_id, settings.tg_api_hash)
    await client.start(phone=lambda: settings.tg_phone)

    all_units: list[dict] = []
    for channel in settings.tg_channel_list:
        try:
            units = await fetch_units(client, channel)
        except Exception as e:
            print(f"[{channel}] no se pudo leer historial: {e}")
            continue
        print(f"[{channel}] {len(units)} unidades de mensaje en los ultimos {MAX_AGE_DAYS} dias")
        for u in units:
            u["channel"] = channel
        all_units.extend(units)

    await client.disconnect()

    candidates = [u for u in all_units if u["images"] or (u["text"] and looks_like_bet_text(u["text"]))]
    candidates.sort(key=lambda u: u["date"], reverse=True)
    print(f"\n{len(candidates)}/{len(all_units)} mensajes parecen apuestas (texto con momio/mercado, o imagen)\n")

    adapter = QuantumbetPlaydoitAdapter()
    await adapter.open()

    results: list[dict] = []

    def finish(row: dict) -> None:
        results.append(row)
        print(f"[{len(results)}/{len(candidates)}] {row}", flush=True)

    for u in candidates:
        row: dict = {"channel": u["channel"], "sent_at": u["date"].isoformat()}
        try:
            bet = interpreter.interpret_and_validate(u["images"], u["text"], u["message_ids"])
        except Exception as e:
            row["outcome"] = f"INTERPRET_ERROR: {e}"
            finish(row)
            continue

        row.update(bet_type=bet.bet_type.value, legs=len(bet.legs), confidence=round(bet.overall_confidence, 2))
        if bet.bet_type != BetType.SINGLE:
            row["outcome"] = "SKIP (parlay/doble — quantumbet solo soporta una seleccion, ver PROGRESO.md)"
            finish(row)
            continue

        leg = bet.legs[0]
        row["leg"] = f"{leg.event} | {leg.sport} | {leg.market} | {leg.selection} | {leg.line or ''} | {leg.odds_raw}"
        try:
            payload = leg_to_bet_request(leg, f"backfill-{bet.id}", stake=None)
        except QuantumbetMappingError as e:
            row["outcome"] = f"MAPPING_ERROR: {e}"
            finish(row)
            continue

        try:
            prep = await adapter._prepare(payload)
        except Exception as e:
            row["outcome"] = f"HTTP_ERROR: {e}"
            finish(row)
            continue

        status = prep.get("status")
        if status != "READY":
            err = prep.get("error") or {}
            row["outcome"] = f"{status} — {err.get('code')}: {err.get('message')}"
        else:
            sel = prep["resolved"]["selection"]
            row["outcome"] = f"READY — {prep['resolved']['event']['name']} · {sel['name']} @ {sel['priceDecimal']}"
            await adapter._client.post("/v1/betslip/clear")  # no dejar el cupon de prueba armado
        finish(row)

    await adapter.close()

    print("\n=== RESULTADOS ===")
    for r in results:
        print(r)

    ready = sum(1 for r in results if str(r.get("outcome", "")).startswith("READY"))
    print(f"\n{ready}/{len(results)} listas (READY) de {len(candidates)} candidatas revisadas")


if __name__ == "__main__":
    asyncio.run(main())
