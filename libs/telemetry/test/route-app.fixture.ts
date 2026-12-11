import { Controller, Get, Module, Param } from '@nestjs/common';

@Controller('items')
class ItemsController {
  @Get(':id')
  find(@Param('id') id: string): { id: string } {
    return { id };
  }
}

/** A Nest app with one route, for startup.spec.ts */
@Module({ controllers: [ItemsController] })
export class RouteAppModule {}
