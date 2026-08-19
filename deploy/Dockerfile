# Imagen oficial de Playwright con Chromium/deps ya instalados (evita problemas de
# `playwright install` en runtimes headless/servidor).
FROM mcr.microsoft.com/playwright/python:v1.46.0-jammy

WORKDIR /app

COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt

COPY . .

CMD ["python", "-m", "betbot.orchestrator"]
