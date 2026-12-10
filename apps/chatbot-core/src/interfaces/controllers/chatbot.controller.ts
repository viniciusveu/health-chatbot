import { Controller, Logger } from '@nestjs/common';
import { Ctx, EventPattern, Payload, RmqContext } from '@nestjs/microservices';
import { ContextOptions, InternalContextOptions } from '@app/shared/enums';
import { EventDataDto, type ReceivedMessageDto } from '@app/shared/dtos';
import { ack, deadLetter } from '@app/rabbitmq';
import { AppointmentCreatedUseCase } from '../../application/use-cases/appointment-created.use-case';
import { ConfirmAppointmentUseCase } from '../../application/use-cases/confirm-appointment.use-case';
import { MessageReceivedUseCase } from '../../application/use-cases/message-received.use-case';
import { GetAppointmentFeedbackUseCase } from '../../application/use-cases/get-appointment-feedback.use-case';
import { LoggingService } from '@app/logging';

type Kind = 'event' | 'message';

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
   * patient never gets the same WhatsApp twice.
   *
   * The queue is consumed with manual acks (see main.ts). The message is
   * acked once it was handled, or when it is a copy of one already handled.
   * It is dead-lettered, to be looked at and replayed, when it cannot be
   * handled: no valid eventId, another consumer still holds the claim, or
   * `handle` or the claim throws (Nest does it, nackOnInternalError).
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
      deadLetter(context);
      return;
    }

    const claim =
      kind === 'message'
        ? await this.loggingService.claimMessage(eventId)
        : await this.loggingService.claimEvent(eventId);

    if (claim === 'held') {
      // Its consumer is working on it, or died and its lease has not run
      // out yet. Replayed later, the copy finds it done or takes it over.
      this.logger.warn(
        `${what} ${eventId} is claimed by another consumer, copy dead-lettered`,
      );
      deadLetter(context);
      return;
    }
    if (claim === 'done') {
      this.logger.warn(`${what} ${eventId} was already handled, copy skipped`);
    } else {
      await handle();
    }
    ack(context);
  }
}
