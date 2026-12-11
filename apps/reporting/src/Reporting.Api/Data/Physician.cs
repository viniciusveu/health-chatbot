namespace Reporting.Api.Data;

/// <summary>
/// A row of Prisma's "Physician" table. Only the columns the reports read are
/// mapped: contact details and the CRM stay out of this service.
/// </summary>
public sealed class Physician
{
    public int Id { get; private set; }

    public string Name { get; private set; } = null!;

    public ICollection<Appointment> Appointments { get; private set; } = [];
}
