from __future__ import annotations

import logging
import sys
from pathlib import Path

from betbot.config import settings


def setup_logging() -> logging.Logger:
    logger = logging.getLogger("betbot")
    if logger.handlers:
        return logger
    logger.setLevel(logging.INFO)

    fmt = logging.Formatter("%(asctime)s %(levelname)s [%(name)s] %(message)s")

    console = logging.StreamHandler(sys.stdout)
    console.setFormatter(fmt)
    logger.addHandler(console)

    file_handler = logging.FileHandler(Path(settings.log_dir) / "betbot.log", encoding="utf-8")
    file_handler.setFormatter(fmt)
    logger.addHandler(file_handler)

    return logger


log = setup_logging()
