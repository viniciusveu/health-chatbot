import { Body, Controller, Post, UseGuards } from '@nestjs/common';
import { MessageWorkerService } from './message-worker.service';
import { EventPattern } from '@nestjs/microservices';
import { InternalContextOptions } from '@app/shared/enums';
import { MessageDataDto, type ReceivedMessageDto } from '@app/shared/dtos';
import { TwilioSignatureGuard } from './guards/twilio-signature.guard';

@Controller('messages')
export class MessageWorkerController {
  constructor(private readonly messageWorkerService: MessageWorkerService) {}

  @EventPattern(InternalContextOptions.SEND_MESSAGE)
  async sendMessage(data: MessageDataDto): Promise<void> {
    await this.messageWorkerService.sendMessage(data);
  }

  @Post('webhook')
  @UseGuards(TwilioSignatureGuard)
  async receiveMessage(@Body() data: ReceivedMessageDto): Promise<void> {
    await this.messageWorkerService.receiveMessage(
      data.From,
      data.Body,
      data.MessageSid,
    );
  }
}
