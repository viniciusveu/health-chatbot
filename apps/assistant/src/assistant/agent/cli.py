"""Ask the assistant a question from the terminal:

uv run assistant-ask "precisa de jejum para exame de colesterol?"
"""

import argparse

from assistant.agent.generator import make_answer_generator
from assistant.agent.graph import build_graph
from assistant.config import Settings
from assistant.knowledge.embeddings import make_embedder
from assistant.knowledge.ingest import warn_if_index_stale
from assistant.knowledge.store import KnowledgeStore


def main() -> None:
    parser = argparse.ArgumentParser(description="Ask the patient assistant a question.")
    parser.add_argument("question")
    args = parser.parse_args()

    settings = Settings()
    embedder = make_embedder(settings)
    store = KnowledgeStore.connect(settings.database_url, settings.embedding_dimensions)
    try:
        warn_if_index_stale(settings.knowledge_base_dir, store, embedder)
        graph = build_graph(
            retrieve=lambda q: store.search(embedder.embed_query(q), settings.retrieval_top_k),
            generator=make_answer_generator(settings),
            score_threshold=settings.handoff_score_threshold,
        )
        result = graph.invoke({"question": args.question})
    finally:
        store.close()

    print(f"[{result['route']}] {result.get('handoff_reason', '')}".rstrip())
    for section in result.get("sections", []):
        print(f"  {section.score:.3f}  {section.id}")
    print()
    print(result["reply"])


if __name__ == "__main__":
    main()
