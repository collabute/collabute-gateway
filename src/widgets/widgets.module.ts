import { Module } from '@nestjs/common';
import { WidgetsController } from './widgets.controller';
import { ConfigModule } from '@/config/config.module';

@Module({
  imports: [ConfigModule],
  controllers: [WidgetsController],
})
export class WidgetsModule {}
