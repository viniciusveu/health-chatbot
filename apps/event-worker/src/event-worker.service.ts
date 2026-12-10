import { LoggingService } from '@app/logging';
import { QueueClient } from '@app/queue';
import { EventDataDto, LogDto } from '@app/shared/dtos';
import { Injectable, Logger } from '@nestjs/common';

export interface EmitEventResult {
  eventId: number;
  /** true when the idempotency key was already used: nothing was enqueued. */
  duplicate: boolean;
}

@Injectable()
export class EventWorkerService {
  private readonly logger = new Logger(EventWorkerService.name);

  constructor(
    private readonly queueClient: QueueClient,
    private readonly loggingService: LoggingService,
  ) {}

  /**
   * Registers and enqueues an external event.
   *
   * Integrated systems (CRMs, schedulers) retry webhooks on timeouts, which
   * would send the same WhatsApp to a patient twice. When the caller sends an
   * idempotency key, the event is processed once: later deliveries with the
   * same key return the original eventId without enqueueing anything. The
   * unique constraint on the key is the source of truth, so concurrent
   * deliveries are covered too.
   */
  async emitEvent(
    data: EventDataDto,
    idempotencyKey?: string,
  ): Promise<EmitEventResult> {
    if (!data) {
      throw new Error('EventDataDto is null or undefined');
    }

    const event = data.event;
    if (!event) {
      throw new Error('Event is null or undefined');
    }

    const key = idempotencyKey ? `event:${idempotencyKey}` : undefined;
    const previous = await this.findPrevious(key);
    if (previous) {
      return this.duplicateOf(previous);
    }

    let eventId: number;
    try {
      eventId = await this.loggingService.eventReceived({
        appointmentId: +data.appointmentId,
        contextType: event,
        idempotencyKey: key,
      });
    } catch (error) {
      // A concurrent delivery with the same key may have been registered
      // first and made this insert hit the unique constraint.
      const winner = await this.findPrevious(key);
      if (winner) {
        return this.duplicateOf(winner);
      }
      throw new Error(`Error while emitting event: ${error}`);
    }

    try {
      // The fields chatbot-core reads, named one by one: the request body can
      // carry others (an eventId of its own included), and they must not
      // reach the queue.
      const payload: EventDataDto = {
        eventId,
        event,
        appointmentId: data.appointmentId,
        patientId: data.patientId,
      };
      await this.queueClient.emit(event, payload);
    } catch (error) {
      await this.loggingService.eventFailed({
        id: eventId,
        msgError: `${error}`,
      });
      throw new Error(`Error while emitting event: ${error}`);
    }

    return { eventId, duplicate: false };
  }

  private async findPrevious(key?: string): Promise<LogDto | null> {
    return key ? this.loggingService.findByIdempotencyKey(key) : null;
  }

  private duplicateOf(previous: LogDto): EmitEventResult {
    this.logger.warn(
      `Duplicate delivery for ${previous.idempotencyKey}, original event ${previous.id}`,
    );
    return { eventId: previous.id, duplicate: true };
  }
}
