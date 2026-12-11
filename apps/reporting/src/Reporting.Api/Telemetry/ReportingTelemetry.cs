using System.Diagnostics;
using Npgsql;
using OpenTelemetry;
using OpenTelemetry.Metrics;
using OpenTelemetry.Resources;
using OpenTelemetry.Trace;

namespace Reporting.Api.Telemetry;

/// <summary>
/// OpenTelemetry: traces, metrics and logs, exported over OTLP to whatever
/// the standard OTEL_* environment variables point at (the Aspire dashboard
/// in docker-compose.yml). Without OTEL_EXPORTER_OTLP_ENDPOINT nothing is
/// exported, so a local run or a test does not try to reach a collector.
/// </summary>
internal static class ReportingTelemetry
{
    public const string ServiceName = "reporting";

    /// <summary>The span attribute with the length of the report's period, in days.</summary>
    public const string PeriodDaysAttribute = "reporting.period.days";

    public static IHostApplicationBuilder AddReportingTelemetry(this IHostApplicationBuilder builder)
    {
        builder.Logging.AddOpenTelemetry(logging =>
        {
            logging.IncludeFormattedMessage = true;
            logging.IncludeScopes = true;
        });

        var telemetry = builder.Services.AddOpenTelemetry()
            // An explicit service name would override OTEL_SERVICE_NAME, so
            // the variable is read here and "reporting" is only the default.
            .ConfigureResource(resource => resource.AddService(
                builder.Configuration["OTEL_SERVICE_NAME"] is { Length: > 0 } name ? name : ServiceName))
            .WithTracing(tracing => tracing
                // One span per request, without the health checks a probe
                // sends every few seconds.
                .AddAspNetCoreInstrumentation(options => options.Filter =
                    context => !context.Request.Path.StartsWithSegments("/health", StringComparison.Ordinal))
                // One child span per SQL command, with its text. The commands
                // are parameterized, so no value leaves in a span.
                .AddNpgsql())
            .WithMetrics(metrics => metrics
                // http.server.request.duration by route and status code.
                .AddAspNetCoreInstrumentation()
                // GC, thread pool, exceptions.
                .AddRuntimeInstrumentation()
                // Connection pool usage and command durations.
                .AddMeter("Npgsql"));

        if (!string.IsNullOrWhiteSpace(builder.Configuration["OTEL_EXPORTER_OTLP_ENDPOINT"]))
        {
            telemetry.UseOtlpExporter();
        }

        return builder;
    }

    /// <summary>
    /// Adds the length of the period to the request's span, so a slow report
    /// can be told apart from a report over a long period.
    /// </summary>
    public static void TagPeriod(Reports.ReportPeriod period) =>
        Activity.Current?.SetTag(PeriodDaysAttribute, Math.Round((period.To - period.From).TotalDays, 2));
}
