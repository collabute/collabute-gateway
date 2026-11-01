import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import { createHmac, randomInt, timingSafeEqual } from 'node:crypto';
import { and, desc, eq, gt, ne, sql } from 'drizzle-orm';
import { ConfigService } from '@/core/config/config.service';
import { DrizzleService } from '@/database/drizzle.service';
import {
  imessageAgentConnections,
  imessageAgentMessages,
  imessageAgentSettings,
  members,
  users,
  type ImessageAgentSettings as ImessageAgentSettingsRow,
} from '@/database/schema';
import {
  getPermissionsForRole,
  type RoleValue,
} from '@/identity/permissions/permissions.constants';
import {
  ImessagePhotonBridge,
  type PhotonMessage,
  type PhotonSpace,
} from './imessage-photon.bridge';
import {
  DEFAULT_IMESSAGE_SETTINGS,
  type ImessageDirectMessageResult,
  type ImessageDirectMessageReason,
  type ImessageOrganizationStatus,
  type ImessageResolvedPrincipal,
  type ImessageSettings,
  type ImessageSetupCodeConsumeResult,
  type ImessageSetupCodeResult,
  type ImessageStatus,
  type ImessageUserContext,
  type UpdateImessageSettingsInput,
} from './imessage.types';

const SETUP_CODE_TTL_SECONDS = 10 * 60;
const SETUP_CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const MAX_DM_LENGTH = 4000;

export function extractImessageSetupCode(text: string): string | null {
  const compact = text.toUpperCase().replace(/[^A-Z0-9]/g, '');
  const prefixed = compact.match(new RegExp(`IMSG([${SETUP_CODE_ALPHABET}]{6})`));
  if (prefixed?.[1]) return prefixed[1];

  const trimmed = text.trim();
  const standalone = trimmed.match(new RegExp(`^[${SETUP_CODE_ALPHABET}]{6}$`));
  if (!standalone?.[0]) return null;

  // Standalone codes are stricter so ordinary six-letter replies like "Please" are not setup attempts.
  return /\d/.test(standalone[0]) ? standalone[0] : null;
}

@Injectable()
export class ImessageService {
  private readonly logger = new Logger(ImessageService.name);

  constructor(
    private readonly drizzle: DrizzleService,
    private readonly configService: ConfigService,
    private readonly photonBridge: ImessagePhotonBridge,
  ) {}

  async getStatusForUser(user: ImessageUserContext): Promise<ImessageStatus> {
    if (!user.organizationId) {
      return this.emptyStatus();
    }

    const connection = await this.getConnectionForUser(user.organizationId, user.userId);
    const settings = await this.getSettingsForUser(user.organizationId, user.userId);

    if (!connection) {
      return {
        ...this.emptyStatus(),
        configured: this.photonBridge.isConfigured(),
        settings,
      };
    }

    const status = this.toStatus(connection.status, connection.enabled);
    return {
      appleIdEmail: null,
      configured: this.photonBridge.isConfigured(),
      connected: status === 'active',
      connectionId: connection.id,
      deviceName: null,
      enabled: connection.enabled,
      error: null,
      lastSeenAt: this.latestTimestamp(connection.lastInboundAt, connection.lastOutboundAt),
      phoneNumber: connection.phoneLast4 ? `***${connection.phoneLast4}` : null,
      photonSpaceId: connection.photonSpaceId,
      setupCodeExpiresAt: connection.verificationExpiresAt?.toISOString() ?? null,
      settings,
      status,
      verifiedAt: connection.optedInAt?.toISOString() ?? null,
    };
  }

