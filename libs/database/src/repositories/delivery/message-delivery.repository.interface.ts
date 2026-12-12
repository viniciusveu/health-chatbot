/** A delivery status reported by the provider for a message it sent */
export interface DeliveryUpdate {
  /** The provider's id for the message (MessageLog.sid) */
  sid: string;
  /** A DeliveryStatus */
  status: string;
  /** Its DELIVERY_STATUS_RANK: a status never replaces one of higher rank */
  rank: number;
  /** The provider's error code, for a message not delivered */
  errorCode?: string | null;
}

export interface MessageDeliveryRepositoryInterface {
  /**
   * Saves the status of message `sid`, unless a status of the same or a
   * higher rank is saved already. Says whether it saved it.
   */
  record(update: DeliveryUpdate): Promise<boolean>;
}
