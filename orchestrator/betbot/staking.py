"""Gestion de banca y limites de riesgo.

Diseno deliberado: staking plano (% fijo del bankroll, con topes duros), NUNCA martingala /
recuperacion de perdidas subiendo el monto. "Crecer rapido" en apuestas deportivas sin sistema
de ventaja real (edge) casi siempre significa "quebrar rapido" si el staking escala con las
perdidas — por eso este modulo se niega a implementar eso. Los unicos parametros ajustables son
el % por apuesta y los topes de stop-loss (ver .env), no la estrategia en si.
"""
from __future__ import annotations

from datetime import datetime, timezone

from betbot import db
from betbot.config import settings
from betbot.logging_utils import log


class RiskBlocked(Exception):
    def __init__(self, reason: str):
        self.reason = reason
        super().__init__(reason)


def ensure_bankroll_initialized(bookmaker: str, live_balance: float | None) -> float:
    row = db.get_bankroll_row(bookmaker)
    if row is None:
        starting = live_balance if live_balance is not None else settings.bankroll_fallback
        db.init_bankroll(bookmaker, starting)
        row = db.get_bankroll_row(bookmaker)

    today = datetime.now(timezone.utc).date().isoformat()
    if row["date"] != today:
        # nuevo dia: reinicia contador diario, mantiene el semanal salvo que cruce de semana
        current = live_balance if live_balance is not None else row["current_balance"]
        db.update_bankroll(bookmaker, date=today, day_start_balance=current, current_balance=current)
        row = db.get_bankroll_row(bookmaker)

    if live_balance is not None and abs(live_balance - row["current_balance"]) > 0.01:
        db.update_bankroll(bookmaker, current_balance=live_balance)
        row = db.get_bankroll_row(bookmaker)

    return row["current_balance"]


def check_risk_gates(bookmaker: str) -> None:
    """Lanza RiskBlocked si no se debe proceder a ejecutar ninguna apuesta nueva."""
    row = db.get_bankroll_row(bookmaker)
    if row is None:
        return  # aun no inicializado; se inicializara al calcular el stake

    if row["paused"]:
        raise RiskBlocked(f"Sistema pausado manualmente o por limite de riesgo: {row['paused_reason']}")

    day_pnl_pct = (row["current_balance"] - row["day_start_balance"]) / row["day_start_balance"] * 100
    week_pnl_pct = (row["current_balance"] - row["week_start_balance"]) / row["week_start_balance"] * 100

    if day_pnl_pct <= -settings.daily_stop_loss_pct:
        _pause(bookmaker, f"Stop-loss diario alcanzado ({day_pnl_pct:.1f}%)")
        raise RiskBlocked(f"Stop-loss diario alcanzado ({day_pnl_pct:.1f}%)")

    if week_pnl_pct <= -settings.weekly_stop_loss_pct:
        _pause(bookmaker, f"Stop-loss semanal alcanzado ({week_pnl_pct:.1f}%)")
        raise RiskBlocked(f"Stop-loss semanal alcanzado ({week_pnl_pct:.1f}%)")

    if row["consecutive_losses"] >= settings.consecutive_loss_pause:
        _pause(bookmaker, f"{row['consecutive_losses']} perdidas consecutivas")
        raise RiskBlocked(f"{row['consecutive_losses']} perdidas consecutivas — pausado para revision humana")


def compute_stake(bookmaker: str, live_balance: float | None) -> float:
    bankroll = ensure_bankroll_initialized(bookmaker, live_balance)
    check_risk_gates(bookmaker)

    stake = bankroll * settings.stake_pct_per_bet / 100
    if settings.max_stake_abs > 0:
        stake = min(stake, settings.max_stake_abs)

    stake = round(stake, 2)
    if stake <= 0:
        raise RiskBlocked("Stake calculado es <= 0 (bankroll agotado o mal configurado)")

    log.info(f"[staking] bookmaker={bookmaker} bankroll={bankroll} stake={stake}")
    return stake


def _pause(bookmaker: str, reason: str) -> None:
    db.update_bankroll(bookmaker, paused=1, paused_reason=reason)
    log.warning(f"[staking] PAUSADO bookmaker={bookmaker} razon={reason}")


def pause_manually(bookmaker: str, reason: str = "Pausado manualmente via Telegram (/pausar)") -> None:
    row = db.get_bankroll_row(bookmaker)
    if row is None:
        db.init_bankroll(bookmaker, settings.bankroll_fallback)
    _pause(bookmaker, reason)


def resume_manually(bookmaker: str) -> None:
    db.update_bankroll(bookmaker, paused=0, paused_reason=None, consecutive_losses=0)
    log.info(f"[staking] REANUDADO bookmaker={bookmaker}")


def record_result(bookmaker: str, pnl: float) -> None:
    row = db.get_bankroll_row(bookmaker)
    if row is None:
        return
    new_balance = row["current_balance"] + pnl
    consecutive = row["consecutive_losses"] + 1 if pnl < 0 else 0
    db.update_bankroll(bookmaker, current_balance=new_balance, consecutive_losses=consecutive)
    log.info(f"[staking] resultado bookmaker={bookmaker} pnl={pnl} nuevo_balance={new_balance} racha_perdidas={consecutive}")

    if consecutive >= settings.consecutive_loss_pause:
        _pause(bookmaker, f"{consecutive} perdidas consecutivas")


def status_report(bookmaker: str) -> str:
    row = db.get_bankroll_row(bookmaker)
    if row is None:
        return f"{bookmaker}: sin datos de banca todavia."
    day_pnl_pct = (row["current_balance"] - row["day_start_balance"]) / row["day_start_balance"] * 100
    week_pnl_pct = (row["current_balance"] - row["week_start_balance"]) / row["week_start_balance"] * 100
    estado = "PAUSADO ⛔️" if row["paused"] else "activo ✅"
    lines = [
        f"Banca {bookmaker}: {row['current_balance']:.2f} ({estado})",
        f"  PnL dia: {day_pnl_pct:+.1f}%  |  PnL semana: {week_pnl_pct:+.1f}%",
        f"  Perdidas consecutivas: {row['consecutive_losses']}",
    ]
    if row["paused"]:
        lines.append(f"  Razon pausa: {row['paused_reason']}")
    return "\n".join(lines)
