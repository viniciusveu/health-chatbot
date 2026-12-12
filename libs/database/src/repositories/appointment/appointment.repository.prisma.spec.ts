import { AppointmentRepositoryPrisma } from './appointment.repository.prisma';
import { PrismaService } from '@app/database/prisma.service';
import { AppointmentStatus } from '@app/shared/enums';

describe('AppointmentRepositoryPrisma', () => {
  it('records when the status changed, so a late event can tell it was answered since', async () => {
    const prisma = { appointment: { update: jest.fn().mockResolvedValue({}) } };
    const repository = new AppointmentRepositoryPrisma(
      prisma as unknown as PrismaService,
    );
    const before = Date.now();

    await repository.changeStatusById(3, AppointmentStatus.CONFIRMED);

    const [{ where, data }] = prisma.appointment.update.mock.calls[0];
    expect(where).toEqual({ id: 3 });
    expect(data.status).toBe(AppointmentStatus.CONFIRMED);
    expect(data.status_changed_at).toBeInstanceOf(Date);
    expect(data.status_changed_at.getTime()).toBeGreaterThanOrEqual(before);
  });
});
