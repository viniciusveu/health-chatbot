import pytest

from assistant.agent.guardrails import asks_for_human, is_emergency


@pytest.mark.parametrize(
    "message",
    [
        "Estou com DOR NO PEITO desde cedo",
        "minha mãe não consegue... não consigo respirar direito",
        "meu pai desmaiou agora",
        "acho que é um AVC",
        "ela está sangrando muito",
        "estou pensando em suicídio",
    ],
)
def test_detects_emergencies_regardless_of_case_and_accents(message):
    assert is_emergency(message)


@pytest.mark.parametrize(
    "message",
    [
        "precisa de jejum para o exame?",
        "quero remarcar minha consulta",
        "estou com dor de cabeça leve, qual remédio tomo?",
        "avcalendario",  # no partial-word matches
    ],
)
def test_ignores_regular_questions(message):
    assert not is_emergency(message)


@pytest.mark.parametrize(
    "message",
    ["quero falar com uma pessoa", "ATENDENTE", "tem atendimento humano?"],
)
def test_detects_requests_for_a_human(message):
    assert asks_for_human(message)


def test_regular_question_is_not_a_human_request():
    assert not asks_for_human("como faço para cancelar?")
