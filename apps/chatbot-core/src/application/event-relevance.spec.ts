import { AppointmentStatus, ContextOptions } from '@app/shared/enums';
import { staleReason } from './event-relevance';

describe('staleReason', () => {
  const now = new Date('2026-12-10T12:00:00Z');
  const tomorrow = new Date('2026-12-11T12:00:00Z');
  const appointment = (
    status: string,
    date_time: Date | string = tomorrow,
  ) => ({
    id: 7,
    status,
    date_time,
  });

  describe.each([
    ContextOptions.APPOINTMENT_CREATED,
    ContextOptions.CONFIRM_APPOINTMENT,
  ])('%s', (event) => {
    it('applies to a pending appointment still ahead', () => {
      expect(
        staleReason(event, appointment(AppointmentStatus.PENDING), now),
      ).toBeUndefined();
    });

    it.each([
      AppointmentStatus.CONFIRMED,
      AppointmentStatus.CANCELLED,
      AppointmentStatus.IN_PROGRESS,
      AppointmentStatus.FINISHED,
    ])('is stale once the appointment is %s', (status) => {
      expect(staleReason(event, appointment(status), now)).toBe(
        `appointment 7 is ${status}`,
      );
    });

    it.each([
      ['has started', now],
      ['is over', new Date('2026-12-09T12:00:00Z')],
    ])('is stale once the appointment %s', (_, dateTime) => {
      expect(
        staleReason(
          event,
          appointment(AppointmentStatus.PENDING, dateTime),
          now,
        ),
      ).toBe('appointment 7 has already started');
    });

    it('reads a date given as text, as the Knex client returns it', () => {
      expect(
        staleReason(
          event,
          appointment(AppointmentStatus.PENDING, '2026-12-09T12:00:00.000Z'),
          now,
        ),
      ).toBe('appointment 7 has already started');
    });
  });

  describe(ContextOptions.COLLECT_FEEDBACK, () => {
    it.each([
      AppointmentStatus.FINISHED,
      AppointmentStatus.CONFIRMED,
      AppointmentStatus.PENDING,
    ])('applies to a %s appointment not rated yet', (status) => {
      expect(
        staleReason(
          ContextOptions.COLLECT_FEEDBACK,
          appointment(status, now),
          now,
          false,
        ),
      ).toBeUndefined();
    });

    it('is stale once the appointment was rated', () => {
      expect(
        staleReason(
          ContextOptions.COLLECT_FEEDBACK,
          appointment(AppointmentStatus.FINISHED),
          now,
          true,
        ),
      ).toBe('appointment 7 was already rated');
    });

    it('is stale for a cancelled appointment', () => {
      expect(
        staleReason(
          ContextOptions.COLLECT_FEEDBACK,
          appointment(AppointmentStatus.CANCELLED),
          now,
          false,
        ),
      ).toBe('appointment 7 is CANCELLED');
    });
  });

  it('lets any other event through', () => {
    expect(
      staleReason(
        ContextOptions.FAQ,
        appointment(AppointmentStatus.CANCELLED),
        now,
      ),
    ).toBeUndefined();
  });
});
