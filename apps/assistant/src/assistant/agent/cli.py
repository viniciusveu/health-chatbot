"""Ask the assistant a question from the terminal:

uv run assistant-ask "precisa de jejum para exame de colesterol?"
"""

import argparse

from assistant.agent.generator import make_answer_generator
from assistant.agent.graph import build_graph
from assistant.config import Settings
from assistant.knowledge.retrieval import open_retrieval


def main() -> None:
    parser = argparse.ArgumentParser(description="Ask the patient assistant a question.")
    parser.add_argument("question")
    args = parser.parse_args()

    settings = Settings()
    with open_retrieval(settings) as retrieval:
        graph = build_graph(
            retrieve=retrieval.retrieve,
            generator=make_answer_generator(settings),
            score_threshold=retrieval.score_threshold,
        )
        result = graph.invoke({"question": args.question})

    print(f"[{result['route']}] {result.get('handoff_reason', '')}".rstrip())
    if retrieval.score_threshold is None:
        print(f"  {retrieval.summary}")
    else:
        for section in result.get("sections", []):
            print(f"  {section.score:.3f}  {section.id}")
    print()
    print(result["reply"])


if __name__ == "__main__":
    main()
