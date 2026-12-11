using System.Net;
using System.Net.Http.Json;
using Microsoft.AspNetCore.Mvc;
using Reporting.Api.Reports;
using Reporting.Api.Tests.Infrastructure;
using static Reporting.Api.Tests.Infrastructure.TestData;

namespace Reporting.Api.Tests;

public class AppointmentsReportTests(ReportingApiFactory api) : DatabaseTest(api)
{
    [Fact]
    public async Task It_counts_the_appointments_of_the_period_by_status()
    {
        var physician = await Data.PhysicianAsync("Dra. Helena Prado");
        // December 2026 in São Paulo (UTC-3).
        await Data.AppointmentAsync(physician, At("2026-12-01T00:00:00-03:00"), "FINISHED");
        await Data.AppointmentAsync(physician, At("2026-12-15T10:00:00-03:00"), "FINISHED");
        await Data.AppointmentAsync(physician, At("2026-12-20T10:00:00-03:00"), "CANCELLED");
        // 02:59 UTC on December 1st, but still November in São Paulo: out.
        await Data.AppointmentAsync(physician, At("2026-11-30T23:59:00-03:00"), "FINISHED");
        // The end of the period is exclusive: out.
        await Data.AppointmentAsync(physician, At("2027-01-01T00:00:00-03:00"), "PENDING");

        var report = await Client.GetFromJsonAsync<AppointmentsSummary>(
            "/reports/appointments?from=2026-12-01T00:00:00-03:00&to=2027-01-01T00:00:00-03:00",
            TestContext.Current.CancellationToken);

        Assert.NotNull(report);
        Assert.Equal(3, report.Total);
        Assert.Equal([new StatusCount("FINISHED", 2), new StatusCount("CANCELLED", 1)], report.ByStatus);
        Assert.Equal(At("2026-12-01T00:00:00-03:00"), report.From);
        Assert.Equal(TimeSpan.FromHours(-3), report.From.Offset);
    }

    [Fact]
    public async Task Without_bounds_it_reports_the_last_30_days()
    {
        var physician = await Data.PhysicianAsync("Dra. Helena Prado");
        await Data.AppointmentAsync(physician, ReportingApiFactory.Now.AddDays(-29), "FINISHED");
        await Data.AppointmentAsync(physician, ReportingApiFactory.Now.AddDays(-31), "FINISHED");
        await Data.AppointmentAsync(physician, ReportingApiFactory.Now.AddDays(1), "PENDING");

        var report = await Client.GetFromJsonAsync<AppointmentsSummary>(
            "/reports/appointments", TestContext.Current.CancellationToken);

        Assert.NotNull(report);
        Assert.Equal(1, report.Total);
        Assert.Equal(ReportingApiFactory.Now, report.To);
    }

    [Fact]
    public async Task It_answers_an_invalid_period_with_problem_details()
    {
        var response = await Client.GetAsync(
            "/reports/appointments?from=2026-12-02T00:00:00Z&to=2026-12-01T00:00:00Z",
            TestContext.Current.CancellationToken);

        Assert.Equal(HttpStatusCode.BadRequest, response.StatusCode);
        Assert.Equal("application/problem+json", response.Content.Headers.ContentType?.MediaType);
        var problem = await response.Content.ReadFromJsonAsync<ValidationProblemDetails>(
            TestContext.Current.CancellationToken);
        Assert.Equal(["from must be earlier than to."], problem!.Errors["from"]);
    }

    [Theory]
    [InlineData("yesterday")]
    [InlineData("2026-12-01T00:00:00")]
    public async Task It_answers_a_malformed_or_ambiguous_date_with_400(string from)
    {
        var response = await Client.GetAsync(
            $"/reports/appointments?from={from}", TestContext.Current.CancellationToken);

        Assert.Equal(HttpStatusCode.BadRequest, response.StatusCode);
        var problem = await response.Content.ReadFromJsonAsync<ValidationProblemDetails>(
            TestContext.Current.CancellationToken);
        Assert.Equal([ReportPeriod.BoundFormatError], problem!.Errors["from"]);
    }
}
