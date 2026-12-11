using Reporting.Api.Reports;

namespace Reporting.Api.Tests;

public class ReportPeriodTests
{
    private static readonly DateTimeOffset Now = new(2026, 12, 10, 15, 0, 0, TimeSpan.Zero);

    [Fact]
    public void Without_bounds_it_covers_the_last_30_days()
    {
        Assert.True(ReportPeriod.TryCreate(null, null, Now, out var period, out _));

        Assert.Equal(Now - TimeSpan.FromDays(30), period.From);
        Assert.Equal(Now, period.To);
    }

    [Fact]
    public void Without_from_it_starts_30_days_before_to()
    {
        Assert.True(ReportPeriod.TryCreate(null, "2026-11-01T00:00:00-03:00", Now, out var period, out _));

        Assert.Equal(new DateTimeOffset(2026, 10, 2, 0, 0, 0, TimeSpan.FromHours(-3)), period.From);
    }

    [Fact]
    public void It_compares_in_UTC_and_keeps_the_offset_the_client_sent()
    {
        Assert.True(ReportPeriod.TryCreate(
            "2026-12-01T00:00:00-03:00", "2026-12-02T00:00:00-03:00", Now, out var period, out _));

        Assert.Equal(TimeSpan.FromHours(-3), period.From.Offset);
        Assert.Equal(new DateTime(2026, 12, 1, 3, 0, 0, DateTimeKind.Utc), period.FromUtc);
        Assert.Equal(DateTimeKind.Utc, period.FromUtc.Kind);
    }

    [Theory]
    [InlineData("2026-12-01T00:00:00Z")]
    [InlineData("2026-12-01T00:00Z")]
    [InlineData("2026-12-01T00:00:00.000-03:00")]
    [InlineData("2026-12-01T00:00:00+05:30")]
    public void It_accepts_a_date_time_with_an_offset(string from)
    {
        Assert.True(ReportPeriod.TryCreate(from, "2026-12-31T00:00:00Z", Now, out _, out _));
    }

    [Theory]
    [InlineData("2026-12-01T00:00:00")] // no offset: whose midnight?
    [InlineData("2026-12-01")]
    [InlineData("2026-12-01T00:00:00 01:00")] // a + that the URL turned into a space
    [InlineData("yesterday")]
    [InlineData("2026-13-01T00:00:00Z")]
    public void It_refuses_a_bound_without_an_offset_or_malformed(string from)
    {
        Assert.False(ReportPeriod.TryCreate(from, null, Now, out var period, out var errors));

        Assert.Null(period);
        Assert.Equal([ReportPeriod.BoundFormatError], errors["from"]);
    }

    [Theory]
    [InlineData("0001-01-10T00:00:00Z")]
    [InlineData("1899-12-31T23:59:59Z")]
    [InlineData("3000-01-01T00:00:00Z")]
    public void It_refuses_a_bound_out_of_range(string to)
    {
        Assert.False(ReportPeriod.TryCreate(null, to, Now, out _, out var errors));

        Assert.Equal([ReportPeriod.BoundRangeError], errors["to"]);
    }

    [Fact]
    public void It_refuses_bounds_out_of_order()
    {
        Assert.False(ReportPeriod.TryCreate(
            "2026-12-02T00:00:00Z", "2026-12-01T00:00:00Z", Now, out _, out var errors));

        Assert.Equal(["from must be earlier than to."], errors["from"]);
    }

    [Fact]
    public void It_refuses_a_period_longer_than_366_days()
    {
        Assert.True(ReportPeriod.TryCreate("2025-12-01T00:00:00Z", "2026-12-02T00:00:00Z", Now, out _, out _));
        Assert.False(ReportPeriod.TryCreate(
            "2025-12-01T00:00:00Z", "2026-12-03T00:00:00Z", Now, out _, out var errors));

        Assert.Contains("to", errors.Keys);
    }
}
