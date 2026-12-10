import {
  BadRequestException,
  Body,
  Controller,
  Headers,
  HttpCode,
  HttpStatus,
  Post,
  UseGuards,
} from '@nestjs/common';
import {
  type EmitEventResult,
  EventWorkerService,
} from './event-worker.service';
import { EventDataDto } from '@app/shared/dtos';
import { JwtAuthGuard } from '@app/auth';

const MAX_IDEMPOTENCY_KEY_LENGTH = 200;

@Controller('events')
export class EventWorkerController {
  constructor(private readonly eventWorkerService: EventWorkerService) {}

  /**
   * Accepts an event for asynchronous processing (202).
   * Send an `Idempotency-Key` header to make retries safe.
   */
  @Post('emit')
  @UseGuards(JwtAuthGuard)
  @HttpCode(HttpStatus.ACCEPTED)
  async emitEvent(
    @Body() data: EventDataDto,
    @Headers('idempotency-key') idempotencyKey?: string,
  ): Promise<EmitEventResult> {
    const key = idempotencyKey?.trim() || undefined;

    if (key && key.length > MAX_IDEMPOTENCY_KEY_LENGTH) {
      throw new BadRequestException(
        `Idempotency-Key must have at most ${MAX_IDEMPOTENCY_KEY_LENGTH} characters`,
      );
    }

    return this.eventWorkerService.emitEvent(data, key);
  }
}
