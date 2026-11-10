import { z } from 'zod';

/** Most approvals the /switch offer gives out. */
export const SWITCH_REQUEST_LIMIT = 10;
/** Days of Pro an approved switcher gets. */
export const SWITCH_PRO_DAYS = 30;

export const SWITCH_APPS = ['Wispr Flow', 'Superwhisper', 'Granola', 'Otter.ai', 'Other'] as const;

export const createSwitchRequestSchema = z.object({
  name: z.string().trim().min(2).max(120),
  email: z.string().trim().email().max(254),
  app: z.enum(SWITCH_APPS),
  plan: z.string().trim().min(2).max(120),
  note: z.string().trim().max(400).optional(),
  // Honeypot: real people never fill it.
  website: z.string().max(200).optional().default(''),
});

export type CreateSwitchRequestInput = z.infer<typeof createSwitchRequestSchema>;

/** Largest receipt we accept. collabute.ai shrinks big screenshots before sending. */
export const SWITCH_RECEIPT_MAX_BYTES = 8 * 1024 * 1024;

export interface SwitchReceipt {
  buffer: Buffer;
  originalname: string;
  mimetype: string;
}

export interface CheckedReceipt extends SwitchReceipt {
  extension: string;
}

const startsWith = (buffer: Buffer, bytes: number[], offset = 0) =>
  buffer.length >= offset + bytes.length && bytes.every((byte, index) => buffer[offset + index] === byte);

/**
 * What the file really is, from its first bytes, never from the name or the
 * declared type. Null for anything that isn't a PNG, JPEG, WebP, HEIC or PDF.
 */
export function receiptKind(buffer: Buffer): { mimeType: string; extension: string } | null {
  if (startsWith(buffer, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return { mimeType: 'image/png', extension: 'png' };
  if (startsWith(buffer, [0xff, 0xd8, 0xff])) return { mimeType: 'image/jpeg', extension: 'jpg' };
  if (startsWith(buffer, [0x52, 0x49, 0x46, 0x46]) && startsWith(buffer, [0x57, 0x45, 0x42, 0x50], 8)) {
    return { mimeType: 'image/webp', extension: 'webp' };
  }
  if (startsWith(buffer, [0x25, 0x50, 0x44, 0x46, 0x2d])) return { mimeType: 'application/pdf', extension: 'pdf' };
  if (startsWith(buffer, [0x66, 0x74, 0x79, 0x70], 4)) {
    const brand = buffer.subarray(8, 12).toString('ascii');
    if (['heic', 'heix', 'heim', 'heis', 'mif1', 'msf1'].includes(brand)) return { mimeType: 'image/heic', extension: 'heic' };
  }
  return null;
}

/** The receipt as stored: checked type, a name safe to show in /admin. Null when it isn't an accepted file. */
export function checkReceipt(file: SwitchReceipt): CheckedReceipt | null {
  if (file.buffer.length === 0 || file.buffer.length > SWITCH_RECEIPT_MAX_BYTES) return null;
  const kind = receiptKind(file.buffer);
  if (!kind) return null;
  const name = (file.originalname || 'receipt').replace(/[^\p{L}\p{N} ._()-]/gu, '_').slice(0, 120) || 'receipt';
  return { buffer: file.buffer, originalname: name, mimetype: kind.mimeType, extension: kind.extension };
}

export const switchDecisionSchema = z.object({
  decision: z.enum(['approved', 'rejected']),
});

export interface SwitchRequestAdminRow {
  id: string;
  name: string;
  email: string;
  app: string;
  plan: string;
  note: string | null;
  status: string;
  hasAccount: boolean;
  compUntil: string | null;
  decidedAt: string | null;
  createdAt: string;
  receipt: { name: string; mimeType: string; size: number } | null;
}

export interface SwitchRequestsOverview {
  limit: number;
  approved: number;
  requests: SwitchRequestAdminRow[];
}
