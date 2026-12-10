import {
  BadRequestException,
  Body,
  Controller,
  HttpCode,
  HttpStatus,
  Post,
  UseGuards,
} from '@nestjs/common';
import { HubSpotSignatureGuard } from './hubspot-signature.guard';
import { HubSpotWebhookService } from './hubspot-webhook.service';
import type {
  HubSpotWebhookEvent,
  HubSpotWebhookResult,
} from './hubspot-webhook-event';

@Controller('integrations/hubspot')
export class HubSpotWebhookController {
  constructor(private readonly hubSpotWebhookService: HubSpotWebhookService) {}

  @Post('webhook')
  @UseGuards(HubSpotSignatureGuard)
  @HttpCode(HttpStatus.OK)
  async receive(
    @Body() events: HubSpotWebhookEvent[],
  ): Promise<HubSpotWebhookResult> {
    if (!Array.isArray(events)) {
      throw new BadRequestException('Expected an array of HubSpot events');
    }

    return this.hubSpotWebhookService.handle(events);
  }
}
