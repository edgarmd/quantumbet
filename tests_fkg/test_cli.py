"""CLI de punta a punta contra un scout-server falso: `listar`, `run` (directo e interactivo) y `refrescar-cuotas`.

Cubre lo que el handoff (docs/jornada.md §3) marcaba como "no probado en vivo": el menú interactivo y
refrescar-cuotas. Aquí se prueban con el ScoutClient real y solo el HTTP simulado.
"""
from __future__ import annotations

import json
from pathlib import Path

import pytest
from typer.testing import CliRunner

from fkg_scout.cli import app

runner = CliRunner()


def _salida(tmp_path: Path) -> dict:
    jsons = sorted((tmp_path / "salidas").glob("*.json"))
    assert jsons, "la corrida no escribió ningún .json"
    return json.loads(jsons[-1].read_text(encoding="utf-8"))


def _ids(bloque: list[dict]) -> set[str]:
    return {p["match"]["event_id"] for p in bloque}


def test_listar_excluye_iniciados_y_muestra_solo_destacados(scout):
    r = runner.invoke(app, ["listar", "--ventana", "hoy"])
    assert r.exit_code == 0, r.output
    assert "Arsenal vs Chelsea" in r.output
    assert "Ya Empezo" not in r.output  # ya inició
    assert "Club Raro" not in r.output  # ordering 32767: no es destacado
    assert "(SRL)" not in r.output and "Sub-21" not in r.output  # virtuales y juveniles no se listan


def test_listar_ventana_3h_corta_lo_que_empieza_despues(scout):
    r = runner.invoke(app, ["listar", "--ventana", "3h"])
    assert r.exit_code == 0, r.output
    assert "Arsenal vs Chelsea" in r.output  # a 2 h
    assert "Liverpool vs Everton" not in r.output  # a 6 h


def test_ventana_desconocida_falla_con_mensaje_claro(scout):
    r = runner.invoke(app, ["listar", "--ventana", "siempre"])
    assert r.exit_code != 0
    assert "ventana desconocida" in r.output


def test_run_no_interactivo_procesa_profundo_y_cautela(scout, tmp_path):
    r = runner.invoke(app, ["run", "--ventana", "hoy", "--no-interactivo"])
    assert r.exit_code == 0, r.output
    data = _salida(tmp_path)
    assert _ids(data["procesados"]) == {"1", "2", "6"}  # Premier x2 (Nivel 1) + HNL (Nivel 2)
    assert {"3", "4", "7", "8", "9"} <= _ids(data["descartados"])  # Regionalliga/SRL virtual/Sub-21 (patrón), liga rara sin mercados (corte) y liga lejana sin datos (1/6)
    assert 'excluido por patrón de liga: "SRL"' in next(d for d in data["descartados"] if d["match"]["event_id"] == "8")["motivo"]  # los partidos virtuales no cuentan
    md = next((tmp_path / "salidas").glob("*.md")).read_text(encoding="utf-8")
    assert "## Arsenal vs Chelsea [Inglaterra - Premier League, Jornada 9]" in md
    # el puntaje de tus criterios, por partido, en el encabezado y en el resumen por niveles
    assert "Puntaje de criterios: 6/6 ✅ — VALE LA PENA ANALIZAR EN PROFUNDIDAD" in md
    assert "Puntaje de criterios: 4/6 ⚠️ — ANALIZAR CON CAUTELA" in md
    assert "## Resumen de criterios (tu filtro de 6 puntos)" in md and "### 🟢 Nivel 1" in md and "### 🟡 Nivel 2" in md and "### 🔴 Descartados" in md
    assert "| Cobertura estadística | ✅ |" in md and "| Mercados | ❌ |" in md  # la tabla de cada partido


