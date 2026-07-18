import { Inject, Injectable, Logger } from '@nestjs/common';
import { and, eq, isNull } from 'drizzle-orm';
import { DrizzleService } from '@/database/drizzle.service';
import { meetingCaptureClientSessions } from '@/database/schema';
import {
  createCaptureClientSessionProvenance,
  hashCaptureClientSessionSid,
  resolveCaptureClientSessionProvenance,
  revokeCaptureClientSessionProvenance,
  rotateCaptureClientSessionProvenance,
  type CaptureClientSessionProvenanceContract,
} from '@/database/schema/meeting-capture.contracts';
import {
  SESSION_ENRICHER,
  SESSION_VALIDATOR,
  type ISessionEnricher,
  type ISessionValidator,
} from '../interfaces/session-validator.interface';
import type { CaptureSessionContext, RequestUser, VerifiedSessionMetadata } from '../types';

const LEGACY_CAPTURE_SESSION: CaptureSessionContext = {
  surface: 'LEGACY',
  clientSessionId: null,
  installationIdSha256: null,
  membershipId: null,
  version: null,
  expiresAt: null,
};

@Injectable()
export class CaptureSessionProvenanceService {
  private readonly logger = new Logger(CaptureSessionProvenanceService.name);

  constructor(
    private readonly drizzle: DrizzleService,
    @Inject(SESSION_VALIDATOR)
    private readonly sessionValidator: ISessionValidator,
    @Inject(SESSION_ENRICHER)
    private readonly sessionEnricher: ISessionEnricher,
  ) {}

  async establishFromVerifiedCallback(input: {
    accessToken: string;
    surface: 'WEB' | 'DESKTOP';
    installationIdSha256?: string;
  }): Promise<CaptureSessionContext> {
    const metadata = await this.sessionValidator.getVerifiedSessionMetadata(input.accessToken);
    const sessionUser = await this.sessionValidator.validateSession(input.accessToken);
    if (!metadata || !sessionUser) throw new Error('Verified callback session metadata is missing');
    const user = await this.sessionEnricher.enrichUser(sessionUser);
    if (!user?.membership || !user.activeOrganizationId) {
      throw new Error('Verified callback session has no authoritative membership');
    }
    // WorkOS `org_id` is the session's ambient/default organization, not an
    // explicit in-product workspace selection. SessionEnricher deliberately
    // resolves the canonical local membership (preferring the subscribed
    // workspace for multi-org users), so rejecting a different ambient org
    // would prevent a valid dashboard callback from establishing capture
    // provenance for the same authenticated user.

    const contract = createCaptureClientSessionProvenance({
      verifiedSid: metadata.sid,
      surface: input.surface,
      installationIdSha256: input.installationIdSha256,
      membership: {
        membershipId: user.membership.id,
        userId: user.id,
        organizationId: user.membership.organizationId,
      },
      issuedAt: metadata.issuedAt,
      expiresAt: metadata.expiresAt,
      now: new Date(),
    });

    const existing = await this.loadBySid(metadata.sid);
    if (existing) {
      this.assertSameBinding(existing, contract);
      try {
        await this.rotateVerifiedSid({
          currentVerifiedSid: metadata.sid,
          nextVerifiedSid: metadata.sid,
          nextExpiresAt: metadata.expiresAt,
          allowExpiredStableSidRefresh: true,
        });
      } catch (error) {
        // Readiness and policy load together in the dashboard. If both try to
        // renew the same SID, one CAS wins; the loser can safely accept the
        // winner only after the authoritative reload and binding checks below.
        if (
          !(error instanceof Error) ||
          error.message !== 'Capture session provenance rotation CAS was not confirmed'
        ) {
          throw error;
        }
      }
    } else {
      await this.drizzle.db
        .insert(meetingCaptureClientSessions)
        .values(contract)
        .onConflictDoNothing({ target: meetingCaptureClientSessions.sessionSidSha256 });
    }

    const authoritative = await this.loadBySid(metadata.sid);
    if (!authoritative) throw new Error('Capture session provenance was not persisted');
    const resolved = resolveCaptureClientSessionProvenance(authoritative, {
      verifiedSid: metadata.sid,
      membership: {
        membershipId: user.membership.id,
        userId: user.id,
        organizationId: user.membership.organizationId,
      },
      now: new Date(),
    });
    this.assertSameBinding(authoritative, contract);
    if (resolved.surface !== input.surface)
      throw new Error('Capture session provenance cannot be rebound');
    return this.toContext(authoritative);
  }

  async resolveForUser(
    metadata: VerifiedSessionMetadata | undefined,
    user: RequestUser,
  ): Promise<CaptureSessionContext> {
    if (!metadata || !user.membership || !user.activeOrganizationId) {
      return { ...LEGACY_CAPTURE_SESSION };
    }
    const row = await this.loadBySid(metadata.sid);
    if (!row) return { ...LEGACY_CAPTURE_SESSION };
    try {
      resolveCaptureClientSessionProvenance(row, {
        verifiedSid: metadata.sid,
        membership: {
          membershipId: user.membership.id,
          userId: user.id,
          organizationId: user.activeOrganizationId,
        },
        now: new Date(),
      });
      return this.toContext(row);
    } catch {
      this.logger.warn(
        'Capture provenance rejected due to expiry, revocation, or binding mismatch',
      );
      return { ...LEGACY_CAPTURE_SESSION };
    }
  }

