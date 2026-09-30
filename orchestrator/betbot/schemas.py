from __future__ import annotations

import uuid
from datetime import datetime, timezone
from enum import Enum
from typing import Optional

from pydantic import BaseModel, Field


def new_id() -> str:
    return uuid.uuid4().hex[:16]


class BetType(str, Enum):
    SINGLE = "single"
    DOUBLE = "double"
    PARLAY = "parlay"


class BetStatus(str, Enum):
    PENDING_INTERPRETATION = "pending_interpretation"
    NEEDS_CONFIRMATION = "needs_confirmation"
    CONFIRMED = "confirmed"
    REJECTED = "rejected"
    EXPIRED = "expired"
    EXECUTING = "executing"
    STOPPED_FOR_REVIEW = "stopped_for_review"  # cupon armado, esperando clic humano final
    PLACED = "placed"
    VERIFICATION_MISMATCH = "verification_mismatch"
    RISK_BLOCKED = "risk_blocked"
    FAILED = "failed"


class Leg(BaseModel):
    event: str
    sport: Optional[str] = None
    competition: Optional[str] = None
    participants: list[str] = Field(default_factory=list)
    event_datetime_raw: Optional[str] = None
    market: str
    selection: str
    line: Optional[str] = None  # handicap / total (ej "-1.5", "Over 2.5")
    odds_raw: str
    odds_decimal: Optional[float] = None
    odds_format: Optional[str] = None
    confidence: float = 0.0
    ambiguity_reasons: list[str] = Field(default_factory=list)


class StructuredBet(BaseModel):
    id: str = Field(default_factory=new_id)
    source_message_ids: list[int] = Field(default_factory=list)
    bet_type: BetType
    legs: list[Leg]
    overall_confidence: float = 0.0
    status: BetStatus = BetStatus.PENDING_INTERPRETATION
    raw_text: Optional[str] = None
    image_paths: list[str] = Field(default_factory=list)
    created_at: str = Field(default_factory=lambda: datetime.now(timezone.utc).isoformat())
    bookmaker: Optional[str] = None
    stake_amount: Optional[float] = None
    ambiguity_reasons: list[str] = Field(default_factory=list)
    rejection_reason: Optional[str] = None

    def summary_text(self) -> str:
        lines = [f"TIPO: {self.bet_type.value.upper()}  (confianza: {self.overall_confidence:.0%})"]
        for i, leg in enumerate(self.legs, 1):
            lines.append(f"\n{i}. {leg.event}")
            if leg.competition:
                lines.append(f"   Competicion: {leg.competition}")
            lines.append(f"   Mercado: {leg.market}")
            lines.append(f"   Seleccion: {leg.selection}" + (f" ({leg.line})" if leg.line else ""))
            lines.append(f"   Momio: {leg.odds_raw}" + (f"  [dec {leg.odds_decimal}]" if leg.odds_decimal else ""))
            if leg.ambiguity_reasons:
                lines.append(f"   ⚠️ Dudas: {', '.join(leg.ambiguity_reasons)}")
        if self.ambiguity_reasons:
            lines.append(f"\n⚠️ Pendiente de confirmacion: {', '.join(self.ambiguity_reasons)}")
        if self.stake_amount:
            lines.append(f"\nMonto: {self.stake_amount}")
        return "\n".join(lines)


class VerificationResult(BaseModel):
    matches: bool
    confidence: float
    discrepancies: list[str] = Field(default_factory=list)


class LegMatchResult(BaseModel):
    leg_index: int
    found: bool
    odds_found_raw: Optional[str] = None
    odds_found_decimal: Optional[float] = None
    selection_label_found: Optional[str] = None
    mismatch_reasons: list[str] = Field(default_factory=list)


class SlipSnapshot(BaseModel):
    leg_results: list[LegMatchResult]
    stake_entered: Optional[float] = None
    screenshot_path: Optional[str] = None
    raw_slip_text: Optional[str] = None

    def has_mismatch(self) -> bool:
        return any((not r.found) or r.mismatch_reasons for r in self.leg_results)


class SubmitResult(BaseModel):
    submitted: bool
    stopped_before_submit: bool
    confirmation_screenshot_path: Optional[str] = None
    bookmaker_ticket_id: Optional[str] = None
    error: Optional[str] = None