  async createSetupCode(user: ImessageUserContext): Promise<ImessageSetupCodeResult> {
    if (!user.organizationId) {
      throw new BadRequestException('User must be part of an organization');
    }

    if (!this.photonBridge.isConfigured()) {
      throw new BadRequestException('iMessage integration is not configured');
    }

    const setupPhoneNumber = this.configService.get('PHOTON_IMESSAGE_PHONE_NUMBER')?.trim();
    if (!setupPhoneNumber) {
      throw new BadRequestException('iMessage setup number is not configured');
    }

    const rawCode = this.generateSetupCode();
    const expiresAt = new Date(Date.now() + SETUP_CODE_TTL_SECONDS * 1000);

    await this.ensureSettingsRow(user.organizationId, user.userId);

    await this.drizzle.db
      .insert(imessageAgentConnections)
      .values({
        enabled: false,
        organizationId: user.organizationId,
        photonSpaceId: null,
        status: 'pending',
        userId: user.userId,
        verificationCodeHash: this.hashSetupCode(rawCode),
        verificationExpiresAt: expiresAt,
      })
      .onConflictDoUpdate({
        target: [imessageAgentConnections.organizationId, imessageAgentConnections.userId],
        set: {
          status: sql`CASE
            WHEN ${imessageAgentConnections.status} = 'disabled'
              THEN 'pending'
            ELSE ${imessageAgentConnections.status}
          END`,
          verificationCodeHash: this.hashSetupCode(rawCode),
          verificationExpiresAt: expiresAt,
        },
      });

    const code = this.formatSetupCode(rawCode);
    const setupUrl = this.buildSetupUrl(setupPhoneNumber, code);
    return {
      code,
      configured: true,
      expiresAt: expiresAt.toISOString(),
      expiresInSeconds: SETUP_CODE_TTL_SECONDS,
      instructions: `Text ${code} to ${setupPhoneNumber} to finish setup.`,
      setupPhoneNumber,
      setupUrl,
      success: true,
    };
  }

  async updateSettings(
    user: ImessageUserContext,
    updates: UpdateImessageSettingsInput,
  ): Promise<ImessageStatus> {
    if (!user.organizationId) {
      throw new BadRequestException('User must be part of an organization');
    }

    const connection = await this.getConnectionForUser(user.organizationId, user.userId);
    if (!connection) {
      throw new BadRequestException('iMessage is not connected');
    }

    const current = await this.getSettingsForUser(user.organizationId, user.userId);
    const nextSettings: ImessageSettings = {
      ...current,
      ...updates,
      timezone: updates.timezone ?? current.timezone ?? 'UTC',
    };

    await this.upsertSettings(user.organizationId, user.userId, nextSettings);
    return this.getStatusForUser(user);
  }

  async disableForUser(user: ImessageUserContext): Promise<ImessageStatus> {
    if (!user.organizationId) {
      throw new BadRequestException('User must be part of an organization');
    }

    const connection = await this.getConnectionForUser(user.organizationId, user.userId);
    if (!connection) {
      return this.getStatusForUser(user);
    }

    await this.drizzle.db
      .update(imessageAgentConnections)
      .set({
        enabled: false,
        optedOutAt: new Date(),
        status: 'disabled',
        verificationCodeHash: null,
        verificationExpiresAt: null,
      })
      .where(eq(imessageAgentConnections.id, connection.id));

    return this.getStatusForUser(user);
  }

  async getInternalStatus(
    organizationId: string,
    userId?: string,
  ): Promise<ImessageStatus | ImessageOrganizationStatus> {
    if (userId) {
      return this.getStatusForUser({ organizationId, userId });
    }

    const rows = await this.drizzle.db
      .select({
        enabled: imessageAgentConnections.enabled,
        status: imessageAgentConnections.status,
      })
      .from(imessageAgentConnections)
      .where(eq(imessageAgentConnections.organizationId, organizationId));

    const enabledConnections = rows.filter(
      (row) => row.enabled && row.status === 'connected',
    ).length;

    return {
      configured: this.photonBridge.isConfigured(),
      connected: enabledConnections > 0,
      disabledConnections: rows.filter((row) => row.status === 'disabled' || !row.enabled).length,
      enabledConnections,
      totalConnections: rows.length,
    };
  }

