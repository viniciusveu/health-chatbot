/**
 * One notification of a HubSpot webhook batch.
 * https://developers.hubspot.com/docs/api-reference/latest/webhooks/guide
 */
export interface HubSpotWebhookEvent {
  eventId: number;
  subscriptionId: number;
  portalId: number;
  appId: number;
  occurredAt: number;
  subscriptionType: string;
  attemptNumber: number;
  objectId: number;
  changeSource?: string;
  propertyName?: string;
  propertyValue?: string;
}

export interface HubSpotWebhookResult {
  received: number;
  enqueued: number;
  duplicates: number;
  ignored: number;
}
