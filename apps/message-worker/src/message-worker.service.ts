import { LoggingService } from '@app/logging';
import { QueueClient } from '@app/queue';
import { MessageDataDto } from '@app/shared/dtos';
import { InternalContextOptions } from '@app/shared/enums';
import { Injectable, Logger } from '@nestjs/common';
import { TwilioService } from './twilio.service';
import { ConfigService } from '@nestjs/config';

@Injectable()
export class MessageWorkerService {
  private readonly logger = new Logger(MessageWorkerService.name);

  constructor(
    private readonly loggingService: LoggingService,
    private readonly queueClient: QueueClient,
    private readonly twilioService: TwilioService,
    private readonly configService: ConfigService,
  ) {}

  async sendMessage(data: MessageDataDto): Promise<void> {
    // The event id only: the payload holds the patient's number and message.
    this.logger.log(`Sending message for event ${data.eventId}`);

    try {
      if (this.configService.get('NODE_ENV') === 'test') {
        await new Promise((resolve) => setTimeout(resolve, 3000));
        this.logger.log(`Event ${data.eventId}: send mocked (NODE_ENV=test)`);
        await this.loggingService.messageSent({
          id: data.eventId,
          sid: 'mock',
        });
        return;
      }

      const msgSid = await this.twilioService.sendWhatsappMessage(
        data.contact,
        data.message,
      );

      await this.loggingService.messageSent({ id: data.eventId, sid: msgSid });
    } catch (error) {
      await this.loggingService.messageSent({
        id: data.eventId,
        msgError: `${error}`,
      });
      // The full error is in MessageLog; Twilio's messages can quote the number.
      this.logger.error(
        `Event ${data.eventId}: send failed (${error?.code ?? error?.name ?? 'unknown error'})`,
      );
    }
  }

  /**
   * Twilio retries a webhook when it does not get a timely answer, so the
   * same patient reply can arrive more than once. MessageSid identifies the
   * inbound message and is used as idempotency key.
   */
  async receiveMessage(
    From: string,
    Body: string,
    MessageSid?: string,
  ): Promise<void> {
    // Not the number or the text: they identify the patient and may hold health data.
    Logger.log(`Received Twilio message ${MessageSid ?? '(no MessageSid)'}`);

    if (!From || !Body) {
      Logger.warn(
        "Incomplete Twilio message received. Missing 'from' or 'body'.",
      );
      return null;
    }

    const idempotencyKey = MessageSid ? `twilio:${MessageSid}` : undefined;
    if (await this.isDuplicate(idempotencyKey)) {
      Logger.warn(`Ignoring duplicate Twilio message ${MessageSid}`);
      return;
    }

    let eventId: number;
    try {
      eventId = await this.loggingService.messageReceived({
        body: Body,
        from: From,
        idempotencyKey,
      });
    } catch (error) {
      // A concurrent delivery of the same message may have won the race.
      if (await this.isDuplicate(idempotencyKey)) {
        Logger.warn(`Ignoring duplicate Twilio message ${MessageSid}`);
        return;
      }
      throw error;
    }

    try {
      await this.queueClient.emit(InternalContextOptions.MESSAGE_RECEIVED, {
        From,
        Body,
        eventId,
      });
    } catch (error) {
      await this.loggingService.eventFailed({
        id: eventId,
        msgError: `${error}`,
      });
      throw error;
    }
  }

  private async isDuplicate(idempotencyKey?: string): Promise<boolean> {
    if (!idempotencyKey) {
      return false;
    }
    return !!(await this.loggingService.findByIdempotencyKey(idempotencyKey));
  }
}
