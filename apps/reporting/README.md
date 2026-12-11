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
| `GET /reports/physicians/ratings?from=&to=` | For each physician with appointments in the period: finished appointments, number of ratings and the average rating (0 to 5). |
| `GET /health` | `Healthy` when PostgreSQL answers, `Unhealthy` (503) otherwise. |
| `GET /openapi/v1.json` | The OpenAPI document. |

`from` and `to` are ISO 8601 date-times **with an offset**. The period includes `from` and
excludes `to`, so December is `from=2026-12-01T00:00:00-03:00&to=2027-01-01T00:00:00-03:00`.
Without `to` the period ends now, and without `from` it covers the 30 days before `to`. A period
longer than 366 days, or one that ends before it starts, gets a 400 with the errors.

```bash
curl 'http://localhost:5100/reports/physicians/ratings?from=2026-12-01T00:00:00-03:00&to=2027-01-01T00:00:00-03:00'
```

```json
{
  "from": "2026-12-01T00:00:00-03:00",
  "to": "2027-01-01T00:00:00-03:00",
  "physicians": [
    { "physicianId": 2, "name": "Dr. Rui Barros", "finishedAppointments": 1, "ratings": 1, "averageRating": 5 },
    { "physicianId": 1, "name": "Dra. Helena Prado", "finishedAppointments": 3, "ratings": 3, "averageRating": 4.33 }
  ]
}
```

In a query string, a `+` means a space: write a positive offset as `%2B01:00`, or use `Z`.

## Running

With the rest of the stack (see the root [README](../../README.md); the tables come from
`prisma db push`):

```bash
docker compose up -d --build reporting
curl http://localhost:5100/health
```

On its own, with the [.NET 10 SDK](https://dotnet.microsoft.com/download):

```bash
cd apps/reporting
export ConnectionStrings__Reporting="Host=localhost;Port=5432;Database=health_chatbot;Username=postgres;Password=postgres"
ASPNETCORE_ENVIRONMENT=Development dotnet run --project src/Reporting.Api
```

In Development, the log shows the SQL that EF Core sends for each report.

## Tests

The integration tests need an empty PostgreSQL database with the Prisma schema. From the
repository root:

```bash
createdb -h localhost -U postgres reporting_test
DATABASE_URL=postgresql://postgres:postgres@localhost:5432/reporting_test npx prisma db push

cd apps/reporting
export REPORTING_TEST_DATABASE="Host=localhost;Port=5432;Database=reporting_test;Username=postgres;Password=postgres"
dotnet test
```

CI does the same in its own job, with a PostgreSQL service container.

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

The tests run against the schema `prisma db push` creates, the same way production gets it. A
column renamed in `schema.prisma` and not here fails CI (`The_model_matches_the_Prisma_schema`),
not a manager's report.

### Only the columns the reports need

The patient, the reason for the visit, the physician's contact details and the patient's comment
are **not mapped**. The reports are aggregates and never need them, and a column that is not
mapped cannot leak through an endpoint, a log or a serializer. With health data under LGPD, data
minimization is cheaper by design than by review.

### Read-only, three times over

1. `QueryTrackingBehavior.NoTracking`: EF Core does not keep a snapshot of every row it reads,
   which saves memory and CPU on queries that will never be saved.
2. `SaveChanges` throws: a write in the code fails at once, in the tests too.
3. Every session starts with `default_transaction_read_only=on` (the Npgsql `Options` setting),
   so PostgreSQL itself refuses a write, even raw SQL. A test checks the SQLSTATE (`25006`).

In production, the service should also log in with a role that only has `SELECT`.

### UTC in a column without a time zone

Prisma stores `DateTime` in a `timestamp(3) without time zone` column, always in UTC. Npgsql
reads that column type as a `DateTime` of kind `Unspecified` and refuses to write a UTC
`DateTime` to it, because the column cannot say which time zone the value is in. A value
converter (`UtcTimestamp`) states the contract once: C# code only sees UTC, and a local or
unspecified value is refused instead of silently moving the report window by three hours.

The API takes `DateTimeOffset` and keeps the offset the client sent in its answer. The test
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
appointments in the period. Its rows are sorted in C#, because PostgreSQL puts `NULL` first in a
descending sort, and a physician nobody has rated yet should come last. That is one row per
physician, not per rating, so sorting in memory costs nothing.

### Minimal APIs, one file per report

Each report is a vertical slice: its response records, its query and its handler live in one
file under `Reports/`. There are no repository or service layers. For a read-only service the
query *is* the logic, and an extra layer would only forward calls. `chatbot-core` uses clean
architecture because it has domain rules to protect; this service does not.

Handlers return `Results<Ok<T>, ValidationProblem>` (`TypedResults`). The compiler checks every
answer against that list, and the OpenAPI document lists both responses without attributes.

### Errors as problem details

Errors follow RFC 9457 (`application/problem+json`) and never carry a stack trace. An invalid
period lists the errors by parameter. A malformed date (`from=yesterday`) is the client's error
too: outside Development, minimal APIs answer 400 by themselves, and in Development they throw.
`StatusCodeSelector` keeps the answer at 400 in every environment.

### A clock you can inject

"The last 30 days" depends on the time. Handlers take a `TimeProvider` (.NET 8+), and the tests
replace it with `FakeTimeProvider`, so they pass on any day.

### Tests against the real database

`WebApplicationFactory` runs the real application in memory: the same `Program`, routing, JSON
and EF Core queries, over HTTP without a socket. The database is real PostgreSQL. The EF Core
in-memory provider, or SQLite, would accept SQL that PostgreSQL treats differently: time zones,
`NULL` ordering, the `GROUP BY` translation. Those are exactly the behaviours these tests pin.

The tests insert rows with plain SQL, the way Prisma writes them, not through the model they
check. They share one application and run one at a time, since each one empties the tables
first.

### Build hygiene

- **.NET 10** is the current LTS release, supported until November 2028. .NET 11 is a
  short-term release.
- **Central package management** (`Directory.Packages.props`): every version in one file.
- **Lock files** (`packages.lock.json`), restored with `--locked-mode` in CI and in the image,
  like `npm ci`.
- **Warnings are errors**, with the recommended .NET analyzers, and `dotnet format` checks the
  style in CI (`.editorconfig`).
- **Chiseled image**: the runtime image has no shell and no package manager, and runs as a
  non-root user.

## Limitations and next steps

- **No authentication.** The service is meant for the internal network. Exposing it needs the
  same client-credentials JWT the event-worker REST API uses.
- **No index on `Appointment.date_time`.** Both reports filter on it. With real volumes, add
  `@@index([date_time])` to `schema.prisma` (Prisma owns the schema), or point the service at a
  read replica.
- **Ratings are dated by their appointment.** `Feedback` has no timestamp of its own.
- **A date without an offset** is read in the server's time zone (UTC in the container).
- **The tests need a database prepared by hand** outside CI. Testcontainers would start one per
  test run.
