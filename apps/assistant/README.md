# assistant

Python service that answers patients' questions about the clinic with **RAG**
(retrieval-augmented generation) over [`knowledge-base/`](../../knowledge-base), using
**pgvector** for semantic search and Gemini embeddings.

A **LangGraph** workflow decides, for each message, whether to answer (citing the section
it used), hand off to the clinic team, or send emergency instructions. The WhatsApp
integration comes next.

## Agent workflow

```mermaid
flowchart TD
    S([question]) --> G{guardrails}
    G -->|emergency terms| EM[emergency: call SAMU 192]
    G -->|asks for a human| H1[handoff: requested]
    G -->|otherwise| R[retrieve top-k from pgvector]
    R -->|top score below threshold| H2[handoff: low confidence]
    R -->|confident| GEN[generate with structured output]
    GEN -->|not answerable, no citation, or cites a section it was not given| H3[handoff: not grounded]
    GEN -->|grounded| A[answer + source]
```

- **Guardrails are deterministic.** Emergency terms ("dor no peito", "falta de ar") never
  reach the LLM: the patient immediately gets the SAMU number. A false positive costs a
  safety message; a false negative could cost much more.
- **Two gates before answering.** Retrieval confidence, where the similarity threshold is
  calibrated with `assistant-eval`, and grounding: the model returns structured output
  (`answerable`, `answer`, `cited_ids`). The answer is only sent when every cited id is a
  section it was actually given.
- **No clinical advice.** The prompt makes diagnosis, exam interpretation and medication
  questions unanswerable, so they go to the team.
- **Handoffs carry a reason** (`requested_by_patient`, `low_retrieval_score`,
  `answer_not_grounded`), so the team can tell why the assistant stayed out.

## How retrieval works

1. **Chunking.** Each `## Section` of a knowledge base document is one chunk. The embedded
   text starts with `Document > Section`, so short sections keep their context.
2. **Embeddings.** `gemini-embedding-001` at 768 dimensions, with asymmetric task types:
   `RETRIEVAL_DOCUMENT` for chunks and `RETRIEVAL_QUERY` for questions. Reduced-size vectors
   are L2-normalized, as Google recommends for this model.
3. **Storage.** The `knowledge_chunks` table in PostgreSQL with an HNSW index on cosine
   distance. No new infrastructure: the project already runs Postgres.
4. **Incremental ingestion.** Each chunk stores a fingerprint of its text and of the
   embedding model, so re-running the ingestion only embeds what changed and deletes removed
   sections. Changing the model re-embeds everything.

## Running

```bash
docker compose up -d postgres          # Postgres 17 with pgvector
cd apps/assistant
uv sync
uv run assistant-ingest                # embed knowledge-base/ (needs GOOGLE_API_KEY)
uv run assistant-eval                  # retrieval metrics on knowledge-base/eval
uv run assistant-eval --agent          # plus routing accuracy of the full agent
uv run assistant-ask "precisa de jejum para exame de colesterol?"
```

Configuration comes from the repository `.env`: `GOOGLE_API_KEY`, `ASSISTANT_DATABASE_URL`,
`EMBEDDING_MODEL`, `EMBEDDING_DIMENSIONS`, `CHAT_MODEL`, `RETRIEVAL_TOP_K` and
`HANDOFF_SCORE_THRESHOLD`. Set `LANGSMITH_TRACING=true` and `LANGSMITH_API_KEY` to trace each
graph run in LangSmith. After changing `EMBEDDING_DIMENSIONS`, run
`uv run assistant-ingest --rebuild`.

## Evaluation

`assistant-eval` runs the questions in `knowledge-base/eval/questions.json` and reports:

- **hit@1, hit@3 and MRR** for questions the knowledge base answers;
- the **top similarity score** of answerable vs. out-of-scope questions, and the threshold
  that best separates them. The agent uses that threshold to decide when to hand off to a
  human instead of answering.
- with `--agent`, the **route accuracy** of the whole graph (answered, handoff or emergency)
  and how often it answered citing the expected section.

## Tests

```bash
uv run pytest                                              # unit tests
TEST_DATABASE_URL=postgresql://postgres:postgres@localhost:5432/postgres uv run pytest
```

Tests use a deterministic fake embedder, so they never call the Gemini API. With
`TEST_DATABASE_URL` set, the pgvector integration tests also run (CI runs them against a
`pgvector/pgvector` service container).
