import { AsyncLocalStorage } from 'node:async_hooks';
import { Injectable, Logger } from '@nestjs/common';
import { LoggingRepository } from './logging.repository';
import { LogDto } from '@app/shared/dtos';
import { LogType, LogStatus } from '@app/shared/enums';
import type { Claim, OutboxFor } from '@app/database';
import { describeError, numberOfWhatsAppAddress } from '@app/shared/helpers';

/**
 * How long a claim lasts without being renewed. holdClaim renews it while
 * the handler runs, however long that takes (an LLM call can take
 * minutes), so it only runs out when the consumer died: this is how long
 * its message waits before another copy can take it over.
 */
export const CLAIM_LEASE_MS = 60 * 1000;
/** A third of the lease: two renewals in a row can fail before it runs out. */
export const CLAIM_RENEW_INTERVAL_MS = CLAIM_LEASE_MS / 3;

@Injectable()
export class LoggingService {
  private readonly logger = new Logger(LoggingService.name);
  /** The claim the code running inside holdClaim holds */
  private readonly heldClaim = new AsyncLocalStorage<{
    id: number;
    token: string;
  }>();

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

  /** The row of event or message `id`, if there is one */
  async findById(id: number): Promise<LogDto | null> {
    return this.loggingRepository.findById(id);
  }

  /**
   * Registers an incoming event. With `outbox`, the messages it builds from
   * the new event id are saved in the same transaction, and the outbox relay
   * publishes them: the event is never saved without its messages, nor
   * published without being saved.
   */
  async eventReceived(
    {
      appointmentId,
      contextType,
      msgError,
      idempotencyKey,
      patientPhone,
    }: Partial<LogDto>,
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

      if (patientPhone) {
        logToCreate.patientPhone = patientPhone;
      }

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
   * The claim is a lease (CLAIM_LEASE_MS), renewed by holdClaim while the
   * handler runs. If the consumer dies, RabbitMQ delivers the message again
   * (manual acks), and once the lease has run out that copy takes the event
   * over. Until then a copy gets `held`.
   */
  async claimEvent(id: number): Promise<Claim> {
    return this.loggingRepository.claim(
      id,
      { in: [LogStatus.EVENT_RECEIVED] },
      LogStatus.EVENT_PROCESSING,
      CLAIM_LEASE_MS,
    );
  }

  /** Claims a patient's message for processing, as claimEvent does. */
  async claimMessage(id: number): Promise<Claim> {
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
   * assistant), so only a second copy loses, and so does a message that was
   * skipped as no longer applying: it is `done`. A copy that takes over an
   * expired lease sends again: the patient may get the message twice if the
   * consumer died after Twilio accepted it, which beats never getting it.
   */
  async claimSend(id: number): Promise<Claim> {
    return this.loggingRepository.claim(
      id,
      {
        notIn: [
          LogStatus.MESSAGE_SENDING,
          LogStatus.MESSAGE_SENT,
          LogStatus.EVENT_SKIPPED,
        ],
      },
      LogStatus.MESSAGE_SENDING,
      CLAIM_LEASE_MS,
    );
  }

  /**
   * Runs `run` while renewing the claim on row `id`, so no copy takes the
   * row over while this consumer is alive and working on it. A renewal
   * that fails is logged and tried again at the next interval.
   *
   * If renewals keep failing (the database is unreachable for a whole
   * lease), another copy can take the row over while `run` still works.
   * So the outcome `run` records on row `id` (eventProcessed,
   * messageProcessed, messageSent) is fenced by the claim token: it is only
   * saved, with its outbox messages, while this claim still holds the row,
   * and throws otherwise. The use cases need not pass the token: it travels
   * with the call (AsyncLocalStorage).
   */
  async holdClaim<T>(
    id: number,
    token: string,
    run: () => Promise<T>,
  ): Promise<T> {
    const renew = async () => {
      try {
        if (
          !(await this.loggingRepository.renewClaim(id, token, CLAIM_LEASE_MS))
        ) {
          this.logger.warn(`Row ${id}: the claim was taken over, not renewed`);
        }
      } catch (error) {
        this.logger.warn(
          `Row ${id}: could not renew the claim (${describeError(error)})`,
        );
      }
    };
    const timer = setInterval(() => void renew(), CLAIM_RENEW_INTERVAL_MS);
    // Never keeps the process alive on its own.
    timer.unref();
    try {
      return await this.heldClaim.run({ id, token }, run);
    } finally {
      clearInterval(timer);
    }
  }

  /** The token of the claim held on row `id` by the code calling, if any */
  private claimTokenFor(id: number): string | undefined {
    const held = this.heldClaim.getStore();
    return held?.id === id ? held.token : undefined;
  }

  private update(
    id: number,
    data: Partial<LogDto>,
    outbox?: OutboxFor,
  ): Promise<void> {
    const claimToken = this.claimTokenFor(id);
    return claimToken
      ? this.loggingRepository.update(id, data, outbox, claimToken)
      : outbox
        ? this.loggingRepository.update(id, data, outbox)
        : this.loggingRepository.update(id, data);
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

      await this.update(id, logToUpdate, outbox);
    } catch (error) {
      throw new Error(error, { cause: error });
    }
  }

  /**
   * Records that an event was not acted on because it no longer applies,
   * say a confirmation request replayed after the patient confirmed. No
   * message is sent, and the row gets no contact, so it never counts as
   * the last step of the patient's conversation.
   */
  async eventSkipped(id: number): Promise<void> {
    await this.update(id, { status: LogStatus.EVENT_SKIPPED });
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

      await this.update(id, logToUpdate);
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
        // The same key as the messages sent to the patient (SendGate)
        patientPhone: numberOfWhatsAppAddress(msgData.from),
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

      await this.update(id, logToUpdate, outbox);
    } catch (error) {
      throw new Error(error, { cause: error });
    }
  }
}
