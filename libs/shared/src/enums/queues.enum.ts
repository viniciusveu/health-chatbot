export enum QueuesEnum {
  CHATBOT = 'chatbot_queue',
  MESSAGE_WORKER = 'message_worker_queue',
  /**
   * @abstract Consumed by the Python assistant (apps/assistant)
   */
  ASSISTANT = 'assistant_queue',
}
