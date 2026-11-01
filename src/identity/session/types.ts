export interface SealedSession {
  accessToken: string;
  refreshToken: string;
  userId: string;
  expiresAt: number;
}

export interface SessionUser {
  id: string;
  workosId: string;
  email: string;
  name: string | null;
  image: string | null;
  organizationId?: string;
  verifiedSession?: VerifiedSessionMetadata;
}

export interface VerifiedSessionMetadata {
  sid: string;
  userId: string;
  organizationId?: string;
  issuedAt: Date;
  expiresAt: Date;
}

export interface CaptureSessionContext {
  surface: 'WEB' | 'DESKTOP' | 'LEGACY';
  clientSessionId: string | null;
  installationIdSha256: string | null;
  membershipId: string | null;
  version: number | null;
  expiresAt: Date | null;
}

/** The signed-in user's own plan (personal plans, BILLING_V2=1 only). */
export interface PersonalBillingSummary {
  billingModel: 'personal_v2';
  tier: 'free' | 'lite' | 'pro' | 'ultra';
  status: string | null;
  gates: {
    canDictate: boolean;
    canTranscribeMeetings: boolean;
    canUseObvee: boolean;
    canUseAI: boolean;
    canUsePremiumIntegrations: boolean;
    reason?: string;
  };
}

export interface RequestUser {
  id: string;
  email: string;
  name: string | null;
  jobTitle?: string | null;
  image: string | null;
  emailVerified: boolean | null;
  createdAt: Date;
  updatedAt: Date;
  session: {
    id: string;
    userId: string;
    token: string;
    expiresAt: Date;
    createdAt: Date;
    updatedAt: Date;
    ipAddress: string | null;
    userAgent: string | null;
    activeOrganizationId: string | null;
  };
  activeOrganizationId: string | null;
  verifiedSessionExpiresAt?: Date;
  captureSession?: CaptureSessionContext;
  organizationName?: string | null;
  membership: {
    id: string;
    organizationId: string;
    userId: string;
    role: string;
    createdAt: Date;
  } | null;
  /** Effective permissions for the user based on their role */
  permissions: readonly string[];
  /** Set only when BILLING_V2 is on: the user's plan, not the organization's. */
  personalBilling?: PersonalBillingSummary | null;
  slackIdentity: {
    id: string;
    userId: string;
    workspaceId: string;
    slackUserId: string;
    slackUsername: string | null;
    slackEmail: string | null;
    slackDisplayName: string | null;
    slackAvatar: string | null;
    createdAt: Date;
    updatedAt: Date;
  } | null;
}
