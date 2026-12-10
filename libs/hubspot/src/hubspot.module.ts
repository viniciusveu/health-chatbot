import { Module } from '@nestjs/common';
import { HubSpotClient } from './hubspot.client';

@Module({
  providers: [HubSpotClient],
  exports: [HubSpotClient],
})
export class HubSpotModule {}
