import { MessageDeliveryRepositoryPrisma } from './message-delivery.repository.prisma';
import { PrismaService } from '@app/database/prisma.service';

function buildRepository(affected: number) {
  const prisma = { $executeRaw: jest.fn().mockResolvedValue(affected) };
  return {
    prisma,
    repository: new MessageDeliveryRepositoryPrisma(
      prisma as unknown as PrismaService,
    ),
  };
}

const sqlOf = (call: unknown[]) =>
  (call[0] as TemplateStringsArray).join('?').replace(/\s+/g, ' ');

describe('MessageDeliveryRepositoryPrisma.record', () => {
  it('upserts by sid, replacing only a status of lower rank', async () => {
    const { prisma, repository } = buildRepository(1);

    await expect(
      repository.record({
        sid: 'SM1',
        status: 'delivered',
        rank: 2,
        errorCode: null,
      }),
    ).resolves.toBe(true);

    const call = prisma.$executeRaw.mock.calls[0];
    expect(sqlOf(call)).toContain('ON CONFLICT (sid) DO UPDATE');
    expect(sqlOf(call)).toContain(
      'WHERE "MessageDelivery".rank < EXCLUDED.rank',
    );
    expect(call.slice(1)).toEqual(['SM1', 'delivered', 2, null]);
  });

  it('says so when a status of the same or higher rank was already saved', async () => {
    const { repository } = buildRepository(0);

    await expect(
      repository.record({ sid: 'SM1', status: 'sent', rank: 1 }),
    ).resolves.toBe(false);
  });
});
