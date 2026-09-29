import { Module } from '@nestjs/common';
import { SessionExtractionService } from './services/session-extraction.service';
import { WorkOSSessionValidatorService } from './services/workos-session-validator.service';
import { SessionEnricherService } from './services/session-enricher.service';
import { SessionResolverService } from './services/session-resolver.service';
import { JITProvisioningService } from './services/jit-provisioning.service';
import { SESSION_VALIDATOR, SESSION_ENRICHER } from './interfaces/session-validator.interface';
import { DatabaseModule } from '@/database/database.module';
import { ConfigModule } from '@/core/config/config.module';
import { ResendModule } from '@/integrations/resend/resend.module';
import { CaptureSessionProvenanceService } from './services/capture-session-provenance.service';

@Module({
  imports: [ConfigModule, DatabaseModule, ResendModule],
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
