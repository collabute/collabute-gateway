import {
  BadGatewayException,
  ForbiddenException,
  HttpException,
  Injectable,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import { and, desc, eq, gt, isNull } from 'drizzle-orm';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { ConfigService } from '@/core/config/config.service';
import { DrizzleService } from '@/database/drizzle.service';
import {
  browserCompanionInstallations,
  browserCompanionPairings,
  members,
} from '@/database/schema';
import { Permission, type RoleValue } from '@/identity/permissions/permissions.constants';
import { PermissionsService } from '@/identity/permissions/permissions.service';
import type { RequestUser } from '@/identity/session/types';
import {
  buildCaptureContextBinding,
  INTERNAL_CONTEXT_HEADER,
  INTERNAL_CONTEXT_TTL_MS,
  signInternalContext,
} from '@/edge/proxy/internal-context';
import type {
  BrowserCompanionCaptureInput,
  ExchangeBrowserCompanionPairingInput,
} from './browser-companion.types';

const PAIRING_TTL_MS = 10 * 60 * 1000;

type BrowserInstallation = typeof browserCompanionInstallations.$inferSelect;

interface BrowserCompanionMarketplaceConfig {
  installUrl: string;
  extensionId: string;
}

@Injectable()
export class BrowserCompanionService {
  constructor(
    private readonly drizzle: DrizzleService,
    private readonly config: ConfigService,
    private readonly permissions: PermissionsService,
  ) {}

  async getStatus(user: RequestUser) {
    const marketplace = this.getMarketplaceConfig();
    const { organizationId } = this.requireMember(user);
    const [installation] = await this.drizzle.db
      .select()
      .from(browserCompanionInstallations)
      .where(
        and(
          eq(browserCompanionInstallations.organizationId, organizationId),
          eq(browserCompanionInstallations.userId, user.id),
          isNull(browserCompanionInstallations.revokedAt),
        ),
      )
      .orderBy(
        desc(browserCompanionInstallations.pairedAt),
        desc(browserCompanionInstallations.createdAt),
      )
      .limit(1);
    return {
      connected: Boolean(installation?.credentialSha256 && installation?.pairedAt),
      installationId: installation?.credentialSha256 ? installation.id : null,
      extensionVersion: installation?.credentialSha256 ? installation.extensionVersion : null,
      lastSeenAt: installation?.credentialSha256 ? installation.lastSeenAt?.toISOString() ?? null : null,
      installUrl: marketplace?.installUrl ?? null,
      extensionId: marketplace?.extensionId ?? null,
    };
  }

  async createPairing(user: RequestUser) {
    const { organizationId, membershipId } = this.requireMember(user);
    this.requireTrustedWebSession(user);
    this.requireCapturePermission(user);
    const marketplace = this.getMarketplaceConfig();
    if (!marketplace) {
      throw new ServiceUnavailableException(
        'Browser Companion is not available until its Chrome Web Store listing is configured.',
      );
    }
    const now = new Date();
    const pairingCode = randomBytes(24).toString('base64url');
    const installationId = randomUUID().replaceAll('-', '');
    const [installation] = await this.drizzle.db.transaction(async (tx) => {
      // Replacement is deliberate: the dashboard only exposes one companion,
      // so no prior credential may remain live after a new pairing begins.
      await tx
        .update(browserCompanionInstallations)
        .set({ revokedAt: now, credentialSha256: null, updatedAt: now })
        .where(
          and(
            eq(browserCompanionInstallations.organizationId, organizationId),
            eq(browserCompanionInstallations.userId, user.id),
            isNull(browserCompanionInstallations.revokedAt),
          ),
        );
      return tx
        .insert(browserCompanionInstallations)
        .values({
          id: installationId,
          organizationId,
          userId: user.id,
          membershipId,
        })
        .returning();
    });

    try {
      // The dashboard is the consent screen. This receipt is bound to the
      // installation ID before its device credential is ever minted.
      await this.forwardToMeeting({
        installation,
        method: 'POST',
        path: '/meeting-capture/consent/accept',
        user,
        body: {},
        idempotencyKey: `browser-consent:${installation.id}`,
      });
    } catch (error) {
      await this.drizzle.db
        .update(browserCompanionInstallations)
        .set({ revokedAt: now, updatedAt: now })
        .where(eq(browserCompanionInstallations.id, installation.id));
      throw error;
    }

    const expiresAt = new Date(now.getTime() + PAIRING_TTL_MS);
    await this.drizzle.db.insert(browserCompanionPairings).values({
      installationId: installation.id,
      organizationId,
      userId: user.id,
      codeSha256: this.hash(pairingCode),
      expiresAt,
    });

    return {
      code: pairingCode,
      expiresAt: expiresAt.toISOString(),
      installUrl: marketplace.installUrl,
      extensionId: marketplace.extensionId,
      deepLink: `chrome-extension://${marketplace.extensionId}/pair.html?code=${pairingCode}`,
    };
  }

  private getMarketplaceConfig(): BrowserCompanionMarketplaceConfig | null {
    const installUrl = this.config.get('BROWSER_COMPANION_INSTALL_URL');
    const extensionId = this.config.get('BROWSER_COMPANION_EXTENSION_ID');
    if (!installUrl || !extensionId) return null;

    try {
      const parsed = new URL(installUrl);
      if (
        parsed.protocol !== 'https:' ||
        parsed.hostname !== 'chromewebstore.google.com' ||
        !parsed.pathname.startsWith('/detail/')
      ) {
        return null;
      }
    } catch {
      return null;
    }

    return { installUrl, extensionId };
  }

  async exchangePairing(input: ExchangeBrowserCompanionPairingInput) {
    const now = new Date();
    const credential = `cbc_${randomBytes(32).toString('base64url')}`;
    const credentialSha256 = this.hash(credential);
    const result = await this.drizzle.db.transaction(async (tx) => {
      const [pairing] = await tx
        .select()
        .from(browserCompanionPairings)
        .where(eq(browserCompanionPairings.codeSha256, this.hash(input.code)))
        .limit(1)
        .for('update');
      if (!pairing || pairing.consumedAt || pairing.expiresAt.getTime() <= now.getTime()) {
        throw new UnauthorizedException('This browser companion code is invalid or expired.');
      }
      const [consumed] = await tx
        .update(browserCompanionPairings)
        .set({ consumedAt: now })
        .where(
          and(
            eq(browserCompanionPairings.id, pairing.id),
            isNull(browserCompanionPairings.consumedAt),
            gt(browserCompanionPairings.expiresAt, now),
          ),
        )
        .returning({ id: browserCompanionPairings.id });
      if (!consumed) throw new UnauthorizedException('This browser companion code was already used.');
      const [installation] = await tx
        .update(browserCompanionInstallations)
        .set({
          credentialSha256,
          extensionVersion: input.extensionVersion,
          pairedAt: now,
          lastSeenAt: now,
          updatedAt: now,
        })
        .where(
          and(
            eq(browserCompanionInstallations.id, pairing.installationId),
            eq(browserCompanionInstallations.organizationId, pairing.organizationId),
            isNull(browserCompanionInstallations.revokedAt),
          ),
        )
        .returning();
      if (!installation) throw new UnauthorizedException('This browser companion is no longer available.');
      return installation;
    });
    return { credential, installationId: result.id };
  }

  async capture(credential: string, input: BrowserCompanionCaptureInput) {
    const installation = await this.requireInstallation(credential);
    const user = await this.resolveCurrentActor(installation);
    this.requireCapturePermission(user);
    const liveInstallation = await this.touchLiveInstallation(installation, credential);
    return this.forwardToMeeting({
      installation: liveInstallation,
      method: 'POST',
      path: '/meeting-capture/browser',
      user,
      body: { meetingUrl: input.meetingUrl },
      // A page refresh or content-script retry must stay within the same
      // durable command. The meeting URL itself never enters this key.
      idempotencyKey: `browser:${installation.id}:${input.eventId}`,
    });
  }

  async revoke(user: RequestUser, installationId: string) {
    const { organizationId } = this.requireMember(user);
    const [revoked] = await this.drizzle.db
      .update(browserCompanionInstallations)
      .set({ revokedAt: new Date(), credentialSha256: null, updatedAt: new Date() })
      .where(
        and(
          eq(browserCompanionInstallations.id, installationId),
          eq(browserCompanionInstallations.organizationId, organizationId),
          eq(browserCompanionInstallations.userId, user.id),
          isNull(browserCompanionInstallations.revokedAt),
        ),
      )
      .returning({ id: browserCompanionInstallations.id });
    if (!revoked) throw new ForbiddenException('Browser companion installation was not found.');
  }

  private async requireInstallation(credential: string): Promise<BrowserInstallation> {
    const [installation] = await this.drizzle.db
      .select()
      .from(browserCompanionInstallations)
      .where(
        and(
          eq(browserCompanionInstallations.credentialSha256, this.hash(credential)),
          isNull(browserCompanionInstallations.revokedAt),
        ),
      )
      .limit(1);
    if (!installation) throw new UnauthorizedException('Browser companion authentication failed.');
    return installation;
  }

  /**
   * Recheck liveness immediately before minting the signed internal context.
   * The credential-hash predicate prevents a request that began before a
   * concurrent disconnect from being forwarded after that disconnect wins.
   */
  private async touchLiveInstallation(
    installation: BrowserInstallation,
    credential: string,
  ): Promise<BrowserInstallation> {
    const now = new Date();
    const [liveInstallation] = await this.drizzle.db
      .update(browserCompanionInstallations)
      .set({ lastSeenAt: now, updatedAt: now })
      .where(
        and(
          eq(browserCompanionInstallations.id, installation.id),
          eq(browserCompanionInstallations.organizationId, installation.organizationId),
          eq(browserCompanionInstallations.credentialSha256, this.hash(credential)),
          isNull(browserCompanionInstallations.revokedAt),
        ),
      )
      .returning();
    if (!liveInstallation) {
      throw new UnauthorizedException('Browser companion authentication failed.');
    }
    return liveInstallation;
  }

  private async resolveCurrentActor(installation: BrowserInstallation): Promise<RequestUser> {
    const [membership] = await this.drizzle.db
      .select()
      .from(members)
      .where(
        and(
          eq(members.id, installation.membershipId),
          eq(members.organizationId, installation.organizationId),
          eq(members.userId, installation.userId),
        ),
      )
      .limit(1);
    if (!membership) throw new UnauthorizedException('Browser companion membership is no longer active.');
    const role = membership.role as RoleValue;
    return {
      id: installation.userId,
      email: '',
      name: null,
      image: null,
      emailVerified: null,
      createdAt: new Date(0),
      updatedAt: new Date(0),
      activeOrganizationId: installation.organizationId,
      membership: {
        id: membership.id,
        organizationId: membership.organizationId,
        userId: membership.userId,
        role: membership.role,
        createdAt: membership.createdAt,
      },
      permissions: this.permissions.getEffectivePermissions({
        userId: installation.userId,
        organizationId: installation.organizationId,
        role,
      }),
      session: {
        id: installation.id,
        userId: installation.userId,
        token: '',
        expiresAt: new Date(0),
        createdAt: new Date(0),
        updatedAt: new Date(0),
        ipAddress: null,
        userAgent: null,
        activeOrganizationId: installation.organizationId,
      },
      slackIdentity: null,
    };
  }

  private async forwardToMeeting(input: {
    installation: BrowserInstallation;
    method: 'POST';
    path: '/meeting-capture/consent/accept' | '/meeting-capture/browser';
    user: RequestUser;
    body: Record<string, never> | { meetingUrl: string };
    idempotencyKey: string;
  }): Promise<unknown> {
    const serviceKey = this.config.get('INTERNAL_SERVICE_KEY');
    if (!serviceKey) {
      throw new ServiceUnavailableException('Browser meeting capture is not configured.');
    }
    const now = Date.now();
    const expiresAt = now + INTERNAL_CONTEXT_TTL_MS;
    const requestId = randomUUID();
    const user = this.requireMember(input.user);
    const context = signInternalContext(
      {
        version: 2,
        audience: 'meeting',
        method: input.method,
        path: input.path,
        jti: randomUUID(),
        userId: input.user.id,
        organizationId: user.organizationId,
        userEmail: input.user.email,
        userName: input.user.name,
        userRole: input.user.membership!.role,
        userPermissions: input.user.permissions.join(','),
        captureSurface: 'BROWSER_EXTENSION',
        captureClientSessionId: input.installation.id,
        captureInstallationIdSha256: this.hash(input.installation.id),
        captureMembershipId: user.membershipId,
        captureProvenanceVersion: input.installation.version,
        captureProvenanceExpiresAt: expiresAt,
        captureBinding: buildCaptureContextBinding({
          userId: input.user.id,
          organizationId: user.organizationId,
          membershipId: user.membershipId,
          clientSessionId: input.installation.id,
          version: input.installation.version,
        }),
        requestId,
        iat: now,
        exp: expiresAt,
      },
      serviceKey,
    );
    const meetingServiceUrl = this.config.get('MEETING_SERVICE_URL') ?? 'http://localhost:3001';
    let response: Response;
    try {
      response = await fetch(new URL(input.path, meetingServiceUrl), {
        method: input.method,
        headers: {
          'content-type': 'application/json',
          'idempotency-key': input.idempotencyKey,
          'x-request-id': requestId,
          [INTERNAL_CONTEXT_HEADER]: context,
        },
        body: JSON.stringify(input.body),
        redirect: 'manual',
      });
    } catch {
      throw new BadGatewayException('Browser meeting capture could not reach the meeting service.');
    }
    const data = await response.json().catch(() => ({ message: 'Meeting service returned an invalid response.' }));
    if (!response.ok) {
      // The meeting service emits deliberately bounded public CaptureApi errors.
      throw new HttpException(data, response.status);
    }
    return data;
  }

  private requireMember(user: RequestUser): { organizationId: string; membershipId: string } {
    if (!user.activeOrganizationId || !user.membership) {
      throw new ForbiddenException('An active workspace membership is required.');
    }
    return { organizationId: user.activeOrganizationId, membershipId: user.membership.id };
  }

  private requireTrustedWebSession(user: RequestUser): void {
    if (
      user.captureSession?.surface !== 'WEB' ||
      !user.captureSession.clientSessionId ||
      !user.captureSession.expiresAt ||
      user.captureSession.expiresAt.getTime() <= Date.now()
    ) {
      throw new ForbiddenException('Sign in again before connecting the browser companion.');
    }
  }

  private requireCapturePermission(user: RequestUser): void {
    if (!user.permissions.includes(Permission.MEETING_CAPTURE_USE)) {
      throw new ForbiddenException('You do not have permission to use meeting capture.');
    }
  }

  private hash(value: string): string {
    return createHash('sha256').update(value).digest('hex');
  }
}
