using Reporting.Api.Data;
using Reporting.Api.Reports;
using Reporting.Api.Telemetry;

var builder = WebApplication.CreateBuilder(args);

builder.Services.AddReportingDatabase(builder.Configuration);
builder.AddReportingTelemetry();
// The clock is a dependency, so the tests can pin "now" (the default period).
builder.Services.AddSingleton(TimeProvider.System);
// Errors are RFC 9457 problem details, without stack traces.
builder.Services.AddProblemDetails();
builder.Services.AddOpenApi();
builder.Services.AddHealthChecks().AddDbContextCheck<ReportingDbContext>();

var app = builder.Build();

app.UseExceptionHandler();
app.UseStatusCodePages();

// The OpenAPI document, at /openapi/v1.json.
app.MapOpenApi();
// Healthy when PostgreSQL answers.
app.MapHealthChecks("/health");
app.MapReports();

app.Run();
