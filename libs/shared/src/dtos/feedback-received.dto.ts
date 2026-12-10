/**
 * Payload of the `feedback-received` event: a patient rated an appointment.
 * chatbot-core publishes it; event-worker writes it to the CRM.
 */
export interface FeedbackReceivedDto {
  appointmentId: number;
  /** 0 to 5, as answered on WhatsApp. */
  rating: number;
}
