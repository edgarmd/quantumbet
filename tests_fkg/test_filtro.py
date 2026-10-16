from __future__ import annotations

import pytest

from fkg_scout.casas import Market, Match, MatchMarkets, Selection
from fkg_scout.config import load_filtro_config
from fkg_scout.filtro import clasificar, nivel_de_liga

CATS = ["MAIN", "GOALS", "CORNERS", "HALVES", "PLAYERS", "PLAYER_SPECIALS"]


@pytest.fixture(scope="module")
def cfg():
    return load_filtro_config()


def _match(region: str, competition: str, ordering: int | None = 5) -> Match:
    return Match(fuente="novibet", event_id="1", home="A", away="B", competition=competition, region=region, competition_ordering=ordering)


def _mm(aliases: list[str]) -> MatchMarkets:
    return MatchMarkets(
        fuente="novibet",
        event_id="1",
        markets=[Market(market_id=i, sysname=f"S{i}", filter_alias=a, selections=[Selection(code="1", price=1.9)]) for i, a in enumerate(aliases)],
    )


def test_niveles_1_y_2_puntuan_su_peso(cfg):
    """Regresión: las claves de `pesos.nivel_liga` son int (1, 2) pero el tier se busca como str, y los
    niveles 1 y 2 puntuaban 0 mientras que solo "1-2" sumaba."""
    assert nivel_de_liga("Inglaterra", "Premier League", 5, cfg) == ("1", 40.0)
    assert nivel_de_liga("Países Bajos", "Eredivisie", 5, cfg) == ("2", 24.0)
    assert nivel_de_liga("Croacia", "HNL", 5, cfg) == ("1-2", 28.0)


def test_premier_supera_a_hnl_con_igual_profundidad(cfg):
    premier = clasificar(_match("Inglaterra", "Premier League"), _mm(CATS), None, cfg)
    hnl = clasificar(_match("Croacia", "HNL"), _mm(CATS), None, cfg)
    assert premier.score > hnl.score
    assert premier.score == 100.0


def test_descarta_por_patron_de_liga(cfg):
    r = clasificar(_match("Austria", "Regionalliga Este"), _mm(CATS), None, cfg)
    assert r.clasificacion == "descartar"
    assert r.score == 0.0
    assert "Regionalliga" in r.motivo


def test_patron_ignora_acentos_y_mayusculas(cfg):
    r = clasificar(_match("España", "JUVENIL A"), _mm(CATS), None, cfg)
    assert r.clasificacion == "descartar"


def test_sin_cobertura_no_penaliza_y_lo_dice(cfg):
    r = clasificar(_match("Inglaterra", "Premier League"), _mm(CATS), None, cfg)
    assert "cobertura_estadistica" not in r.componentes
    assert "no contó" in r.motivo


def test_con_cobertura_la_suma_al_score(cfg):
    sin = clasificar(_match("Croacia", "HNL"), _mm(["MAIN"]), None, cfg)
    con_cero = clasificar(_match("Croacia", "HNL"), _mm(["MAIN"]), 0.0, cfg)
    assert con_cero.score < sin.score  # cobertura 0 sí penaliza; cobertura desconocida (None) no


def test_liga_no_listada_interpola_por_ordering(cfg):
    _, pts_top = nivel_de_liga("Narnia", "Liga Narnia", 0, cfg)
    _, pts_mid = nivel_de_liga("Narnia", "Liga Narnia", 40, cfg)
    _, pts_sin = nivel_de_liga("Narnia", "Liga Narnia", 32767, cfg)
    _, pts_none = nivel_de_liga("Narnia", "Liga Narnia", None, cfg)
    assert pts_top == 10.0
    assert 0 < pts_mid < pts_top
    assert pts_sin == 0.0 and pts_none == 0.0


@pytest.mark.parametrize(
    ("region", "liga", "ordering", "aliases", "score", "esperada"),
    [
        # nivel "1-2" = 28 pts de 40; profundidad = 30 * n/6; máximo posible sin stats = 70
        ("Croacia", "HNL", 20, CATS, 82.9, "profundo"),  # (28+30)/70
        ("Croacia", "HNL", 20, ["MAIN", "GOALS"], 54.3, "cautela"),  # (28+10)/70
        ("Croacia", "HNL", 20, ["MAIN"], 47.1, "cautela"),  # (28+5)/70
        # liga no listada y sin prioridad en Novibet: solo cuenta la profundidad
        ("Narnia", "Liga Narnia", 32767, ["MAIN"], 7.1, "descartar"),  # 5/70
    ],
)
def test_umbrales(cfg, region, liga, ordering, aliases, score, esperada):
    r = clasificar(_match(region, liga, ordering), _mm(aliases), None, cfg)
    assert r.score == score
    assert r.clasificacion == esperada
