using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Mvc.Testing;
using Microsoft.AspNetCore.TestHost;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.DependencyInjection.Extensions;
using Microsoft.Extensions.Time.Testing;

namespace Reporting.Api.Tests.Infrastructure;

/// <summary>
/// The real application, in memory: the same Program, routes, JSON and
/// EF Core queries, over the test database. Only the clock is replaced.
/// </summary>
public sealed class ReportingApiFactory : WebApplicationFactory<Program>
{
    public static readonly DateTimeOffset Now = new(2026, 12, 10, 12, 0, 0, TimeSpan.Zero);

    protected override void ConfigureWebHost(IWebHostBuilder builder)
    {
        builder.UseSetting("ConnectionStrings:Reporting", TestDatabase.ConnectionString);
        builder.ConfigureTestServices(services =>
        {
            services.RemoveAll<TimeProvider>();
            services.AddSingleton<TimeProvider>(new FakeTimeProvider(Now));
        });
    }
}

/// <summary>
/// The tests that use the database share one application and run one at a
/// time, since each one empties the tables first.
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

    internal TestData Data { get; } = new();

    public async ValueTask InitializeAsync() => await TestDatabase.ResetAsync();

    public ValueTask DisposeAsync()
    {
        Client.Dispose();
        GC.SuppressFinalize(this);
        return ValueTask.CompletedTask;
    }
}
