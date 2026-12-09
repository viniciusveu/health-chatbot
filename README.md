[![CI](https://github.com/viniciusveu/health-chatbot/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/viniciusveu/health-chatbot/actions/workflows/ci.yml)
![Node.js](https://img.shields.io/badge/Node.js-22-339933)
![NestJS](https://img.shields.io/badge/NestJS-11-E0234E)
![Python](https://img.shields.io/badge/Python-3.12-3776AB)
![License](https://img.shields.io/badge/license-MIT-blue)

# Health Chatbot

An event-driven WhatsApp assistant for clinics. Appointments live as deals in a **HubSpot**
pipeline: moving a deal to a stage sends the patient the right message (booking notice,
attendance confirmation, rating request), and the patient's answers flow back to the system
and to the CRM. Patients can also ask free-form questions, answered by a **LangGraph** agent
with **RAG** over the clinic's own documents. The agent cites its source or hands the
conversation to the team.

Built as a NestJS monorepo plus a Python AI service, connected by RabbitMQ.

## Architecture

```mermaid
flowchart LR
    HS[(HubSpot CRM)]
    P((Patient on WhatsApp))
    TW[Twilio]

    subgraph Services
        EW[event-worker<br/>NestJS · HTTP + RMQ]
        CC[chatbot-core<br/>NestJS · RMQ]
        MW[message-worker<br/>NestJS · HTTP + RMQ]
        AW[assistant-worker<br/>Python · LangGraph]
    end

    MQ{{RabbitMQ}}
    DB[(PostgreSQL<br/>+ pgvector)]
    LLM[Gemini API]

    HS -- "deal stage webhook (signed)" --> EW
    EW -- chatbot_queue --> MQ
    MQ --> CC
    CC -- message_worker_queue --> MQ
    MQ --> MW
    MW <--> TW
    TW <--> P
    MW -- "message-received" --> MQ
    CC -- "assistant_queue (free text)" --> MQ
    MQ --> AW
    AW -- "send-message" --> MQ
    CC -- "integrations_queue (rating)" --> MQ
    MQ --> EW
    EW -- "patient_rating" --> HS
    CC & EW & MW --- DB
    AW --- DB
    CC -. "personalized messages" .-> LLM
    AW -. "embeddings, answers" .-> LLM
```

| Service | Responsibility |
| --- | --- |
| `event-worker` | Integration boundary. Receives HubSpot webhooks and authenticated REST events, and writes chatbot outcomes back to HubSpot. |
| `chatbot-core` | Conversation logic (clean architecture use cases). Generates messages with Gemini, owns the conversation state, and routes free text to the assistant. |
| `message-worker` | WhatsApp gateway. Sends through Twilio with retries and receives Twilio webhooks. |
| `assistant-worker` | Python RAG agent: retrieves from pgvector, answers with a citation, or hands off. See [apps/assistant](apps/assistant/README.md). |

## Patient journey

```mermaid
sequenceDiagram
    participant HS as HubSpot
    participant EW as event-worker
    participant CC as chatbot-core
    participant MW as message-worker
    participant P as Patient
    participant AW as assistant-worker

    HS->>EW: deal moved to "Confirm attendance"
    EW->>CC: confirm-appointment (idempotency key = HubSpot event id)
    CC->>MW: send-message (generated with Gemini)
    MW->>P: "Can you confirm tomorrow's appointment?"
    P->>MW: "Posso levar acompanhante?"
    MW->>CC: message-received
    CC->>AW: assistant-question + reminder to confirm
    AW->>MW: answer with source + "reply yes or no to confirm"
    MW->>P: answer
    P->>MW: "sim"
    MW->>CC: message-received
    CC->>MW: "Your appointment is confirmed"
    Note over HS,P: after the visit, the rating (0-5) goes back to the deal as patient_rating
```

## Engineering highlights

**Integrations**
- HubSpot webhooks verified with signature v3 (HMAC-SHA256 over method, URI, raw body and
  timestamp, with a 5-minute window). Batches of events are resolved with a single batch read,
  and stale, out-of-order events are ignored.
- The patient's rating is written back to the deal. chatbot-core only publishes a domain event,
  and the CRM-specific code lives in `event-worker`. See [docs/hubspot.md](docs/hubspot.md).

**Reliability**
- Idempotency keys backed by a unique column. HubSpot and Twilio retries never trigger a second
  message.
- Twilio sends are retried with exponential backoff and full jitter, but only on errors where
  the message certainly was not sent (429, 503, connection refused). The Messages API has no
  idempotency key, so a blind retry could text a patient twice.
- The assistant acks a question only after the broker confirms the reply (publisher confirms).
  Poison messages go to a dead-letter queue. If the model or the database fails, the patient
  is handed to a human instead of getting no answer.

**Security**
- Twilio (`X-Twilio-Signature`) and HubSpot webhooks are rejected unless correctly signed.
- Systems that call the REST API exchange client credentials for a JWT. The secret comparison
  is timing-safe.

**AI**
- RAG over Markdown documents. Each section is a chunk, embedded with `gemini-embedding-001`
  at 768 dimensions and stored in pgvector with an HNSW index.
- A LangGraph state machine applies deterministic emergency guardrails (SAMU 192) before any
  LLM call. It answers only when retrieval clears a calibrated threshold and the structured
  output cites sections that were actually retrieved. Otherwise it hands off and records the
  reason.
- An offline evaluation reports hit@k, MRR, the threshold that best separates in-scope from
  out-of-scope questions, and the agent's route accuracy.

**Quality**
- GitHub Actions runs lint, Jest with coverage, and builds for every Nest app. It also runs
  ruff and pytest against real PostgreSQL + pgvector and RabbitMQ service containers, and
  builds the assistant's Docker image.

## Running locally

Requirements: Docker, Node.js 22, and [uv](https://docs.astral.sh/uv/) for the assistant.

```bash
cp .env.example .env              # fill in GOOGLE_API_KEY, Twilio and (optionally) HubSpot
docker network create chatbot_net # first time only
docker compose up --build -d
docker compose run --rm assistant-worker assistant-ingest   # embed the knowledge base
```

- The REST API (`event-worker`) listens on `http://localhost:3000`. [`requests.http`](requests.http)
  has ready-made calls: log in, then emit events.
- Twilio's incoming-message webhook goes to `message-worker` at
  `http://localhost:4000/messages/webhook`. Expose it with a tunnel and set `TWILIO_WEBHOOK_URL`
  to the public URL.
- HubSpot setup (pipeline, properties and webhook subscription) is described in
  [docs/hubspot.md](docs/hubspot.md).

Tests:

```bash
npm ci && npx prisma generate
npm run lint:check && npm run test:ci

cd apps/assistant && uv sync && uv run pytest    # see apps/assistant/README.md for integration tests
```

## Repository layout

```
apps/
  chatbot-core/     conversation use cases (NestJS)
  event-worker/     REST API, HubSpot webhook and write-back (NestJS)
  message-worker/   Twilio send/receive (NestJS)
  assistant/        LangGraph RAG agent, evaluation and RabbitMQ worker (Python)
libs/
  auth/             client-credentials login and JWT guard
  database/         Prisma and Knex repositories
  hubspot/          HubSpot CRM client with retries
  logging/          message log and idempotency keys
  queue/            RabbitMQ client
  shared/           DTOs, enums and helpers shared across services
knowledge-base/     clinic documents the assistant answers from, plus the evaluation set
docs/               integration guides
```

## Known limitations and next steps

- **Outbox pattern.** A service publishes an event after writing to the database. A broker
  outage between those two steps loses the event: the HubSpot rating sync, for example, is
  only logged. A transactional outbox would close that gap.
- **Consumers auto-acknowledge** (Nest's RabbitMQ default) except the Python assistant. Manual
  acks and dead-letter queues for every queue are the next step.
- **Conversation state** is derived from the last outbound message. A dedicated conversation
  table would make multi-step flows explicit.
- **Data protection.** Messages and assistant questions can contain health data (sensitive under
  LGPD). Access control and a retention policy are needed before production use.

## License

[MIT](LICENSE) © Vinícius Vedovotto. Started as the capstone project of an MBA in Software
Engineering at ESALQ/USP.
