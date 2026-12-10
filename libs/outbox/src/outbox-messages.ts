import type { OutboxMessageInput } from '@app/database';
import type {
  AssistantQuestionDto,
  EventDataDto,
  FeedbackReceivedDto,
  MessageDataDto,
  ReceivedMessageDto,
} from '@app/shared/dtos';
import { InternalContextOptions, QueuesEnum } from '@app/shared/enums';

/*
 * The messages the services publish through the outbox, each with the queue
 * its consumer reads. Each pattern has one consumer, so its queue is decided
 * here, once.
 */

/** An external event for chatbot-core (event-worker → chatbot-core) */
export function chatbotEvent(event: EventDataDto): OutboxMessageInput {
  return {
    queue: QueuesEnum.CHATBOT,
    pattern: event.event,
    payload: { ...event },
  };
}

/** A patient's WhatsApp message (message-worker → chatbot-core) */
export function messageReceived(
  message: Pick<ReceivedMessageDto, 'eventId' | 'From' | 'Body'>,
): OutboxMessageInput {
  return {
    queue: QueuesEnum.CHATBOT,
    pattern: InternalContextOptions.MESSAGE_RECEIVED,
    payload: { ...message },
  };
}

/** A WhatsApp message to send (chatbot-core → message-worker) */
export function sendMessage(message: MessageDataDto): OutboxMessageInput {
  return {
    queue: QueuesEnum.MESSAGE_WORKER,
    pattern: InternalContextOptions.SEND_MESSAGE,
    payload: { ...message },
  };
}

/** A free-text question (chatbot-core → Python assistant) */
export function assistantQuestion(
  question: AssistantQuestionDto,
): OutboxMessageInput {
  return {
    queue: QueuesEnum.ASSISTANT,
    pattern: InternalContextOptions.ASSISTANT_QUESTION,
    payload: { ...question },
  };
}

/** A patient's rating, for the CRM (chatbot-core → event-worker) */
export function feedbackReceived(
  feedback: FeedbackReceivedDto,
): OutboxMessageInput {
  return {
    queue: QueuesEnum.INTEGRATIONS,
    pattern: InternalContextOptions.FEEDBACK_RECEIVED,
    payload: { ...feedback },
  };
}
