# Reporting service (C# / .NET 10)

A read-only HTTP API with reports for the clinic's managers: appointments by status, and how
patients rate each physician. It reads the same PostgreSQL database the Node services write
through Prisma, with **ASP.NET Core minimal APIs** and **Entity Framework Core**.

The interesting part is not the reports themselves but how a .NET service joins a system whose
schema it does not own. The sections below explain each choice.

## Endpoints

| Route | Answers |
| --- | --- |
| `GET /reports/appointments?from=&to=` | Appointments in the period, by status. |
| `GET /reports/physicians/ratings?from=&to=` | For each physician with appointments in the period: how many, how many the patients rated, and the average rating (0 to 5). |
| `GET /health` | `Healthy` when PostgreSQL answers, `Unhealthy` (503) otherwise. |
| `GET /openapi/v1.json` | The OpenAPI document. |

`from` and `to` are ISO 8601 date-times **with an offset** (`-03:00` or `Z`). The period
includes `from` and excludes `to`, so December is
`from=2026-12-01T00:00:00-03:00&to=2027-01-01T00:00:00-03:00`. Without `to` the period ends
now, and without `from` it covers the 30 days before `to`. A bound without an offset, a period
longer than 366 days, or one that ends before it starts gets a 400 that names the parameter.

```bash
curl 'http://localhost:5100/reports/physicians/ratings?from=2026-12-01T00:00:00-03:00&to=2027-01-01T00:00:00-03:00'
```

```json
{
  "from": "2026-12-01T00:00:00-03:00",
  "to": "2027-01-01T00:00:00-03:00",
  "physicians": [
    { "physicianId": 2, "name": "Dr. Rui Barros", "appointments": 1, "ratedAppointments": 1, "averageRating": 5 },
    { "physicianId": 1, "name": "Dra. Helena Prado", "appointments": 4, "ratedAppointments": 3, "averageRating": 4.33 }
  ]
}
```

In a URL, a `+` means a space: write a positive offset as `%2B01:00`, or use `Z`.

## Running

With the rest of the stack (see the root [README](../../README.md); the tables come from
`prisma db push`):

```bash
docker compose up -d --build reporting aspire-dashboard
curl http://localhost:5100/health
```

Each request then shows up as a trace in the dashboard at <http://localhost:18888>, with its SQL
commands as child spans.

