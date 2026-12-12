import type { PrismaService } from '@app/database/prisma.service';
import type {
  DeliveryUpdate,
  MessageDeliveryRepositoryInterface,
} from './message-delivery.repository.interface';

export class MessageDeliveryRepositoryPrisma implements MessageDeliveryRepositoryInterface {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * One statement, so two callbacks for the same message at the same time
   * cannot both win: the row is created, or replaced only by a status of
   * higher rank.
   */
  async record({
    sid,
    status,
    rank,
    errorCode,
  }: DeliveryUpdate): Promise<boolean> {
    const saved = await this.prisma.$executeRaw`
      INSERT INTO "MessageDelivery" (sid, status, rank, error_code, updated_at)
      VALUES (${sid}, ${status}, ${rank}, ${errorCode ?? null}, now())
      ON CONFLICT (sid) DO UPDATE
      SET status = EXCLUDED.status,
          rank = EXCLUDED.rank,
          error_code = EXCLUDED.error_code,
          updated_at = EXCLUDED.updated_at
      WHERE "MessageDelivery".rank < EXCLUDED.rank`;
    return saved > 0;
  }
}
