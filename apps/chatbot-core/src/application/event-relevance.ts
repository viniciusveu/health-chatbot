import { AppointmentStatus, ContextOptions } from '@app/shared/enums';

/** The parts of an appointment that decide whether an event still applies */
export interface AppointmentState {
  id: number | string;
  status: string;
  date_time: Date | string;
  /** When status last changed; null if it never did since it was recorded */
  status_changed_at?: Date | string | null;
}

/** What else the check needs to know */
export interface RelevanceContext {
  now: Date;
  /** When the event was received (its MessageLog row's receivedAt) */
  receivedAt?: Date | string | null;
  /** Whether the patient already rated the appointment */
  hasFeedback?: boolean;
}

/** The statuses a patient's answer to a confirmation request sets */
const ANSWERED = new Set<string>([
  AppointmentStatus.CONFIRMED,
  AppointmentStatus.CANCELLED,
]);

/**
 * Why an event no longer calls for its WhatsApp message, or undefined when
 * it still does.
 *
 * An event can reach chatbot-core late: behind a backlog after an outage,
 * or replayed from the dead-letter queue hours later. Its message is only
 * sent if it still fits the appointment, so a late event cannot ask a
 * patient to confirm an appointment that already started, or one they
 * answered after the event was received.
 *
 * Only an answer given after the event counts. Nothing here sets the
 * status back to PENDING: a rescheduled appointment stays CONFIRMED, and a
 * cancellation reverted in the CRM stays CANCELLED. A new confirmation
 * request for those is not late, so it is sent. When either time is
 * unknown, the message is sent, as it was before this check.
 *
 * The reason names the appointment by id and its state, never the
 * patient's data, so it can be logged.
 */
export function staleReason(
  event: ContextOptions,
  appointment: AppointmentState,
  { now, receivedAt, hasFeedback = false }: RelevanceContext,
): string | undefined {
  switch (event) {
    // Both ask the patient to confirm.
    case ContextOptions.APPOINTMENT_CREATED:
    case ContextOptions.CONFIRM_APPOINTMENT:
      if (timeOf(appointment.date_time) <= now.getTime()) {
        return `appointment ${appointment.id} has already started`;
      }
      if (
        ANSWERED.has(appointment.status) &&
        isAfter(appointment.status_changed_at, receivedAt)
      ) {
        return `appointment ${appointment.id} was ${appointment.status} after the event`;
      }
      return undefined;

    case ContextOptions.COLLECT_FEEDBACK:
      return hasFeedback
        ? `appointment ${appointment.id} was already rated`
        : undefined;

    default:
      return undefined;
  }
}

function timeOf(date: Date | string): number {
  return new Date(date).getTime();
}

/** Whether `later` is known and after `earlier`, which is known too */
function isAfter(
  later: Date | string | null | undefined,
  earlier: Date | string | null | undefined,
): boolean {
  return later != null && earlier != null && timeOf(later) > timeOf(earlier);
}
