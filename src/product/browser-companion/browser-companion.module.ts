import { Module } from '@nestjs/common';
import { PermissionsModule } from '@/identity/permissions/permissions.module';
import { BrowserCompanionController } from './browser-companion.controller';
import { BrowserCompanionService } from './browser-companion.service';

@Module({
  imports: [PermissionsModule],
  controllers: [BrowserCompanionController],
  providers: [BrowserCompanionService],
  // The WebSocket proxy redeems Flow in Chrome socket tickets.
  exports: [BrowserCompanionService],
})
export class BrowserCompanionModule {}
