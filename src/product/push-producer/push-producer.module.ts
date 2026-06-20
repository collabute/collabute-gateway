import { Module } from '@nestjs/common';
import { PushTokensModule } from '@/product/push-tokens/push-tokens.module';
import { PushProducerService } from './push-producer.service';
import { InternalPushController } from './internal-push.controller';

@Module({
  imports: [PushTokensModule],
  controllers: [InternalPushController],
  providers: [PushProducerService],
  exports: [PushProducerService],
})
export class PushProducerModule {}
