using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Metadata.Builders;
using Microsoft.EntityFrameworkCore.Storage.ValueConversion;

namespace Reporting.Api.Data;

/// <summary>
/// Prisma stores a <c>DateTime</c> field in a <c>timestamp(3) without time zone</c>
/// column and always writes it in UTC. Npgsql, on the other hand, maps that
/// column type to a <see cref="DateTime"/> of kind Unspecified, and refuses to
/// write a UTC <see cref="DateTime"/> to it (it would have to guess what the
/// value means). This converter makes the contract explicit: C# code only
/// sees UTC values, and the database only sees the same instant without a kind.
/// </summary>
internal static class UtcTimestamp
{
    private static readonly ValueConverter<DateTime, DateTime> Converter = new(
        value => ToColumn(value),
        value => DateTime.SpecifyKind(value, DateTimeKind.Utc));

    public static PropertyBuilder<DateTime> IsUtcTimestamp(this PropertyBuilder<DateTime> property) =>
        property.HasColumnType("timestamp(3) without time zone").HasConversion(Converter);

    /// <summary>
    /// Refuses a local or unspecified value instead of guessing: a filter in
    /// the wrong time zone would quietly move the report window by hours.
    /// </summary>
    private static DateTime ToColumn(DateTime value) =>
        value.Kind == DateTimeKind.Utc
            ? DateTime.SpecifyKind(value, DateTimeKind.Unspecified)
            : throw new ArgumentException(
                $"Expected a UTC DateTime, got one of kind {value.Kind}.", nameof(value));
}
