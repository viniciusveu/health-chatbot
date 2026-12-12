import {
  Body,
  Controller,
  Logger,
  Post,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { MessageWorkerService } from './message-worker.service';
import { Ctx, EventPattern, Payload, RmqContext } from '@nestjs/microservices';
import { InternalContextOptions, QueuesEnum } from '@app/shared/enums';
import { MessageDataDto, type ReceivedMessageDto } from '@app/shared/dtos';
import { LoggingService } from '@app/logging';
import { ack, deadLetter, retryLater } from '@app/rabbitmq';
import {
  TwilioSignatureGuard,
  TwilioSignedUrl,
} from './guards/twilio-signature.guard';
import { DeliveryStatusService } from './delivery-status.service';
import { deliveryStatusFromTwilio } from './twilio-delivery-status';
import { MessageTracingInterceptor } from '@app/telemetry';

// A span for each RabbitMQ message it handles
@UseInterceptors(MessageTracingInterceptor)
@Controller('messages')
export class MessageWorkerController {
  private readonly logger = new Logger(MessageWorkerController.name);

  constructor(
    private readonly messageWorkerService: MessageWorkerService,
    private readonly loggingService: LoggingService,
    private readonly deliveryStatusService: DeliveryStatusService,
  ) {}

  /**
   * The outbox delivers at least once, and a patient must not get the same
   * WhatsApp twice: only the copy that claims the event sends it. The claim
   * is renewed while the send runs (holdClaim).
   *
   * The queue is consumed with manual acks (see main.ts), and each outcome
   * settles the delivery as in ChatbotController.handleOnce: acked once sent
   * (a failed send is recorded on the event, not retried) or when already
   * sent; back in the queue a minute later while another consumer holds the
   * claim; dead-lettered without a valid eventId or log row, or when the
   * claim or the send throws.
   */
  @EventPattern(InternalContextOptions.SEND_MESSAGE)
  async sendMessage(
    @Payload() data: MessageDataDto,
    @Ctx() context: RmqContext,
  ): Promise<void> {
    const eventId = data?.eventId;
    if (!Number.isInteger(eventId)) {
      this.logger.warn(
        'Message to send without a valid eventId, dead-lettered',
      );
      await deadLetter(context, QueuesEnum.MESSAGE_WORKER);
      return;
    }

    const claim = await this.loggingService.claimSend(eventId);
    switch (claim.outcome) {
      case 'claimed':
        await this.loggingService.holdClaim(eventId, claim.token, () =>
          this.messageWorkerService.sendMessage(data),
        );
        ack(context);
        return;
      case 'done':
        this.logger.warn(`Event ${eventId} was already sent, copy skipped`);
        ack(context);
        return;
      case 'held':
        this.logger.warn(
          (await retryLater(context, QueuesEnum.MESSAGE_WORKER))
            ? `Event ${eventId} is claimed by another consumer, copy retried later`
            : `Event ${eventId} is still claimed after every retry, copy dead-lettered`,
        );
        return;
      case 'missing':
        this.logger.warn(`Event ${eventId} has no log row, dead-lettered`);
        await deadLetter(context, QueuesEnum.MESSAGE_WORKER);
        return;
    }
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

  /**
   * Twilio's status callback for a message the worker sent (see
   * TwilioService.sendWhatsappMessage), signed like the webhook but over
   * TWILIO_STATUS_CALLBACK_URL. Statuses before the send (queued,
   * sending) are acknowledged and not recorded.
   */
  @Post('status')
  @UseGuards(TwilioSignatureGuard)
  @TwilioSignedUrl('TWILIO_STATUS_CALLBACK_URL')
  async deliveryStatus(@Body() data: TwilioStatusCallback): Promise<void> {
    const status = deliveryStatusFromTwilio(data?.MessageStatus);
    if (!status || typeof data.MessageSid !== 'string' || !data.MessageSid) {
      return;
    }
    await this.deliveryStatusService.record(
      data.MessageSid,
      status,
      typeof data.ErrorCode === 'string' ? data.ErrorCode : undefined,
    );
  }
}

/** The fields of a Twilio status callback this worker reads */
interface TwilioStatusCallback {
  MessageSid?: unknown;
  MessageStatus?: unknown;
  ErrorCode?: unknown;
}
