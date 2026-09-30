#!/usr/bin/env bash
# Correr betbot en primer plano para pruebas locales (Ctrl+C para detener).
set -euo pipefail
cd "$(dirname "$0")/.."
source .venv/bin/activate
python -m betbot.orchestrator
