import { Injectable } from '@nestjs/common';
import { LoggingRepository } from './logging.repository';
import { LogDto } from '@app/shared/dtos';
import { LogType, LogStatus } from '@app/shared/enums';
import type { ClaimResult, OutboxFor } from '@app/database';

/**
 * How long a consumer may work on a message it claimed before a new copy
 * can take it over. Far above the slowest handler (a Twilio send takes a
 * few seconds), so a live consumer is never overtaken; also how long a
 * message whose consumer died waits before it can be handled again.
 */
export const CLAIM_LEASE_MS = 2 * 60 * 1000;

@Injectable()
export class LoggingService {
  constructor(private readonly loggingRepository: LoggingRepository) {}

  async getLastLogByContactInfo(contactNumber: string): Promise<LogDto> {
    try {
      const logs =
        await this.loggingRepository.findByContactInfo(contactNumber);
      return logs[logs.length - 1];
    } catch (error) {
      throw new Error(error, { cause: error });
    }
  }

  async findByIdempotencyKey(idempotencyKey: string): Promise<LogDto | null> {
    return this.loggingRepository.findByIdempotencyKey(idempotencyKey);
  }

  /**
   * Registers an incoming event. With `outbox`, the messages it builds from
   * the new event id are saved in the same transaction, and the outbox relay
   * publishes them: the event is never saved without its messages, nor
   * published without being saved.
   */
  async eventReceived(
    { appointmentId, contextType, msgError, idempotencyKey }: Partial<LogDto>,
    outbox?: OutboxFor,
  ): Promise<number> {
    try {
      const logToCreate: any = {
        type: LogType.INFO,
        status: LogStatus.EVENT_RECEIVED,
        appointmentId,
        contextType,
        receivedAt: new Date(),
      };

      if (idempotencyKey) {
        logToCreate.idempotencyKey = idempotencyKey;
      }

      if (msgError) {
        logToCreate.msgError = msgError;
        logToCreate.type = LogType.ERROR;
      }

      const logCreatedId = await this.loggingRepository.create(
        logToCreate,
        outbox,
      );
      return logCreatedId;
    } catch (error) {
      throw new Error(error, { cause: error });
    }
  }

  /**
   * Claims a received event for processing. The outbox delivers at least
   * once, so the same event can arrive twice (say, the broker took a
   * publish but its confirmation timed out). Only one copy gets `claimed`;
   * the claim is a single conditional statement, so two copies handled at
   * the same time cannot both get it.
   *
   * The claim is a lease (CLAIM_LEASE_MS). If the consumer dies before
   * finishing, RabbitMQ delivers the message again (manual acks), and once
   * the lease has run out that copy takes the event over. Until then a copy
   * gets `held`.
   */
  async claimEvent(id: number): Promise<ClaimResult> {
    return this.loggingRepository.claim(
      id,
      { in: [LogStatus.EVENT_RECEIVED] },
      LogStatus.EVENT_PROCESSING,
      CLAIM_LEASE_MS,
    );
  }

  /** Claims a patient's message for processing, as claimEvent does. */
  async claimMessage(id: number): Promise<ClaimResult> {
    return this.loggingRepository.claim(
      id,
      { in: [LogStatus.MESSAGE_RECEIVED] },
      LogStatus.MESSAGE_PROCESSING,
      CLAIM_LEASE_MS,
    );
  }

  /**
   * Claims the WhatsApp message of an event for sending. Any status before
   * sending qualifies (the message can come from an event, a reply or the
   * assistant), so only a second copy loses. A copy that takes over an
   * expired lease sends again: the patient may get the message twice if the
   * consumer died after Twilio accepted it, which beats never getting it.
   */
  async claimSend(id: number): Promise<ClaimResult> {
    return this.loggingRepository.claim(
      id,
      { notIn: [LogStatus.MESSAGE_SENDING, LogStatus.MESSAGE_SENT] },
      LogStatus.MESSAGE_SENDING,
      CLAIM_LEASE_MS,
    );
  }

  /**
   * Records the outcome of an event. With `outbox`, its messages (such as
   * the WhatsApp to send) are saved in the same transaction.
   */
  async eventProcessed(
    { id, msgContent, msgError, contactInfo }: Partial<LogDto>,
    outbox?: OutboxFor,
  ): Promise<void> {
    try {
      const logToUpdate: any = {
        status: LogStatus.EVENT_PROCESSED,
        msgContent,
        contactInfo,
      };

      if (msgError) {
        logToUpdate.msgError = msgError;
        logToUpdate.type = LogType.ERROR;
      }

      await this.loggingRepository.update(id, logToUpdate, outbox);
    } catch (error) {
      throw new Error(error, { cause: error });
    }
  }

  async messageSent({ id, sid, msgError }: Partial<LogDto>): Promise<void> {
    try {
      const logToUpdate: any = {
        status: LogStatus.MESSAGE_SENT,
        sentAt: new Date(),
        sid,
      };

      if (msgError) {
        logToUpdate.msgError = msgError;
        logToUpdate.type = LogType.ERROR;
      }

      await this.loggingRepository.update(id, logToUpdate);
    } catch (error) {
      throw new Error(error, { cause: error });
    }
  }

  /**
   * Registers a patient's message. With `outbox`, the messages built from
   * the new id are saved in the same transaction.
   */
  async messageReceived(
    msgData: {
      from: string;
      body: string;
      msgError?: string;
      idempotencyKey?: string;
    },
    outbox?: OutboxFor,
  ): Promise<number> {
    try {
      const logToCreate: any = {
        type: LogType.INFO,
        status: LogStatus.MESSAGE_RECEIVED,
        contactInfo: msgData.from,
        msgContent: msgData.body,
        receivedAt: new Date(),
      };

      if (msgData.idempotencyKey) {
        logToCreate.idempotencyKey = msgData.idempotencyKey;
      }

      if (msgData.msgError) {
        logToCreate.msgError = msgData.msgError;
        logToCreate.type = LogType.ERROR;
      }

      const logCreatedId = await this.loggingRepository.create(
        logToCreate,
        outbox,
      );
      return logCreatedId;
    } catch (error) {
      throw new Error(error, { cause: error });
    }
  }

  /** Records how a patient's message was handled, with its outbox messages. */
  async messageProcessed(
    { id, contextType, appointmentId, msgError }: Partial<LogDto>,
    outbox?: OutboxFor,
  ): Promise<void> {
    try {
      const logToUpdate: any = {
        status: LogStatus.MESSAGE_PROCESSED,
        contextType,
        appointmentId,
      };

      if (msgError) {
        logToUpdate.msgError = msgError;
        logToUpdate.type = LogType.ERROR;
      }

      await this.loggingRepository.update(id, logToUpdate, outbox);
    } catch (error) {
      throw new Error(error, { cause: error });
    }
  }
}
