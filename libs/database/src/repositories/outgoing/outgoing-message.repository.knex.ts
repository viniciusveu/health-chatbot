import type {
  EnqueueOutcome,
  MessageToSend,
  OutgoingMessageRepositoryInterface,
} from './outgoing-message.repository.interface';

export const SEND_GATE_NEEDS_PRISMA =
  'The send gate needs DB_TYPE=prisma (Postgres).';

/** The send gate queries Postgres directly; see the Prisma repository. */
export class OutgoingMessageRepositoryKnex implements OutgoingMessageRepositoryInterface {
  enqueue(): Promise<EnqueueOutcome> {
    return Promise.reject(new Error(SEND_GATE_NEEDS_PRISMA));
  }

  nextToSend(): Promise<MessageToSend[]> {
    return Promise.reject(new Error(SEND_GATE_NEEDS_PRISMA));
  }

  remove(): Promise<void> {
    return Promise.reject(new Error(SEND_GATE_NEEDS_PRISMA));
  }
}
