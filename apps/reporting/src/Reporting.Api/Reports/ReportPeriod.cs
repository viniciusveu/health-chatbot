namespace Reporting.Api.Reports;

/// <summary>
/// The window a report covers: from <see cref="From"/> (inclusive) to
/// <see cref="To"/> (exclusive), so consecutive periods never count a row twice.
/// The bounds keep the offset the client sent (a clinic in São Paulo asks for
/// 2026-12-01T00:00:00-03:00), and the queries compare in UTC.
/// </summary>
public sealed record ReportPeriod(DateTimeOffset From, DateTimeOffset To)
{
    /// <summary>The period when the client sends no bounds: the last 30 days.</summary>
    public static readonly TimeSpan DefaultLength = TimeSpan.FromDays(30);

    /// <summary>The longest period a report accepts, so one request cannot scan years of rows.</summary>
    public static readonly TimeSpan MaxLength = TimeSpan.FromDays(366);

    public DateTime FromUtc => From.UtcDateTime;

    public DateTime ToUtc => To.UtcDateTime;

    /// <summary>
    /// Builds the period from the query string. A missing <c>to</c> is now; a
    /// missing <c>from</c> is <see cref="DefaultLength"/> before <c>to</c>.
    /// Returns the validation errors by parameter name when the bounds are
    /// out of order or too far apart.
    /// </summary>
    public static bool TryCreate(
        DateTimeOffset? from,
        DateTimeOffset? to,
        DateTimeOffset now,
        out ReportPeriod period,
        out Dictionary<string, string[]> errors)
    {
        var end = to ?? now;
        var start = from ?? end - DefaultLength;
        period = new ReportPeriod(start, end);
        errors = [];

        if (start >= end)
        {
            errors["from"] = ["from must be earlier than to."];
        }
        else if (end - start > MaxLength)
        {
            errors["to"] = [$"The period cannot be longer than {MaxLength.TotalDays} days."];
        }

        return errors.Count == 0;
    }
}
