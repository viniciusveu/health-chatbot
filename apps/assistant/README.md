# assistant

Python service that answers patients' questions about the clinic with **RAG**
(retrieval-augmented generation) over [`knowledge-base/`](../../knowledge-base), using
**pgvector** for semantic search and Gemini embeddings.

A **LangGraph** workflow decides, for each message, whether to answer (citing the section
it used), hand off to the clinic team, or send emergency instructions. A RabbitMQ worker
puts it on WhatsApp: patients' free-text messages reach it through `chatbot-core`.

## On WhatsApp

```mermaid
sequenceDiagram
    participant P as Patient
    participant MW as message-worker (Nest)
    participant CC as chatbot-core (Nest)
    participant AW as assistant-worker (Python)
    P->>MW: WhatsApp message (Twilio webhook)
    MW->>CC: message-received
    alt answer to a pending question (sim/não, a rating)
        CC->>MW: send-message (handled as before)
    else anything else
        CC->>AW: assistant-question on assistant_queue
        AW->>AW: LangGraph agent (RAG on pgvector, Gemini)
        AW->>MW: send-message on message_worker_queue
    end
    MW->>P: reply via Twilio
```

- **chatbot-core keeps the conversation state.** It still handles answers to what the bot
  asked: "sim" (also "Sim, estarei lá, obrigado"), a bare "não", or a number as a rating.
  Anything else goes to the assistant, so even a one-word "desmaiei" reaches the emergency
  guardrails. Cancelling cannot be undone by the patient, so "não vou conseguir ir" is not
  read as a cancellation: it goes to the assistant too. When a confirmation is pending,
  chatbot-core sends a `followUp` ("Para confirmar sua consulta, responda sim ou não.") that
  the assistant appends to its answer, so the assistant itself stays stateless.
- **One contract, two languages.** Nest's RabbitMQ transport sends `{"pattern", "data"}`
  JSON straight to a queue. [`worker/contract.py`](src/assistant/worker/contract.py)
  mirrors the TypeScript DTOs and the queue arguments of `generateQueueOptions`, and an
  integration test runs the worker against a real broker.
- **At-least-once, without double answers.** A question is acknowledged only after the
  broker confirms the reply (publisher confirms). The `assistant_interactions` table, keyed
  by the inbound message id, skips redeliveries. A crash between publishing and recording
  can still repeat an answer, which is better than leaving the patient without one.
- **Failures end with a human.** If Gemini or the database fails, the patient gets the
  handoff message (reason `assistant_error`) instead of silence. A question that fails twice,
  or waits in the queue past the 120 s TTL because the worker is down or busy, is
  dead-lettered to `assistant_queue.dlq`. The worker consumes that queue too and answers each
  dead letter with the handoff message (reason `assistant_unavailable` for an expired one),
  or with the emergency message if the guardrails match. A dead letter that cannot be
  answered either, such as a message that is not valid JSON, is parked in
  `assistant_queue.parked` for an operator.
- **Survives restarts.** Queues are durable and messages persistent on both sides. The
  database pool checks each connection before use, so a PostgreSQL restart does not leave
  the worker with a dead connection.
- **Handoffs are a queue for the team.** Rows with route `handoff` list the questions to
  answer, with the reason. The table keeps no phone number: it joins `message_log` on
  `event_id`, so personal data stays in one place. Questions may contain health data, so
  restrict access to this table and define a retention period before going live.
- **One question at a time per worker** (`prefetch=1`), with the synchronous graph in a
  thread so RabbitMQ heartbeats keep flowing. Scale out with more replicas.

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
uv run assistant-worker                # answer WhatsApp questions from RabbitMQ
```

With Docker, the `assistant-worker` service in `docker-compose.yml` runs the worker. Load the
knowledge base once with `docker compose run --rm assistant-worker assistant-ingest`.

Configuration comes from the repository `.env`: `GOOGLE_API_KEY`, `ASSISTANT_DATABASE_URL`,
`RABBITMQ_URL`, `EMBEDDING_MODEL`, `EMBEDDING_DIMENSIONS`, `CHAT_MODEL`, `RETRIEVAL_TOP_K` and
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
TEST_DATABASE_URL=postgresql://postgres:postgres@localhost:5432/postgres \
TEST_RABBITMQ_URL=amqp://guest:guest@localhost:5672 uv run pytest
```

Tests use a deterministic fake embedder and a fake agent, so they never call the Gemini API.
With `TEST_DATABASE_URL` and `TEST_RABBITMQ_URL` set, the pgvector and RabbitMQ integration
tests also run. CI runs them against service containers and also builds the worker image.
