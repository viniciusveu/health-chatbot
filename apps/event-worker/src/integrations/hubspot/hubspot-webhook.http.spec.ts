import { INestApplication } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { computeHubSpotSignatureV3 } from './hubspot-signature.guard';
import { HubSpotWebhookController } from './hubspot-webhook.controller';
import { HubSpotWebhookService } from './hubspot-webhook.service';

const SECRET = 'hubspot-client-secret';
const HOST = 'chatbot.test';
const PATH = '/integrations/hubspot/webhook';
const BODY = JSON.stringify([
  {
    eventId: 1001,
    portalId: 555,
    subscriptionType: 'deal.propertyChange',
    objectId: 10,
    propertyName: 'dealstage',
    propertyValue: 'closedwon',
  },
]);

/**
 * Boots the real HTTP stack with rawBody enabled, the way main.ts does, to
 * prove the signature is checked against the exact bytes HubSpot sent.
 */
describe('POST /integrations/hubspot/webhook', () => {
  let app: INestApplication;
  const service = {
    handle: jest.fn().mockResolvedValue({
      received: 1,
      enqueued: 1,
      duplicates: 0,
      ignored: 0,
    }),
  };

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({
          ignoreEnvFile: true,
          load: [() => ({ HUBSPOT_CLIENT_SECRET: SECRET })],
        }),
      ],
      controllers: [HubSpotWebhookController],
      providers: [{ provide: HubSpotWebhookService, useValue: service }],
    }).compile();

    app = moduleRef.createNestApplication({ rawBody: true, logger: false });
    await app.init();
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(() => jest.clearAllMocks());

  function post(body: string, signature: string, timestamp: string) {
    return request(app.getHttpServer())
      .post(PATH)
      .set('Host', HOST)
      .set('Content-Type', 'application/json')
      .set('X-HubSpot-Signature-v3', signature)
      .set('X-HubSpot-Request-Timestamp', timestamp)
      .send(body);
  }

  it('accepts a signed notification and returns the processing summary', async () => {
    const timestamp = String(Date.now());
    const signature = computeHubSpotSignatureV3(
      SECRET,
      'POST',
      `http://${HOST}${PATH}`,
      BODY,
      timestamp,
    );

    const response = await post(BODY, signature, timestamp).expect(200);

    expect(response.body).toEqual({
      received: 1,
      enqueued: 1,
      duplicates: 0,
      ignored: 0,
    });
    expect(service.handle).toHaveBeenCalledWith(JSON.parse(BODY));
  });

  it('returns 401 when the body differs from what was signed', async () => {
    const timestamp = String(Date.now());
    const signature = computeHubSpotSignatureV3(
      SECRET,
      'POST',
      `http://${HOST}${PATH}`,
      BODY,
      timestamp,
    );
    const reformatted = JSON.stringify(JSON.parse(BODY), null, 2);

    await post(reformatted, signature, timestamp).expect(401);
    expect(service.handle).not.toHaveBeenCalled();
  });
});
