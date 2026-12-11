using Npgsql;

namespace Reporting.Api.Tests.Infrastructure;

/// <summary>
/// The tests' PostgreSQL, in a throwaway container: the schema is the one
/// Prisma creates (prisma-schema.sql), and every test starts from empty
/// tables (<see cref="ResetAsync"/>).
/// </summary>
internal sealed class TestDatabase(string connectionString) : IAsyncDisposable
{
    private readonly NpgsqlDataSource _source = NpgsqlDataSource.Create(connectionString);

    public async Task CreateSchemaAsync()
    {
        await using var script = typeof(TestDatabase).Assembly.GetManifestResourceStream("prisma-schema.sql")
            ?? throw new InvalidOperationException("prisma-schema.sql is not embedded in the test assembly.");
        using var reader = new StreamReader(script);
        await using var command = _source.CreateCommand(await reader.ReadToEndAsync());
        await command.ExecuteNonQueryAsync();
    }

    public async Task ResetAsync()
    {
        await using var command = _source.CreateCommand(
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
    public async Task<int> InsertAsync(string sql, params object[] values)
    {
        await using var command = _source.CreateCommand(sql);
        foreach (var value in values)
        {
            command.Parameters.Add(new NpgsqlParameter { Value = value });
        }

        return (int)(await command.ExecuteScalarAsync())!;
    }

    public ValueTask DisposeAsync() => _source.DisposeAsync();
}
