import {
  BadGatewayException,
  BadRequestException,
  ForbiddenException,
  HttpException,
  Injectable,
  Optional,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import { and, desc, eq, gt, isNotNull, isNull, lte, ne, or } from 'drizzle-orm';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { ConfigService } from '@/core/config/config.service';
import { RedisService } from '@/core/redis/redis.service';
import { DrizzleService } from '@/database/drizzle.service';
import {
  browserCompanionInstallations,
  browserCompanionPairings,
  meetingCaptureConsentReceipts,
  meetingCaptureDisclosures,
  members,
  users,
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
  BrowserCompanionSpeakerObservationsInput,
  ExchangeBrowserCompanionPairingInput,
} from './browser-companion.types';

const PAIRING_TTL_MS = 10 * 60 * 1000;
/** A socket ticket is redeemed once, within this many seconds. */
const AGENT_SOCKET_TICKET_TTL_SECONDS = 60;
/** A pairing code waits this long for the extension that asked for it. */
const AGENT_PAIRING_HANDOFF_TTL_SECONDS = 10 * 60;
const agentPairingHandoffKey = (nonceSha256: string) =>
  `browser-companion:agent-pairing-handoff:${nonceSha256}`;
const PAIRING_NONCE = /^[A-Za-z0-9_-]{32,128}$/;
const agentSocketTicketKey = (ticketSha256: string) =>
  `browser-companion:agent-socket-ticket:${ticketSha256}`;

/** Who an agent socket belongs to, once its ticket is redeemed. */
export interface BrowserCompanionAgentActor {
  user: RequestUser;
  installationId: string;
  credentialSha256: string;
}
const SPEAKER_OBSERVATIONS_MINIMUM_EXTENSION = [0, 4, 0] as const;

function supportsSpeakerObservations(extensionVersion: string | null): boolean {
  const match = extensionVersion?.match(/^(\d+)\.(\d+)\.(\d+)(?:[-+].*)?$/u);
  if (!match) return false;
  const installed = match.slice(1, 4).map(Number);
  for (let index = 0; index < SPEAKER_OBSERVATIONS_MINIMUM_EXTENSION.length; index += 1) {
    const installedPart = installed[index] ?? 0;
    const minimumPart = SPEAKER_OBSERVATIONS_MINIMUM_EXTENSION[index] ?? 0;
    if (installedPart !== minimumPart) return installedPart > minimumPart;
  }
  return true;
}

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
    @Optional() private readonly redis?: RedisService,
  ) {}

  /**
   * Flow in Chrome: a pairing code the desktop app hands to the extension
   * (it opens the extension's pair page with it). Unlike the Meet companion's
   * pairing, this needs no capture consent and works from the desktop app.
   *
   * A user has at most one unrevoked installation
   * (browser_companion_installations_current_user_uidx), so the code is made
   * for that one when it exists, paired or still pending, and a new one is
   * only inserted when there is none. Nothing about the paired browser changes
   * here: it keeps working until this code is exchanged, so an abandoned or
   * failed connect never disconnects it. exchangePairing then moves the new
   * browser to a fresh installation and revokes the old one.
   */
  async createAgentPairing(user: RequestUser, nonce?: string) {
    const { organizationId, membershipId } = this.requireMember(user);
    if (nonce !== undefined && !PAIRING_NONCE.test(nonce)) {
      throw new BadRequestException('Pairing nonce is invalid.');
    }
    const now = new Date();
    const pairingCode = randomBytes(24).toString('base64url');
    const expiresAt = new Date(now.getTime() + PAIRING_TTL_MS);
    await this.drizzle.db.transaction(async (tx) => {
      const findLive = () =>
        tx
          .select({ id: browserCompanionInstallations.id })
          .from(browserCompanionInstallations)
          .where(
            and(
              eq(browserCompanionInstallations.organizationId, organizationId),
              eq(browserCompanionInstallations.userId, user.id),
              isNull(browserCompanionInstallations.revokedAt),
            ),
          )
          .limit(1)
          // Serializes concurrent Connects without blocking rows that point at it.
          .for('no key update');
      let [live] = await findLive();
      if (!live) {
        // A Connect pressed twice at once: the other request's row wins.
        [live] = await tx
          .insert(browserCompanionInstallations)
          .values({
            id: randomUUID().replaceAll('-', ''),
            organizationId,
            userId: user.id,
            membershipId,
          })
          .onConflictDoNothing()
          .returning({ id: browserCompanionInstallations.id });
        if (!live) [live] = await findLive();
        if (!live) throw new ServiceUnavailableException('Flow in Chrome is unavailable right now.');
      }
      await tx.insert(browserCompanionPairings).values({
        installationId: live.id,
        organizationId,
        userId: user.id,
        codeSha256: this.hash(pairingCode),
        expiresAt,
      });
    });
    // The extension that asked (by its one-time nonce) collects the code
    // itself, so the desktop doesn't need to know which browser it's in.
    if (nonce && this.redis?.isAvailable()) {
      await this.redis.set(
        agentPairingHandoffKey(this.hash(nonce)),
        pairingCode,
        AGENT_PAIRING_HANDOFF_TTL_SECONDS,
      );
    }
    const marketplace = this.getMarketplaceConfig();
    return {
      code: pairingCode,
      expiresAt: expiresAt.toISOString(),
      installUrl: marketplace?.installUrl ?? null,
      extensionId: marketplace?.extensionId ?? null,
    };
  }

  /**
   * Flow in Chrome: the extension collects the pairing code the desktop made
   * for its nonce. Single use; null until the desktop has made it.
   */
  async claimAgentPairing(nonce: string): Promise<{ code: string } | null> {
    if (!PAIRING_NONCE.test(nonce) || !this.redis?.isAvailable()) return null;
    const code = await this.redis.getDel(agentPairingHandoffKey(this.hash(nonce)));
    return code ? { code } : null;
  }

  /**
   * Flow in Chrome: a one-time ticket for the agent socket. A WebSocket from
   * an extension can't carry an Authorization header, and the device
   * credential must not ride in a URL, so the extension trades it here.
   */
  async createAgentSocketTicket(credential: string) {
    const installation = await this.requireInstallation(credential);
    await this.resolveCurrentActor(installation);
    const live = await this.touchLiveInstallation(installation, credential);
    if (!this.redis?.isAvailable()) {
      throw new ServiceUnavailableException('Flow in Chrome is unavailable right now.');
    }
    const ticket = `cbt_${randomBytes(24).toString('base64url')}`;
    await this.redis.setJSON(
      agentSocketTicketKey(this.hash(ticket)),
      { installationId: live.id, credentialSha256: live.credentialSha256 },
      AGENT_SOCKET_TICKET_TTL_SECONDS,
    );
    return { ticket, expiresIn: AGENT_SOCKET_TICKET_TTL_SECONDS };
  }

  /** Redeems a socket ticket (single use); null when it's unknown, used or stale. */
  async redeemAgentSocketTicket(ticket: string): Promise<BrowserCompanionAgentActor | null> {
    if (!/^cbt_[A-Za-z0-9_-]{20,64}$/.test(ticket) || !this.redis?.isAvailable()) return null;
    const raw = await this.redis.getDel(agentSocketTicketKey(this.hash(ticket)));
    if (!raw) return null;
    let stored: { installationId?: unknown; credentialSha256?: unknown };
    try {
      stored = JSON.parse(raw) as typeof stored;
    } catch {
      return null;
    }
    if (typeof stored.installationId !== 'string' || typeof stored.credentialSha256 !== 'string') {
      return null;
    }
    const installation = await this.findLiveInstallation(
      stored.installationId,
      stored.credentialSha256,
    );
    if (!installation) return null;
    try {
      const user = await this.resolveCurrentActor(installation);
      return {
        user,
        installationId: installation.id,
        credentialSha256: stored.credentialSha256,
      };
    } catch {
      return null;
    }
  }

  /** The installation still holds this credential and hasn't been disconnected. */
  async isAgentInstallationLive(installationId: string, credentialSha256: string) {
    return Boolean(await this.findLiveInstallation(installationId, credentialSha256));
  }

  private async findLiveInstallation(installationId: string, credentialSha256: string) {
    const [installation] = await this.drizzle.db
      .select()
      .from(browserCompanionInstallations)
      .where(
        and(
          eq(browserCompanionInstallations.id, installationId),
          eq(browserCompanionInstallations.credentialSha256, credentialSha256),
          isNull(browserCompanionInstallations.revokedAt),
        ),
      )
      .limit(1);
    return installation ?? null;
  }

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
          // A pending pairing (no credential yet) must not hide the paired one.
          isNotNull(browserCompanionInstallations.credentialSha256),
        ),
      )
      .orderBy(
        desc(browserCompanionInstallations.pairedAt),
        desc(browserCompanionInstallations.createdAt),
      )
      .limit(1);
    const connected = Boolean(installation?.credentialSha256 && installation?.pairedAt);
    const speakerObservationsSupported =
      connected && supportsSpeakerObservations(installation?.extensionVersion ?? null);
    const speakerAttributionEnabled =
      speakerObservationsSupported && installation
        ? await this.hasCurrentSpeakerAttributionConsent(installation, new Date())
        : false;
    return {
      connected,
      installationId: installation?.credentialSha256 ? installation.id : null,
      extensionVersion: installation?.credentialSha256 ? installation.extensionVersion : null,
      lastSeenAt: installation?.credentialSha256
        ? (installation.lastSeenAt?.toISOString() ?? null)
        : null,
      speakerAttributionEnabled,
      requiresReconnect: connected && speakerObservationsSupported && !speakerAttributionEnabled,
      requiresExtensionUpdate: connected && !speakerObservationsSupported,
      installUrl: marketplace?.installUrl ?? null,
      extensionId: marketplace?.extensionId ?? null,
    };
  }

  private async hasCurrentSpeakerAttributionConsent(
    installation: BrowserInstallation,
    now: Date,
  ): Promise<boolean> {
    const [disclosure] = await this.drizzle.db
      .select({
        id: meetingCaptureDisclosures.id,
        version: meetingCaptureDisclosures.version,
        sha256: meetingCaptureDisclosures.sha256,
      })
      .from(meetingCaptureDisclosures)
      .where(
        and(
          eq(meetingCaptureDisclosures.surface, 'BROWSER_EXTENSION'),
          lte(meetingCaptureDisclosures.publishedAt, now),
          isNull(meetingCaptureDisclosures.revokedAt),
          or(
            isNull(meetingCaptureDisclosures.expiresAt),
            gt(meetingCaptureDisclosures.expiresAt, now),
          ),
        ),
      )
      .orderBy(desc(meetingCaptureDisclosures.publishedAt))
      .limit(1);
    if (!disclosure) return false;

    const [receipt] = await this.drizzle.db
      .select({
        disclosureVersion: meetingCaptureConsentReceipts.disclosureVersion,
        disclosureSha256: meetingCaptureConsentReceipts.disclosureSha256,
        acceptedAt: meetingCaptureConsentReceipts.acceptedAt,
      })
      .from(meetingCaptureConsentReceipts)
      .where(
        and(
          eq(meetingCaptureConsentReceipts.organizationId, installation.organizationId),
          eq(meetingCaptureConsentReceipts.userId, installation.userId),
          eq(meetingCaptureConsentReceipts.surface, 'BROWSER_EXTENSION'),
          eq(meetingCaptureConsentReceipts.acceptedClientSessionId, installation.id),
          eq(meetingCaptureConsentReceipts.disclosureId, disclosure.id),
          eq(meetingCaptureConsentReceipts.action, 'GRANTED'),
          isNull(meetingCaptureConsentReceipts.revokedAt),
          gt(meetingCaptureConsentReceipts.expiresAt, now),
        ),
      )
      .orderBy(desc(meetingCaptureConsentReceipts.acceptedAt))
      .limit(1);
    return Boolean(
      receipt?.acceptedAt &&
      receipt.disclosureVersion === disclosure.version &&
      receipt.disclosureSha256 === disclosure.sha256,
    );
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
        // A revoked row never keeps a credential (paired_credential_check).
        .set({ revokedAt: now, credentialSha256: null, updatedAt: now })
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
      if (!consumed)
        throw new UnauthorizedException('This browser companion code was already used.');
      // Locked after the pairing. createAgentPairing locks the installation
      // but never an existing pairing row, so the two can't deadlock.
      const [current] = await tx
        .select({
          id: browserCompanionInstallations.id,
          userId: browserCompanionInstallations.userId,
          membershipId: browserCompanionInstallations.membershipId,
          credentialSha256: browserCompanionInstallations.credentialSha256,
        })
        .from(browserCompanionInstallations)
        .where(
          and(
            eq(browserCompanionInstallations.id, pairing.installationId),
            eq(browserCompanionInstallations.organizationId, pairing.organizationId),
            isNull(browserCompanionInstallations.revokedAt),
          ),
        )
        .limit(1)
        .for('no key update');
      if (!current)
        throw new UnauthorizedException('This browser companion is no longer available.');
      let installationId = current.id;
      if (current.credentialSha256) {
        // The code was made for an installation that is already paired (a
        // Flow in Chrome Connect while one was connected). The browser pairing
        // now gets its own installation, as a fresh pairing always did, so
        // consent and capture provenance bound to the old one never carry
        // over to it; the old one is revoked first (one live row per user).
        await tx
          .update(browserCompanionInstallations)
          .set({ revokedAt: now, credentialSha256: null, updatedAt: now })
          .where(eq(browserCompanionInstallations.id, current.id));
        installationId = randomUUID().replaceAll('-', '');
        await tx.insert(browserCompanionInstallations).values({
          id: installationId,
          organizationId: pairing.organizationId,
          userId: current.userId,
          membershipId: current.membershipId,
        });
      }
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
            eq(browserCompanionInstallations.id, installationId),
            eq(browserCompanionInstallations.organizationId, pairing.organizationId),
            isNull(browserCompanionInstallations.revokedAt),
          ),
        )
        .returning();
      if (!installation)
        throw new UnauthorizedException('This browser companion is no longer available.');
      // One live companion per user. current_user_uidx already guarantees
      // it; this only matters for rows from before that index.
      await tx
        .update(browserCompanionInstallations)
        .set({ revokedAt: now, credentialSha256: null, updatedAt: now })
        .where(
          and(
            eq(browserCompanionInstallations.organizationId, installation.organizationId),
            eq(browserCompanionInstallations.userId, installation.userId),
            isNull(browserCompanionInstallations.revokedAt),
            ne(browserCompanionInstallations.id, installation.id),
          ),
        );
      return installation;
    });
    return { credential, installationId: result.id };
  }

  async speakerObservations(credential: string, input: BrowserCompanionSpeakerObservationsInput) {
    const now = Date.now();
    const oldest = now - 8 * 60 * 60 * 1000;
    const newest = now + 30_000;
    if (input.events.some((event) => event.observedAt < oldest || event.observedAt > newest)) {
      throw new BadRequestException('Speaker observations are outside the accepted time window.');
    }

    const installation = await this.requireInstallation(credential);
    if (!supportsSpeakerObservations(installation.extensionVersion)) {
      throw new ForbiddenException({
        code: 'BROWSER_SPEAKER_EXTENSION_UPDATE_REQUIRED',
        message: 'Update Browser Companion before enabling participant speaker labels.',
      });
    }
    const user = await this.resolveCurrentActor(installation);
    this.requireCapturePermission(user);
    const liveInstallation = await this.touchLiveInstallation(installation, credential);
    return this.forwardToMeeting({
      installation: liveInstallation,
      method: 'POST',
      path: '/meeting-capture/browser/speaker-observations',
      user,
      body: input,
      idempotencyKey: `browser-speakers:${installation.id}:${input.batchId}`,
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
    if (!membership)
      throw new UnauthorizedException('Browser companion membership is no longer active.');
    const [account] = await this.drizzle.db
      .select({
        email: users.email,
        name: users.name,
        image: users.image,
        emailVerified: users.emailVerified,
        createdAt: users.createdAt,
        updatedAt: users.updatedAt,
      })
      .from(users)
      .where(eq(users.id, installation.userId))
      .limit(1);
    if (!account?.email) {
      throw new UnauthorizedException('Browser companion account is no longer available.');
    }
    const role = membership.role as RoleValue;
    return {
      id: installation.userId,
      email: account.email,
      name: account.name,
      image: account.image,
      emailVerified: account.emailVerified,
      createdAt: account.createdAt,
      updatedAt: account.updatedAt,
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
    path: '/meeting-capture/consent/accept' | '/meeting-capture/browser/speaker-observations';
    user: RequestUser;
    body: Record<string, never> | BrowserCompanionSpeakerObservationsInput;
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
    const data = await response
      .json()
      .catch(() => ({ message: 'Meeting service returned an invalid response.' }));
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
