import { LoggingService } from '@app/logging';
import { chatbotEvent, OutboxRelay } from '@app/outbox';
import type { AppointmentRepositoryInterface } from '@app/database';
import { EventDataDto, LogDto } from '@app/shared/dtos';
import { whatsAppNumberOf } from '@app/shared/helpers';
import { Inject, Injectable, Logger } from '@nestjs/common';

export interface EmitEventResult {
  eventId: number;
  /** true when the idempotency key was already used: nothing was enqueued. */
  duplicate: boolean;
}

@Injectable()
export class EventWorkerService {
  private readonly logger = new Logger(EventWorkerService.name);

  constructor(
    private readonly loggingService: LoggingService,
    private readonly outboxRelay: OutboxRelay,
    @Inject('AppointmentRepository')
    private readonly appointments: AppointmentRepositoryInterface,
  ) {}

  /**
   * Registers and enqueues an external event.
   *
   * The event and its message for chatbot-core are saved in one transaction
   * (transactional outbox), and the outbox relay publishes the message. So
   * the response only waits for Postgres: with RabbitMQ down, the event is
   * still accepted and goes out once the broker is back.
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

    const patientPhone = await this.patientPhoneOf(data.appointmentId);

    let eventId: number;
    try {
      eventId = await this.loggingService.eventReceived(
        {
          appointmentId: +data.appointmentId,
          contextType: event,
          idempotencyKey: key,
          patientPhone,
        },
        // The fields chatbot-core reads, named one by one: the request body
        // can carry others (an eventId of its own included), and they must
        // not reach the queue.
        (id) => [
          chatbotEvent({
            eventId: id,
            event,
            appointmentId: data.appointmentId,
            patientId: data.patientId,
          }),
        ],
      );
    } catch (error) {
      // A concurrent delivery with the same key may have been registered
      // first and made this insert hit the unique constraint.
      const winner = await this.findPrevious(key);
      if (winner) {
        return this.duplicateOf(winner);
      }
      throw new Error(`Error while emitting event: ${error}`);
    }

    // Publishes now instead of at the relay's next poll.
    this.outboxRelay.nudge();
    return { eventId, duplicate: false };
  }

  /**
   * The WhatsApp number of the appointment's patient, saved with the event
   * from the start: while chatbot-core writes this event's message, the
   * send gate holds the patient's later messages behind it (SendGate). An
   * appointment not found leaves it unknown; chatbot-core records the error.
   */
  private async patientPhoneOf(
    appointmentId: EventDataDto['appointmentId'],
  ): Promise<string | undefined> {
    const appointment = await this.appointments.getAppointmentById(
      `${appointmentId}`,
    );
    const phone: unknown = appointment?.Patient?.phone;
    return typeof phone === 'string' && phone
      ? whatsAppNumberOf(phone)
      : undefined;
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