  async sendDirectMessageToUser(
    organizationId: string,
    userId: string,
    text: string,
    reason: ImessageDirectMessageReason = 'manual',
  ): Promise<ImessageDirectMessageResult> {
    const trimmed = text.trim();
    if (!trimmed) {
      throw new BadRequestException('text is required');
    }

    if (trimmed.length > MAX_DM_LENGTH) {
      throw new BadRequestException(`text must be ${MAX_DM_LENGTH} characters or less`);
    }

    const connection = await this.getConnectionForUser(organizationId, userId);
    if (!connection || !connection.photonSpaceId || connection.status !== 'connected') {
      return { delivered: false, reason: 'no_identity' };
    }

    if (!connection.enabled) {
      return { delivered: false, reason: 'disabled' };
    }

    const settings = await this.getSettingsForUser(organizationId, userId);
    if (!this.isReasonEnabled(settings, reason)) {
      return { delivered: false, reason: 'disabled_by_settings' };
    }

    if (!this.isUserScheduledReason(reason) && this.isQuietHours(settings)) {
      return { delivered: false, reason: 'quiet_hours' };
    }

    if (!this.photonBridge.isConfigured()) {
      return { delivered: false, reason: 'integration_not_configured' };
    }

    try {
      const space = await this.photonBridge.getSpace(connection.photonSpaceId);
      const sent = await this.photonBridge.sendText(space, trimmed);
      await this.recordOutbound(
        connection.id,
        organizationId,
        userId,
        connection.photonSpaceId,
        trimmed,
        sent?.id,
      );
      return { delivered: true, messageId: sent?.id };
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unknown error';
      this.logger.warn('Failed to send iMessage DM', { organizationId, userId, error: message });
      await this.recordOutbound(
        connection.id,
        organizationId,
        userId,
        connection.photonSpaceId,
        trimmed,
        undefined,
        'failed',
      );
      return { delivered: false, reason: 'send_failed', error: message };
    }
  }

  async consumeSetupCodeFromText(
    space: PhotonSpace,
    message: PhotonMessage,
    text: string,
  ): Promise<ImessageSetupCodeConsumeResult> {
    const rawCode = extractImessageSetupCode(text);
    if (!rawCode) {
      return { kind: 'not_setup_code' };
    }

    const senderAddress = message.sender?.address ?? message.sender?.id;
    if (space.type !== 'dm' || !senderAddress) {
      return { kind: 'unsupported_conversation' };
    }

    const now = new Date();
    const [connection] = await this.drizzle.db
      .select()
      .from(imessageAgentConnections)
      .where(
        and(
          eq(imessageAgentConnections.verificationCodeHash, this.hashSetupCode(rawCode)),
          gt(imessageAgentConnections.verificationExpiresAt, now),
        ),
      )
      .orderBy(desc(imessageAgentConnections.updatedAt))
      .limit(1);

    if (!connection) {
      return { kind: 'invalid_or_expired_code' };
    }

    await this.drizzle.db
      .update(imessageAgentConnections)
      .set({
        enabled: false,
        photonSpaceId: null,
        status: 'disabled',
      })
      .where(
        and(
          eq(imessageAgentConnections.photonSpaceId, space.id),
          ne(imessageAgentConnections.id, connection.id),
        ),
      );

    await this.drizzle.db
      .update(imessageAgentConnections)
      .set({
        enabled: true,
        lastInboundAt: now,
        optedInAt: now,
        optedOutAt: null,
        phoneLast4: this.senderLast4(senderAddress),
        phoneNumberHash: this.hashSenderAddress(senderAddress),
        photonSpaceId: space.id,
        status: 'connected',
        verificationCodeHash: null,
        verificationExpiresAt: null,
      })
      .where(eq(imessageAgentConnections.id, connection.id));

    await this.ensureSettingsRow(connection.organizationId, connection.userId);
    await this.recordInbound(space.id, message.id, text);

    this.logger.log(`Verified iMessage space ${space.id} for user ${connection.userId}`);
    return {
      connectionId: connection.id,
      kind: 'connected',
      organizationId: connection.organizationId,
      platformUserId: connection.userId,
    };
  }

  async resolvePrincipalForSpace(
    spaceId: string,
    options: { includeDisabled?: boolean } = {},
  ): Promise<ImessageResolvedPrincipal | null> {
    const [row] = await this.drizzle.db
      .select({
        connectionId: imessageAgentConnections.id,
        email: users.email,
        enabled: imessageAgentConnections.enabled,
        organizationId: imessageAgentConnections.organizationId,
        platformUserId: imessageAgentConnections.userId,
        status: imessageAgentConnections.status,
        userRole: members.role,
      })
      .from(imessageAgentConnections)
      .innerJoin(users, eq(imessageAgentConnections.userId, users.id))
      .innerJoin(
        members,
        and(
          eq(imessageAgentConnections.userId, members.userId),
          eq(imessageAgentConnections.organizationId, members.organizationId),
        ),
      )
      .where(eq(imessageAgentConnections.photonSpaceId, spaceId))
      .limit(1);

    if (!row) {
      return null;
    }

    if (!options.includeDisabled && (!row.enabled || row.status !== 'connected')) {
      return null;
    }

    return {
      connectionId: row.connectionId,
      email: row.email,
      isEnabled: row.enabled,
      organizationId: row.organizationId,
      platformUserId: row.platformUserId,
      settings: await this.getSettingsForUser(row.organizationId, row.platformUserId),
      userPermissions: [...getPermissionsForRole(row.userRole as RoleValue)],
      userRole: row.userRole,
    };
  }