def test_los_partidos_procesados_son_los_evaluados_y_el_nivel_decide_quien_entra(scout, tmp_path):
    """Lo que entra a la jornada sale de TUS criterios (no del nivel de la liga): el HNL de 4/6 entra; la liga lejana de 1/6 no."""
    r = runner.invoke(app, ["run", "--ventana", "hoy", "--no-interactivo"])
    assert r.exit_code == 0, r.output
    data = _salida(tmp_path)
    por_id = {p["match"]["event_id"]: p for p in data["procesados"]}
    assert por_id["1"]["criterios"]["puntaje"] == 6 and por_id["1"]["criterios"]["nivel"] == "profundo"
    assert por_id["6"]["criterios"]["puntaje"] == 5 and por_id["6"]["criterios"]["nivel"] == "profundo"
    assert por_id["2"]["criterios"]["puntaje"] == 4 and por_id["2"]["criterios"]["nivel"] == "cautela"
    lejano = next(d for d in data["descartados"] if d["match"]["event_id"] == "7")
    assert lejano["criterios"]["nivel"] == "descartar" and lejano["criterios"]["puntaje"] <= 2
    # el partido sin mercados de goles/córners se corta SIN pedir estadísticas
    raro = next(d for d in data["descartados"] if d["match"]["event_id"] == "4")
    assert "no se piden estadísticas" in raro["motivo"]
    assert not {"Club Raro", "Rapid II", "Qingdao Hainiu FC (SRL)", "Club Norte Sub-21"} & set(scout.proveedor.llamadas)  # ni el cortado ni los excluidos por patrón


def test_las_estadisticas_se_piden_una_sola_vez_y_se_reusan_en_el_detalle(scout, tmp_path):
    runner.invoke(app, ["run", "--ventana", "hoy", "--no-interactivo"])
    assert sorted(scout.proveedor.llamadas) == sorted(set(scout.proveedor.llamadas))  # ningún partido consultado dos veces


def test_el_detalle_por_90_y_h2h_se_pide_solo_de_los_elegidos_con_el_cliente_aun_abierto(scout, tmp_path):
    """Regresión de la corrida real: el paso de detalle corría tras cerrar el cliente HTTP y falló en los 15 partidos."""
    r = runner.invoke(app, ["run", "--ventana", "hoy", "--no-interactivo"])
    assert r.exit_code == 0, r.output
    assert sorted(scout.proveedor.detalle) == ["Arsenal", "Dinamo Zagreb", "Liverpool"]  # los procesados; no los descartados
    assert any(c.url.path == "/scout/web" for c in scout.llamadas())


def test_run_respeta_max(scout, tmp_path):
    r = runner.invoke(app, ["run", "--ventana", "hoy", "--no-interactivo", "--max", "1"])
    assert r.exit_code == 0, r.output
    assert len(_salida(tmp_path)["procesados"]) == 1


def test_run_con_max_no_llama_descartado_a_lo_que_el_filtro_aprobo(scout, tmp_path):
    """Un partido profundo/cautela que queda fuera del tope se dice «no procesado», no «descartado» por el filtro."""
    r = runner.invoke(app, ["run", "--ventana", "hoy", "--no-interactivo", "--max", "1"])
    assert r.exit_code == 0, r.output
    data = _salida(tmp_path)
    fuera = [d for d in data["descartados"] if d["match"]["event_id"] == "2"]  # HNL: cautela, fuera del tope de 1
    assert fuera and fuera[0]["motivo"].startswith("no procesado: fuera del tope de 1 partidos")
    regional = next(d for d in data["descartados"] if d["match"]["event_id"] == "3")  # ese sí lo descartó el filtro
    assert not regional["motivo"].startswith("no procesado")
    md = sorted((tmp_path / "salidas").glob("*.md"))[-1].read_text(encoding="utf-8")
    assert "## No procesados" in md


def test_run_partidos_explicitos_incluye_uno_fuera_del_pool(scout, tmp_path):
    r = runner.invoke(app, ["run", "--ventana", "hoy", "--partidos", "1,4"])
    assert r.exit_code == 0, r.output
    data = _salida(tmp_path)
    assert _ids(data["procesados"]) == {"1", "4"}
    raro = next(p for p in data["procesados"] if p["match"]["event_id"] == "4")
    assert "--partidos" in raro["filtro"]["motivo"]


