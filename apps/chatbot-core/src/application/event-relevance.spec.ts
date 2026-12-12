import { AppointmentStatus, ContextOptions } from '@app/shared/enums';
import { staleReason } from './event-relevance';

describe('staleReason', () => {
  const now = new Date('2026-12-10T12:00:00Z');
  const tomorrow = new Date('2026-12-11T12:00:00Z');
  /** When the event was received */
  const receivedAt = new Date('2026-12-09T18:00:00Z');
  const before = new Date('2026-12-09T17:00:00Z');
  const after = new Date('2026-12-09T19:00:00Z');

  const appointment = (
    status: string,
    status_changed_at: Date | null = null,
    date_time: Date = tomorrow,
  ) => ({ id: 7, status, status_changed_at, date_time });

  describe.each([
    ContextOptions.APPOINTMENT_CREATED,
    ContextOptions.CONFIRM_APPOINTMENT,
  ])('%s', (event) => {
    it('applies to a pending appointment still ahead', () => {
      expect(
        staleReason(event, appointment(AppointmentStatus.PENDING), {
          now,
          receivedAt,
        }),
      ).toBeUndefined();
    });

    it.each([AppointmentStatus.CONFIRMED, AppointmentStatus.CANCELLED])(
      'is stale once the patient answered %s after the event',
      (status) => {
        expect(
          staleReason(event, appointment(status, after), { now, receivedAt }),
        ).toBe(`appointment 7 was ${status} after the event`);
      },
    );

    // Nothing sets the status back to PENDING: a rescheduled appointment
    // stays CONFIRMED, a cancellation reverted in the CRM stays CANCELLED.
    it.each([AppointmentStatus.CONFIRMED, AppointmentStatus.CANCELLED])(
      'applies to an appointment %s before the event, as a rescheduled one',
      (status) => {
        expect(
          staleReason(event, appointment(status, before), { now, receivedAt }),
        ).toBeUndefined();
      },
    );

    it.each([
      ['the status never changed', null, receivedAt],
      ['the event has no receipt time', after, null],
    ])('applies when %s', (_, changedAt, eventReceivedAt) => {
      expect(
        staleReason(
          event,
          appointment(AppointmentStatus.CONFIRMED, changedAt),
          {
            now,
            receivedAt: eventReceivedAt,
          },
        ),
      ).toBeUndefined();
    });

    it.each(['pending', 'SCHEDULED', AppointmentStatus.FINISHED])(
      'does not read a status it does not know or set (%s) as an answer',
      (status) => {
        expect(
          staleReason(event, appointment(status, after), { now, receivedAt }),
        ).toBeUndefined();
      },
    );

    it.each([
      ['has started', now],
      ['is over', new Date('2026-12-09T12:00:00Z')],
    ])('is stale once the appointment %s', (_, dateTime) => {
      expect(
        staleReason(
          event,
          appointment(AppointmentStatus.PENDING, null, dateTime),
          { now, receivedAt },
        ),
      ).toBe('appointment 7 has already started');
    });

    it('reads dates given as text', () => {
      expect(
        staleReason(
          event,
          {
            id: 7,
            status: AppointmentStatus.CONFIRMED,
            status_changed_at: '2026-12-09T19:00:00.000Z',
            date_time: '2026-12-11T12:00:00.000Z',
          },
          { now, receivedAt: '2026-12-09T18:00:00.000Z' },
        ),
      ).toBe('appointment 7 was CONFIRMED after the event');
    });
  });

  describe(ContextOptions.COLLECT_FEEDBACK, () => {
    it.each([
      AppointmentStatus.FINISHED,
      AppointmentStatus.CONFIRMED,
      AppointmentStatus.CANCELLED,
    ])('applies to a %s appointment not rated yet', (status) => {
      expect(
        staleReason(
          ContextOptions.COLLECT_FEEDBACK,
          appointment(status, after, receivedAt),
          { now, hasFeedback: false },
        ),
      ).toBeUndefined();
    });

    it('is stale once the appointment was rated', () => {
      expect(
        staleReason(
          ContextOptions.COLLECT_FEEDBACK,
          appointment(AppointmentStatus.FINISHED),
          { now, hasFeedback: true },
        ),
      ).toBe('appointment 7 was already rated');
    });
  });

  it('lets any other event through', () => {
    expect(
      staleReason(
        ContextOptions.FAQ,
        appointment(AppointmentStatus.CANCELLED, after, receivedAt),
        { now, receivedAt, hasFeedback: true },
      ),
    ).toBeUndefined();
  });
});
