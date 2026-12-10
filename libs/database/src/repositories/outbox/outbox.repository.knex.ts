import type {
  OutboxRepositoryInterface,
  RelayBatchResult,
} from './outbox.repository.interface';

/** The outbox and its relay need DB_TYPE=prisma (see the README). */
export const OUTBOX_NEEDS_PRISMA =
  'The transactional outbox is implemented for DB_TYPE=prisma only.';

export class OutboxRepositoryKnex implements OutboxRepositoryInterface {
  relayBatch(): Promise<RelayBatchResult> {
    return Promise.reject(new Error(OUTBOX_NEEDS_PRISMA));
  }

  deletePublishedBefore(): Promise<number> {
    return Promise.reject(new Error(OUTBOX_NEEDS_PRISMA));
  }
}
