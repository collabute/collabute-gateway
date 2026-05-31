import { Module } from '@nestjs/common';
import { RedisModule } from '@/core/redis/redis.module';
import { IntegrationCodeService } from './integration-code.service';
import { IntegrationCodeController } from './integration-code.controller';

@Module({
  imports: [RedisModule],
  controllers: [IntegrationCodeController],
  providers: [IntegrationCodeService],
  exports: [IntegrationCodeService],
})
export class IntegrationCommonModule {}
