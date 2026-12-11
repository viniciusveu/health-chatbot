namespace Reporting.Api.Reports;

internal static class ReportEndpoints
{
    /// <summary>
    /// One route per report. Each report is a vertical slice: its response
    /// type, its query and its handler live in one file.
    /// </summary>
    public static IEndpointRouteBuilder MapReports(this IEndpointRouteBuilder app)
    {
        var reports = app.MapGroup("/reports").WithTags("Reports");

        reports.MapGet("/appointments", AppointmentsReport.HandleAsync)
            .WithName("GetAppointmentsReport")
            .WithSummary("Appointments in the period, by status.");

        reports.MapGet("/physicians/ratings", PhysicianRatingsReport.HandleAsync)
            .WithName("GetPhysicianRatingsReport")
            .WithSummary("Patient ratings per physician, for the appointments in the period.");

        return app;
    }
}
