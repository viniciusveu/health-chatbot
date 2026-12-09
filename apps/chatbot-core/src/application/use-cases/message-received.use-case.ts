import { Injectable } from '@nestjs/common';
import { QueueClient } from '@app/queue';
import { LoggingService } from '@app/logging';
import {
  AppointmentStatus,
  ContextOptions,
  InternalContextOptions,
} from '@app/shared/enums';
import { LogDto, MessageDataDto, ReceivedMessageDto } from '@app/shared/dtos';
import { FeedbackRepository } from '../../infrastructure/repositories/feedback.repository';
import { FeedbackType } from '@app/shared/enums/feedback-type.enum';
import { Feedback } from '@prisma/client';
import { AppointmentRepository } from '../../infrastructure/repositories/appointment.repository';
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

/**
 * A question or a sentence, as opposed to a one-word answer such as "talvez".
 * One-word answers to a pending question keep the old validation reply.
 */
export function isFreeText(text: string): boolean {
  const trimmed = text.trim();
  return trimmed.includes('?') || trimmed.split(/\s+/).length >= 3;
}

@Injectable()
export class MessageReceivedUseCase {
  constructor(
    private readonly appointmentRepository: AppointmentRepository,
    private readonly feedbackRepository: FeedbackRepository,
    private readonly loggingService: LoggingService,
    private readonly queueClient: QueueClient,
    private readonly assistantGateway: AssistantGateway,
  ) {}

  async execute(data: ReceivedMessageDto): Promise<void> {
    try {
      console.log('Message received', data);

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
      console.log(error);
      await this.loggingService.eventProcessed({
        id: data.eventId,
        msgError: `${error}`,
      });
    }
  }

  /**
   * Replies to a pending question (confirmation or rating) stay in this
   * service, which owns the conversation state. Everything else, including
   * questions asked while a confirmation is pending, goes to the assistant.
   */
  async decide(
    lastAction: LogDto | undefined,
    data: ReceivedMessageDto,
  ): Promise<Decision> {
    const answer = data.Body.trim().toLowerCase();

    switch (lastAction?.contextType) {
      case ContextOptions.CONFIRM_APPOINTMENT:
        if (
          this.confirmAppointmentResponseValidator(answer) ||
          !isFreeText(data.Body)
        ) {
          return {
            kind: 'reply',
            contextType: ContextOptions.CONFIRM_APPOINTMENT,
            message: await this.confirmAppointmentResponse(lastAction, data),
          };
        }
        return {
          kind: 'assistant',
          followUp: (await this.isAwaitingConfirmation(lastAction))
            ? CONFIRMATION_FOLLOW_UP
            : undefined,
        };

      case ContextOptions.COLLECT_FEEDBACK:
        if (
          this.collectFeedbackResponseValidator(answer) ||
          !isFreeText(data.Body)
        ) {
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
      console.log(error);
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

    await this.feedbackRepository.create({
      appointmentId: lastContext.appointmentId,
      type: FeedbackType.APPOINTMENT_FEEDBACK,
      rating: parseInt(userRating),
    } as Feedback);

    return 'Obrigado pela avaliação.';
  }

  async confirmAppointmentResponse(
    lastContext: LogDto,
    data: ReceivedMessageDto,
  ): Promise<string> {
    const userResponse = data.Body.trim().toLowerCase();

    const isValid = this.confirmAppointmentResponseValidator(userResponse);
    if (!isValid) {
      return 'Por favor, responda apenas com sim ou não. \nEm caso de dúvidas, entre em contato no 0500.';
    }

    if (this.isPositive(userResponse)) {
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

  confirmAppointmentResponseValidator(input: string): boolean {
    return ['sim', 'não', 'nao', 's', 'n', 'yes', 'no'].includes(input);
  }

  isPositive(input: string): boolean {
    return ['sim', 's', 'yes'].includes(input.toLowerCase());
  }
}
