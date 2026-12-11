using System.Net.Http.Json;
using Reporting.Api.Reports;
using Reporting.Api.Tests.Infrastructure;
using static Reporting.Api.Tests.Infrastructure.TestData;

namespace Reporting.Api.Tests;

public class PhysicianRatingsReportTests(ReportingApiFactory api) : DatabaseTest(api)
{
    private const string December = "from=2026-12-01T00:00:00-03:00&to=2027-01-01T00:00:00-03:00";

    [Fact]
    public async Task It_rates_each_physician_by_the_appointments_of_the_period()
    {
        var helena = await Data.PhysicianAsync("Dra. Helena Prado");
        foreach (var rating in new[] { 5.0, 4.0, 4.0 })
        {
            var appointment = await Data.AppointmentAsync(helena, At("2026-12-10T09:00:00-03:00"), "FINISHED");
            await Data.FeedbackAsync(appointment, rating);
        }

        // Another kind of feedback, and a rating from November: both ignored.
        var other = await Data.AppointmentAsync(helena, At("2026-12-11T09:00:00-03:00"), "CANCELLED");
        await Data.FeedbackAsync(other, 0, type: "other_feedback");
        var november = await Data.AppointmentAsync(helena, At("2026-11-20T09:00:00-03:00"), "FINISHED");
        await Data.FeedbackAsync(november, 0);

        var rui = await Data.PhysicianAsync("Dr. Rui Barros");
        var rated = await Data.AppointmentAsync(rui, At("2026-12-05T14:00:00-03:00"), "FINISHED");
        await Data.FeedbackAsync(rated, 5);

        var clara = await Data.PhysicianAsync("Dra. Clara Nunes");
        await Data.AppointmentAsync(clara, At("2026-12-28T08:00:00-03:00"), "PENDING");

        // No appointment in December: not listed.
        var bruno = await Data.PhysicianAsync("Dr. Bruno Lima");
        await Data.AppointmentAsync(bruno, At("2026-11-28T08:00:00-03:00"), "FINISHED");

        var report = await Client.GetFromJsonAsync<PhysicianRatings>(
            $"/reports/physicians/ratings?{December}", TestContext.Current.CancellationToken);

        Assert.NotNull(report);
        Assert.Equal(
            [
                new PhysicianRating(rui, "Dr. Rui Barros", FinishedAppointments: 1, Ratings: 1, AverageRating: 5),
                new PhysicianRating(helena, "Dra. Helena Prado", 3, 3, 4.33),
                new PhysicianRating(clara, "Dra. Clara Nunes", 0, 0, null),
            ],
            report.Physicians);
    }

    [Fact]
    public async Task It_is_empty_when_the_period_has_no_appointments()
    {
        await Data.PhysicianAsync("Dra. Helena Prado");

        var report = await Client.GetFromJsonAsync<PhysicianRatings>(
            $"/reports/physicians/ratings?{December}", TestContext.Current.CancellationToken);

        Assert.NotNull(report);
        Assert.Empty(report.Physicians);
    }
}
