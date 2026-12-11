namespace Reporting.Api.Tests.Infrastructure;

/// <summary>Rows for one test, written the way Prisma writes them.</summary>
internal sealed class TestData(TestDatabase database)
{
    private int? _patientId;

    public static DateTimeOffset At(string isoDateTime) => DateTimeOffset.Parse(
        isoDateTime, System.Globalization.CultureInfo.InvariantCulture);

    public Task<int> PhysicianAsync(string name) => database.InsertAsync(
        """
        INSERT INTO "Physician" (name, phone, email, crm, status)
        VALUES ($1, '1130000000', 'physician@clinic.example', 'CRM-' || $1, 'ACTIVE')
        RETURNING id
        """,
        name);

    public async Task<int> AppointmentAsync(int physicianId, DateTimeOffset at, string status)
    {
        _patientId ??= await database.InsertAsync(
            """
            INSERT INTO "Patient" (national_id, name, phone, email, birthdate, gender, address, is_active, is_subscribed)
            VALUES ('00000000191', 'Test Patient', '11999999999', 'patient@example.com',
                    '1990-05-20', 'F', 'Rua Exemplo, 100', true, true)
            RETURNING id
            """);

        // Like Prisma: the UTC instant, in a timestamp without time zone.
        var utc = DateTime.SpecifyKind(at.UtcDateTime, DateTimeKind.Unspecified);
        return await database.InsertAsync(
            """
            INSERT INTO "Appointment" (physician_id, patient_id, date_time, status, reason)
            VALUES ($1, $2, $3, $4, 'Consulta de rotina')
            RETURNING id
            """,
            physicianId, _patientId.Value, utc, status);
    }

    public Task<int> FeedbackAsync(int appointmentId, double rating, string type = "appointment_feedback") =>
        database.InsertAsync(
            """
            INSERT INTO "Feedback" (appointment_id, type, rating)
            VALUES ($1, $2, $3)
            RETURNING id
            """,
            appointmentId, type, rating);
}
