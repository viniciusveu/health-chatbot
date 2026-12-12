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
import { ack, deadLetter } from '@app/rabbitmq';
import {
  TwilioSignatureGuard,
  TwilioSignedUrl,
} from './guards/twilio-signature.guard';
import { DeliveryStatusService } from './delivery-status.service';
import { deliveryStatusFromTwilio } from './twilio-delivery-status';
import { MessageTracingInterceptor } from '@app/telemetry';
import { SendGate } from './send-gate';

// A span for each RabbitMQ message it handles
@UseInterceptors(MessageTracingInterceptor)
@Controller('messages')
export class MessageWorkerController {
  private readonly logger = new Logger(MessageWorkerController.name);

  constructor(
    private readonly messageWorkerService: MessageWorkerService,
    private readonly sendGate: SendGate,
    private readonly deliveryStatusService: DeliveryStatusService,
  ) {}

  /**
   * Queues the message for the send gate, which sends it in its turn (one
   * at a time per patient, in order; see SendGate), and acks it. Queueing
   * is one insert, so the message leaves RabbitMQ at once, whatever the
   * patient's earlier messages are waiting for.
   *
   * The outbox delivers at least once, and a patient must not get the same
   * WhatsApp twice: a copy of a message already queued or sent is acked and
   * dropped. Dead-lettered without a valid eventId, contact or text, or log
   * row, and when queueing throws (the database is down, say).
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
    if (
      typeof data.contact !== 'string' ||
      !data.contact ||
      typeof data.message !== 'string'
    ) {
      this.logger.warn(
        `Event ${eventId}: message to send without a contact or text, dead-lettered`,
      );
      await deadLetter(context, QueuesEnum.MESSAGE_WORKER);
      return;
    }

    const outcome = await this.sendGate.enqueue({
      eventId,
      contact: data.contact,
      message: data.message,
    });
    switch (outcome) {
      case 'queued':
        ack(context);
        return;
      case 'duplicate':
        this.logger.warn(`Event ${eventId} is already queued, copy skipped`);
        ack(context);
        return;
      case 'done':
        this.logger.warn(
          `Event ${eventId} was already sent or skipped, copy dropped`,
        );
        ack(context);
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
   * sending) are acknowledged and not recorded. A new status can let the
   * patient's next message go (SendGate).
   */
  @Post('status')
  @UseGuards(TwilioSignatureGuard)
  @TwilioSignedUrl('TWILIO_STATUS_CALLBACK_URL')
  async deliveryStatus(@Body() data: TwilioStatusCallback): Promise<void> {
    const status = deliveryStatusFromTwilio(data?.MessageStatus);
    if (!status || typeof data.MessageSid !== 'string' || !data.MessageSid) {
      return;
    }
    const saved = await this.deliveryStatusService.record(
      data.MessageSid,
      status,
      typeof data.ErrorCode === 'string' ? data.ErrorCode : undefined,
    );
    if (saved) {
      // The patient's next message may have been waiting for this one.
      this.sendGate.nudge();
    }
  }
}

/** The fields of a Twilio status callback this worker reads */
interface TwilioStatusCallback {
  MessageSid?: unknown;
  MessageStatus?: unknown;
  ErrorCode?: unknown;
}
