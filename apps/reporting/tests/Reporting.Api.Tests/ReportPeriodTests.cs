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
        var to = new DateTimeOffset(2026, 11, 1, 0, 0, 0, TimeSpan.FromHours(-3));

        Assert.True(ReportPeriod.TryCreate(null, to, Now, out var period, out _));

        Assert.Equal(to - TimeSpan.FromDays(30), period.From);
    }

    [Fact]
    public void It_compares_in_UTC_and_keeps_the_offset_the_client_sent()
    {
        var from = new DateTimeOffset(2026, 12, 1, 0, 0, 0, TimeSpan.FromHours(-3));

        Assert.True(ReportPeriod.TryCreate(from, from.AddDays(1), Now, out var period, out _));

        Assert.Equal(TimeSpan.FromHours(-3), period.From.Offset);
        Assert.Equal(new DateTime(2026, 12, 1, 3, 0, 0, DateTimeKind.Utc), period.FromUtc);
        Assert.Equal(DateTimeKind.Utc, period.FromUtc.Kind);
    }

    [Fact]
    public void It_refuses_bounds_out_of_order()
    {
        Assert.False(ReportPeriod.TryCreate(Now, Now, Now, out _, out var errors));

        Assert.Equal(["from must be earlier than to."], errors["from"]);
    }

    [Fact]
    public void It_refuses_a_period_longer_than_366_days()
    {
        Assert.True(ReportPeriod.TryCreate(Now.AddDays(-366), Now, Now, out _, out _));
        Assert.False(ReportPeriod.TryCreate(Now.AddDays(-367), Now, Now, out _, out var errors));

        Assert.Contains("to", errors.Keys);
    }
}
