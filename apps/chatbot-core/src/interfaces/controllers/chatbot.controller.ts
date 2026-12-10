import { Controller, Logger } from '@nestjs/common';
import { EventPattern, Payload } from '@nestjs/microservices';
import { ContextOptions, InternalContextOptions } from '@app/shared/enums';
import { EventDataDto, type ReceivedMessageDto } from '@app/shared/dtos';
import { AppointmentCreatedUseCase } from '../../application/use-cases/appointment-created.use-case';
import { ConfirmAppointmentUseCase } from '../../application/use-cases/confirm-appointment.use-case';
import { MessageReceivedUseCase } from '../../application/use-cases/message-received.use-case';
import { GetAppointmentFeedbackUseCase } from '../../application/use-cases/get-appointment-feedback.use-case';
import { LoggingService } from '@app/logging';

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
  async messageReceived(@Payload() message: ReceivedMessageDto): Promise<void> {
    await this.messageReceivedUseCase.execute(message);
  }

  @EventPattern(ContextOptions.APPOINTMENT_CREATED)
  async appointmentCreated(@Payload() message: EventDataDto): Promise<void> {
    if (await this.claim(message)) {
      await this.appointmentCreatedUseCase.execute(message);
    }
  }

  @EventPattern(ContextOptions.CONFIRM_APPOINTMENT)
  async confirmAppointment(@Payload() message: EventDataDto): Promise<void> {
    if (await this.claim(message)) {
      await this.confirmAppointmentUseCase.execute(message);
    }
  }

  @EventPattern(ContextOptions.COLLECT_FEEDBACK)
  async getAppointmentFeedback(
    @Payload() message: EventDataDto,
  ): Promise<void> {
    if (await this.claim(message)) {
      await this.getAppointmentFeedbackUseCase.execute(message);
    }
  }

  /**
   * Events come from the outbox, which delivers at least once. Only the
   * first copy of an event is handled, so a patient never gets the same
   * WhatsApp twice.
   */
  private async claim({ eventId }: EventDataDto): Promise<boolean> {
    if (!Number.isInteger(eventId)) {
      this.logger.warn('Event without a valid eventId, skipped');
      return false;
    }
    const claimed = await this.loggingService.claimEvent(eventId);
    if (!claimed) {
      this.logger.warn(`Event ${eventId} was already handled, copy skipped`);
    }
    return claimed;
  }
}