On its own, with the [.NET 10 SDK](https://dotnet.microsoft.com/download):

```bash
cd apps/reporting
export ConnectionStrings__Reporting="Host=localhost;Port=5432;Database=health_chatbot;Username=postgres;Password=postgres"
ASPNETCORE_ENVIRONMENT=Development dotnet run --project src/Reporting.Api
```

In Development, the log shows the SQL that EF Core sends for each report. To send telemetry to the
dashboard from a local run, add `OTEL_EXPORTER_OTLP_ENDPOINT=http://localhost:4317`.

## Tests

The tests need Docker and nothing else: [Testcontainers](https://dotnet.testcontainers.org/)
starts a PostgreSQL 17 container (Debian, like the compose image) for the run and removes it
afterwards.

```bash
cd apps/reporting
dotnet test
```

The container gets the tables Prisma would create, from
[`prisma-schema.sql`](tests/Reporting.Api.Tests/Infrastructure/prisma-schema.sql). That file is
generated from `schema.prisma`, so regenerate it after a schema change (from the repository root):

```bash
npm run reporting:schema    # prisma migrate diff --from-empty --to-schema ... --script
```

CI regenerates it too and fails when the committed file differs, so a stale copy cannot hide a
schema change from these tests.

## Design choices

### Prisma owns the schema; EF Core only maps it

The Node services create and change the tables through
[`schema.prisma`](../../libs/database/prisma/schema.prisma). Two tools migrating one schema would
fight, so this service has **no EF Core migrations**. `ReportingDbContext` maps the existing
tables by hand with the Fluent API: Prisma names a table after its model (`"Appointment"`) and a
column after its field or `@map` (`date_time`), and the C# side keeps its own names
(`ScheduledAt`).

`dotnet ef dbcontext scaffold` could generate the mapping, but it maps every column of every
table, and has to be run again after each schema change. A hand-written mapping of a few columns
is shorter and says exactly what the service depends on.

The tests run against the DDL Prisma generates from `schema.prisma`, the same tables `prisma db
push` creates on an empty database. A column renamed in `schema.prisma` and not here fails CI
(`The_model_matches_the_Prisma_schema`), not a manager's report.

### Only the columns the reports need

The patient, the reason for the visit, the physician's contact details and the patient's comment
are **not mapped**. The reports are aggregates and never need them, and a column that is not
mapped cannot leak through an endpoint, a log or a serializer. With health data under LGPD, data
minimization is cheaper by design than by review.

Aggregates are not anonymous by themselves, though: a period of a few minutes around a known
appointment returns that one appointment's status and rating. The managers already see each
rating on the HubSpot deal, so the service needs the same access control as the CRM (see the
limitations below).

### Read-only, in layers

1. `SaveChanges` throws, so a change to a tracked entity fails at once, in the tests too.
2. Every session starts with `default_transaction_read_only=on` (the Npgsql `Options` setting),
   so PostgreSQL refuses the writes that never go through `SaveChanges`: raw SQL and EF Core's
   `ExecuteUpdate`/`ExecuteDelete`. Tests check the SQLSTATE (`25006`). It is only a default,
   though: code could still open a read-write transaction on purpose.
3. So in production the real control is the database role: the service should log in as a role
   that only has `SELECT`.

Queries also run with `QueryTrackingBehavior.NoTracking`. That one is about performance, not
protection: EF Core does not keep a snapshot of every row it reads for changes that will never
be saved.

### UTC in a column without a time zone

Prisma stores `DateTime` in a `timestamp(3) without time zone` column, always in UTC. Npgsql
reads that column type as a `DateTime` of kind `Unspecified` and refuses to write a UTC
`DateTime` to it, because the column cannot say which time zone the value is in. A value
converter (`UtcTimestamp`) states the contract once: C# code only sees UTC, and a local or
unspecified value is refused instead of silently moving the report window by three hours.

The API requires the offset in `from` and `to`, and keeps it in its answer. Without one,
`2026-12-01T00:00:00` could mean midnight in São Paulo or in UTC, three hours apart, and either
guess would be silently wrong for some client. The test
`It_counts_the_appointments_of_the_period_by_status` has an appointment at 23:59 on November 30
in São Paulo, which is already December 1st in UTC: it must stay out of December.

### PostgreSQL does the aggregation

The reports are LINQ, but they run as one SQL statement each, and only the aggregated rows come
back. The appointments report is a `GROUP BY`:

```sql
SELECT a.status, count(*)::int
FROM "Appointment" AS a
WHERE a.date_time >= @period_FromUtc AND a.date_time < @period_ToUtc
GROUP BY a.status
ORDER BY count(*)::int DESC, a.status
```

The ratings report is one subquery per value (`count`, `count`, `avg`) for each physician with
appointments in the period. A patient who sends a second number corrects the rating, and
HubSpot keeps the last one, so each appointment counts once, with its latest rating. In LINQ,
"the latest rating" is a rating for which no newer one exists, which EF Core translates to a
`NOT EXISTS` anti-join, the classic way to take the latest row per group:

```sql
SELECT f.rating
FROM "Feedback" AS f
WHERE a.id = f.appointment_id AND f.type = 'appointment_feedback' AND NOT EXISTS (
    SELECT 1 FROM "Feedback" AS f0
    WHERE a.id = f0.appointment_id AND f0.type = 'appointment_feedback' AND f0.id > f.id)
```

The report counts appointments in any status: the Node services only ever set `CONFIRMED` and
`CANCELLED`, so a filter on `FINISHED` would hide every rating.

Its rows are sorted in C#, because PostgreSQL puts `NULL` first in a descending sort, and a
physician nobody has rated yet should come last. That is one row per physician, not per rating,
so sorting in memory costs nothing.

### Minimal APIs, one file per report

Each report is a vertical slice: its response records, its query and its handler live in one
file under `Reports/`. There are no repository or service layers. For a read-only service the
query *is* the logic, and an extra layer would only forward calls. `chatbot-core` uses clean
architecture because it has domain rules to protect; this service does not.

Handlers return `Results<Ok<T>, ValidationProblem>` (`TypedResults`). The compiler checks every
answer against that list, and the OpenAPI document lists both responses without attributes.

### Errors as problem details

Errors follow RFC 9457 (`application/problem+json`) and never carry a stack trace. An invalid
period, a malformed date (`from=yesterday`) or one without an offset gets a 400 that lists the
errors by parameter. The bounds are bound as strings and parsed by `ReportPeriod`, so the
message can say what is expected, instead of a bare "Bad Request" from the binder.

### A clock you can inject

"The last 30 days" depends on the time. Handlers take a `TimeProvider` (.NET 8+), and the tests
replace it with `FakeTimeProvider`, so they pass on any day.

### Tests against the real database

`WebApplicationFactory` runs the real application in memory: the same `Program`, routing, JSON
and EF Core queries, over HTTP without a socket. The database is real PostgreSQL, started by
Testcontainers. The EF Core in-memory provider, or SQLite, would accept SQL that PostgreSQL
treats differently: time zones, `NULL` ordering, the `GROUP BY` translation. Those are exactly
the behaviours these tests pin.

The factory is an xUnit collection fixture: one container and one application for the whole
run. The container starts in `InitializeAsync`, the application on the first `CreateClient()`,
and both are removed in `DisposeAsync`. The tests insert rows with
plain SQL, the way Prisma writes them, not through the model they check. They run one at a time,
and each one empties the tables first (`TRUNCATE`), which takes milliseconds, while a new
container per test would take seconds.

### Observability with OpenTelemetry

The service exports traces, metrics and logs over OTLP, the vendor-neutral protocol, so the
backend is a configuration choice. Locally it is the
[Aspire dashboard](https://aspire.dev/dashboard/standalone/), a single container.

- **Traces:** one span per request (ASP.NET Core), with a child span per SQL command and one
  per new database connection (Npgsql). A command span holds the SQL text but never a value,
  since the queries are parameterized; it also names the database host, database and user (not
  the password). The query string is redacted (`from=Redacted`). The request span carries
  `reporting.period.days`, so a slow report over a year can be told apart from a slow report
  over a day.
- **Metrics:** `http.server.request.duration` by route and status code, the .NET runtime (GC,
  thread pool) and Npgsql's connection pool.
- **Logs:** the regular `ILogger` logs, with the trace id of the request they belong to.
- **Not traced:** `/health`, which a probe calls every few seconds.

The standard variables configure it: `OTEL_EXPORTER_OTLP_ENDPOINT` turns the export on, and
`OTEL_SERVICE_NAME` or `OTEL_RESOURCE_ATTRIBUTES` can rename the service (default `reporting`).
Without that endpoint nothing is exported, so a local run or a test never waits on a collector.
The tests keep the spans in memory: a report's SQL runs as a child of its request, in the same
trace, and `/health` leaves no span.

### Build hygiene

- **.NET 10** is the current LTS release, supported until November 2028. .NET 11 is a
  short-term release.
- **Central package management** (`Directory.Packages.props`): every version in one file.
- **Lock files** (`packages.lock.json`), restored with `--locked-mode` in CI and in the image,
  like `npm ci`.
- **Warnings are errors**, with the recommended .NET analyzers pinned to the .NET 10 rule set
  (a newer SDK cannot fail an unchanged build), and `dotnet format` checks the style in CI
  (`.editorconfig`).
- **Chiseled image**: the runtime image has no shell and no package manager, and runs as a
  non-root user.

## Limitations and next steps

- **No authentication.** The service is meant for the internal network. Exposing it needs the
  same client-credentials JWT the event-worker REST API uses, and the same access rules as the
  CRM, since a narrow period can single out one appointment.
- **No index on `Appointment.date_time`.** Both reports filter on it. With real volumes, add
  `@@index([date_time])` to `schema.prisma` (Prisma owns the schema), or point the service at a
  read replica.
- **Ratings are dated by their appointment.** `Feedback` has no timestamp of its own.
