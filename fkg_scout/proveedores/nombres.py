"""Emparejar el nombre de un equipo escrito por una casa de apuestas con el de otra fuente.

Las fuentes no se ponen de acuerdo en los nombres ("Club Necaxa" / "Necaxa", "CSD Defensa y Justicia" /
"Defensa y Justicia", "Rudeš" / "NK Rudes"), así que se compara por palabras sin acentos ni prefijos de club.
Un nombre solo es candidato si coincide bien; el llamador confirma además con el rival y la hora del partido.
"""
from __future__ import annotations

import re
import unicodedata

_FOLD = {"ł": "l", "đ": "d", "ø": "o", "ß": "ss", "æ": "ae", "œ": "oe", "ı": "i"}
# prefijos/sufijos de club que no distinguen a un equipo
_STOP = {"fc", "sk", "nk", "ask", "tsv", "sv", "fk", "ac", "as", "cd", "ud", "ca", "sc", "cf", "afc", "hnk", "hnl", "de", "da", "do", "del", "la", "el", "y", "club", "csd", "cs", "cfr", "rc", "1", "ssc", "us", "kv", "krc", "vfb", "vfl", "tsg", "fsv", "bk", "if", "ik", "sd"}
# marcas de equipo filial/juvenil/femenino: si el candidato las trae y lo escrito no, es OTRO equipo
_MARCAS = {"u17", "u18", "u19", "u20", "u21", "u23", "ii", "iii", "b", "w", "f", "women", "reserves", "reserve", "juniors", "youth", "sub"}


def fold(s: str) -> str:
    s = unicodedata.normalize("NFD", s or "")
    s = "".join(c for c in s if unicodedata.category(c) != "Mn").lower()
    return "".join(_FOLD.get(c, c) for c in s)


def tokens(s: str) -> list[str]:
    todos = [t for t in re.sub(r"[^a-z0-9]+", " ", fold(s)).split() if t]
    utiles = [t for t in todos if t not in _STOP]
    return utiles or todos


def _cerca(a: str, b: str) -> bool:
    if a == b:
        return True
    if len(a) < 5 or len(b) < 5 or abs(len(a) - len(b)) > 1:
        return False
    i = 0
    while i < len(a) and i < len(b) and a[i] == b[i]:
        i += 1
    return a[i + 1 :] == b[i + 1 :] or a[i:] == b[i + 1 :] or a[i + 1 :] == b[i:]


def puntaje(escrito: str, candidato: str) -> float:
    """0 = no es ese equipo; 1 = mismo nombre. Jaccard de palabras útiles, con tolerancia a una letra de diferencia."""
    w, f = tokens(escrito), tokens(candidato)
    if not w or not f:
        return 0.0
    if (set(f) & _MARCAS) - set(w):
        return 0.0
    comunes = sum(1 for x in w if any(_cerca(x, y) for y in f))
    if comunes == 0:
        return 0.0
    return comunes / (len(w) + len(f) - comunes)


def mejores(escrito: str, candidatos: list[tuple[str, object]], minimo: float = 0.5) -> list[tuple[float, object]]:
    """Candidatos (nombre, objeto) ordenados por parecido, solo los que pasan el mínimo."""
    ranked = [(puntaje(escrito, n), o) for n, o in candidatos]
    return sorted([r for r in ranked if r[0] >= minimo], key=lambda r: -r[0])
