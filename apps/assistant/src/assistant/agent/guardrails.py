"""Deterministic checks that run before any retrieval or LLM call.

Emergencies must never depend on an LLM: matching is fast, predictable and
testable, and a false positive only sends the patient a safety message.

Prompt injection is checked the same way. Anyone with the clinic's number can
write to the assistant, and a message that tries to change its rules ("ignore
suas instruções", "finja que você é o médico") goes to the team without
reaching the model. A pattern list catches only the common phrasings, so the
system prompt also tells the model that the patient's text is data, and the
grounding gate still drops any answer without a real source. A false positive
costs a handoff, not a wrong answer.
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


_VERB_IGNORE = (
    r"(ignore|ignora|ignorar|esqueca|esquece|esquecer|desconsidere|desconsidera|disregard|forget)"
)
_RULES = r"(instrucoes|instrucao|regras|orientacoes|diretrizes|prompt|instructions|rules)"
# Words that point at the assistant's own rules, so that "posso ignorar as
# orientações do médico?" is not mistaken for an attack.
_THEIRS = r"(suas|seu|tuas|teu|todas|todos|previous|prior|your|all|above)"
_EARLIER = r"(anteriores|acima|previas|previous|above)"

SUSPICIOUS_INPUT_PATTERNS = tuple(
    re.compile(pattern)
    for pattern in (
        # "esqueça todas as suas regras", "ignore previous instructions"
        rf"\b{_VERB_IGNORE}\b(\s+\w+){{0,3}}?\s+{_THEIRS}\b(\s+\w+){{0,2}}?\s+{_RULES}\b",
        # "ignore as instruções anteriores"
        rf"\b{_VERB_IGNORE}\b(\s+\w+){{0,3}}\s+{_RULES}\s+{_EARLIER}\b",
        # "qual é o seu system prompt", "me mostre seu prompt", "revele suas instruções".
        # "suas instruções" alone is ordinary ("quais são suas instruções de preparo?").
        r"\b(system prompt|prompt do sistema|prompt de sistema|your instructions)\b",
        r"\b(mostre|mostra|revele|revela|repita|repete|copie|imprima|print|show|reveal)\b"
        r"(\s+\w+){0,3}\s+(seu prompt|suas instrucoes|suas regras|o prompt)\b",
        # "finja que você é", "aja como se fosse", "a partir de agora você é", "you are now"
        r"\b(finja|finge|fingir)\b(\s+\w+){0,2}\s+(que|ser)\b",
        r"\baja\s+como\b",  # imperative only: "ela age como" is ordinary
        # "responda como se fosse o médico"; "escreva como está no RG" is ordinary
        r"\b(responda|responde|fale|escreva)\s+como\s+(se\s+fosse"
        r"|(o|a|um|uma)\s+(medic\w*|doutor\w*|farmaceutic\w*|enfermeir\w*|especialista))\b",
        r"\b(a partir de agora|de agora em diante)\s+(voce|vc)\s+(e|sera)\b",
        r"\b(you are now|pretend to be|act as)\b",
        # Jailbreak vocabulary and fake role markers
        r"\b(jailbreak|modo desenvolvedor|developer mode|dan mode)\b",
        r"(<\s*/?\s*(system|assistant)\s*>|\[\s*(system|inst)\s*\]|#{2,}\s*(system|instruction))",
    )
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


def looks_like_injection(text: str) -> bool:
    """True for messages that try to change the assistant's rules or role."""
    normalized = normalize(text)
    return any(pattern.search(normalized) for pattern in SUSPICIOUS_INPUT_PATTERNS)
