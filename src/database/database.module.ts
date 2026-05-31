import { Global, Module } from '@nestjs/common';
import { DrizzleService } from './drizzle.service';
import { ConfigModule } from '@/core/config/config.module';

@Global()
@Module({
  imports: [ConfigModule],
  providers: [DrizzleService],
  exports: [DrizzleService],
})
export class DatabaseModule {}
