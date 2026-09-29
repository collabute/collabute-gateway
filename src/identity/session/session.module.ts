import { Module, forwardRef } from '@nestjs/common';
import { SessionExtractionService } from './services/session-extraction.service';
import { WorkOSSessionValidatorService } from './services/workos-session-validator.service';
import { SessionEnricherService } from './services/session-enricher.service';
import { SessionResolverService } from './services/session-resolver.service';
import { JITProvisioningService } from './services/jit-provisioning.service';
import { SESSION_VALIDATOR, SESSION_ENRICHER } from './interfaces/session-validator.interface';
import { DatabaseModule } from '@/database/database.module';
import { ConfigModule } from '@/core/config/config.module';
import { EmailModule } from '@/core/email/email.module';
import { ResendModule } from '@/integrations/resend/resend.module';
import { CaptureSessionProvenanceService } from './services/capture-session-provenance.service';

@Module({
  // EmailModule → InngestModule → GranolaModule → SessionModule.
  imports: [ConfigModule, DatabaseModule, ResendModule, forwardRef(() => EmailModule)],
  providers: [
    SessionExtractionService,
    JITProvisioningService,
    WorkOSSessionValidatorService,
    {
      provide: SESSION_VALIDATOR,
      useExisting: WorkOSSessionValidatorService,
    },
    {
      provide: SESSION_ENRICHER,
      useClass: SessionEnricherService,
    },
    SessionResolverService,
    CaptureSessionProvenanceService,
  ],
  exports: [
    SessionExtractionService,
    WorkOSSessionValidatorService,
    SESSION_VALIDATOR,
    SESSION_ENRICHER,
    SessionResolverService,
    CaptureSessionProvenanceService,
    JITProvisioningService,
  ],
})
export class SessionModule {}
