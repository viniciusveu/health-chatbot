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
        var first = await Data.AppointmentAsync(helena, At("2026-12-10T09:00:00-03:00"), "CONFIRMED");
        await Data.FeedbackAsync(first, 5);
        // Another kind of feedback, newer than the rating: neither averaged
        // nor taken for a correction of the rating.
        await Data.FeedbackAsync(first, 0, type: "other_feedback");
        var second = await Data.AppointmentAsync(helena, At("2026-12-11T09:00:00-03:00"), "CONFIRMED");
        await Data.FeedbackAsync(second, 4);
        // The patient sent 2, then corrected it to 4: only the 4 counts.
        var corrected = await Data.AppointmentAsync(helena, At("2026-12-12T09:00:00-03:00"), "CONFIRMED");
        await Data.FeedbackAsync(corrected, 2);
        await Data.FeedbackAsync(corrected, 4);
        await Data.AppointmentAsync(helena, At("2026-12-13T09:00:00-03:00"), "CANCELLED");
        // A rating from November: out.
        var november = await Data.AppointmentAsync(helena, At("2026-11-20T09:00:00-03:00"), "CONFIRMED");
        await Data.FeedbackAsync(november, 0);

        var rui = await Data.PhysicianAsync("Dr. Rui Barros");
        var rated = await Data.AppointmentAsync(rui, At("2026-12-05T14:00:00-03:00"), "CONFIRMED");
        await Data.FeedbackAsync(rated, 5);

        var clara = await Data.PhysicianAsync("Dra. Clara Nunes");
        await Data.AppointmentAsync(clara, At("2026-12-28T08:00:00-03:00"), "PENDING");

        // No appointment in December: not listed.
        var bruno = await Data.PhysicianAsync("Dr. Bruno Lima");
        await Data.AppointmentAsync(bruno, At("2026-11-28T08:00:00-03:00"), "CONFIRMED");

        var report = await Client.GetFromJsonAsync<PhysicianRatings>(
            $"/reports/physicians/ratings?{December}", TestContext.Current.CancellationToken);

        Assert.NotNull(report);
        Assert.Equal(
            [
                new PhysicianRating(rui, "Dr. Rui Barros", Appointments: 1, RatedAppointments: 1, AverageRating: 5),
                new PhysicianRating(helena, "Dra. Helena Prado", 4, 3, 4.33),
                new PhysicianRating(clara, "Dra. Clara Nunes", 1, 0, null),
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