  async revokeByVerifiedSid(verifiedSid: string): Promise<void> {
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const current = await this.loadBySid(verifiedSid);
      if (!current || current.revokedAt) return;
      const next = revokeCaptureClientSessionProvenance(current, {
        expectedVersion: current.version,
        verifiedSid,
        now: new Date(),
      });
      const updated = await this.drizzle.db
        .update(meetingCaptureClientSessions)
        .set({ revokedAt: next.revokedAt, version: next.version, updatedAt: new Date() })
        .where(
          and(
            eq(meetingCaptureClientSessions.id, current.id),
            eq(meetingCaptureClientSessions.sessionSidSha256, current.sessionSidSha256),
            eq(meetingCaptureClientSessions.version, current.version),
            isNull(meetingCaptureClientSessions.revokedAt),
          ),
        )
        .returning({ id: meetingCaptureClientSessions.id });
      if (updated.length === 1) return;
    }
    throw new Error('Capture session provenance revoke CAS was not confirmed');
  }

  async rotateVerifiedSid(input: {
    currentVerifiedSid: string;
    nextVerifiedSid: string;
    nextExpiresAt: Date;
    allowExpiredStableSidRefresh?: boolean;
  }): Promise<boolean> {
    if (input.currentVerifiedSid !== input.nextVerifiedSid) {
      throw new Error('Cross-SID capture provenance transfer is forbidden');
    }
    const current = await this.loadBySid(input.currentVerifiedSid);
    if (!current) return false;
    const next = rotateCaptureClientSessionProvenance(current, {
      expectedVersion: current.version,
      currentVerifiedSid: input.currentVerifiedSid,
      nextVerifiedSid: input.nextVerifiedSid,
      nextExpiresAt: input.nextExpiresAt,
      now: new Date(),
      allowExpiredStableSidRefresh: input.allowExpiredStableSidRefresh,
    });
    const updated = await this.drizzle.db
      .update(meetingCaptureClientSessions)
      .set({
        sessionSidSha256: next.sessionSidSha256,
        expiresAt: next.expiresAt,
        version: next.version,
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(meetingCaptureClientSessions.sessionSidSha256, current.sessionSidSha256),
          eq(meetingCaptureClientSessions.id, current.id),
          eq(meetingCaptureClientSessions.version, current.version),
          isNull(meetingCaptureClientSessions.revokedAt),
        ),
      )
      .returning({ id: meetingCaptureClientSessions.id });
    if (updated.length !== 1) {
      throw new Error('Capture session provenance rotation CAS was not confirmed');
    }
    return true;
  }

  async refreshVerifiedSession(accessToken: string): Promise<boolean> {
    const metadata = await this.sessionValidator.getVerifiedSessionMetadata(accessToken);
    if (!metadata) return false;
    return this.rotateVerifiedSid({
      currentVerifiedSid: metadata.sid,
      nextVerifiedSid: metadata.sid,
      nextExpiresAt: metadata.expiresAt,
      allowExpiredStableSidRefresh: true,
    });
  }

  async requiresTrustedContinuity(verifiedSid: string): Promise<boolean> {
    const current = await this.loadBySid(verifiedSid);
    return Boolean(current && current.surface !== 'LEGACY' && current.revokedAt === null);
  }

  private async loadBySid(
    verifiedSid: string,
  ): Promise<(CaptureClientSessionProvenanceContract & { id: string }) | null> {
    const [row] = await this.drizzle.db
      .select()
      .from(meetingCaptureClientSessions)
      .where(
        eq(meetingCaptureClientSessions.sessionSidSha256, hashCaptureClientSessionSid(verifiedSid)),
      )
      .limit(1);
    if (!row || row.surface === 'AUTOMATION') return null;
    return row as CaptureClientSessionProvenanceContract & { id: string };
  }

  private toContext(
    row: CaptureClientSessionProvenanceContract & { id: string },
  ): CaptureSessionContext {
    return {
      surface: row.surface,
      clientSessionId: row.id,
      installationIdSha256: row.installationIdSha256,
      membershipId: row.membershipId,
      version: row.version,
      expiresAt: row.expiresAt,
    };
  }

  private assertSameBinding(
    current: CaptureClientSessionProvenanceContract,
    requested: CaptureClientSessionProvenanceContract,
  ): void {
    if (
      current.surface !== requested.surface ||
      current.membershipIdSnapshot !== requested.membershipIdSnapshot ||
      current.userIdSnapshot !== requested.userIdSnapshot ||
      current.organizationIdSnapshot !== requested.organizationIdSnapshot ||
      (requested.surface === 'DESKTOP' &&
        current.installationIdSha256 !== requested.installationIdSha256)
    ) {
      throw new Error('Capture session provenance cannot be rebound');
    }
  }
}
