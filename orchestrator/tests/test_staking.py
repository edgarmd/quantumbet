"""Pruebas de la logica de riesgo/banca — la parte mas critica para no quebrar la cuenta."""
import os
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

os.environ.setdefault("TG_API_ID", "1")
os.environ.setdefault("TG_API_HASH", "x")
os.environ.setdefault("TG_PHONE", "+10000000000")
os.environ.setdefault("TG_CHANNELS", "@x")
os.environ.setdefault("ANTHROPIC_API_KEY", "sk-x")

import pytest

from betbot.config import settings


@pytest.fixture(autouse=True)
def temp_db(tmp_path, monkeypatch):
    from betbot import db

    monkeypatch.setattr(settings, "db_path", str(tmp_path / "test.sqlite3"))
    if hasattr(db._local, "conn"):
        db._local.conn.close()
        del db._local.conn
    yield
    if hasattr(db._local, "conn"):
        db._local.conn.close()
        del db._local.conn


def test_compute_stake_flat_percentage(monkeypatch):
    from betbot import staking

    monkeypatch.setattr(settings, "stake_pct_per_bet", 2.0)
    monkeypatch.setattr(settings, "max_stake_abs", 0.0)
    stake = staking.compute_stake("testbook", live_balance=1000.0)
    assert stake == 20.0


def test_max_stake_abs_caps_stake(monkeypatch):
    from betbot import staking

    monkeypatch.setattr(settings, "stake_pct_per_bet", 10.0)
    monkeypatch.setattr(settings, "max_stake_abs", 15.0)
    stake = staking.compute_stake("testbook_cap", live_balance=1000.0)
    assert stake == 15.0


def test_daily_stop_loss_blocks(monkeypatch):
    from betbot import db, staking

    monkeypatch.setattr(settings, "daily_stop_loss_pct", 5.0)
    staking.ensure_bankroll_initialized("testbook2", 1000.0)
    db.update_bankroll("testbook2", current_balance=900.0)  # -10%, supera el 5% de tope

    with pytest.raises(staking.RiskBlocked):
        staking.check_risk_gates("testbook2")

    row = db.get_bankroll_row("testbook2")
    assert row["paused"] == 1


def test_consecutive_loss_pause(monkeypatch):
    from betbot import staking

    monkeypatch.setattr(settings, "consecutive_loss_pause", 2)
    staking.ensure_bankroll_initialized("testbook3", 1000.0)
    staking.record_result("testbook3", -10)
    staking.record_result("testbook3", -10)

    with pytest.raises(staking.RiskBlocked):
        staking.check_risk_gates("testbook3")


def test_win_resets_consecutive_losses(monkeypatch):
    from betbot import db, staking

    monkeypatch.setattr(settings, "consecutive_loss_pause", 2)
    staking.ensure_bankroll_initialized("testbook4", 1000.0)
    staking.record_result("testbook4", -10)
    staking.record_result("testbook4", 20)  # gana, resetea racha

    row = db.get_bankroll_row("testbook4")
    assert row["consecutive_losses"] == 0
    staking.check_risk_gates("testbook4")  # no debe lanzar


def test_manual_pause_resume():
    from betbot import staking

    staking.pause_manually("testbook5", "prueba")
    with pytest.raises(staking.RiskBlocked):
        staking.check_risk_gates("testbook5")

    staking.resume_manually("testbook5")
    staking.check_risk_gates("testbook5")  # no debe lanzar tras reanudar
