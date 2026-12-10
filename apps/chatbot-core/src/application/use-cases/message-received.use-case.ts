import { Injectable, Logger } from '@nestjs/common';
import { QueueClient } from '@app/queue';
import { LoggingService } from '@app/logging';
import {
  AppointmentStatus,
  ContextOptions,
  InternalContextOptions,
} from '@app/shared/enums';
import { describeError, stackFrames } from '@app/shared/helpers';
import {
  LogDto,
  MessageDataDto,
  type ReceivedMessageDto,
} from '@app/shared/dtos';
import { FeedbackRepository } from '../../infrastructure/repositories/feedback.repository';
import { FeedbackType } from '@app/shared/enums/feedback-type.enum';
import type { Feedback } from '@app/database';
import { AppointmentRepository } from '../../infrastructure/repositories/appointment.repository';
import { IntegrationsGateway } from '../../infrastructure/providers/integrations.gateway';
import { AssistantGateway } from '../../infrastructure/providers/assistant.gateway';

export const CONFIRMATION_FOLLOW_UP =
  'Para confirmar sua consulta, responda sim ou não.';

/**
 * What to do with an inbound message: answer it here, because it is the reply
 * to something the bot asked, or hand it to the AI assistant.
 */
type Decision =
  | { kind: 'reply'; contextType: ContextOptions; message: string }
  | { kind: 'assistant'; followUp?: string };

/** Lowercase words without accents or punctuation: "Não!" -> ["nao"]. */
export function words(text: string): string[] {
  return text
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
}

const AFFIRMATIVE = new Set([
  'sim',
  's',
  'yes',
  'confirmo',
  'confirmado',
  'confirmada',
]);
const NEGATIVE = new Set(['nao', 'n', 'no']);
/** Words that may follow "sim" without changing its meaning. */
const COURTESY = new Set([
  ...AFFIRMATIVE,
  'obrigado',
  'obrigada',
  'obg',
  'ok',
  'claro',
  'com',
  'certeza',
  'pode',
  'confirmar',
  'estarei',
  'estaremos',
  'irei',
  'vou',
  'la',
  'presente',
  'bom',
  'boa',
  'dia',
  'tarde',
  'noite',
]);

export type ConfirmationAnswer = 'confirm' | 'cancel';

/**
 * Reads a reply to the confirmation request. "Sim, estarei lá, obrigado"
 * confirms. Cancelling cannot be undone by the patient, so only a bare "não"
 * cancels. Anything else ("não vou conseguir ir", "sim, mas preciso
 * remarcar", "sim, estou com dor no peito", "sim?") goes to the assistant,
 * whose guardrails catch emergencies, followed by the reminder to answer
 * sim or não.
 */
export function parseConfirmation(
  text: string,
): ConfirmationAnswer | undefined {
  if (text.includes('?')) return undefined;
  const [first, ...rest] = words(text);
  if (first === undefined) return undefined;
  if (NEGATIVE.has(first)) return rest.length === 0 ? 'cancel' : undefined;
  if (AFFIRMATIVE.has(first) && rest.every((word) => COURTESY.has(word))) {
    return 'confirm';
  }
  return undefined;
}

/** A number on its own, such as "4" or "10": meant as a rating, valid or not. */
export function looksLikeRating(text: string): boolean {
  return /^\d+([.,]\d+)?$/.test(text.trim());
}

@Injectable()
export class MessageReceivedUseCase {
  private readonly logger = new Logger(MessageReceivedUseCase.name);

  constructor(
    private readonly appointmentRepository: AppointmentRepository,
    private readonly feedbackRepository: FeedbackRepository,
    private readonly loggingService: LoggingService,
    private readonly queueClient: QueueClient,
    private readonly integrationsGateway: IntegrationsGateway,
    private readonly assistantGateway: AssistantGateway,
  ) {}

