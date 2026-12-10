from assistant.agent.generator import SYSTEM_PROMPT, format_sections
from assistant.knowledge.store import SearchResult


def test_sections_are_given_to_the_model_with_their_ids():
    text = format_sections(
        [SearchResult("agendamento#cancelar", "a.md", "Agendamento", "Cancelar", "Ligue.", 0.8)]
    )

    assert text == "[id: agendamento#cancelar]\nAgendamento > Cancelar\nLigue."


def test_prompt_forbids_clinical_advice_and_invented_facts():
    assert "Never diagnose" in SYSTEM_PROMPT
    assert "Do not invent" in SYSTEM_PROMPT
