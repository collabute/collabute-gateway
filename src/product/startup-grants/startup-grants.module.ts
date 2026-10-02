import { Module } from '@nestjs/common';
import { StartupGrantsController } from './startup-grants.controller';
import { StartupGrantsService } from './startup-grants.service';

@Module({
  controllers: [StartupGrantsController],
  providers: [StartupGrantsService],
  exports: [StartupGrantsService],
})
export class StartupGrantsModule {}
