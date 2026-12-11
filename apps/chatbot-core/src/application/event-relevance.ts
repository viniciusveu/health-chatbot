import { AppointmentStatus, ContextOptions } from '@app/shared/enums';

/** The parts of an appointment that decide whether an event still applies */
export interface AppointmentState {
  id: number;
  status: string;
  date_time: Date | string;
}

/**
 * Why an event no longer calls for its WhatsApp message, or undefined when
 * it still does.
 *
 * An event can reach chatbot-core late: behind a backlog after an outage,
 * or replayed from the dead-letter queue hours later. Its message is only
 * sent if it still fits the appointment as it is now, so a late event
 * cannot ask a patient to confirm an appointment they already confirmed,
 * cancelled or attended. The reason names the appointment by id and its
 * state, never the patient's data, so it can be logged.
 */
export function staleReason(
  event: ContextOptions,
  appointment: AppointmentState,
  now: Date,
  hasFeedback = false,
): string | undefined {
  switch (event) {
    // Both ask the patient to confirm, which only makes sense before the
    // patient answered and before the appointment.
    case ContextOptions.APPOINTMENT_CREATED:
    case ContextOptions.CONFIRM_APPOINTMENT:
      if (appointment.status !== AppointmentStatus.PENDING) {
        return `appointment ${appointment.id} is ${appointment.status}`;
      }
      if (new Date(appointment.date_time).getTime() <= now.getTime()) {
        return `appointment ${appointment.id} has already started`;
      }
      return undefined;

    case ContextOptions.COLLECT_FEEDBACK:
      if (appointment.status === AppointmentStatus.CANCELLED) {
        return `appointment ${appointment.id} is ${appointment.status}`;
      }
      if (hasFeedback) {
        return `appointment ${appointment.id} was already rated`;
      }
      return undefined;

    default:
      return undefined;
  }
}
