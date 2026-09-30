"""Normalizacion de momios/cuotas entre formatos (americano, decimal, fraccional)."""
from __future__ import annotations

import re


def american_to_decimal(american: float) -> float:
    if american > 0:
        return round(1 + american / 100, 4)
    return round(1 + 100 / abs(american), 4)


def decimal_to_american(decimal: float) -> float:
    if decimal >= 2.0:
        return round((decimal - 1) * 100, 0)
    return round(-100 / (decimal - 1), 0)


def parse_odds(raw: str) -> tuple[float, str]:
    """Devuelve (valor_decimal, formato_original) a partir de un texto de momio.

    Soporta: americano ("-120", "+105"), decimal ("1.83"), fraccional ("5/6").
    Lanza ValueError si no se puede interpretar con confianza.
    """
    raw = raw.strip()

    m = re.fullmatch(r"([+-]\d{2,5})", raw)
    if m:
        american = float(m.group(1))
        return american_to_decimal(american), "american"

    m = re.fullmatch(r"(\d+)\s*/\s*(\d+)", raw)
    if m:
        num, den = float(m.group(1)), float(m.group(2))
        return round(1 + num / den, 4), "fractional"

    m = re.fullmatch(r"\d+(\.\d+)?", raw)
    if m:
        value = float(raw)
        if value <= 1.0:
            raise ValueError(f"Momio decimal invalido: {raw}")
        return round(value, 4), "decimal"

    raise ValueError(f"No se pudo interpretar el formato de momio: {raw!r}")


def odds_drift_pct(received_decimal: float, found_decimal: float) -> float:
    if received_decimal == 0:
        return 100.0
    return abs(found_decimal - received_decimal) / received_decimal * 100
