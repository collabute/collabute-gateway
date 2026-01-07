import { Module, forwardRef } from '@nestjs/common';
import { AuthController } from './auth.controller';
import { InternalAuthController } from './internal-auth.controller';
import { ConfigModule } from '@/config/config.module';
import { SessionModule } from '@/session/session.module';
import { GoogleModule } from '@/integrations/google/google.module';

@Module({
  imports: [ConfigModule, SessionModule, forwardRef(() => GoogleModule)],
  controllers: [AuthController, InternalAuthController],
})
export class AuthModule {}