def test_run_partido_inexistente_se_ignora_sin_romper(scout, tmp_path):
    r = runner.invoke(app, ["run", "--ventana", "hoy", "--partidos", "1,999"])
    assert r.exit_code == 0, r.output
    assert "999" in r.output and "se ignora" in r.output
    assert _ids(_salida(tmp_path)["procesados"]) == {"1"}


def test_run_error_en_mercados_marca_descartar_y_sigue(scout, tmp_path):
    scout.mercados_con_error.add(2)  # el 502 típico de "Target page, context or browser has been closed"
    r = runner.invoke(app, ["run", "--ventana", "hoy", "--no-interactivo"])
    assert r.exit_code == 0, r.output
    data = _salida(tmp_path)
    assert _ids(data["procesados"]) == {"1", "6"}
    hnl = next(d for d in data["descartados"] if d["match"]["event_id"] == "2")
    assert "error al leer mercados" in hnl["motivo"]


# ── menú interactivo ────────────────────────────────────────────────────────────────────────────────


def test_menu_interactivo_default_y_enter(scout, tmp_path):
    """'1' = hoy, y enter en la selección = el default sugerido (profundo/cautela, hasta --max)."""
    r = runner.invoke(app, ["run"], input="1\n\n")
    assert r.exit_code == 0, r.output
    assert "¿Qué ventana quieres revisar?" in r.output
    assert _ids(_salida(tmp_path)["procesados"]) == {"1", "2", "6"}


def test_menu_interactivo_ventana_3h_y_eleccion_manual(scout, tmp_path):
    # ventana 3 = "3h" → solo Arsenal (2 h) y HNL (1 h) caben; la tabla queda ordenada por puntaje de criterios
    r = runner.invoke(app, ["run"], input="3\n1\n")
    assert r.exit_code == 0, r.output
    data = _salida(tmp_path)
    assert data["ventana"] == "3h"
    assert len(data["procesados"]) == 1  # eligió solo la fila 1 de la tabla (la de mayor score)
    assert data["procesados"][0]["match"]["event_id"] == "1"  # Premier gana a HNL (regresión del bug de pesos)
    assert "2" in _ids(data["descartados"])  # el no elegido queda en descartados


def test_menu_interactivo_todos(scout, tmp_path):
    r = runner.invoke(app, ["run"], input="1\ntodos\n")
    assert r.exit_code == 0, r.output
    assert _ids(_salida(tmp_path)["procesados"]) == {"1", "2", "4", "6", "7"}  # todo lo evaluado (3 queda excluido por patrón)


def test_menu_interactivo_opcion_invalida_reintenta(scout, tmp_path):
    r = runner.invoke(app, ["run"], input="x\n9\n1\n\n")
    assert r.exit_code == 0, r.output
    assert r.output.count("opción inválida") == 2
    assert _salida(tmp_path)["ventana"] == "hoy"


def test_menu_interactivo_numeros_fuera_de_rango_se_ignoran(scout, tmp_path):
    r = runner.invoke(app, ["run"], input="1\n1, 77, abc\n")
    assert r.exit_code == 0, r.output
    assert _ids(_salida(tmp_path)["procesados"]) == {"1"}


# ── refrescar-cuotas ────────────────────────────────────────────────────────────────────────────────


def _precio_primera_seleccion(data: dict, event_id: str) -> float:
    p = next(p for p in data["procesados"] if p["match"]["event_id"] == event_id)
    # el total de 2.5 goles es el mercado cuyo precio sigue a `scout.precio` en el servidor falso
    mk = next(m for m in p["mercados"]["markets"] if m["sysname"] == "SOCCER_UNDER_OVER_PRELIVE")
    return mk["selections"][0]["price"]


