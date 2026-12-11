namespace Reporting.Api.Data;

/// <summary>
/// A row of Prisma's "Appointment" table. The patient and the reason for the
/// visit are not mapped: the reports are aggregates and never need them, and
/// a column that is not mapped cannot leak through an endpoint.
/// </summary>
public sealed class Appointment
{
    public int Id { get; private set; }

    public int PhysicianId { get; private set; }

    /// <summary>When the appointment takes place, in UTC.</summary>
    public DateTime ScheduledAt { get; private set; }

    /// <summary>
    /// One of the values of AppointmentStatus in libs/shared. Kept as a string:
    /// the Node services own the list, and a status added there must show up
    /// in the reports instead of failing them.
    /// </summary>
    public string Status { get; private set; } = null!;

    public Physician Physician { get; private set; } = null!;

    public ICollection<Feedback> Feedback { get; private set; } = [];
}

/// <summary>The statuses the reports filter on (AppointmentStatus in libs/shared).</summary>
public static class AppointmentStatuses
{
    public const string Finished = "FINISHED";
}
