namespace Reporting.Api.Data;

/// <summary>
/// A row of Prisma's "Feedback" table: the rating a patient gave an
/// appointment. The free-text comment is not mapped.
/// </summary>
public sealed class Feedback
{
    public int Id { get; private set; }

    public int AppointmentId { get; private set; }

    /// <summary>One of the values of FeedbackType in libs/shared.</summary>
    public string Type { get; private set; } = null!;

    /// <summary>From 0 to 5 (see the HubSpot feedback sync in event-worker).</summary>
    public double Rating { get; private set; }

    public Appointment Appointment { get; private set; } = null!;
}

/// <summary>The feedback types the reports read (FeedbackType in libs/shared).</summary>
public static class FeedbackTypes
{
    public const string Appointment = "appointment_feedback";
}
