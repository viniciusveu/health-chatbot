using System.ComponentModel;
using Microsoft.AspNetCore.Http.HttpResults;
using Microsoft.EntityFrameworkCore;
using Reporting.Api.Data;
using Reporting.Api.Telemetry;
using static Reporting.Api.Reports.ReportEndpoints;

namespace Reporting.Api.Reports;

/// <summary>How many appointments the period has, by status.</summary>
public sealed record AppointmentsSummary(
    DateTimeOffset From, DateTimeOffset To, int Total, IReadOnlyList<StatusCount> ByStatus);

public sealed record StatusCount(string Status, int Count);

/// <summary><c>GET /reports/appointments</c>: one GROUP BY, run by PostgreSQL.</summary>
internal static class AppointmentsReport
{
    public static async Task<Results<Ok<AppointmentsSummary>, ValidationProblem>> HandleAsync(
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

    public static async Task<AppointmentsSummary> RunAsync(
        ReportingDbContext db, ReportPeriod period, CancellationToken cancellationToken)
    {
        // Translated to: SELECT status, count(*) FROM "Appointment"
        // WHERE date_time >= @from AND date_time < @to GROUP BY status ...
        // Only one row per status comes back, not one per appointment.
        var byStatus = await db.Appointments
            .Where(a => a.ScheduledAt >= period.FromUtc && a.ScheduledAt < period.ToUtc)
            .GroupBy(a => a.Status)
            .OrderByDescending(group => group.Count())
            .ThenBy(group => group.Key)
            .Select(group => new StatusCount(group.Key, group.Count()))
            .ToListAsync(cancellationToken);

        return new AppointmentsSummary(period.From, period.To, byStatus.Sum(s => s.Count), byStatus);
    }
}
