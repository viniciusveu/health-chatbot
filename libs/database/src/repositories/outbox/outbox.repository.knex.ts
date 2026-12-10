import type {
  OutboxRepositoryInterface,
  PendingOutboxMessage,
} from './outbox.repository.interface';

/** The outbox and its relay need DB_TYPE=prisma (see the README). */
export const OUTBOX_NEEDS_PRISMA =
  'The transactional outbox is implemented for DB_TYPE=prisma only.';

const unsupported = () => Promise.reject(new Error(OUTBOX_NEEDS_PRISMA));

export class OutboxRepositoryKnex implements OutboxRepositoryInterface {
  claimDue(): Promise<PendingOutboxMessage[]> {
    return unsupported();
  }

  markPublished(): Promise<void> {
    return unsupported();
  }

  markFailed(): Promise<Date | undefined> {
    return unsupported();
  }

  release(): Promise<void> {
    return unsupported();
  }

  deletePublishedOlderThan(): Promise<number> {
    return unsupported();
  }
}
