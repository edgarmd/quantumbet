"""Pruebas rapidas sin dependencias externas (no requieren Telegram/Anthropic/Playwright reales)."""
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

import pytest

from betbot.odds import american_to_decimal, decimal_to_american, odds_drift_pct, parse_odds
from betbot.schemas import BetStatus, BetType, Leg, StructuredBet


def test_parse_odds_american():
    assert parse_odds("-120") == (pytest.approx(1.8333, abs=1e-3), "american")
    assert parse_odds("+105") == (pytest.approx(2.05), "american")


def test_parse_odds_decimal():
    assert parse_odds("1.83") == (1.83, "decimal")


def test_parse_odds_fractional():
    value, fmt = parse_odds("5/6")
    assert fmt == "fractional"
    assert value == pytest.approx(1.8333, abs=1e-3)


def test_parse_odds_invalid():
    with pytest.raises(ValueError):
        parse_odds("no se ve bien")


def test_american_decimal_roundtrip():
    assert decimal_to_american(american_to_decimal(150)) == pytest.approx(150, abs=1)
    assert decimal_to_american(american_to_decimal(-150)) == pytest.approx(-150, abs=1)


def test_odds_drift_pct():
    assert odds_drift_pct(2.0, 2.0) == 0
    assert odds_drift_pct(2.0, 2.2) == pytest.approx(10.0)


def test_structured_bet_summary():
    bet = StructuredBet(
        bet_type=BetType.PARLAY,
        legs=[
            Leg(event="Equipo A vs Equipo B", market="Moneyline", selection="Equipo A", odds_raw="-120", confidence=0.95),
            Leg(event="Partido C", market="Total", selection="Over 2.5", line="2.5", odds_raw="-110", confidence=0.8),
        ],
        overall_confidence=0.87,
        status=BetStatus.NEEDS_CONFIRMATION,
    )
    summary = bet.summary_text()
    assert "PARLAY" in summary
    assert "Equipo A vs Equipo B" in summary
    assert "Over 2.5" in summary


def test_structured_bet_ambiguity_shown():
    bet = StructuredBet(
        bet_type=BetType.SINGLE,
        legs=[Leg(event="X vs Y", market="Handicap", selection="X", line="-1.5", odds_raw="1.9", confidence=0.5,
                   ambiguity_reasons=["linea ilegible en la imagen"])],
        overall_confidence=0.5,
    )
    assert "ilegible" in bet.summary_text()
