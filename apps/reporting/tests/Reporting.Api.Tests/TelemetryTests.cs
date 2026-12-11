using System.Diagnostics;
using Reporting.Api.Telemetry;
using Reporting.Api.Tests.Infrastructure;

namespace Reporting.Api.Tests;

public class TelemetryTests(ReportingApiFactory api) : DatabaseTest(api)
{
    [Fact]
    public async Task A_report_request_is_traced_down_to_its_SQL()
    {
        var response = await Client.GetAsync(
            "/reports/appointments?from=2026-12-01T00:00:00-03:00&to=2027-01-01T00:00:00-03:00",
            TestContext.Current.CancellationToken);
        response.EnsureSuccessStatusCode();

        var request = await Api.Spans.WaitForAsync(span =>
            span.Kind == ActivityKind.Server && Equals(span.GetTagItem("http.route"), "/reports/appointments"));
        Assert.Equal(31.0, request.GetTagItem(ReportingTelemetry.PeriodDaysAttribute));

        // The GROUP BY ran as a child of the request, in the same trace.
        var commands = Api.Spans.Snapshot()
            .Where(span => span.Source.Name == "Npgsql" && span.TraceId == request.TraceId)
            .ToList();
        Assert.NotEmpty(commands);
        Assert.All(commands, command => Assert.Equal(request.SpanId, command.ParentSpanId));
    }

    [Fact]
    public async Task Health_checks_are_not_traced()
    {
        Api.Spans.Clear();

        await Client.GetStringAsync("/health", TestContext.Current.CancellationToken);
        await Client.GetStringAsync("/openapi/v1.json", TestContext.Current.CancellationToken);

        // The second request is traced, so by the time it shows up the first
        // one would have too.
        await Api.Spans.WaitForAsync(span => Equals(span.GetTagItem("url.path"), "/openapi/v1.json"));
        Assert.DoesNotContain(Api.Spans.Snapshot(), span => Equals(span.GetTagItem("url.path"), "/health"));
    }
}