  async isSenderAuthorizedForSpace(spaceId: string, senderAddress: string): Promise<boolean> {
    const [connection] = await this.drizzle.db
      .select({ phoneNumberHash: imessageAgentConnections.phoneNumberHash })
      .from(imessageAgentConnections)
      .where(eq(imessageAgentConnections.photonSpaceId, spaceId))
      .limit(1);

    if (!connection?.phoneNumberHash) return false;

    const expected = Buffer.from(connection.phoneNumberHash);
    const provided = Buffer.from(this.hashSenderAddress(senderAddress));
    return expected.length === provided.length && timingSafeEqual(expected, provided);
  }

  /**
   * Records an inbound message and returns when the previous one arrived, so
   * callers can tell whether this is the user's first message since something
   * we sent (for example a pre-meeting question).
   */
  async recordInbound(
    spaceId: string,
    messageId?: string,
    text?: string,
  ): Promise<{ previousInboundAt: Date | null }> {
    const principal = await this.resolvePrincipalForSpace(spaceId, { includeDisabled: true });
    if (!principal) {
      return { previousInboundAt: null };
    }

    const [previous] = await this.drizzle.db
      .select({ lastInboundAt: imessageAgentConnections.lastInboundAt })
      .from(imessageAgentConnections)
      .where(eq(imessageAgentConnections.id, principal.connectionId))
      .limit(1);
    const previousInboundAt = previous?.lastInboundAt ?? null;

    await this.drizzle.db
      .update(imessageAgentConnections)
      .set({ lastInboundAt: new Date() })
      .where(eq(imessageAgentConnections.id, principal.connectionId));

    if (!messageId) {
      return { previousInboundAt };
    }

    await this.drizzle.db
      .insert(imessageAgentMessages)
      .values({
        bodyPreview: this.preview(text ?? ''),
        connectionId: principal.connectionId,
        direction: 'inbound',
        organizationId: principal.organizationId,
        photonMessageId: messageId,
        photonSpaceId: spaceId,
        status: 'received',
        userId: principal.platformUserId,
      })
      .onConflictDoNothing();

    return { previousInboundAt };
  }

  async disableBySpace(spaceId: string): Promise<boolean> {
    const principal = await this.resolvePrincipalForSpace(spaceId, { includeDisabled: true });
    if (!principal) {
      return false;
    }

    await this.drizzle.db
      .update(imessageAgentConnections)
      .set({
        enabled: false,
        optedOutAt: new Date(),
        status: 'disabled',
      })
      .where(eq(imessageAgentConnections.id, principal.connectionId));

    return true;
  }

  async enableBySpace(spaceId: string): Promise<boolean> {
    const principal = await this.resolvePrincipalForSpace(spaceId, { includeDisabled: true });
    if (!principal) {
      return false;
    }

    await this.drizzle.db
      .update(imessageAgentConnections)
      .set({
        enabled: true,
        optedInAt: new Date(),
        optedOutAt: null,
        status: 'connected',
      })
      .where(eq(imessageAgentConnections.id, principal.connectionId));

    return true;
  }

  private async getConnectionForUser(organizationId: string, userId: string) {
    const [connection] = await this.drizzle.db
      .select()
      .from(imessageAgentConnections)
      .where(
        and(
          eq(imessageAgentConnections.organizationId, organizationId),
          eq(imessageAgentConnections.userId, userId),
        ),
      )
      .limit(1);

    return connection ?? null;
  }

  private async getSettingsForUser(
    organizationId: string,
    userId: string,
  ): Promise<ImessageSettings> {
    const [settings] = await this.drizzle.db
      .select()
      .from(imessageAgentSettings)
      .where(
        and(
          eq(imessageAgentSettings.organizationId, organizationId),
          eq(imessageAgentSettings.userId, userId),
        ),
      )
      .limit(1);

    return this.toSettings(settings ?? null);
  }

