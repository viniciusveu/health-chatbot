# HubSpot integration

Each clinic appointment is a **deal** in a HubSpot pipeline. The integration works in both
directions, and `event-worker` owns all HubSpot I/O.

```mermaid
flowchart LR
    subgraph HSG[HubSpot]
        D[Deal in the appointments pipeline]
    end
    subgraph EWG[event-worker]
        W["POST /integrations/hubspot/webhook"]
        S[feedback-received consumer]
    end
    CC[chatbot-core]
    D -- "dealstage changed (signed webhook)" --> W
    W -- "appointment-created / confirm-appointment / collect-feedback" --> CC
    CC -- "feedback-received on integrations_queue" --> S
    S -- "search by appointment_id, PATCH patient_rating" --> D
```

## Inbound: pipeline stages trigger WhatsApp messages

- HubSpot sends `deal.propertyChange` events for `dealstage`. The endpoint verifies the v3
  signature (HMAC-SHA256 of method, URI, raw body and timestamp, 5-minute window).
- Events arrive in batches and out of order, so the worker reads the deals' current stage
  in one batch call and ignores stale events.
- `HUBSPOT_DEAL_STAGE_EVENTS` maps stage ids to chatbot events. Each HubSpot event id is an
  idempotency key, so HubSpot's retries never send a message twice.
- `appointment_id` must be a plain number ("42", not " 42" or "042"). Other values are
  skipped with a warning, because the rating sync finds the deal by that exact text.

## Outbound: the patient's rating goes back to the deal

- When a patient answers the rating question (0 to 5), chatbot-core saves the feedback and
  publishes `feedback-received`. It does not know which CRM consumes it.
- event-worker finds the deal by `appointment_id` (CRM search) and sets `patient_rating`.
  The update is absolute, so a redelivered event is harmless, and it does not fire the
  `dealstage` webhook, so there is no loop.
- No deal (the appointment did not come from HubSpot) or more than one deal: nothing is
  written, and the second case is logged as a data quality problem.
- event-worker takes one event at a time (`prefetch 1`, acknowledged when done). A backlog
  after an outage reaches HubSpot at a pace its rate limits accept, and two ratings for the
  same appointment ("3", then "5" to correct it) are written in order. This holds with one
  event-worker replica; more replicas would need a timestamp check on the deal.
- `integrations_queue` keeps events for 7 days (`INTEGRATIONS_QUEUE_TTL_MS`), so ratings
  survive a long event-worker outage. Messages are persistent and survive a broker restart.
- Our database stays the source of truth: if HubSpot is down after the client's retries,
  the failure is logged and the patient still gets the thank-you message. The publish to
  RabbitMQ gives up after 5 seconds for the same reason.
- Without `HUBSPOT_ACCESS_TOKEN`, the sync is off: ratings stay in the database only.

## Setup in HubSpot

1. Create a pipeline whose stages match `HUBSPOT_DEAL_STAGE_EVENTS`.
2. Create two deal properties: `appointment_id` (single-line text) and `patient_rating`
   (number, 0 to 5).
3. Create an app with the `crm.objects.deals.read` and `crm.objects.deals.write` scopes,
   subscribe its webhooks to deal property changes of `dealstage`, and point them to
   `/integrations/hubspot/webhook`.
4. Optional: a HubSpot workflow that creates a task for the clinic manager when
   `patient_rating` is 2 or less. Low ratings then get a follow-up with no extra code.
