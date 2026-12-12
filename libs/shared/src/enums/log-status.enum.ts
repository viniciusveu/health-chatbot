export enum LogStatus {
  // event-worker
  EVENT_RECEIVED = 'event_received',
  // chatbot
  /** Claimed by a chatbot-core consumer; a redelivered copy is skipped. */
  EVENT_PROCESSING = 'event_processing',
  EVENT_PROCESSED = 'event_processed',
  /**
   * Not acted on: the appointment changed since the event was sent (a
   * late or replayed event), so its message no longer applies.
   */
  EVENT_SKIPPED = 'event_skipped',
  /** Claimed by a chatbot-core consumer; a redelivered copy is skipped. */
  MESSAGE_PROCESSING = 'message_processing',
  MESSAGE_PROCESSED = 'message_processed',
  // message-worker
  /** Claimed for sending; a second copy of the send is skipped. */
  MESSAGE_SENDING = 'message_sending',
  MESSAGE_SENT = 'message_sent',
  MESSAGE_RECEIVED = 'message_received',
}
