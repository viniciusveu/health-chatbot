using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Mvc.Testing;
using Microsoft.AspNetCore.TestHost;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.DependencyInjection.Extensions;
using Microsoft.Extensions.Time.Testing;
using OpenTelemetry.Trace;
using Testcontainers.PostgreSql;

namespace Reporting.Api.Tests.Infrastructure;

/// <summary>
/// The real application, in memory: the same Program, routes, JSON and
/// EF Core queries, over a real PostgreSQL that Testcontainers starts in
/// Docker for this test run and removes afterwards. Only the clock is
/// replaced, and the spans are also kept in memory for the tracing tests.
/// </summary>
public sealed class ReportingApiFactory : WebApplicationFactory<Program>, IAsyncLifetime
{
    public static readonly DateTimeOffset Now = new(2026, 12, 10, 12, 0, 0, TimeSpan.Zero);

    // PostgreSQL 17 on Debian, like docker-compose.yml (pgvector/pgvector:pg17),
    // without pgvector, which the reports do not use. Not the Alpine image:
    // musl sorts text in byte order, glibc by letter, so ORDER BY could differ.
    private readonly PostgreSqlContainer _postgres = new PostgreSqlBuilder("postgres:17").Build();

    private TestDatabase? _database;

    /// <summary>Every span the application exported during the run.</summary>
    public ExportedSpanCollection Spans { get; } = new();

    internal TestDatabase Database =>
        _database ?? throw new InvalidOperationException("The database starts in InitializeAsync.");

    public async ValueTask InitializeAsync()
    {
        await _postgres.StartAsync();
        _database = new TestDatabase(_postgres.GetConnectionString());
        await _database.CreateSchemaAsync();
    }

    protected override void ConfigureWebHost(IWebHostBuilder builder)
    {
        builder.UseSetting("ConnectionStrings:Reporting", _postgres.GetConnectionString());
        builder.ConfigureTestServices(services =>
        {
            services.RemoveAll<TimeProvider>();
            services.AddSingleton<TimeProvider>(new FakeTimeProvider(Now));
            services.ConfigureOpenTelemetryTracerProvider(tracing => tracing.AddInMemoryExporter(Spans));
        });
    }

    public override async ValueTask DisposeAsync()
    {
        try
        {
            await base.DisposeAsync();
        }
        finally
        {
            // Even when the host fails to stop: without Ryuk (disabled on
            // some CI setups) nothing else would remove the container.
            if (_database is not null)
            {
                await _database.DisposeAsync();
            }

            await _postgres.DisposeAsync();
        }
    }
}

/// <summary>
/// The tests that use the database share one application and one container,
/// and run one at a time, since each one empties the tables first.
/// </summary>
[CollectionDefinition(Name)]
public sealed class SharedDatabase : ICollectionFixture<ReportingApiFactory>
{
    public const string Name = "Database";
}

[Collection(SharedDatabase.Name)]
public abstract class DatabaseTest(ReportingApiFactory api) : IAsyncLifetime
{
    protected ReportingApiFactory Api { get; } = api;

    protected HttpClient Client { get; } = api.CreateClient();

    internal TestData Data { get; } = new(api.Database);

    public async ValueTask InitializeAsync() => await Api.Database.ResetAsync();

    public ValueTask DisposeAsync()
    {
        Client.Dispose();
        GC.SuppressFinalize(this);
        return ValueTask.CompletedTask;
    }
}
