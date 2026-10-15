/** `GET /v3/self` for a Devin service-user key or personal access token. */
export interface DevinSelf {
  principal_type?: string;
  org_id?: string | null;
  /** PATs only: the org their Devin sessions run in. */
  devin_sessions_org_id?: string | null;
  service_user_name?: string;
  user_name?: string;
}

/** The org Devin sessions are created in, or null for enterprise-only keys. */
export function devinOrgId(self: DevinSelf): string | null {
  return nonEmpty(self.org_id) ?? nonEmpty(self.devin_sessions_org_id);
}

export function devinPrincipalName(self: DevinSelf): string | null {
  return nonEmpty(self.service_user_name) ?? nonEmpty(self.user_name);
}

export const DEVIN_NO_ORG_MESSAGE =
  "This Devin key isn't tied to an organization. Create a service user in your Devin organization (Settings → Devin API) and use its key.";

function nonEmpty(value: string | null | undefined): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}
