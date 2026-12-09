# assistant

Python service that answers patients' questions about the clinic with **RAG**
(retrieval-augmented generation) over [`knowledge-base/`](../../knowledge-base), using
**pgvector** for semantic search and Gemini embeddings.

This first part covers the retrieval layer. The LangGraph agent (answer with sources,
human handoff) and the WhatsApp integration come next.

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
```

Configuration comes from the repository `.env`: `GOOGLE_API_KEY`, `ASSISTANT_DATABASE_URL`,
`EMBEDDING_MODEL`, `EMBEDDING_DIMENSIONS`. After changing `EMBEDDING_DIMENSIONS`, run
`uv run assistant-ingest --rebuild`.

## Evaluation

`assistant-eval` runs the questions in `knowledge-base/eval/questions.json` and reports:

- **hit@1, hit@3 and MRR** for questions the knowledge base answers;
- the **top similarity score** of answerable vs. out-of-scope questions, and the threshold
  that best separates them. The agent uses that threshold to decide when to hand off to a
  human instead of answering.

## Tests

```bash
uv run pytest                                              # unit tests
TEST_DATABASE_URL=postgresql://postgres:postgres@localhost:5432/postgres uv run pytest
```

Tests use a deterministic fake embedder, so they never call the Gemini API. With
`TEST_DATABASE_URL` set, the pgvector integration tests also run (CI runs them against a
`pgvector/pgvector` service container).
