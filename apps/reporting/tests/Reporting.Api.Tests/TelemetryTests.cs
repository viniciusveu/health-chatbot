using System.Diagnostics;
using Microsoft.Extensions.DependencyInjection;
using OpenTelemetry;
using OpenTelemetry.Trace;
using Reporting.Api.Telemetry;
using Reporting.Api.Tests.Infrastructure;

namespace Reporting.Api.Tests;

public class TelemetryTests(ReportingApiFactory api) : DatabaseTest(api)
{
    [Fact]
    public async Task A_report_request_is_traced_down_to_its_SQL()
    {
        // The request starts its own trace, like a caller that is traced
        // itself, so the test finds its spans among those of the other tests.
        var traceId = ActivityTraceId.CreateRandom();
        using var request = new HttpRequestMessage(
            HttpMethod.Get, "/reports/appointments?from=2026-12-01T00:00:00-03:00&to=2027-01-01T00:00:00-03:00");
        request.Headers.Add("traceparent", $"00-{traceId}-{ActivitySpanId.CreateRandom()}-01");

        var response = await Client.SendAsync(request, TestContext.Current.CancellationToken);
        response.EnsureSuccessStatusCode();

        var server = await Api.Spans.WaitForAsync(
            span => span.Kind == ActivityKind.Server && span.TraceId == traceId,
            TestContext.Current.CancellationToken);
        Assert.Equal("/reports/appointments", server.GetTagItem("http.route"));
        Assert.Equal(31.0, server.GetTagItem(ReportingTelemetry.PeriodDaysAttribute));

        // The GROUP BY ran as a child of the request, in the same trace.
        var commands = Api.Spans.Snapshot()
            .Where(span => span.Source.Name == "Npgsql" && span.TraceId == traceId)
            .ToList();
        Assert.Contains(commands, command =>
            command.GetTagItem("db.query.text") is string sql && sql.Contains("GROUP BY", StringComparison.Ordinal));
        Assert.All(commands, command => Assert.Equal(server.SpanId, command.ParentSpanId));
    }

    [Fact]
    public async Task Health_checks_are_not_traced()
    {
        await Client.GetStringAsync("/health", TestContext.Current.CancellationToken);

        // A traced request after it: by the time its span shows up, the
        // health check's would have too.
        var traceId = ActivityTraceId.CreateRandom();
        using var request = new HttpRequestMessage(HttpMethod.Get, "/openapi/v1.json");
        request.Headers.Add("traceparent", $"00-{traceId}-{ActivitySpanId.CreateRandom()}-01");
        (await Client.SendAsync(request, TestContext.Current.CancellationToken)).EnsureSuccessStatusCode();

        await Api.Spans.WaitForAsync(span => span.TraceId == traceId, TestContext.Current.CancellationToken);
        Assert.DoesNotContain(Api.Spans.Snapshot(), span => Equals(span.GetTagItem("url.path"), "/health"));
    }

    [Fact]
    public void The_service_is_named_reporting_by_default()
    {
        var resource = Api.Services.GetRequiredService<TracerProvider>().GetResource();

        Assert.Contains(resource.Attributes, attribute =>
            attribute.Key == "service.name" && Equals(attribute.Value, ReportingTelemetry.ServiceName));
    }
}
