from assistant.agent.generator import GeneratedAnswer
from assistant.agent.graph import (
    EMERGENCY_MESSAGE,
    HANDOFF_MESSAGE,
    HandoffReason,
    Route,
    build_graph,
)
from assistant.knowledge.store import SearchResult

THRESHOLD = 0.6


def section(chunk_id: str, score: float, section_name: str = "Seção") -> SearchResult:
    return SearchResult(chunk_id, "doc.md", "Documento", section_name, "conteúdo", score)


class FakeRetriever:
    def __init__(self, results: list[SearchResult]):
        self.results = results
        self.questions: list[str] = []

    def __call__(self, question: str) -> list[SearchResult]:
        self.questions.append(question)
        return self.results


class FakeGenerator:
    def __init__(self, answer: GeneratedAnswer):
        self.answer = answer
        self.received: list[list[SearchResult]] = []

    def generate(self, question: str, sections: list[SearchResult]) -> GeneratedAnswer:
        self.received.append(sections)
        return self.answer


GOOD = GeneratedAnswer(answerable=True, answer="Faça jejum de 8 horas.", cited_ids=["jejum"])


def run(
    question: str,
    results: list[SearchResult],
    answer: GeneratedAnswer = GOOD,
    threshold: float | None = THRESHOLD,
):
    retriever, generator = FakeRetriever(results), FakeGenerator(answer)
    state = build_graph(retriever, generator, threshold).invoke({"question": question})
    return state, retriever, generator


def test_answers_with_the_source_when_grounded():
    state, _, _ = run(
        "precisa de jejum?", [section("jejum", 0.82, "Jejum"), section("outro", 0.61)]
    )

    assert state["route"] == Route.ANSWERED
    assert state["reply"] == "Faça jejum de 8 horas.\n\nFonte: Documento > Jejum"
    assert state["sources"] == ["jejum"]


def test_emergency_short_circuits_before_retrieval():
    state, retriever, generator = run("estou com dor no peito", [section("jejum", 0.9)])

    assert state["route"] == Route.EMERGENCY
    assert state["reply"] == EMERGENCY_MESSAGE
    assert retriever.questions == []
    assert generator.received == []


def test_patient_asking_for_a_human_is_handed_off_directly():
    state, retriever, _ = run("quero falar com uma pessoa", [section("jejum", 0.9)])

    assert state["route"] == Route.HANDOFF
    assert state["handoff_reason"] == HandoffReason.REQUESTED
    assert retriever.questions == []


def test_low_similarity_hands_off_without_calling_the_llm():
    state, _, generator = run("vocês fazem ressonância?", [section("jejum", 0.41)])

    assert state["route"] == Route.HANDOFF
    assert state["handoff_reason"] == HandoffReason.LOW_CONFIDENCE
    assert state["reply"] == HANDOFF_MESSAGE
    assert generator.received == []


def test_no_results_hands_off():
    state, _, _ = run("qualquer coisa", [])

    assert state["handoff_reason"] == HandoffReason.LOW_CONFIDENCE


def test_only_confident_sections_reach_the_llm():
    _, _, generator = run("precisa de jejum?", [section("jejum", 0.82), section("ruido", 0.3)])

    assert [s.id for s in generator.received[0]] == ["jejum"]


def test_hands_off_when_the_model_says_the_sections_do_not_answer():
    unanswerable = GeneratedAnswer(answerable=False, answer="", cited_ids=[])

    state, _, _ = run("qual remédio tomo?", [section("jejum", 0.7)], unanswerable)

    assert state["route"] == Route.HANDOFF
    assert state["handoff_reason"] == HandoffReason.NOT_GROUNDED


def test_hands_off_when_the_model_cites_a_section_it_was_not_given():
    hallucinated = GeneratedAnswer(answerable=True, answer="Custa R$ 90.", cited_ids=["vacinas"])

    state, _, _ = run("quanto custa a vacina?", [section("jejum", 0.7)], hallucinated)

    assert state["handoff_reason"] == HandoffReason.NOT_GROUNDED


def test_hands_off_when_the_model_cites_nothing():
    uncited = GeneratedAnswer(answerable=True, answer="Sim.", cited_ids=[])

    state, _, _ = run("precisa de jejum?", [section("jejum", 0.7)], uncited)

    assert state["handoff_reason"] == HandoffReason.NOT_GROUNDED


def test_without_a_threshold_every_section_reaches_the_model():
    # full_context mode: nothing is ranked, so there is no similarity gate.
    state, _, generator = run(
        "precisa de jejum?", [section("jejum", 1.0), section("outro", 1.0)], threshold=None
    )

    assert [s.id for s in generator.received[0]] == ["jejum", "outro"]
    assert state["route"] == Route.ANSWERED


def test_without_a_threshold_the_grounding_gate_still_hands_off():
    hallucinated = GeneratedAnswer(answerable=True, answer="Custa R$ 90.", cited_ids=["vacinas"])

    state, _, _ = run("quanto custa?", [section("jejum", 1.0)], hallucinated, threshold=None)

    assert state["handoff_reason"] == HandoffReason.NOT_GROUNDED


def test_without_a_threshold_guardrails_still_run_first():
    state, retriever, generator = run("falta de ar", [section("jejum", 1.0)], threshold=None)

    assert state["route"] == Route.EMERGENCY
    assert retriever.questions == []
    assert generator.received == []
