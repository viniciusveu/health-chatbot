using System.Diagnostics.CodeAnalysis;
using System.Globalization;
using System.Text.RegularExpressions;

namespace Reporting.Api.Reports;

/// <summary>
/// The window a report covers: from <see cref="From"/> (inclusive) to
/// <see cref="To"/> (exclusive), so consecutive periods never count a row twice.
/// The bounds keep the offset the client sent (a clinic in São Paulo asks for
/// 2026-12-01T00:00:00-03:00), and the queries compare in UTC.
/// </summary>
public sealed partial record ReportPeriod(DateTimeOffset From, DateTimeOffset To)
{
    /// <summary>The period when the client sends no bounds: the last 30 days.</summary>
    public static readonly TimeSpan DefaultLength = TimeSpan.FromDays(30);

    /// <summary>The longest period a report accepts, so one request cannot scan years of rows.</summary>
    public static readonly TimeSpan MaxLength = TimeSpan.FromDays(366);

    public const string BoundFormatError =
        "Expected an ISO 8601 date-time with an offset, such as 2026-12-01T00:00:00-03:00 " +
        "or 2026-12-01T03:00:00Z (in a URL, write + as %2B).";

    public const string BoundRangeError = "Expected a date between the years 1900 and 2999.";

    public DateTime FromUtc => From.UtcDateTime;

    public DateTime ToUtc => To.UtcDateTime;

    /// <summary>
    /// Builds the period from the query string. A missing <c>to</c> is now; a
    /// missing <c>from</c> is <see cref="DefaultLength"/> before <c>to</c>.
    /// Returns the validation errors by parameter name when a bound is
    /// malformed, or the bounds are out of order or too far apart.
    /// </summary>
    public static bool TryCreate(
        string? from,
        string? to,
        DateTimeOffset now,
        [NotNullWhen(true)] out ReportPeriod? period,
        out Dictionary<string, string[]> errors)
    {
        period = null;
        errors = [];

        var end = now;
        DateTimeOffset? start = null;
        if (to is not null && TryParseBound(to, out end) is { } toError)
        {
            errors["to"] = [toError];
        }

        if (from is not null)
        {
            if (TryParseBound(from, out var parsed) is { } fromError)
            {
                errors["from"] = [fromError];
            }
            else
            {
                start = parsed;
            }
        }

        if (errors.Count > 0)
        {
            return false;
        }

        var begin = start ?? end - DefaultLength;
        if (begin >= end)
        {
            errors["from"] = ["from must be earlier than to."];
        }
        else if (end - begin > MaxLength)
        {
            errors["to"] = [$"The period cannot be longer than {MaxLength.TotalDays} days."];
        }
        else
        {
            period = new ReportPeriod(begin, end);
        }

        return period is not null;
    }

    /// <summary>
    /// Parses one bound and returns the error, or null when it is valid. The
    /// offset is required: without one, a client in São Paulo would silently
    /// get a window three hours off.
    /// </summary>
    private static string? TryParseBound(string value, out DateTimeOffset bound)
    {
        bound = default;
        if (!IsoDateTimeWithOffset().IsMatch(value) ||
            !DateTimeOffset.TryParse(value, CultureInfo.InvariantCulture, DateTimeStyles.None, out bound))
        {
            return BoundFormatError;
        }

        return bound.UtcDateTime.Year is >= 1900 and <= 2999 ? null : BoundRangeError;
    }

    [GeneratedRegex(
        "^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}(:[0-9]{2}([.][0-9]{1,7})?)?(Z|[+-][0-9]{2}:[0-9]{2})$")]
    private static partial Regex IsoDateTimeWithOffset();
}
