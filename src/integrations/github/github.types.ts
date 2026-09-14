import { z } from 'zod';

export type GithubReturnTarget = 'mobile' | 'web' | 'desktop';

export function parseGithubReturnTarget(value: unknown): GithubReturnTarget | undefined {
  if (value === 'mobile' || value === 'web' || value === 'desktop') return value;
  return undefined;
}

export const GithubOAuthCallbackSchema = z.object({
  code: z.string().min(1).optional(),
  installation_id: z.union([z.string().min(1), z.number()]).optional(),
  setup_action: z.string().min(1).optional(),
  state: z.string().min(1).optional(),
  error: z.string().min(1).optional(),
  error_description: z.string().min(1).optional(),
});

export type GithubOAuthCallbackQuery = z.infer<typeof GithubOAuthCallbackSchema>;

export interface GithubOAuthState {
  v?: 1;
  organizationId: string;
  userId: string;
  appUrl?: string;
  timestamp: number;
  nonce: string;
  returnTo?: GithubReturnTarget;
}

export interface GithubCallbackResult {
  organizationId: string;
  installedBy: string | null;
  redirectUrl: string;
}

export interface GithubRepoSummary {
  id: string;
  name: string;
  fullName: string;
  private: boolean;
  htmlUrl: string;
  defaultBranch: string | null;
  updatedAt: string | null;
}

export interface GithubBranchSummary {
  name: string;
  protected: boolean;
}

export const GITHUB_REPO_FULL_NAME_PATTERN = /^[^/\s]+\/[^/\s]+$/;

export function isGithubRepoFullName(value: string): boolean {
  return GITHUB_REPO_FULL_NAME_PATTERN.test(value.trim());
}

export interface GithubConnectionStatus {
  isConnected: boolean;
  connected: boolean;
  provider: 'github';
  displayName: string | null;
  accountLogin: string | null;
  installationId: string | null;
  host: string;
  organizationId: string | null;
  projectId: null;
  scopes: string[];
  status: 'active' | 'error' | 'disconnected';
  lastValidatedAt: string | null;
  lastValidationError: string | null;
  connectedBy: string | null;
  expiresAt: null;
  allowedResources: {
    repositories?: string[];
    owners?: string[];
  };
}

export interface GithubInstallationAccess {
  installationId: string;
  accountLogin: string;
  token: string;
  /**
   * Stored allow-list: GitHub numeric repo IDs and/or `owner/name`.
   * Existing rows use full names. Match with `matchesAllowedGithubRepo`.
   */
  allowedRepoIds: string[];
  allowedRepositories: string[];
}

export function matchesAllowedGithubRepo(
  repo: { id?: string | number | null; fullName: string },
  allowedRepoIds: string[],
): boolean {
  if (allowedRepoIds.length === 0) return true;
  const allowed = new Set(
    allowedRepoIds.map((value) => value.trim().toLowerCase()).filter(Boolean),
  );
  if (allowed.has(repo.fullName.toLowerCase())) return true;
  if (repo.id == null) return false;
  return allowed.has(String(repo.id).toLowerCase());
}

/** Full names from a mixed allow-list. Numeric IDs are omitted. */
export function githubFullNamesFromAllowed(allowedRepoIds: string[]): string[] {
  return allowedRepoIds.map((value) => value.trim()).filter((value) => value.includes('/'));
}

interface GithubCachedToken {
  token: string;
  expiresAt: string;
}

export type GithubEncryptedTokenPayload = GithubCachedToken;

export interface GithubAppInfo {
  id: number;
  slug: string;
  name: string;
}

export interface GithubInstallationApi {
  id: number;
  account?: {
    login?: string;
    type?: string;
  } | null;
  repository_selection?: 'all' | 'selected';
  suspended_at?: string | null;
}

export interface GithubInstallationRepositoriesApi {
  total_count?: number;
  repositories?: Array<{
    id?: number;
    name?: string;
    full_name?: string;
    private?: boolean;
    html_url?: string;
    default_branch?: string;
    updated_at?: string;
  }>;
}