def test_refrescar_cuotas_actualiza_precios_y_conserva_el_resto(scout, tmp_path):
    runner.invoke(app, ["run", "--ventana", "hoy", "--no-interactivo"])
    # copia fuera de salidas/: escribir_salida nombra por minuto y la corrida refrescada pisaría el original
    origen = tmp_path / "origen.json"
    origen.write_text(next((tmp_path / "salidas").glob("*.json")).read_text(encoding="utf-8"), encoding="utf-8")
    antes = json.loads(origen.read_text(encoding="utf-8"))
    assert _precio_primera_seleccion(antes, "1") == 1.90

    scout.precio = 2.35  # la cuota se movió
    r = runner.invoke(app, ["refrescar-cuotas", str(origen)])
    assert r.exit_code == 0, r.output
    despues = _salida(tmp_path)

    assert despues["ventana"] == "hoy (refrescado)"
    assert _ids(despues["procesados"]) == _ids(antes["procesados"])
    assert _ids(despues["descartados"]) == _ids(antes["descartados"])
    assert _precio_primera_seleccion(despues, "1") == 2.35
    # filtro y stats viajan intactos (el refresco solo toca cuotas)
    assert despues["procesados"][0]["filtro"] == antes["procesados"][0]["filtro"]
    assert despues["procesados"][0]["stats"] == antes["procesados"][0]["stats"]
    assert despues["procesados"][0]["criterios"] == antes["procesados"][0]["criterios"]  # el puntaje de criterios también viaja intacto


def test_refrescar_cuotas_archivo_inexistente_falla(scout, tmp_path):
    r = runner.invoke(app, ["refrescar-cuotas", str(tmp_path / "no-existe.json")])
    assert r.exit_code != 0


# ── propiedad de seguridad: solo lectura ────────────────────────────────────────────────────────────


def test_el_cliente_solo_hace_get_a_rutas_scout(scout):
    runner.invoke(app, ["run", "--ventana", "hoy", "--no-interactivo"])
    llamadas = scout.llamadas()
    assert llamadas, "no hubo llamadas HTTP"
    assert {c.method for c in llamadas} == {"GET"}
    assert all(c.url.path.startswith("/scout/") for c in llamadas)


# ── pool=principales: los partidos principales de Novibet definen de cuáles se piden estadísticas (docs/jornada.md §15) ──


def test_principales_solo_pide_estadisticas_de_los_principales_y_entran_todos(scout, tmp_path):
    scout.principales = ([6], [("Inglaterra", "Premier League")])  # Liverpool en el carrusel + la Premier como competición popular
    r = runner.invoke(app, ["run", "--ventana", "hoy", "--no-interactivo", "--pool", "principales"])
    assert r.exit_code == 0, r.output
    assert "principales de Novibet" in r.output.replace("\n", " ")
    data = _salida(tmp_path)
    assert _ids(data["procesados"]) == {"1", "6"}
    assert scout.proveedor.llamadas == ["Liverpool", "Arsenal"]  # primero el del carrusel; el HNL y la liga lejana ni se consultan
    assert all("partido principal de Novibet" in p["filtro"]["motivo"] for p in data["procesados"])


def test_principales_entra_aunque_tus_criterios_digan_descartar(scout, tmp_path):
    scout.principales = ([7], [])  # liga lejana: 1/6 con tus criterios, pero Novibet la destaca
    r = runner.invoke(app, ["run", "--ventana", "hoy", "--no-interactivo", "--pool", "principales"])
    assert r.exit_code == 0, r.output
    data = _salida(tmp_path)
    assert _ids(data["procesados"]) == {"7"}
    assert data["procesados"][0]["criterios"]["nivel"] == "descartar"  # el puntaje sigue saliendo, como información


def test_principales_sin_mercados_de_goles_ni_corners_no_entra(scout, tmp_path):
    scout.principales = ([4, 1], [])  # la liga rara solo trae 1X2
    r = runner.invoke(app, ["run", "--ventana", "hoy", "--no-interactivo", "--pool", "principales"])
    assert r.exit_code == 0, r.output
    data = _salida(tmp_path)
    assert _ids(data["procesados"]) == {"1"} and "4" in _ids(data["descartados"])


def test_principales_vacio_cae_a_todos_con_tus_criterios(scout, tmp_path):
    r = runner.invoke(app, ["run", "--ventana", "hoy", "--no-interactivo", "--pool", "principales"])
    assert r.exit_code == 0, r.output
    assert "uso pool=todos" in r.output
    assert _ids(_salida(tmp_path)["procesados"]) == {"1", "2", "6"}