  async execute(data: ReceivedMessageDto): Promise<void> {
    try {
      const contactNumber = data.From.slice(12);
      const lastAction =
        await this.loggingService.getLastLogByContactInfo(contactNumber);

      const decision = await this.decide(lastAction, data);

      if (decision.kind === 'assistant') {
        await this.loggingService.messageProcessed({
          id: data.eventId,
          contextType: ContextOptions.FAQ,
          appointmentId: lastAction?.appointmentId,
        });

        await this.assistantGateway.ask({
          eventId: data.eventId,
          contact: '+55' + contactNumber,
          question: data.Body,
          followUp: decision.followUp,
        });
        return;
      }

      await this.loggingService.messageProcessed({
        id: data.eventId,
        contextType: decision.contextType,
        appointmentId: lastAction.appointmentId,
      });

      await this.queueClient.emit(
        InternalContextOptions.SEND_MESSAGE,
        new MessageDataDto(decision.message, contactNumber, data.eventId),
      );
    } catch (error) {
      // The full error goes to MessageLog: it can quote the patient's message.
      this.logger.error(
        `Event ${data.eventId} failed (${describeError(error)})`,
        stackFrames(error),
      );
      await this.loggingService.eventProcessed({
        id: data.eventId,
        msgError: `${error}`,
      });
    }
  }

  /**
   * Answers to a pending question (confirmation or rating) stay in this
   * service, which owns the conversation state. Everything else goes to the
   * assistant, whose guardrails catch emergencies even in a one-word message.
   */
  async decide(
    lastAction: LogDto | undefined,
    data: ReceivedMessageDto,
  ): Promise<Decision> {
    switch (lastAction?.contextType) {
      case ContextOptions.CONFIRM_APPOINTMENT: {
        const answer = parseConfirmation(data.Body);
        if (answer) {
          return {
            kind: 'reply',
            contextType: ContextOptions.CONFIRM_APPOINTMENT,
            message: await this.confirmAppointmentResponse(lastAction, answer),
          };
        }
        return {
          kind: 'assistant',
          followUp: (await this.isAwaitingConfirmation(lastAction))
            ? CONFIRMATION_FOLLOW_UP
            : undefined,
        };
      }

      case ContextOptions.COLLECT_FEEDBACK:
        if (looksLikeRating(data.Body)) {
          return {
            kind: 'reply',
            contextType: ContextOptions.COLLECT_FEEDBACK,
            message: await this.collectFeedbackResponse(lastAction, data),
          };
        }
        return { kind: 'assistant' };

      default:
        return { kind: 'assistant' };
    }
  }

  private async isAwaitingConfirmation(lastAction: LogDto): Promise<boolean> {
    try {
      const appointment = await this.appointmentRepository.getAppointmentById(
        `${lastAction.appointmentId}`,
      );
      return appointment?.status === AppointmentStatus.PENDING;
    } catch (error) {
      // The reminder is a nicety: never fail the answer because of it.
      this.logger.warn(
        `Could not check appointment ${lastAction.appointmentId} (${describeError(error)})`,
      );
      return false;
    }
  }

  async collectFeedbackResponse(
    lastContext: LogDto,
    data: ReceivedMessageDto,
  ): Promise<string> {
    const userRating = data.Body.trim();

    const isValid = this.collectFeedbackResponseValidator(userRating);
    if (!isValid) {
      return 'Sua nota deve ser entre 0 e 5. Por favor, envie um valor válido.';
    }

    const rating = parseInt(userRating);
    await this.feedbackRepository.create({
      appointmentId: lastContext.appointmentId,
      type: FeedbackType.APPOINTMENT_FEEDBACK,
      rating,
    } as Feedback);

    await this.publishFeedback(lastContext.appointmentId, rating);

    return 'Obrigado pela avaliação.';
  }

  /**
   * The rating is saved above, so the database stays the source of truth.
   * Failing to tell the CRM must not cost the patient the thank-you message.
   */
  private async publishFeedback(
    appointmentId: number,
    rating: number,
  ): Promise<void> {
    try {
      await this.integrationsGateway.feedbackReceived({
        appointmentId,
        rating,
      });
    } catch (error) {
      this.logger.error(
        `Could not publish the rating of appointment ${appointmentId} (${describeError(error)})`,
      );
    }
  }

  async confirmAppointmentResponse(
    lastContext: LogDto,
    answer: ConfirmationAnswer,
  ): Promise<string> {
    if (answer === 'confirm') {
      await this.appointmentRepository.confirmAppointmentById(
        lastContext.appointmentId,
      );
      return 'Seu agendamento foi confirmado. Obrigado!';
    }

    await this.appointmentRepository.cancelAppointmentById(
      lastContext.appointmentId,
    );
    return 'Seu agendamento foi cancelado. Obrigado! \nCaso tenha cancelado por engano, entre em contato no 0500.';
  }

  collectFeedbackResponseValidator(input: string): boolean {
    return ['0', '1', '2', '3', '4', '5'].includes(input);
  }
}
