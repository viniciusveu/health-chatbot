import { Body, Controller, Logger, Post, UseGuards } from '@nestjs/common';
import { MessageWorkerService } from './message-worker.service';
import { Ctx, EventPattern, Payload, RmqContext } from '@nestjs/microservices';
import { InternalContextOptions } from '@app/shared/enums';
import { MessageDataDto, type ReceivedMessageDto } from '@app/shared/dtos';
import { LoggingService } from '@app/logging';
import { ack, deadLetter } from '@app/rabbitmq';
import { TwilioSignatureGuard } from './guards/twilio-signature.guard';

@Controller('messages')
export class MessageWorkerController {
  private readonly logger = new Logger(MessageWorkerController.name);

  constructor(
    private readonly messageWorkerService: MessageWorkerService,
    private readonly loggingService: LoggingService,
  ) {}

  /**
   * The outbox delivers at least once, and a patient must not get the same
   * WhatsApp twice: only the copy that claims the event sends it.
   *
   * The queue is consumed with manual acks (see main.ts). The message is
   * acked once sent (a failed send is recorded on the event, not retried),
   * or when it is a copy of one already sent. It is dead-lettered, to be
   * looked at and replayed, when it has no valid eventId, when another
   * consumer still holds the claim, or when the claim or the send throws
   * (Nest does it, nackOnInternalError).
   */
  @EventPattern(InternalContextOptions.SEND_MESSAGE)
  async sendMessage(
    @Payload() data: MessageDataDto,
    @Ctx() context: RmqContext,
  ): Promise<void> {
    if (!Number.isInteger(data?.eventId)) {
      this.logger.warn(
        'Message to send without a valid eventId, dead-lettered',
      );
      deadLetter(context);
      return;
    }

    const claim = await this.loggingService.claimSend(data.eventId);
    if (claim === 'held') {
      // Its consumer is sending it, or died and its lease has not run out
      // yet. Replayed later, the copy finds it sent or takes it over.
      this.logger.warn(
        `Event ${data.eventId} is claimed by another consumer, copy dead-lettered`,
      );
      deadLetter(context);
      return;
    }
    if (claim === 'done') {
      this.logger.warn(`Event ${data.eventId} was already sent, copy skipped`);
    } else {
      await this.messageWorkerService.sendMessage(data);
    }
    ack(context);
  }

  @Post('webhook')
  @UseGuards(TwilioSignatureGuard)
  async receiveMessage(@Body() data: ReceivedMessageDto): Promise<void> {
    await this.messageWorkerService.receiveMessage(
      data.From,
      data.Body,
      data.MessageSid,
    );
  }
}
