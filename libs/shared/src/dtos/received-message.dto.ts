export interface ReceivedMessageDto {
  eventId: number;
  From: string;
  Body: string;
  /** Twilio's unique id for the inbound message, used for deduplication. */
  MessageSid?: string;
}
