import pytest

from assistant.knowledge.evaluate import EvalCase, best_threshold, evaluate
from assistant.knowledge.store import SearchResult


def result(chunk_id: str, score: float) -> SearchResult:
    return SearchResult(chunk_id, "doc.md", "Doc", "Section", "content", score)


RESULTS = {
    "first": [result("a", 0.9), result("b", 0.7), result("c", 0.6)],
    "second": [result("b", 0.8), result("a", 0.75), result("c", 0.5)],
    "missed": [result("b", 0.6), result("c", 0.55), result("d", 0.5)],
    "handoff": [result("c", 0.4)],
}


def test_retrieval_metrics():
    cases = [
        EvalCase("first", "a"),  # rank 1
        EvalCase("second", "a"),  # rank 2
        EvalCase("missed", "a"),  # not retrieved
        EvalCase("handoff", None),
    ]

    report = evaluate(cases, lambda question: RESULTS[question], k=3)

    assert report.answerable == 3
    assert report.out_of_scope == 1
    assert report.hit_at_1 == pytest.approx(1 / 3)
    assert report.hit_at_k == pytest.approx(2 / 3)
    assert report.mrr == pytest.approx((1 + 0.5 + 0) / 3)
    assert report.misses == [("missed", "a", ["b", "c", "d"])]
    assert report.out_of_scope_top_scores == [0.4]


def test_best_threshold_separates_answerable_from_out_of_scope_scores():
    threshold, accuracy = best_threshold([0.82, 0.78, 0.71], [0.55, 0.62])

    assert 0.62 < threshold <= 0.71
    assert accuracy == 1.0


def test_best_threshold_reports_overlap():
    _, accuracy = best_threshold([0.8, 0.6], [0.7])

    assert accuracy == pytest.approx(2 / 3)
