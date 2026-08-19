"""Interpretacion de apuestas: OCR/vision + reconstruccion estructurada + verificacion independiente.

Principio (ver seccion 10 de la especificacion): preferir "no estoy seguro" a "voy a asumir".
Por eso la extraccion y la verificacion son DOS llamadas independientes al modelo — la segunda
no ve el razonamiento de la primera, solo el JSON resultante + la imagen/texto original, y su
trabajo es intentar encontrarle fallas (patron de verificacion adversarial).
"""
from __future__ import annotations

import base64
import mimetypes
from pathlib import Path
from typing import Optional

import anthropic

from betbot.config import settings
from betbot.odds import parse_odds
from betbot.schemas import BetStatus, BetType, Leg, StructuredBet, VerificationResult

_client = anthropic.Anthropic(api_key=settings.anthropic_api_key)

LEG_SCHEMA = {
    "type": "object",
    "properties": {
        "event": {"type": "string", "description": "Ej: 'Real Madrid vs Barcelona'"},
        "sport": {"type": "string"},
        "competition": {"type": "string"},
        "participants": {"type": "array", "items": {"type": "string"}},
        "event_datetime_raw": {"type": "string", "description": "Fecha/hora tal como aparece, sin normalizar"},
        "market": {"type": "string", "description": "Ej: Moneyline, Handicap, Total, Prop"},
        "selection": {"type": "string"},
        "line": {"type": "string", "description": "Handicap o linea de total, ej '-1.5' o 'Over 2.5'"},
        "odds_raw": {"type": "string", "description": "Momio EXACTO tal como aparece (ej '-120', '1.83', '5/6')"},
        "confidence": {"type": "number", "minimum": 0, "maximum": 1},
        "ambiguity_reasons": {
            "type": "array", "items": {"type": "string"},
            "description": "Vacio si no hay dudas. Si algo es ilegible o ambiguo, decir por que aqui en vez de adivinar.",
        },
    },
    "required": ["event", "market", "selection", "odds_raw", "confidence", "ambiguity_reasons"],
}

EXTRACT_TOOL = {
    "name": "record_structured_bet",
    "description": "Registra la apuesta interpretada de forma estructurada.",
    "input_schema": {
        "type": "object",
        "properties": {
            "bet_type": {"type": "string", "enum": ["single", "double", "parlay"]},
            "legs": {"type": "array", "items": LEG_SCHEMA, "minItems": 1},
            "overall_confidence": {"type": "number", "minimum": 0, "maximum": 1},
            "ambiguity_reasons": {"type": "array", "items": {"type": "string"}},
        },
        "required": ["bet_type", "legs", "overall_confidence", "ambiguity_reasons"],
    },
}

VERIFY_TOOL = {
    "name": "record_verification",
    "description": "Registra el resultado de auditar independientemente una apuesta ya interpretada.",
    "input_schema": {
        "type": "object",
        "properties": {
            "matches": {"type": "boolean", "description": "true solo si el JSON representa fielmente TODO lo visible en el original"},
            "confidence": {"type": "number", "minimum": 0, "maximum": 1},
            "discrepancies": {"type": "array", "items": {"type": "string"}},
        },
        "required": ["matches", "confidence", "discrepancies"],
    },
}

EXTRACT_PROMPT = """Eres un analista experto en apuestas deportivas. Se te presenta una apuesta (imagen y/o texto) \
publicada en un canal de Telegram. Tu trabajo es reconstruirla de forma estructurada, NO solo transcribir texto.

Reglas estrictas:
- Si un dato es ilegible, ambiguo, o admite mas de una interpretacion, NO lo inventes ni asumas el valor mas probable. \
Pon tu mejor lectura pero agrega una razon en ambiguity_reasons explicando la duda.
- El momio (odds_raw) debe ser EXACTO tal como aparece, sin normalizar formato.
- Si hay varias selecciones (doble o parlay), cada una es un "leg" independiente.
- confidence por leg y overall_confidence deben reflejar honestamente tu certeza (0 a 1). Si dudas, baja el numero, \
no lo infles.

Texto adicional de Telegram (puede estar vacio):
---
{text}
---

Registra tu interpretacion usando la herramienta record_structured_bet."""

