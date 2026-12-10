import { Injectable } from '@nestjs/common';
import { LoggingRepository } from './logging.repository';
import { LogDto } from '@app/shared/dtos';
import { LogType, LogStatus } from '@app/shared/enums';
import type { OutboxFor } from '@app/database';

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
   * publish but its confirmation timed out). Only the first delivery gets
   * true; the update is a single conditional statement, so two copies
   * handled at the same time cannot both get it.
   */
  async claimEvent(id: number): Promise<boolean> {
    return this.loggingRepository.updateIfStatus(id, LogStatus.EVENT_RECEIVED, {
      status: LogStatus.EVENT_PROCESSING,
    });
  }

  async eventProcessed({
    id,
    msgContent,
    msgError,
    contactInfo,
  }: Partial<LogDto>): Promise<void> {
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

      await this.loggingRepository.update(id, logToUpdate);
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

  async messageReceived(msgData: {
    from: string;
    body: string;
    msgError?: string;
    idempotencyKey?: string;
  }): Promise<number> {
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

      const logCreatedId = await this.loggingRepository.create(logToCreate);
      return logCreatedId;
    } catch (error) {
      throw new Error(error, { cause: error });
    }
  }

  async messageProcessed({
    id,
    contextType,
    appointmentId,
    msgError,
  }: Partial<LogDto>): Promise<void> {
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

      await this.loggingRepository.update(id, logToUpdate);
    } catch (error) {
      throw new Error(error, { cause: error });
    }
  }

  /**
   * Records that an incoming event or message could not be handed to the
   * queue, and frees its idempotency key so a retry from the sender is
   * processed instead of being discarded as a duplicate.
   */
  async eventFailed({ id, msgError }: Partial<LogDto>): Promise<void> {
    await this.loggingRepository.update(id, {
      type: LogType.ERROR,
      msgError,
      idempotencyKey: null,
    });
  }
}
