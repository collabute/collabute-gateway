const PLATFORM_ADMIN_EMAILS = new Set(['behrooz@collabute.com']);

export function isPlatformAdmin(email: string | null | undefined): boolean {
  const normalized = email?.trim().toLowerCase() ?? '';
  return PLATFORM_ADMIN_EMAILS.has(normalized);
}
