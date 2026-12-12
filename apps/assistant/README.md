# assistant

Python service that answers patients' questions about the clinic with **RAG**
(retrieval-augmented generation) over [`knowledge-base/`](../../knowledge-base), using
**pgvector** for semantic search. Answers can come from Gemini, Claude (Anthropic) or OpenAI,
and embeddings from Gemini or OpenAI, chosen in `.env`.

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
        AW->>AW: LangGraph agent (RAG on pgvector + LLM)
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
  the assistant appends to its answer. The assistant keeps no conversation state of its
  own either: for a follow-up it reads the patient's recent turns from the tables it
  already writes (see [Follow-up questions](#follow-up-questions)).
- **One contract, two languages.** Nest's RabbitMQ transport sends `{"pattern", "data"}`
  JSON straight to a queue. [`worker/contract.py`](src/assistant/worker/contract.py)
  mirrors the TypeScript DTOs and the queue arguments of `generateQueueOptions`, and an
  integration test runs the worker against a real broker.
- **At-least-once, without double answers.** A question is acknowledged only after the
  broker confirms the reply (publisher confirms). The `assistant_interactions` table, keyed
  by the inbound message id, skips redeliveries. A crash between publishing and recording
  can still repeat an answer, which is better than leaving the patient without one.
- **Failures end with a human.** If the LLM API or the database fails, the patient gets the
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
    G -->|otherwise| C[condense: rewrite a follow-up with the recent turns]
    C --> R[retrieve top-k from pgvector]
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

## Follow-up questions

On WhatsApp a patient asks "vocês abrem no sábado?" and then "e no domingo?", or "aceitam o
Vida Prime?" and then "e quanto custa?". Each message reaches the worker alone, so the
second one would find nothing and go to the team.

- **The history comes from the database, not from the message.** `assistant_interactions`
  already stores every question and reply, keyed by the inbound message id. Joined with
  `MessageLog` on the patient's number, it gives the patient's last `HISTORY_TURNS` turns
  (3 by default) from the last `HISTORY_WINDOW_MINUTES` (30). The chatbot-core contract does
  not change, and the table still keeps no phone number.
- **A rewrite, not a longer prompt.** When there is history, the `condense` node asks the
  chat model to turn the new message into one standalone question ("a clínica abre no
  domingo?"). Retrieval and the answer use that question, so the similarity gate and the
  grounding gate work exactly as for a first message. The rewrite prompt treats the
  conversation as data and asks for the question only, never an answer.
- **Fails toward the old behaviour.** If the history cannot be read or the rewrite fails,
  comes back empty or runs long, the patient's own message goes on. The guardrails always
  read the patient's own words, before any rewriting.
- **Cost.** One extra model call, and only for messages with recent history. Set
  `HISTORY_TURNS=0` to turn it off.

## How retrieval works

1. **Chunking.** Each `## Section` of a knowledge base document is one chunk. The embedded
   text starts with `Document > Section`, so short sections keep their context.
2. **Embeddings.** 768 dimensions by default. With Gemini (`gemini-embedding-001`), chunks
   and questions use asymmetric task types: `RETRIEVAL_DOCUMENT` and `RETRIEVAL_QUERY`. With
   OpenAI (`text-embedding-3-small`), the API shortens the vectors to the configured size.
   Both are L2-normalized here, as Google recommends for reduced-size vectors.
3. **Storage.** The `knowledge_chunks` table in PostgreSQL with an HNSW index on cosine
   distance. No new infrastructure: the project already runs Postgres.
4. **Incremental ingestion.** Each chunk stores a fingerprint of its text and of the
   embedding model, so re-running the ingestion only embeds what changed and deletes removed
   sections. Changing the model re-embeds everything.

## Choosing the LLM providers

| Provider | `CHAT_PROVIDER` default model | `EMBEDDING_PROVIDER` default model | Key |
| --- | --- | --- | --- |
| `gemini` (default) | `gemini-3.5-flash-lite` | `gemini-embedding-001` | `GOOGLE_API_KEY` |
| `anthropic` | `claude-opus-5-5` | none: Anthropic has no embeddings API | `ANTHROPIC_API_KEY` |
| `openai` | `gpt-6-luna` | `text-embedding-3-small` | `OPENAI_API_KEY` |

- **Chat and embeddings are independent**, so Claude can answer while Gemini embeddings
  search. `CHAT_MODEL` and `EMBEDDING_MODEL` override the defaults. A model left over from
  another provider (say `CHAT_MODEL=gemini-…` with `CHAT_PROVIDER=anthropic`) and a missing
  key fail at startup, not at the first question. Only the selected provider's package is
  imported.
- **The grounding gate works the same everywhere.** It needs `answerable` and `cited_ids`, so
  each model returns the same structured output. Claude and OpenAI use JSON schema
  structured outputs: Claude Opus 5.5 rejects the forced tool use that LangChain's default
  method relies on.
- **Provider details.** Claude requests opt in to server-side fallbacks: if a safety
  classifier declines, the API retries on a fallback model within the same call. OpenAI
  requests use the Responses API with `store: false`, because questions may contain health
  data. Reasoning effort is `low` for both: the answer is three sentences from sections the
  model is given.
- **A slow answer cannot starve the queue.** The worker answers one question at a time and
  questions expire after 120 s in the queue, so each chat call gets a 40 s timeout and one
  retry, whatever the provider.
- **Changing embeddings means ingesting again.** Vectors from two models are not comparable:
  questions would score low against every section and all be handed off. At startup, without
  an API call, the worker, `assistant-ask` and `assistant-eval` compare the stored vector size
  and fingerprints with `EMBEDDING_DIMENSIONS`, the knowledge base and the current model. When
  they differ, they log a warning with the command to run: `assistant-ingest`, or
  `assistant-ingest --rebuild` for a new size. Then run `assistant-eval` again, because a
  threshold calibrated for one model does not carry over. The worker logs its providers,
  models and threshold when it starts.

## Running

```bash
docker compose up -d postgres          # Postgres 17 with pgvector
cd apps/assistant
uv sync
uv run assistant-ingest                # embed knowledge-base/ (needs the embedding key)
uv run assistant-eval                  # retrieval metrics on knowledge-base/eval
uv run assistant-eval --agent          # plus routing accuracy of the full agent
uv run assistant-ask "precisa de jejum para exame de colesterol?"
uv run assistant-worker                # answer WhatsApp questions from RabbitMQ
```

With Docker, the `assistant-worker` service in `docker-compose.yml` runs the worker. Load the
knowledge base once with `docker compose run --rm assistant-worker assistant-ingest`.

Configuration comes from the repository `.env`: the provider keys (`GOOGLE_API_KEY`,
`ANTHROPIC_API_KEY`, `OPENAI_API_KEY`), `CHAT_PROVIDER`, `CHAT_MODEL`, `EMBEDDING_PROVIDER`,
`EMBEDDING_MODEL`, `EMBEDDING_DIMENSIONS`, `ASSISTANT_DATABASE_URL`, `RABBITMQ_URL`,
`RETRIEVAL_TOP_K`, `HANDOFF_SCORE_THRESHOLD`, `HISTORY_TURNS` and `HISTORY_WINDOW_MINUTES`. Set `LANGSMITH_TRACING=true` and `LANGSMITH_API_KEY` to trace each
graph run in LangSmith. After changing `EMBEDDING_DIMENSIONS`, run
`uv run assistant-ingest --rebuild`.

## Evaluation

`assistant-eval` runs the questions in `knowledge-base/eval/questions.json` and reports:

- **hit@1, hit@3 and MRR** for questions the knowledge base answers;
- the **top similarity score** of answerable vs. out-of-scope questions, and the threshold
  that best separates them. The agent uses that threshold to decide when to hand off to a
  human instead of answering.
- with `--agent`, the **route accuracy** of the whole graph (answered, handoff or emergency)
  and how often it answered citing the expected section. Cases with a `history` are
  follow-ups: only the agent run uses them, through the rewrite.

## Tests

```bash
uv run pytest                                              # unit tests
TEST_DATABASE_URL=postgresql://postgres:postgres@localhost:5432/postgres \
TEST_RABBITMQ_URL=amqp://guest:guest@localhost:5672 uv run pytest
```

Tests use a deterministic fake embedder and a fake agent, so they never call an LLM API.
With `TEST_DATABASE_URL` and `TEST_RABBITMQ_URL` set, the pgvector and RabbitMQ integration
tests also run. CI runs them against service containers and also builds the worker image.
