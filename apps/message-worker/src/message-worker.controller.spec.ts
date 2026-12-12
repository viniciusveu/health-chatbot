import { Test, TestingModule } from '@nestjs/testing';
import { MessageWorkerController } from './message-worker.controller';
import { MessageWorkerService } from './message-worker.service';
import { MessageDataDto, type ReceivedMessageDto } from '@app/shared/dtos';
import { TwilioSignatureGuard } from './guards/twilio-signature.guard';
import { DeliveryStatusService } from './delivery-status.service';
import { SendGate } from './send-gate';
import { Logger } from '@nestjs/common';
import type { RmqContext } from '@nestjs/microservices';

// Create a mock implementation for the MessageWorkerService
const mockMessageWorkerService = {
  sendMessage: jest.fn(),
  receiveMessage: jest.fn(),
};
const mockSendGate = { enqueue: jest.fn(), nudge: jest.fn() };

/** A delivery's context, with the channel that settles it */
function delivery() {
  const channel = {
    ack: jest.fn(),
    nack: jest.fn(),
    assertQueue: jest.fn().mockResolvedValue({}),
    sendToQueue: jest.fn((_q, _c, _o, confirmed) => confirmed(null)),
  };
  const context = {
    getMessage: () => ({
      fields: { deliveryTag: 1 },
      content: Buffer.from('{}'),
      properties: { headers: {} },
    }),
    getChannelRef: () => channel,
  } as unknown as RmqContext;
  return { context, channel };
}

describe('MessageWorkerController', () => {
  let controller: MessageWorkerController;

  beforeEach(async () => {
    // Reset mocks before each test to ensure isolation
    jest.clearAllMocks();
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => {});
    mockSendGate.enqueue.mockResolvedValue('queued');

    const module: TestingModule = await Test.createTestingModule({
      controllers: [MessageWorkerController],
      providers: [
        // Provide the mock service instead of the real one
        {
          provide: MessageWorkerService,
          useValue: mockMessageWorkerService,
        },
        { provide: SendGate, useValue: mockSendGate },
        { provide: DeliveryStatusService, useValue: { record: jest.fn() } },
      ],
    })
      .overrideGuard(TwilioSignatureGuard)
      .useValue({ canActivate: () => true })
      .compile();

    controller = module.get<MessageWorkerController>(MessageWorkerController);
  });

  it('should be defined', () => {
    expect(controller).toBeDefined();
  });

  // ==========================================================================
  // Tests for sendMessage (EventPattern)
  // ==========================================================================
  describe('sendMessage (EventPattern)', () => {
    const testData: MessageDataDto = {
      contact: '+1112223333',
      message: 'Test message via event',
      eventId: 456,
    };

    it('queues the message for the send gate, then acks it', async () => {
      const { context, channel } = delivery();

      await controller.sendMessage(testData, context);

      expect(mockSendGate.enqueue).toHaveBeenCalledWith({
        eventId: 456,
        contact: '+1112223333',
        message: 'Test message via event',
      });
      // The gate sends it in its turn, not the consumer.
      expect(mockMessageWorkerService.sendMessage).not.toHaveBeenCalled();
      expect(channel.ack).toHaveBeenCalledTimes(1);
      expect(channel.nack).not.toHaveBeenCalled();
    });

    it.each(['duplicate', 'done'])(
      'acks and drops a copy of a message already %s',
      async (outcome) => {
        mockSendGate.enqueue.mockResolvedValue(outcome);
        const { context, channel } = delivery();

        await controller.sendMessage(testData, context);

        expect(channel.ack).toHaveBeenCalledTimes(1);
        expect(channel.nack).not.toHaveBeenCalled();
      },
    );

    it('dead-letters a message whose event has no log row', async () => {
      mockSendGate.enqueue.mockResolvedValue('missing');
      const { context, channel } = delivery();

      await controller.sendMessage(testData, context);

      expect(channel.nack).toHaveBeenCalledWith(
        expect.anything(),
        false,
        false,
      );
    });

    it('dead-letters a message without a valid eventId, without queueing it', async () => {
      const { context, channel } = delivery();

      await controller.sendMessage(
        { ...testData, eventId: undefined },
        context,
      );

      expect(mockSendGate.enqueue).not.toHaveBeenCalled();
      expect(channel.nack).toHaveBeenCalledWith(
        expect.anything(),
        false,
        false,
      );
    });

    it.each([
      ['contact', { contact: undefined }],
      ['empty contact', { contact: '' }],
      ['text', { message: undefined }],
    ])(
      'dead-letters a message without a %s, without queueing it',
      async (_missing, change) => {
        const { context, channel } = delivery();

        await controller.sendMessage(
          { ...testData, ...change } as MessageDataDto,
          context,
        );

        expect(mockSendGate.enqueue).not.toHaveBeenCalled();
        expect(channel.nack).toHaveBeenCalledWith(
          expect.anything(),
          false,
          false,
        );
      },
    );

    it('leaves a delivery whose queueing threw to Nest, which dead-letters it', async () => {
      // nackOnInternalError: settling it here too would close the channel.
      const databaseError = new Error('database down');
      mockSendGate.enqueue.mockRejectedValueOnce(databaseError);
      const { context, channel } = delivery();

      await expect(controller.sendMessage(testData, context)).rejects.toThrow(
        databaseError,
      );
      expect(channel.ack).not.toHaveBeenCalled();
      expect(channel.nack).not.toHaveBeenCalled();
    });
  });

  // ==========================================================================
  // Tests for receiveMessage (POST /webhook)
  // ==========================================================================
  describe('receiveMessage (POST /webhook)', () => {
    it('should call messageWorkerService.receiveMessage with From, Body and MessageSid from the DTO', async () => {
      // Arrange
      const testBody: ReceivedMessageDto = {
        From: 'whatsapp:+9998887777',
        Body: 'Hello from webhook',
        MessageSid: 'SM00000000000000000000000000000001',
        // Add other potential fields from ReceivedMessageDto if they exist,
        // even if not used by this specific controller method, for completeness.
        eventId: 458,
      };

      // Act: Call the controller method simulating a POST request
      await controller.receiveMessage(testBody);

      // Assert: Verify the service method was called with extracted data
      expect(mockMessageWorkerService.receiveMessage).toHaveBeenCalledTimes(1);
      expect(mockMessageWorkerService.receiveMessage).toHaveBeenCalledWith(
        testBody.From,
        testBody.Body,
        testBody.MessageSid,
      );
    });

    it('should handle potential errors from service.receiveMessage gracefully (controller returns void)', async () => {
      // Arrange
      const testBody: ReceivedMessageDto = {
        From: 'whatsapp:+9998886666',
        Body: 'Webhook message causing error',
        eventId: 458,
      };
      const serviceError = new Error('Service failed to receive');
      // Make the mocked service method throw an error
      mockMessageWorkerService.receiveMessage.mockRejectedValueOnce(
        serviceError,
      );

      // Act & Assert: Expect the controller method to propagate the error
      await expect(controller.receiveMessage(testBody)).rejects.toThrow(
        serviceError,
      );

      // Verify the service method was still called
      expect(mockMessageWorkerService.receiveMessage).toHaveBeenCalledTimes(1);
      expect(mockMessageWorkerService.receiveMessage).toHaveBeenCalledWith(
        testBody.From,
        testBody.Body,
        undefined,
      );
    });
  });
});
