const RUN_ERROR_DID_NOT_START =
  "This run didn't start in time. Try running it again.";
const RUN_ERROR_TOOK_TOO_LONG =
  "This run took too long and was stopped. Try running it again.";
const RUN_ERROR_COULD_NOT_START =
  "This run couldn't be started. Try again in a moment.";
const RUN_ERROR_CANCELLED = "This run was cancelled.";
const RUN_ERROR_FAILED = "This run didn't finish. Try running it again.";

const CUSTOMER_FACING_RUN_ERRORS = new Set([
  RUN_ERROR_DID_NOT_START,
  RUN_ERROR_TOOK_TOO_LONG,
  RUN_ERROR_COULD_NOT_START,
  RUN_ERROR_CANCELLED,
  RUN_ERROR_FAILED,
]);

/**
 * Schedule run.error is persisted as an ops diagnostic. The public API must
 * never return worker, Inngest, meeting-service, or exception text.
 */
export function toCustomerFacingRunError(
  error: string | null | undefined,
): string | null {
  if (!error) return null;
  const text = error.trim();
  if (!text) return null;
  if (CUSTOMER_FACING_RUN_ERRORS.has(text)) return text;

  const lower = text.toLowerCase();
  if (
    lower.includes("never picked up") ||
    lower.includes("inngest") ||
    lower.includes("meeting service") ||
    /\bworker\b/.test(lower)
  ) {
    return RUN_ERROR_DID_NOT_START;
  }
  if (lower.includes("timed out") || lower.includes("timeout")) {
    return RUN_ERROR_TOOK_TOO_LONG;
  }
  if (lower.includes("enqueue") || lower.includes("could not start")) {
    return RUN_ERROR_COULD_NOT_START;
  }
  if (lower.includes("cancelled") || lower.includes("canceled")) {
    return RUN_ERROR_CANCELLED;
  }
  return RUN_ERROR_FAILED;
}
