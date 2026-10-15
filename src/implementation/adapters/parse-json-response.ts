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
 * (and `{ code, message }` on 401), Tembo sends `{ error: "..." }`, Devin
 * sends RFC 9457 `{ detail, error_code }`.
 */
export function toCodingAgentApiError(
  vendor: string,
  status: number,
  parsed: unknown,
): CodingAgentApiError {
  const body = asRecord(parsed);
  const nested = asRecord(body?.error);
  const summary =
    asString(nested?.message) ??
    asString(body?.error) ??
    asString(body?.message) ??
    asString(body?.detail) ??
    validationDetail(body?.detail);
  // RFC 9457 422s pair a generic `detail` with the field errors in `errors`.
  const fieldErrors = validationDetail(body?.errors);
  const message =
    summary && fieldErrors
      ? `${summary}: ${fieldErrors}`
      : (summary ?? fieldErrors ?? `${vendor} API ${status}`);
  const code = asString(nested?.code) ?? asString(body?.code) ?? asString(body?.error_code);
  return new CodingAgentApiError(message, status, code);
}

/** 422 bodies list field errors as `[{ loc, msg }]` instead of a string. */
function validationDetail(value: unknown): string | null {
  if (!Array.isArray(value)) return null;
  const messages = value
    .map((item) => {
      const record = asRecord(item);
      const message = asString(record?.msg) ?? asString(record?.message);
      if (!message) return null;
      const loc = Array.isArray(record?.loc) ? record.loc.filter((part) => part !== 'body') : [];
      return loc.length ? `${loc.join('.')}: ${message}` : message;
    })
    .filter((message): message is string => Boolean(message));
  return messages.length ? messages.join('; ') : null;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function asString(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}
