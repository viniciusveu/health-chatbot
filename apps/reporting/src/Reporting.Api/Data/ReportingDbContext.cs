using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Metadata.Builders;

namespace Reporting.Api.Data;

/// <summary>
/// A read-only view of the database the Node services write through Prisma.
/// Prisma (libs/database/prisma/schema.prisma) owns the schema, so this
/// context has no migrations: it maps the existing tables by name, and only
/// the columns the reports need. The tests run against the schema that
/// <c>prisma db push</c> creates, so a renamed column fails CI here.
/// </summary>
public sealed class ReportingDbContext(DbContextOptions<ReportingDbContext> options) : DbContext(options)
{
    public DbSet<Physician> Physicians => Set<Physician>();

    public DbSet<Appointment> Appointments => Set<Appointment>();

    public DbSet<Feedback> Feedback => Set<Feedback>();

    public override int SaveChanges(bool acceptAllChangesOnSuccess) => throw ReadOnly();

    public override Task<int> SaveChangesAsync(
        bool acceptAllChangesOnSuccess, CancellationToken cancellationToken = default) => throw ReadOnly();

    protected override void OnModelCreating(ModelBuilder modelBuilder)
    {
        // The table and column names are Prisma's: the model name, and the
        // field name or its @map.
        modelBuilder.Entity<Physician>(physician =>
        {
            physician.ToTable("Physician");
            physician.Property(p => p.Id).HasColumnName("id");
            physician.Property(p => p.Name).HasColumnName("name");
        });

        modelBuilder.Entity<Appointment>(appointment =>
        {
            appointment.ToTable("Appointment");
            appointment.Property(a => a.Id).HasColumnName("id");
            appointment.Property(a => a.PhysicianId).HasColumnName("physician_id");
            appointment.Property(a => a.ScheduledAt).HasColumnName("date_time").IsUtcTimestamp();
            appointment.Property(a => a.Status).HasColumnName("status");
            appointment.HasOne(a => a.Physician).WithMany(p => p.Appointments).HasForeignKey(a => a.PhysicianId);
        });

        modelBuilder.Entity<Feedback>(feedback =>
        {
            feedback.ToTable("Feedback");
            feedback.Property(f => f.Id).HasColumnName("id");
            feedback.Property(f => f.AppointmentId).HasColumnName("appointment_id");
            feedback.Property(f => f.Type).HasColumnName("type");
            feedback.Property(f => f.Rating).HasColumnName("rating");
            feedback.HasOne(f => f.Appointment).WithMany(a => a.Feedback).HasForeignKey(f => f.AppointmentId);
        });
    }

    private static InvalidOperationException ReadOnly() =>
        new("The reporting database is read-only: the Node services own the writes, through Prisma.");
}
