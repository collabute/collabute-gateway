import { Module } from '@nestjs/common';
import { InngestModule } from '@/jobs/inngest/inngest.module';
import { EmailService } from './email.service';

@Module({
  imports: [InngestModule],
  providers: [EmailService],
  exports: [EmailService],
})
export class EmailModule {}
