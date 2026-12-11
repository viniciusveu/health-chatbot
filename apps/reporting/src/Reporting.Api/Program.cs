using Reporting.Api.Data;
using Reporting.Api.Reports;

var builder = WebApplication.CreateBuilder(args);

builder.Services.AddReportingDatabase(builder.Configuration);
// The clock is a dependency, so the tests can pin "now" (the default period).
builder.Services.AddSingleton(TimeProvider.System);
// Errors are RFC 9457 problem details, without stack traces.
builder.Services.AddProblemDetails();
// A query string that does not bind (from=yesterday) is the client's error:
// 400, not 500. Outside Development, minimal APIs answer 400 by themselves;
// in Development they throw, and this keeps the answer the same.
builder.Services.AddExceptionHandler(options => options.StatusCodeSelector = exception =>
    exception is BadHttpRequestException badRequest ? badRequest.StatusCode : StatusCodes.Status500InternalServerError);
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
