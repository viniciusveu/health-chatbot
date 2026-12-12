import { INestApplication } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { getExpectedTwilioSignature } from 'twilio';
import { MessageWorkerController } from './message-worker.controller';
import { MessageWorkerService } from './message-worker.service';
import { SendGate } from './send-gate';
import { DeliveryStatusService } from './delivery-status.service';
import { DeliveryStatus } from '@app/shared/enums';

const AUTH_TOKEN = 'test-auth-token';
const HOST = 'chatbot.test';
const WEBHOOK_URL = `http://${HOST}/messages/webhook`;
const PARAMS = {
  From: 'whatsapp:+5511999999999',
  Body: 'sim',
  MessageSid: 'SM00000000000000000000000000000001',
};

/**
 * Boots the real HTTP stack (body parser + guard) to make sure the
 * form-encoded payload Twilio sends is validated end to end.
 */
describe('POST /messages/webhook (Twilio signature)', () => {
  let app: INestApplication;
  const mockService = { sendMessage: jest.fn(), receiveMessage: jest.fn() };
  const mockDeliveryStatus = { record: jest.fn() };
  const mockSendGate = { enqueue: jest.fn(), nudge: jest.fn() };

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({
          ignoreEnvFile: true,
          load: [() => ({ TWILIO_AUTH_TOKEN: AUTH_TOKEN })],
        }),
      ],
      controllers: [MessageWorkerController],
      providers: [
        { provide: MessageWorkerService, useValue: mockService },
        // Used by the RabbitMQ handler only.
        { provide: SendGate, useValue: mockSendGate },
        { provide: DeliveryStatusService, useValue: mockDeliveryStatus },
      ],
    }).compile();

    app = moduleRef.createNestApplication({ logger: false });
    await app.init();
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(() => jest.clearAllMocks());

  it('accepts a message signed by Twilio', async () => {
    const signature = getExpectedTwilioSignature(
      AUTH_TOKEN,
      WEBHOOK_URL,
      PARAMS,
    );

    await request(app.getHttpServer())
      .post('/messages/webhook')
      .set('Host', HOST)
      .set('X-Twilio-Signature', signature)
      .type('form')
      .send(PARAMS)
      .expect(201);

    expect(mockService.receiveMessage).toHaveBeenCalledWith(
      PARAMS.From,
      PARAMS.Body,
      PARAMS.MessageSid,
    );
  });

  it('returns 403 and ignores a message without signature', async () => {
    await request(app.getHttpServer())
      .post('/messages/webhook')
      .set('Host', HOST)
      .type('form')
      .send(PARAMS)
      .expect(403);

    expect(mockService.receiveMessage).not.toHaveBeenCalled();
  });

  it('returns 403 and ignores a forged message', async () => {
    const forged = getExpectedTwilioSignature(
      'attacker-token',
      WEBHOOK_URL,
      PARAMS,
    );

    await request(app.getHttpServer())
      .post('/messages/webhook')
      .set('Host', HOST)
      .set('X-Twilio-Signature', forged)
      .type('form')
      .send(PARAMS)
      .expect(403);

    expect(mockService.receiveMessage).not.toHaveBeenCalled();
  });
});

describe('POST /messages/status (Twilio status callback)', () => {
  const STATUS_URL = 'https://chatbot.example.com/messages/status';
  const CALLBACK = {
    MessageSid: 'SM00000000000000000000000000000002',
    MessageStatus: 'undelivered',
    ErrorCode: '63016',
    AccountSid: 'AC00000000000000000000000000000000',
  };
  let app: INestApplication;
  const mockDeliveryStatus = { record: jest.fn() };
  const mockSendGate = { enqueue: jest.fn(), nudge: jest.fn() };

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({
          ignoreEnvFile: true,
          load: [
            () => ({
              TWILIO_AUTH_TOKEN: AUTH_TOKEN,
              TWILIO_WEBHOOK_URL: WEBHOOK_URL,
              TWILIO_STATUS_CALLBACK_URL: STATUS_URL,
            }),
          ],
        }),
      ],
      controllers: [MessageWorkerController],
      providers: [
        { provide: MessageWorkerService, useValue: {} },
        { provide: SendGate, useValue: mockSendGate },
        { provide: DeliveryStatusService, useValue: mockDeliveryStatus },
      ],
    }).compile();

    app = moduleRef.createNestApplication({ logger: false });
    await app.init();
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(() => jest.clearAllMocks());

  const post = (params: Record<string, string>, url = STATUS_URL) =>
    request(app.getHttpServer())
      .post('/messages/status')
      .set('Host', HOST)
      .set(
        'X-Twilio-Signature',
        getExpectedTwilioSignature(AUTH_TOKEN, url, params),
      )
      .type('form')
      .send(params);

  it('records the status Twilio signed over the status URL, and lets the next message go', async () => {
    mockDeliveryStatus.record.mockResolvedValueOnce(true);

    await post(CALLBACK).expect(201);

    expect(mockDeliveryStatus.record).toHaveBeenCalledWith(
      CALLBACK.MessageSid,
      DeliveryStatus.UNDELIVERED,
      '63016',
    );
    expect(mockSendGate.nudge).toHaveBeenCalledTimes(1);
  });

  it('does not nudge the send gate for a status that changed nothing', async () => {
    mockDeliveryStatus.record.mockResolvedValueOnce(false);

    await post({ ...CALLBACK, MessageStatus: 'sent' }).expect(201);

    expect(mockSendGate.nudge).not.toHaveBeenCalled();
  });

  it('rejects a callback signed over the webhook URL', async () => {
    await post(CALLBACK, WEBHOOK_URL).expect(403);

    expect(mockDeliveryStatus.record).not.toHaveBeenCalled();
  });

  it('acknowledges a status from before the send without recording it', async () => {
    await post({ ...CALLBACK, MessageStatus: 'queued' }).expect(201);

    expect(mockDeliveryStatus.record).not.toHaveBeenCalled();
  });
});
