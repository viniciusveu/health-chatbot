import { Controller, Logger, UseInterceptors } from '@nestjs/common';
import { Ctx, EventPattern, Payload, RmqContext } from '@nestjs/microservices';
import {
  ContextOptions,
  InternalContextOptions,
  QueuesEnum,
} from '@app/shared/enums';
import { EventDataDto, type ReceivedMessageDto } from '@app/shared/dtos';
import { ack, deadLetter, retryLater } from '@app/rabbitmq';
import { AppointmentCreatedUseCase } from '../../application/use-cases/appointment-created.use-case';
import { ConfirmAppointmentUseCase } from '../../application/use-cases/confirm-appointment.use-case';
import { MessageReceivedUseCase } from '../../application/use-cases/message-received.use-case';
import { GetAppointmentFeedbackUseCase } from '../../application/use-cases/get-appointment-feedback.use-case';
import { LoggingService } from '@app/logging';
import { MessageTracingInterceptor } from '@app/telemetry';

type Kind = 'event' | 'message';

// A span for each RabbitMQ message it handles
@UseInterceptors(MessageTracingInterceptor)
@Controller()
export class ChatbotController {
  private readonly logger = new Logger(ChatbotController.name);

  constructor(
    private readonly appointmentCreatedUseCase: AppointmentCreatedUseCase,
    private readonly confirmAppointmentUseCase: ConfirmAppointmentUseCase,
    private readonly messageReceivedUseCase: MessageReceivedUseCase,
    private readonly getAppointmentFeedbackUseCase: GetAppointmentFeedbackUseCase,
    private readonly loggingService: LoggingService,
  ) {}

  @EventPattern(InternalContextOptions.MESSAGE_RECEIVED)
  async messageReceived(
    @Payload() message: ReceivedMessageDto,
    @Ctx() context: RmqContext,
  ): Promise<void> {
    await this.handleOnce(context, message.eventId, 'message', () =>
      this.messageReceivedUseCase.execute(message),
    );
  }

  @EventPattern(ContextOptions.APPOINTMENT_CREATED)
  async appointmentCreated(
    @Payload() message: EventDataDto,
    @Ctx() context: RmqContext,
  ): Promise<void> {
    await this.handleOnce(context, message.eventId, 'event', () =>
      this.appointmentCreatedUseCase.execute(message),
    );
  }

  @EventPattern(ContextOptions.CONFIRM_APPOINTMENT)
  async confirmAppointment(
    @Payload() message: EventDataDto,
    @Ctx() context: RmqContext,
  ): Promise<void> {
    await this.handleOnce(context, message.eventId, 'event', () =>
      this.confirmAppointmentUseCase.execute(message),
    );
  }

  @EventPattern(ContextOptions.COLLECT_FEEDBACK)
  async getAppointmentFeedback(
    @Payload() message: EventDataDto,
    @Ctx() context: RmqContext,
  ): Promise<void> {
    await this.handleOnce(context, message.eventId, 'event', () =>
      this.getAppointmentFeedbackUseCase.execute(message),
    );
  }

  /**
   * Events and patients' messages come from the outbox, which delivers at
   * least once, so only the copy that claims the row runs `handle`: a
   * patient never gets the same WhatsApp twice. The claim is renewed while
   * `handle` runs (holdClaim).
   *
   * The queue is consumed with manual acks (see main.ts), and each outcome
   * settles the delivery:
   * - handled, or a copy of a message already handled: acked;
   * - another consumer holds the claim (it is still working, or died and
   *   its lease has not run out): back in the queue a minute later, when
   *   it finds the message done or takes it over;
   * - no valid eventId, or no such row: dead-lettered, to be looked at;
   * - `handle` or the claim throws: dead-lettered by Nest
   *   (nackOnInternalError), to be replayed.
   */
  private async handleOnce(
    context: RmqContext,
    eventId: number | undefined,
    kind: Kind,
    handle: () => Promise<void>,
  ): Promise<void> {
    const what = kind === 'message' ? 'Message' : 'Event';
    if (!Number.isInteger(eventId)) {
      this.logger.warn(`A ${kind} without a valid eventId, dead-lettered`);
      await deadLetter(context, QueuesEnum.CHATBOT);
      return;
    }

    const claim =
      kind === 'message'
        ? await this.loggingService.claimMessage(eventId)
        : await this.loggingService.claimEvent(eventId);

    switch (claim.outcome) {
      case 'claimed':
        await this.loggingService.holdClaim(eventId, claim.token, handle);
        ack(context);
        return;
      case 'done':
        this.logger.warn(
          `${what} ${eventId} was already handled, copy skipped`,
        );
        ack(context);
        return;
      case 'held':
        this.logger.warn(
          (await retryLater(context, QueuesEnum.CHATBOT))
            ? `${what} ${eventId} is claimed by another consumer, copy retried later`
            : `${what} ${eventId} is still claimed after every retry, copy dead-lettered`,
        );
        return;
      case 'missing':
        this.logger.warn(`${what} ${eventId} has no log row, dead-lettered`);
        await deadLetter(context, QueuesEnum.CHATBOT);
        return;
    }
  }
}
