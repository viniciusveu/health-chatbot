import { LoggingService } from '@app/logging';
import { messageReceived, OutboxRelay } from '@app/outbox';
import { MessageDataDto } from '@app/shared/dtos';
import {
  describeError,
  retryWithBackoff,
  stackFrames,
} from '@app/shared/helpers';
import { Injectable, Logger } from '@nestjs/common';
import { TwilioService } from './twilio.service';
import { ConfigService } from '@nestjs/config';

/** Retries of the MessageLog update after a send: at most about 8 s in all */
export const SENT_UPDATE_RETRY = {
  retries: 4,
  baseDelayMs: 500,
  maxDelayMs: 4_000,
};

@Injectable()
export class MessageWorkerService {
  private readonly logger = new Logger(MessageWorkerService.name);

  constructor(
    private readonly loggingService: LoggingService,
    private readonly outboxRelay: OutboxRelay,
    private readonly twilioService: TwilioService,
    private readonly configService: ConfigService,
  ) {}

  /** Sends a message whose event the caller has claimed (claimSend). */
  async sendMessage(data: MessageDataDto): Promise<void> {
    // The event id only: the payload holds the patient's number and message.
    this.logger.log(`Sending message for event ${data.eventId}`);

    let sid: string;
    try {
      sid = await this.send(data);
    } catch (error) {
      // The full error goes to MessageLog: Twilio's messages can quote the number.
      this.logger.error(
        `Event ${data.eventId}: send failed (${describeError(error)})`,
        stackFrames(error),
      );
      await this.loggingService.messageSent({
        id: data.eventId,
        msgError: `${error}`,
      });
      return;
    }

    try {
      // Retried: a row left in message_sending could be taken over by a
      // later copy once the claim runs out, and sent a second time.
      await retryWithBackoff(
        () => this.loggingService.messageSent({ id: data.eventId, sid }),
        { ...SENT_UPDATE_RETRY, shouldRetry: () => true },
      );
    } catch (error) {
      // Sent all the same: sending again would message the patient twice.
      this.logger.error(
        `Event ${data.eventId}: sent as ${sid}, but MessageLog was not updated (${describeError(error)})`,
        stackFrames(error),
      );
    }
  }

  private async send(data: MessageDataDto): Promise<string> {
    if (this.configService.get('NODE_ENV') === 'test') {
      await new Promise((resolve) => setTimeout(resolve, 3000));
      this.logger.log(`Event ${data.eventId}: send mocked (NODE_ENV=test)`);
      return 'mock';
    }
    return this.twilioService.sendWhatsappMessage(data.contact, data.message);
  }

  /**
   * Twilio retries a webhook when it does not get a timely answer, so the
   * same patient reply can arrive more than once. MessageSid identifies the
   * inbound message and is used as idempotency key.
   *
   * The message and its event for chatbot-core are saved in one
   * transaction (outbox), so Twilio gets its 200 even while RabbitMQ is
   * down, and the message is not lost.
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

    try {
      await this.loggingService.messageReceived(
        { body: Body, from: From, idempotencyKey },
        (eventId) => [messageReceived({ eventId, From, Body })],
      );
    } catch (error) {
      // A concurrent delivery of the same message may have won the race.
      if (await this.isDuplicate(idempotencyKey)) {
        Logger.warn(`Ignoring duplicate Twilio message ${MessageSid}`);
        return;
      }
      throw error;
    }

    // Publishes now instead of at the relay's next poll.
    this.outboxRelay.nudge();
  }

  private async isDuplicate(idempotencyKey?: string): Promise<boolean> {
    if (!idempotencyKey) {
      return false;
    }
    return !!(await this.loggingService.findByIdempotencyKey(idempotencyKey));
  }
}