  private async ensureSettingsRow(organizationId: string, userId: string): Promise<void> {
    await this.drizzle.db
      .insert(imessageAgentSettings)
      .values(this.toSettingsRowValues(organizationId, userId, DEFAULT_IMESSAGE_SETTINGS))
      .onConflictDoNothing({
        target: [imessageAgentSettings.organizationId, imessageAgentSettings.userId],
      });
  }

  private async upsertSettings(
    organizationId: string,
    userId: string,
    settings: ImessageSettings,
  ): Promise<void> {
    await this.drizzle.db
      .insert(imessageAgentSettings)
      .values(this.toSettingsRowValues(organizationId, userId, settings))
      .onConflictDoUpdate({
        target: [imessageAgentSettings.organizationId, imessageAgentSettings.userId],
        set: this.toSettingsRowSet(settings),
      });
  }

  private toSettings(row: ImessageAgentSettingsRow | null): ImessageSettings {
    if (!row) {
      return DEFAULT_IMESSAGE_SETTINGS;
    }

    return {
      afterMeetingAnnouncementsEnabled: row.postMeetingAnnouncementsEnabled,
      followUpsEnabled: row.followUpsEnabled,
      meetingPrepEnabled: row.meetingPrepEnabled,
      quietHoursEnabled: row.quietHoursEnabled,
      quietHoursEnd: row.quietHoursEnd ?? DEFAULT_IMESSAGE_SETTINGS.quietHoursEnd,
      quietHoursStart: row.quietHoursStart ?? DEFAULT_IMESSAGE_SETTINGS.quietHoursStart,
      timezone: row.timezone,
      tone: row.tone,
    };
  }

  private toSettingsRowValues(
    organizationId: string,
    userId: string,
    settings: ImessageSettings,
  ): typeof imessageAgentSettings.$inferInsert {
    return {
      ...this.toSettingsRowSet(settings),
      organizationId,
      userId,
    };
  }

  private toSettingsRowSet(settings: ImessageSettings) {
    return {
      followUpsEnabled: settings.followUpsEnabled,
      meetingPrepEnabled: settings.meetingPrepEnabled,
      postMeetingAnnouncementsEnabled: settings.afterMeetingAnnouncementsEnabled,
      quietHoursEnabled: settings.quietHoursEnabled,
      quietHoursEnd: settings.quietHoursEnd,
      quietHoursStart: settings.quietHoursStart,
      timezone: settings.timezone ?? 'UTC',
      tone: settings.tone,
    };
  }

  private emptyStatus(): ImessageStatus {
    return {
      appleIdEmail: null,
      configured: this.photonBridge.isConfigured(),
      connected: false,
      connectionId: null,
      deviceName: null,
      enabled: false,
      error: null,
      lastSeenAt: null,
      phoneNumber: null,
      photonSpaceId: null,
      setupCodeExpiresAt: null,
      settings: DEFAULT_IMESSAGE_SETTINGS,
      status: 'disabled',
      verifiedAt: null,
    };
  }

  private toStatus(
    status: typeof imessageAgentConnections.$inferSelect.status,
    enabled: boolean,
  ): ImessageStatus['status'] {
    if (status === 'pending') {
      return 'pending_setup';
    }
    if (status === 'disabled' || !enabled) {
      return 'disabled';
    }
    if (status === 'connected') {
      return 'active';
    }
    return 'error';
  }

  private latestTimestamp(left: Date | null, right: Date | null): string | null {
    if (!left && !right) return null;
    if (!left) return right?.toISOString() ?? null;
    if (!right) return left.toISOString();
    return (left > right ? left : right).toISOString();
  }

  private isReasonEnabled(
    settings: ImessageSettings,
    reason: ImessageDirectMessageReason,
  ): boolean {
    switch (reason) {
      case 'meeting_prep':
        return settings.meetingPrepEnabled;
      case 'follow_up':
        return settings.followUpsEnabled;
      case 'after_meeting_announcement':
        return settings.afterMeetingAnnouncementsEnabled;
      case 'manual':
      case 'schedule_run':
      case 'schedule_run_failed':
        return true;
      default:
        return false;
    }
  }

