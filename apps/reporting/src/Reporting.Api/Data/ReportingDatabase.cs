using Microsoft.EntityFrameworkCore;
using Npgsql;

namespace Reporting.Api.Data;

internal static class ReportingDatabase
{
    public const string ConnectionStringName = "Reporting";

    /// <summary>
    /// Registers <see cref="ReportingDbContext"/> on the connection string
    /// <c>ConnectionStrings:Reporting</c> (environment variable
    /// <c>ConnectionStrings__Reporting</c>). Fails at startup when it is
    /// missing, rather than on the first request.
    /// </summary>
    public static IServiceCollection AddReportingDatabase(
        this IServiceCollection services, IConfiguration configuration)
    {
        var connectionString = configuration.GetConnectionString(ConnectionStringName);
        if (string.IsNullOrWhiteSpace(connectionString))
        {
            throw new InvalidOperationException(
                $"Set the connection string ConnectionStrings__{ConnectionStringName}, for example " +
                "\"Host=localhost;Port=5432;Database=health_chatbot;Username=postgres;Password=postgres\".");
        }

        services.AddDbContext<ReportingDbContext>(options => options
            .UseNpgsql(ReadOnly(connectionString))
            // Reports only read: no change tracking, so no snapshot of every
            // row, and less memory and CPU per query.
            .UseQueryTrackingBehavior(QueryTrackingBehavior.NoTracking));

        return services;
    }

    /// <summary>
    /// Starts every session with <c>default_transaction_read_only</c>, so
    /// PostgreSQL itself refuses a write, even from raw SQL. In production the
    /// service should also log in as a role that only has SELECT.
    /// </summary>
    public static string ReadOnly(string connectionString)
    {
        var builder = new NpgsqlConnectionStringBuilder(connectionString);
        builder.Options = $"{builder.Options} -c default_transaction_read_only=on".Trim();
        return builder.ConnectionString;
    }
}
