using Npgsql;

namespace Reporting.Api.Tests.Infrastructure;

/// <summary>
/// The database of the integration tests: an empty PostgreSQL database whose
/// schema <c>npx prisma db push</c> created, the same way the Node services
/// get theirs. Every test starts from empty tables (<see cref="ResetAsync"/>).
/// </summary>
internal static class TestDatabase
{
    public const string Variable = "REPORTING_TEST_DATABASE";

    private static readonly Lazy<NpgsqlDataSource> Source = new(() => NpgsqlDataSource.Create(ConnectionString));

    public static string ConnectionString => ReadConnectionString();

    private static string ReadConnectionString()
    {
        var value = Environment.GetEnvironmentVariable(Variable);
        if (string.IsNullOrWhiteSpace(value))
        {
            throw new InvalidOperationException(
                $"Set {Variable} to the connection string of a test database that has the Prisma " +
                "schema (see apps/reporting/README.md, Tests).");
        }

        // Every test empties the tables: refuse anything but a test database.
        var database = new NpgsqlConnectionStringBuilder(value).Database;
        if (database is null || !database.EndsWith("_test", StringComparison.Ordinal))
        {
            throw new InvalidOperationException(
                $"{Variable} points to the database \"{database}\". The tests empty its tables, so " +
                "they only run on a database whose name ends in _test.");
        }

        return value;
    }

    public static async Task ResetAsync()
    {
        await using var command = Source.Value.CreateCommand(
            """
            TRUNCATE "Feedback", "MessageLog", "Appointment_Details", "Appointment", "Schedule",
                     "Physician_Specialty", "Physician", "Patient", "Ambulance"
            RESTART IDENTITY CASCADE
            """);
        await command.ExecuteNonQueryAsync();
    }

    /// <summary>
    /// Inserts with plain SQL rather than through the reporting model, which
    /// is what the tests check (and is read-only anyway).
    /// </summary>
    public static async Task<int> InsertAsync(string sql, params object[] values)
    {
        await using var command = Source.Value.CreateCommand(sql);
        foreach (var value in values)
        {
            command.Parameters.Add(new NpgsqlParameter { Value = value });
        }

        return (int)(await command.ExecuteScalarAsync())!;
    }
}
