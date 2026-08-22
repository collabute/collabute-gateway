import { Module, forwardRef } from '@nestjs/common';
import { InngestModule } from '@/jobs/inngest/inngest.module';
import { EmailService } from './email.service';

@Module({
  imports: [forwardRef(() => InngestModule)],
  providers: [EmailService],
  exports: [EmailService],
})
export class EmailModule {}
