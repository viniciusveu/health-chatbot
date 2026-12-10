/**
 * Payload of the `assistant-question` event, consumed by the Python service in
 * apps/assistant (see `assistant/worker/contract.py`). Keep both sides in sync.
 */
export interface AssistantQuestionDto {
  /** Id of the inbound message log entry. Used as the idempotency key. */
  eventId: number;
  /** Patient number in E.164 format, such as +5511999999999. */
  contact: string;
  question: string;
  /** Reminder appended to the answer, for example a pending confirmation. */
  followUp?: string;
}