VERIFY_PROMPT = """Eres un auditor esceptico e independiente. Te dan (a) la apuesta original (imagen/texto) y (b) una \
interpretacion en JSON que otro analista ya hizo. Tu trabajo es intentar encontrarle fallas a esa interpretacion, \
NO confirmarla por default.

Revisa con cuidado: evento correcto, equipos/participantes correctos, mercado correcto, seleccion correcta, \
linea/hándicap correcto, momio EXACTO (compara caracter por caracter contra la imagen/texto), numero de selecciones \
correcto, tipo de apuesta correcto.

Si encuentras cualquier discrepancia, por minima que sea, o si el JSON asumio algo que en el original es ambiguo, \
repórtalo en discrepancies y pon matches=false. Solo pon matches=true si estas realmente seguro de que coincide \
en su totalidad.

JSON a auditar:
---
{bet_json}
---

Texto adicional de Telegram (puede estar vacio):
---
{text}
---

Registra tu auditoria usando la herramienta record_verification."""


def _image_block(path: str) -> dict:
    media_type = mimetypes.guess_type(path)[0] or "image/jpeg"
    data = base64.standard_b64encode(Path(path).read_bytes()).decode("utf-8")
    return {"type": "image", "source": {"type": "base64", "media_type": media_type, "data": data}}


def _tool_call_input(message, tool_name: str) -> dict:
    for block in message.content:
        if block.type == "tool_use" and block.name == tool_name:
            return block.input
    raise RuntimeError(f"El modelo no invoco la herramienta esperada '{tool_name}'")


def _normalize_leg_odds(leg_dict: dict) -> dict:
    try:
        decimal, fmt = parse_odds(leg_dict["odds_raw"])
        leg_dict["odds_decimal"] = decimal
        leg_dict["odds_format"] = fmt
    except ValueError as e:
        leg_dict.setdefault("ambiguity_reasons", [])
        leg_dict["ambiguity_reasons"].append(f"Momio no interpretable con confianza: {e}")
    return leg_dict


def extract_bet(image_paths: list[str], text: Optional[str], source_message_ids: list[int]) -> StructuredBet:
    content = [_image_block(p) for p in image_paths]
    content.append({"type": "text", "text": EXTRACT_PROMPT.format(text=text or "(sin texto)")})

    message = _client.messages.create(
        model=settings.anthropic_model,
        max_tokens=4096,
        tools=[EXTRACT_TOOL],
        tool_choice={"type": "tool", "name": "record_structured_bet"},
        messages=[{"role": "user", "content": content}],
    )
    result = _tool_call_input(message, "record_structured_bet")

    legs = [Leg(**_normalize_leg_odds(dict(leg))) for leg in result["legs"]]
    bet = StructuredBet(
        source_message_ids=source_message_ids,
        bet_type=BetType(result["bet_type"]),
        legs=legs,
        overall_confidence=result["overall_confidence"],
        raw_text=text,
        image_paths=image_paths,
        ambiguity_reasons=list(result.get("ambiguity_reasons", [])),
    )
    return bet


def verify_bet(bet: StructuredBet) -> VerificationResult:
    content = [_image_block(p) for p in bet.image_paths]
    content.append({
        "type": "text",
        "text": VERIFY_PROMPT.format(bet_json=bet.model_dump_json(indent=2), text=bet.raw_text or "(sin texto)"),
    })

    message = _client.messages.create(
        model=settings.anthropic_model,
        max_tokens=2048,
        tools=[VERIFY_TOOL],
        tool_choice={"type": "tool", "name": "record_verification"},
        messages=[{"role": "user", "content": content}],
    )
    result = _tool_call_input(message, "record_verification")
    return VerificationResult(**result)


def interpret_and_validate(image_paths: list[str], text: Optional[str], source_message_ids: list[int]) -> StructuredBet:
    bet = extract_bet(image_paths, text, source_message_ids)
    verification = verify_bet(bet)

    combined_confidence = min(bet.overall_confidence, verification.confidence)
    bet.overall_confidence = combined_confidence

    reasons = list(bet.ambiguity_reasons)
    if not verification.matches:
        reasons.extend(verification.discrepancies)
    for leg in bet.legs:
        reasons.extend(leg.ambiguity_reasons)

    # El interprete SIEMPRE deja la apuesta en NEEDS_CONFIRMATION: decidir si se ejecuta
    # automaticamente (alta confianza + dentro de limites de riesgo) o si se espera confirmacion
    # humana es responsabilidad del orquestador (ver orchestrator.py + staking.py), nunca de esta
    # capa de interpretacion.
    bet.status = BetStatus.NEEDS_CONFIRMATION
    bet.ambiguity_reasons = reasons

    return bet
