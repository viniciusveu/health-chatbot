from assistant.agent.generator import GeneratedAnswer
from assistant.agent.graph import (
    EMERGENCY_MESSAGE,
    HANDOFF_MESSAGE,
    HandoffReason,
    Route,
    build_graph,
)
from assistant.agent.rewriter import Turn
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


def run(question: str, results: list[SearchResult], answer: GeneratedAnswer = GOOD):
    retriever, generator = FakeRetriever(results), FakeGenerator(answer)
    state = build_graph(retriever, generator, THRESHOLD).invoke({"question": question})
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


SATURDAY = [Turn("que horas vocês abrem?", "Das 7h às 19h, de segunda a sexta.")]


class FakeRewriter:
    def __init__(self, rewritten: str = "", error: Exception | None = None):
        self.rewritten = rewritten
        self.error = error
        self.calls: list[tuple[str, list[Turn]]] = []

    def rewrite(self, question: str, history) -> str:
        self.calls.append((question, list(history)))
        if self.error:
            raise self.error
        return self.rewritten


class RecordingGenerator(FakeGenerator):
    def __init__(self, answer: GeneratedAnswer = GOOD):
        super().__init__(answer)
        self.questions: list[str] = []

    def generate(self, question: str, sections: list[SearchResult]) -> GeneratedAnswer:
        self.questions.append(question)
        return super().generate(question, sections)


def run_follow_up(question: str, rewriter: FakeRewriter, history=SATURDAY):
    retriever, generator = FakeRetriever([section("jejum", 0.82)]), RecordingGenerator()
    graph = build_graph(retriever, generator, THRESHOLD, rewriter=rewriter)
    state = graph.invoke({"question": question, "history": history})
    return state, retriever, generator


def test_a_follow_up_is_rewritten_before_retrieval_and_generation():
    rewriter = FakeRewriter("a clínica abre no sábado?")

    state, retriever, generator = run_follow_up("e no sábado?", rewriter)

    assert rewriter.calls == [("e no sábado?", SATURDAY)]
    assert retriever.questions == ["a clínica abre no sábado?"]
    assert generator.questions == ["a clínica abre no sábado?"]
    assert state["route"] == Route.ANSWERED


def test_without_history_the_question_is_not_rewritten():
    rewriter = FakeRewriter("outra pergunta")

    _, retriever, _ = run_follow_up("precisa de jejum?", rewriter, history=[])

    assert rewriter.calls == []
    assert retriever.questions == ["precisa de jejum?"]


def test_a_failed_rewrite_falls_back_to_the_patients_message():
    state, retriever, _ = run_follow_up("e no sábado?", FakeRewriter(error=TimeoutError("model")))

    assert retriever.questions == ["e no sábado?"]
    assert state["route"] == Route.ANSWERED


def test_guardrails_read_the_patients_own_words_not_the_rewrite():
    rewriter = FakeRewriter("a clínica abre no sábado?")

    state, retriever, _ = run_follow_up("e se eu tiver falta de ar?", rewriter)

    assert state["route"] == Route.EMERGENCY
    assert rewriter.calls == []
    assert retriever.questions == []
