import { Test, TestingModule } from '@nestjs/testing';
import { MessageWorkerService } from './message-worker.service';
import { LoggingService } from '@app/logging';
import { OutboxRelay } from '@app/outbox';
import type { OutboxFor } from '@app/database';
import { TwilioService } from './twilio.service';
import { MessageDataDto } from '@app/shared/dtos';
import { InternalContextOptions, QueuesEnum } from '@app/shared/enums';
import { Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

// Mock implementations for dependencies
const mockLoggingService = {
  messageSent: jest.fn(),
  messageReceived: jest.fn(),
  findByIdempotencyKey: jest.fn(),
  claimSend: jest.fn(),
};

const mockOutboxRelay = {
  nudge: jest.fn(),
};

/** What receiveMessage saved in the outbox with the message that got `id` */
const outboxFor = (id: number) => {
  const outbox: OutboxFor | undefined =
    mockLoggingService.messageReceived.mock.calls[0]?.[1];
  return outbox ? outbox(id) : [];
};

const mockTwilioService = {
  sendWhatsappMessage: jest.fn(),
};

const mockConfigService = {
  get: jest.fn(),
};

// Every way the service can log: Nest's static Logger and its own instance.
const LOG_METHODS = ['log', 'warn', 'error', 'debug', 'verbose'] as const;
const logSpies = LOG_METHODS.flatMap((method) => [
  jest.spyOn(Logger, method).mockImplementation(() => {}),
  jest.spyOn(Logger.prototype, method).mockImplementation(() => {}),
]);
/** Everything logged in the current test, as one string. */
const loggedText = () =>
  logSpies.map((spy) => JSON.stringify(spy.mock.calls)).join('\n');

describe('MessageWorkerService', () => {
  let service: MessageWorkerService;

  beforeEach(async () => {
    // Reset mocks before each test
    jest.clearAllMocks();
    mockLoggingService.claimSend.mockResolvedValue(true);

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        MessageWorkerService,
        { provide: LoggingService, useValue: mockLoggingService },
        { provide: OutboxRelay, useValue: mockOutboxRelay },
        { provide: TwilioService, useValue: mockTwilioService },
        { provide: ConfigService, useValue: mockConfigService },
      ],
    }).compile();

    service = module.get<MessageWorkerService>(MessageWorkerService);
  });

  it('should be defined', () => {
    expect(service).toBeDefined();
  });

  // ==========================================================================
  // Tests for sendMessage
  // ==========================================================================
  describe('sendMessage', () => {
    const testData: MessageDataDto = {
      contact: '+15551234567',
      message: 'Hello there!',
      eventId: 123,
    };
    const mockSid = 'SMxxxxxxxxxxxxxxxxxxxxxxxxxxxxx';

    it('should call TwilioService.sendWhatsappMessage and LoggingService.messageSent on success', async () => {
      // Arrange
      mockTwilioService.sendWhatsappMessage.mockResolvedValueOnce(mockSid);
      mockLoggingService.messageSent.mockResolvedValueOnce(undefined); // Simulates successful logging
      mockConfigService.get.mockReturnValueOnce('dev');

      // Act
      await service.sendMessage(testData);

      // Assert
      expect(mockTwilioService.sendWhatsappMessage).toHaveBeenCalledTimes(1);
      expect(mockTwilioService.sendWhatsappMessage).toHaveBeenCalledWith(
        testData.contact,
        testData.message,
      );
      expect(mockLoggingService.messageSent).toHaveBeenCalledTimes(1);
      expect(mockLoggingService.messageSent).toHaveBeenCalledWith({
        id: testData.eventId,
        sid: mockSid,
      });
      expect(Logger.prototype.error).not.toHaveBeenCalled(); // Ensure no error was logged
    });

    it('should call LoggingService.messageSent with error if TwilioService fails', async () => {
      // Arrange
      const twilioError = new Error(
        `The 'To' number ${testData.contact} is not a valid phone number.`,
      );
      mockTwilioService.sendWhatsappMessage.mockRejectedValueOnce(twilioError);
      mockLoggingService.messageSent.mockResolvedValueOnce(undefined); // Logging the error succeeds

      // Act
      await service.sendMessage(testData);

      // Assert
      expect(mockTwilioService.sendWhatsappMessage).toHaveBeenCalledTimes(1);
      expect(mockTwilioService.sendWhatsappMessage).toHaveBeenCalledWith(
        testData.contact,
        testData.message,
      );
      expect(mockLoggingService.messageSent).toHaveBeenCalledTimes(1);
      expect(mockLoggingService.messageSent).toHaveBeenCalledWith({
        id: testData.eventId,
        msgError: `${twilioError}`, // Error is stringified
      });
      // The event id and error class only: Twilio's messages can quote the number.
      expect(Logger.prototype.error).toHaveBeenCalledWith(
        'Event 123: send failed (Error)',
        expect.stringContaining('at '),
      );
      expect(loggedText()).not.toContain(testData.contact);
      expect(loggedText()).not.toContain(testData.message);
    });

    it('claims the send first, so a second copy of the message is skipped', async () => {
      mockLoggingService.claimSend.mockResolvedValueOnce(false);

      await service.sendMessage(testData);

      expect(mockLoggingService.claimSend).toHaveBeenCalledWith(123);
      expect(mockTwilioService.sendWhatsappMessage).not.toHaveBeenCalled();
      expect(mockLoggingService.messageSent).not.toHaveBeenCalled();
      expect(loggedText()).toContain(
        'Event 123 was already sent, copy skipped',
      );
    });

    it('skips a message without a valid eventId, without claiming anything', async () => {
      await service.sendMessage({ ...testData, eventId: undefined });

      expect(mockLoggingService.claimSend).not.toHaveBeenCalled();
      expect(mockTwilioService.sendWhatsappMessage).not.toHaveBeenCalled();
    });

    it('does not record a sent message as failed when only the MessageLog update fails', async () => {
      // Arrange
      const loggingError = new Error('Logging DB Error');
      mockTwilioService.sendWhatsappMessage.mockResolvedValueOnce(mockSid);
      mockLoggingService.messageSent.mockRejectedValueOnce(loggingError);

      // Act
      await service.sendMessage(testData);

      // Assert
      expect(mockTwilioService.sendWhatsappMessage).toHaveBeenCalledTimes(1);
      // One attempt to record the sid; no "send failed" written over it.
      expect(mockLoggingService.messageSent).toHaveBeenCalledTimes(1);
      expect(mockLoggingService.messageSent).toHaveBeenCalledWith({
        id: testData.eventId,
        sid: mockSid,
      });
      expect(Logger.prototype.error).toHaveBeenCalledWith(
        `Event 123: sent as ${mockSid}, but MessageLog was not updated (Error)`,
        expect.stringContaining('at '),
      );
      expect(loggedText()).not.toContain('send failed');
    });
  });

  // ==========================================================================
  // Tests for receiveMessage
  // ==========================================================================
  describe('receiveMessage', () => {
    const testFrom = 'whatsapp:+15559876543';
    const testBody = 'Incoming message';
    const mockEventId = 456;

    it('should log receipt, get eventId, and emit to queue on success', async () => {
      // Arrange
      mockLoggingService.messageReceived.mockResolvedValueOnce(mockEventId);

      // Act
      await service.receiveMessage(testFrom, testBody);

      // Assert
      // Neither the number nor the text reaches the logs.
      expect(Logger.log).toHaveBeenCalledWith(
        'Received Twilio message (no MessageSid)',
      );
      expect(loggedText()).not.toContain(testFrom);
      expect(loggedText()).not.toContain(testBody);
      expect(mockLoggingService.messageReceived).toHaveBeenCalledTimes(1);
      expect(mockLoggingService.messageReceived).toHaveBeenCalledWith(
        {
          from: testFrom,
          body: testBody,
        },
        expect.any(Function),
      );
      // Saved with its event for chatbot-core in one transaction (outbox)
      expect(outboxFor(mockEventId)).toEqual([
        {
          queue: QueuesEnum.CHATBOT,
          pattern: InternalContextOptions.MESSAGE_RECEIVED,
          payload: { eventId: mockEventId, From: testFrom, Body: testBody },
        },
      ]);
      expect(mockOutboxRelay.nudge).toHaveBeenCalledTimes(1);
      expect(Logger.warn).not.toHaveBeenCalled();
    });

    it('should log warning and return early if From is missing', async () => {
      // Arrange
      const incompleteFrom = null;

      // Act
      await service.receiveMessage(incompleteFrom, testBody);

      // Assert
      expect(Logger.warn).toHaveBeenCalledWith(
        "Incomplete Twilio message received. Missing 'from' or 'body'.",
      );
      expect(mockLoggingService.messageReceived).not.toHaveBeenCalled();
      expect(mockOutboxRelay.nudge).not.toHaveBeenCalled();
    });

    it('should log warning and return early if Body is missing', async () => {
      // Arrange
      const incompleteBody = ''; // or null or undefined

      // Act
      await service.receiveMessage(testFrom, incompleteBody);

      // Assert
      expect(Logger.warn).toHaveBeenCalledWith(
        "Incomplete Twilio message received. Missing 'from' or 'body'.",
      );
      expect(mockLoggingService.messageReceived).not.toHaveBeenCalled();
      expect(mockOutboxRelay.nudge).not.toHaveBeenCalled();
    });

    it('should re-throw error if LoggingService.messageReceived fails', async () => {
      // Arrange
      const loggingError = new Error('Failed to log received message');
      mockLoggingService.messageReceived.mockRejectedValueOnce(loggingError);

      // Act & Assert
      await expect(service.receiveMessage(testFrom, testBody)).rejects.toThrow(
        loggingError,
      );
      expect(mockLoggingService.messageReceived).toHaveBeenCalledTimes(1);
      expect(mockLoggingService.messageReceived).toHaveBeenCalledWith(
        {
          from: testFrom,
          body: testBody,
        },
        expect.any(Function),
      );
      expect(mockOutboxRelay.nudge).not.toHaveBeenCalled();
      expect(Logger.warn).not.toHaveBeenCalled();
    });
  });

  // ==========================================================================
  // Deduplication of Twilio webhook retries
  // ==========================================================================
  describe('receiveMessage with MessageSid', () => {
    const from = 'whatsapp:+15559876543';
    const body = 'sim';
    const messageSid = 'SM00000000000000000000000000000001';

    it('should register the message with its MessageSid as idempotency key', async () => {
      mockLoggingService.findByIdempotencyKey.mockResolvedValueOnce(null);
      mockLoggingService.messageReceived.mockResolvedValueOnce(77);

      await service.receiveMessage(from, body, messageSid);

      expect(mockLoggingService.findByIdempotencyKey).toHaveBeenCalledWith(
        `twilio:${messageSid}`,
      );
      expect(mockLoggingService.messageReceived).toHaveBeenCalledWith(
        {
          from,
          body,
          idempotencyKey: `twilio:${messageSid}`,
        },
        expect.any(Function),
      );
      expect(outboxFor(77)[0].payload).toEqual({
        From: from,
        Body: body,
        eventId: 77,
      });
    });

    it('should ignore a message Twilio delivered before', async () => {
      mockLoggingService.findByIdempotencyKey.mockResolvedValueOnce({ id: 77 });

      await service.receiveMessage(from, body, messageSid);

      expect(mockLoggingService.messageReceived).not.toHaveBeenCalled();
      expect(mockOutboxRelay.nudge).not.toHaveBeenCalled();
      expect(Logger.warn).toHaveBeenCalledWith(
        `Ignoring duplicate Twilio message ${messageSid}`,
      );
    });

    it('should ignore a concurrent delivery that hit the unique constraint', async () => {
      mockLoggingService.findByIdempotencyKey
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce({ id: 77 });
      mockLoggingService.messageReceived.mockRejectedValueOnce(
        new Error('Unique constraint failed'),
      );

      await expect(
        service.receiveMessage(from, body, messageSid),
      ).resolves.toBeUndefined();
      expect(mockOutboxRelay.nudge).not.toHaveBeenCalled();
    });
  });
});
