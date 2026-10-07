export async function parseJsonResponse<T>(response: Response): Promise<T> {
  const text = await response.text();
  if (!text) return {} as T;
  try {
    return JSON.parse(text) as T;
  } catch {
    return { message: text } as T;
  }
}

/** A non-2xx response from a coding-agent vendor, with a readable message. */
export class CodingAgentApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code: string | null = null,
  ) {
    super(message);
    this.name = 'CodingAgentApiError';
  }
}

/**
 * Vendors disagree on error shape: Cursor sends `{ error: { code, message } }`
 * (and `{ code, message }` on 401), Tembo sends `{ error: "..." }`.
 */
export function toCodingAgentApiError(
  vendor: string,
  status: number,
  parsed: unknown,
): CodingAgentApiError {
  const body = asRecord(parsed);
  const nested = asRecord(body?.error);
  const message =
    asString(nested?.message) ??
    asString(body?.error) ??
    asString(body?.message) ??
    `${vendor} API ${status}`;
  const code = asString(nested?.code) ?? asString(body?.code);
  return new CodingAgentApiError(message, status, code);
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function asString(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}
