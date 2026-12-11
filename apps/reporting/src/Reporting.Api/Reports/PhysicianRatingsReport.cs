using System.ComponentModel;
using Microsoft.AspNetCore.Http.HttpResults;
using Microsoft.EntityFrameworkCore;
using Reporting.Api.Data;
using Reporting.Api.Telemetry;
using static Reporting.Api.Reports.ReportEndpoints;

namespace Reporting.Api.Reports;

/// <summary>How the patients rated each physician's appointments in the period.</summary>
public sealed record PhysicianRatings(
    DateTimeOffset From, DateTimeOffset To, IReadOnlyList<PhysicianRating> Physicians);

/// <param name="Appointments">The physician's appointments in the period, in any status.</param>
/// <param name="RatedAppointments">How many of them the patient rated.</param>
/// <param name="AverageRating">From 0 to 5, rounded to two decimals; null when nobody rated yet.</param>
public sealed record PhysicianRating(
    int PhysicianId, string Name, int Appointments, int RatedAppointments, double? AverageRating);

/// <summary>
/// <c>GET /reports/physicians/ratings</c>: the physicians who had appointments
/// in the period, best rated first. Feedback has no date of its own, so a
/// rating counts in the period of the appointment it rates.
/// </summary>
internal static class PhysicianRatingsReport
{
    public static async Task<Results<Ok<PhysicianRatings>, ValidationProblem>> HandleAsync(
        [Description(FromDescription)] string? from,
        [Description(ToDescription)] string? to,
        ReportingDbContext db,
        TimeProvider time,
        CancellationToken cancellationToken)
    {
        if (!ReportPeriod.TryCreate(from, to, time.GetUtcNow(), out var period, out var errors))
        {
            return TypedResults.ValidationProblem(errors);
        }

        ReportingTelemetry.TagPeriod(period);
        return TypedResults.Ok(await RunAsync(db, period, cancellationToken));
    }

    public static async Task<PhysicianRatings> RunAsync(
        ReportingDbContext db, ReportPeriod period, CancellationToken cancellationToken)
    {
        var (start, end) = (period.FromUtc, period.ToUtc);

        // One SQL statement: the counts and the average are subqueries per
        // physician, computed by PostgreSQL. The first Select names the
        // appointments of the period once; EF Core inlines it in each subquery.
        var rows = await db.Physicians
            .Select(p => new
            {
                p.Id,
                p.Name,
                Appointments = p.Appointments.Where(a => a.ScheduledAt >= start && a.ScheduledAt < end),
            })
            .Select(p => new
            {
                p.Id,
                p.Name,
                p.Appointments,
                // A patient who sends another number corrects the rating, and
                // HubSpot keeps the last one. So each appointment counts once,
                // with its latest rating: one for which no newer rating exists
                // (a NOT EXISTS anti-join, the classic "latest row per group").
                Ratings = p.Appointments.SelectMany(a => a.Feedback.Where(f =>
                    f.Type == FeedbackTypes.Appointment &&
                    !a.Feedback.Any(newer => newer.Type == FeedbackTypes.Appointment && newer.Id > f.Id))),
            })
            .Where(p => p.Appointments.Any())
            .Select(p => new PhysicianRating(
                p.Id,
                p.Name,
                p.Appointments.Count(),
                p.Ratings.Count(),
                p.Ratings.Average(f => (double?)f.Rating)))
            .ToListAsync(cancellationToken);

        // Sorted here rather than in SQL: PostgreSQL puts NULLs first in a
        // descending sort, and there is one row per physician, not per rating.
        var physicians = rows
            .Select(r => r with { AverageRating = RoundRating(r.AverageRating) })
            .OrderByDescending(r => r.AverageRating.HasValue)
            .ThenByDescending(r => r.AverageRating)
            .ThenBy(r => r.Name, StringComparer.Ordinal)
            .ToList();

        return new PhysicianRatings(period.From, period.To, physicians);
    }

    private static double? RoundRating(double? rating) =>
        rating is { } value ? Math.Round(value, 2, MidpointRounding.AwayFromZero) : null;
}
