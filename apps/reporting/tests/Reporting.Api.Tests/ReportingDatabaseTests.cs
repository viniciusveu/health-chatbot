using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Npgsql;
using Reporting.Api.Data;
using Reporting.Api.Tests.Infrastructure;

namespace Reporting.Api.Tests;

public class ReportingDatabaseTests(ReportingApiFactory api) : DatabaseTest(api)
{
    [Fact]
    public async Task The_model_matches_the_Prisma_schema()
    {
        // Selects every mapped column of every table: a column renamed or
        // removed in schema.prisma fails here, not in production.
        using var scope = Api.Services.CreateScope();
        var db = scope.ServiceProvider.GetRequiredService<ReportingDbContext>();
        var cancellationToken = TestContext.Current.CancellationToken;

        await db.Physicians.ToListAsync(cancellationToken);
        await db.Appointments.ToListAsync(cancellationToken);
        await db.Feedback.ToListAsync(cancellationToken);
    }

    [Fact]
    public async Task The_context_refuses_to_save()
    {
        using var scope = Api.Services.CreateScope();
        var db = scope.ServiceProvider.GetRequiredService<ReportingDbContext>();

        await Assert.ThrowsAsync<InvalidOperationException>(
            () => db.SaveChangesAsync(TestContext.Current.CancellationToken));
    }

    [Fact]
    public async Task PostgreSQL_refuses_writes_from_the_service()
    {
        using var scope = Api.Services.CreateScope();
        var db = scope.ServiceProvider.GetRequiredService<ReportingDbContext>();

        var error = await Assert.ThrowsAsync<PostgresException>(() => db.Database.ExecuteSqlRawAsync(
            """UPDATE "Physician" SET name = name""", TestContext.Current.CancellationToken));

        Assert.Equal(PostgresErrorCodes.ReadOnlySqlTransaction, error.SqlState);
    }

    [Fact]
    public async Task The_health_check_reaches_the_database()
    {
        var response = await Client.GetStringAsync("/health", TestContext.Current.CancellationToken);

        Assert.Equal("Healthy", response);
    }

    [Fact]
    public async Task The_OpenAPI_document_lists_the_reports()
    {
        var document = await Client.GetStringAsync("/openapi/v1.json", TestContext.Current.CancellationToken);

        Assert.Contains("/reports/appointments", document, StringComparison.Ordinal);
        Assert.Contains("/reports/physicians/ratings", document, StringComparison.Ordinal);
    }
}
