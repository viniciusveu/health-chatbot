using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Npgsql;
using Reporting.Api.Data;
using Reporting.Api.Tests.Infrastructure;
using static Reporting.Api.Tests.Infrastructure.TestData;

namespace Reporting.Api.Tests;

public class ReportingDatabaseTests(ReportingApiFactory api) : DatabaseTest(api)
{
    [Fact]
    public async Task The_model_matches_the_Prisma_schema()
    {
        var physician = await Data.PhysicianAsync("Dra. Helena Prado");
        var appointment = await Data.AppointmentAsync(physician, At("2026-12-01T09:30:00-03:00"), "CONFIRMED");
        await Data.FeedbackAsync(appointment, 4);

        // Reads every mapped column of every table: a column renamed or
        // removed in schema.prisma fails here, not in production.
        using var scope = Api.Services.CreateScope();
        var db = scope.ServiceProvider.GetRequiredService<ReportingDbContext>();
        var cancellationToken = TestContext.Current.CancellationToken;

        Assert.Equal("Dra. Helena Prado", (await db.Physicians.SingleAsync(cancellationToken)).Name);
        var feedback = await db.Feedback.SingleAsync(cancellationToken);
        Assert.Equal((appointment, "appointment_feedback", 4.0), (feedback.AppointmentId, feedback.Type, feedback.Rating));

        // The timestamp Prisma wrote comes back as the same instant, in UTC.
        var read = await db.Appointments.SingleAsync(cancellationToken);
        Assert.Equal((physician, "CONFIRMED"), (read.PhysicianId, read.Status));
        Assert.Equal(new DateTime(2026, 12, 1, 12, 30, 0, DateTimeKind.Utc), read.ScheduledAt);
        Assert.Equal(DateTimeKind.Utc, read.ScheduledAt.Kind);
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
    public async Task PostgreSQL_refuses_bulk_updates_that_skip_SaveChanges()
    {
        using var scope = Api.Services.CreateScope();
        var db = scope.ServiceProvider.GetRequiredService<ReportingDbContext>();

        var error = await Assert.ThrowsAsync<PostgresException>(() => db.Physicians.ExecuteUpdateAsync(
            setters => setters.SetProperty(p => p.Name, "x"), TestContext.Current.CancellationToken));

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
