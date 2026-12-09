"""Deterministic checks that run before any retrieval or LLM call.

Emergencies must never depend on an LLM: matching is fast, predictable and
testable, and a false positive only sends the patient a safety message.
"""

import re
import unicodedata

EMERGENCY_TERMS = (
    "dor no peito",
    "dor forte no peito",
    "aperto no peito",
    "falta de ar",
    "nao consigo respirar",
    "dificuldade para respirar",
    "desmaio",
    "desmaiei",
    "desmaiou",
    "perdeu a consciencia",
    "convulsao",
    "convulsionando",
    "sangramento intenso",
    "sangrando muito",
    "infarto",
    "avc",
    "derrame",
    "overdose",
    "envenenamento",
    "suicidio",
    "me matar",
    "tirar minha vida",
)

HUMAN_REQUEST_TERMS = (
    "atendente",
    "falar com uma pessoa",
    "falar com alguem",
    "falar com humano",
    "pessoa de verdade",
    "atendimento humano",
)


def normalize(text: str) -> str:
    without_accents = unicodedata.normalize("NFKD", text).encode("ascii", "ignore").decode()
    return re.sub(r"\s+", " ", without_accents.lower()).strip()


def _contains_any(text: str, terms: tuple[str, ...]) -> bool:
    normalized = f" {normalize(text)} "
    return any(re.search(rf"\b{re.escape(term)}\b", normalized) for term in terms)


def is_emergency(text: str) -> bool:
    return _contains_any(text, EMERGENCY_TERMS)


def asks_for_human(text: str) -> bool:
    return _contains_any(text, HUMAN_REQUEST_TERMS)
