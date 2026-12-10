"""Measures retrieval quality on the evaluation set.

- Answerable questions: hit@1, hit@k and MRR (mean reciprocal rank) of
  the section that answers them.
- Questions that must go to a human (expected = null): the top similarity
  score is compared with the answerable ones to calibrate the handoff
  threshold, the score below which the assistant should not answer.

Run it after changing chunking, the embedding model or the knowledge base:
    uv run assistant-eval
"""

import argparse
import json
import statistics
from collections.abc import Callable
from dataclasses import dataclass
from pathlib import Path

from assistant.config import Settings
from assistant.knowledge.embeddings import GeminiEmbedder
from assistant.knowledge.store import KnowledgeStore, SearchResult


@dataclass(frozen=True)
class EvalCase:
    question: str
    expected: str | None
    """Id of the chunk that answers the question, or None for a handoff."""


@dataclass(frozen=True)
class EvalReport:
    answerable: int
    out_of_scope: int
    hit_at_1: float
    hit_at_k: float
    mrr: float
    k: int
    answerable_top_scores: list[float]
    out_of_scope_top_scores: list[float]
    threshold: float
    threshold_accuracy: float
    misses: list[tuple[str, str, list[str]]]
    """(question, expected id, retrieved ids) for answerable questions not found in the top k."""


def load_cases(path: Path) -> list[EvalCase]:
    raw = json.loads(path.read_text(encoding="utf-8"))
    return [EvalCase(item["question"], item.get("expected")) for item in raw]


def best_threshold(positives: list[float], negatives: list[float]) -> tuple[float, float]:
    """Similarity threshold that best separates questions the knowledge base
    answers (score >= threshold) from those that need a human."""
    total = len(positives) + len(negatives)
    if total == 0:
        return 0.0, 0.0

    best = (0.0, -1.0)
    for candidate in sorted(set(positives + negatives)):
        correct = sum(s >= candidate for s in positives) + sum(s < candidate for s in negatives)
        accuracy = correct / total
        if accuracy > best[1]:
            best = (candidate, accuracy)
    return best


def evaluate(
    cases: list[EvalCase], retrieve: Callable[[str], list[SearchResult]], k: int
) -> EvalReport:
    reciprocal_ranks: list[float] = []
    hits_1 = hits_k = 0
    answerable_scores: list[float] = []
    out_of_scope_scores: list[float] = []
    misses: list[tuple[str, str, list[str]]] = []

    for case in cases:
        results = retrieve(case.question)[:k]
        top_score = results[0].score if results else 0.0

        if case.expected is None:
            out_of_scope_scores.append(top_score)
            continue

        answerable_scores.append(top_score)
        ids = [result.id for result in results]
        if case.expected in ids:
            rank = ids.index(case.expected) + 1
            reciprocal_ranks.append(1 / rank)
            hits_k += 1
            hits_1 += rank == 1
        else:
            reciprocal_ranks.append(0.0)
            misses.append((case.question, case.expected, ids))

    answerable = len(answerable_scores)
    threshold, accuracy = best_threshold(answerable_scores, out_of_scope_scores)
    return EvalReport(
        answerable=answerable,
        out_of_scope=len(out_of_scope_scores),
        hit_at_1=hits_1 / answerable if answerable else 0.0,
        hit_at_k=hits_k / answerable if answerable else 0.0,
        mrr=statistics.fmean(reciprocal_ranks) if reciprocal_ranks else 0.0,
        k=k,
        answerable_top_scores=answerable_scores,
        out_of_scope_top_scores=out_of_scope_scores,
        threshold=threshold,
        threshold_accuracy=accuracy,
        misses=misses,
    )


def format_report(report: EvalReport) -> str:
    def describe(scores: list[float]) -> str:
        if not scores:
            return "n/a"
        median = statistics.median(scores)
        return f"min {min(scores):.3f} | median {median:.3f} | max {max(scores):.3f}"

    lines = [
        f"Answerable questions: {report.answerable} | out of scope: {report.out_of_scope}",
        f"hit@1: {report.hit_at_1:.2%}   hit@{report.k}: {report.hit_at_k:.2%}   "
        f"MRR: {report.mrr:.3f}",
        f"Top score, answerable:   {describe(report.answerable_top_scores)}",
        f"Top score, out of scope: {describe(report.out_of_scope_top_scores)}",
        f"Suggested handoff threshold: {report.threshold:.3f} "
        f"(separates {report.threshold_accuracy:.2%} of the questions)",
    ]
    for question, expected, retrieved in report.misses:
        lines.append(f"MISS  {question!r}: expected {expected}, got {retrieved}")
    return "\n".join(lines)


def main() -> None:
    settings = Settings()
    parser = argparse.ArgumentParser(description="Evaluate retrieval on the evaluation set.")
    parser.add_argument(
        "--cases", type=Path, default=settings.knowledge_base_dir / "eval" / "questions.json"
    )
    parser.add_argument("-k", type=int, default=3)
    args = parser.parse_args()

    embedder = GeminiEmbedder(
        settings.embedding_model, settings.embedding_dimensions, settings.google_api_key
    )
    store = KnowledgeStore.connect(settings.database_url, settings.embedding_dimensions)
    try:
        report = evaluate(
            load_cases(args.cases),
            lambda question: store.search(embedder.embed_query(question), limit=args.k),
            args.k,
        )
    finally:
        store.close()

    print(format_report(report))


if __name__ == "__main__":
    main()