  /**
   * Schedule results go out at a time the user picked, on a schedule they set
   * to deliver over iMessage, so neither the notification toggles nor quiet
   * hours apply to them.
   */
  private isUserScheduledReason(reason: ImessageDirectMessageReason): boolean {
    return reason === 'schedule_run' || reason === 'schedule_run_failed';
  }

  private isQuietHours(settings: ImessageSettings): boolean {
    if (!settings.quietHoursEnabled) {
      return false;
    }

    const current = this.currentTimeInZone(settings.timezone ?? 'UTC');
    return this.isTimeWithinRange(current, settings.quietHoursStart, settings.quietHoursEnd);
  }

  private currentTimeInZone(timezone: string): string {
    try {
      const parts = new Intl.DateTimeFormat('en-GB', {
        hour: '2-digit',
        hour12: false,
        minute: '2-digit',
        timeZone: timezone,
      }).formatToParts(new Date());
      const hour = parts.find((part) => part.type === 'hour')?.value ?? '00';
      const minute = parts.find((part) => part.type === 'minute')?.value ?? '00';
      return `${hour}:${minute}`;
    } catch {
      return this.currentTimeInZone('UTC');
    }
  }

  private isTimeWithinRange(current: string, start: string, end: string): boolean {
    const currentMinutes = this.toMinutes(current);
    const startMinutes = this.toMinutes(start);
    const endMinutes = this.toMinutes(end);

    if (startMinutes === endMinutes) {
      return true;
    }

    if (startMinutes < endMinutes) {
      return currentMinutes >= startMinutes && currentMinutes < endMinutes;
    }

    return currentMinutes >= startMinutes || currentMinutes < endMinutes;
  }

  private toMinutes(value: string): number {
    const [hour, minute] = value.split(':').map((part) => Number.parseInt(part, 10));
    return (Number.isFinite(hour) ? hour : 0) * 60 + (Number.isFinite(minute) ? minute : 0);
  }

  private async recordOutbound(
    connectionId: string,
    organizationId: string,
    userId: string,
    photonSpaceId: string,
    text: string,
    photonMessageId?: string,
    status: 'sent' | 'failed' = 'sent',
  ): Promise<void> {
    await this.drizzle.db
      .update(imessageAgentConnections)
      .set({ lastOutboundAt: new Date() })
      .where(eq(imessageAgentConnections.id, connectionId));

    await this.drizzle.db.insert(imessageAgentMessages).values({
      bodyPreview: this.preview(text),
      connectionId,
      direction: 'outbound',
      organizationId,
      photonMessageId,
      photonSpaceId,
      status,
      userId,
    });
  }

  private preview(text: string): string {
    const normalized = text.replace(/\s+/g, ' ').trim();
    return normalized.length > 240 ? `${normalized.slice(0, 237).trimEnd()}...` : normalized;
  }

  private generateSetupCode(): string {
    let code = '';
    for (let i = 0; i < 6; i += 1) {
      code += SETUP_CODE_ALPHABET[randomInt(0, SETUP_CODE_ALPHABET.length)];
    }
    return code;
  }

  private formatSetupCode(code: string): string {
    return `IMSG-${code.slice(0, 3)}-${code.slice(3)}`;
  }

  private buildSetupUrl(phoneNumber: string, code: string): string {
    const normalizedPhone = phoneNumber.replace(/[^\d+]/g, '');
    return `sms:${normalizedPhone}?&body=${encodeURIComponent(code)}`;
  }

  private hashSetupCode(code: string): string {
    const secret =
      this.configService.get('INTERNAL_SERVICE_KEY') ?? 'collabute-imessage-dev-secret';
    return createHmac('sha256', secret).update(code.toUpperCase()).digest('hex');
  }

  private hashSenderAddress(address: string): string {
    const secret =
      this.configService.get('INTERNAL_SERVICE_KEY') ?? 'collabute-imessage-dev-secret';
    return createHmac('sha256', secret).update(this.normalizeSenderAddress(address)).digest('hex');
  }

  private normalizeSenderAddress(address: string): string {
    const normalized = address.trim().toLowerCase();
    if (normalized.includes('@')) return normalized;
    const digits = normalized.replace(/\D/g, '');
    return digits ? `+${digits}` : normalized;
  }

  private senderLast4(address: string): string | null {
    const digits = address.replace(/\D/g, '');
    return digits.length >= 4 ? digits.slice(-4) : null;
  }
}
