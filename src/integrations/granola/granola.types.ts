import { z } from 'zod';
import type {
  GranolaImportItemMetadata,
  GranolaImportJobStatus,
  GranolaImportSource,
} from '@/database/schema';

export const GRANOLA_API_BASE = 'https://public-api.granola.ai';
export const GRANOLA_API_KEY_PREFIX = 'grn_';

export const GranolaConnectSchema = z.object({
  apiKey: z.string().trim().min(1),
});

export const GranolaPreviewCsvSchema = z.object({
  csv: z.string().min(1),
});

export interface GranolaConnectionStatus {
  connected: boolean;
  keyLastFour: string | null;
  validatedAt: string | null;
  lastError: string | null;
  latestJob: GranolaImportJobView | null;
}

export interface GranolaImportFailure {
  externalId: string;
  title: string;
  error: string;
}

export interface GranolaImportJobView {
  id: string;
  source: GranolaImportSource;
  status: GranolaImportJobStatus;
  total: number;
  imported: number;
  skipped: number;
  failed: number;
  error: string | null;
  startedAt: string | null;
  completedAt: string | null;
  failures: GranolaImportFailure[];
}

export interface GranolaImportPreview {
  jobId: string;
  source: GranolaImportSource;
  noteCount: number;
  /** True when the API list had more notes than the preview sampled. */
  noteCountIsPartial: boolean;
  earliestNoteAt: string | null;
  latestNoteAt: string | null;
  folders: string[];
}

/** Normalized note shared by the API mapper and the CSV parser. */
export interface GranolaNormalizedNote {
  externalId: string;
  title: string;
  content: string;
  metadata: GranolaImportItemMetadata;
}

// Granola public API shapes (subset we read).

export interface GranolaApiUser {
  name?: string | null;
  email?: string | null;
}

export interface GranolaApiFolder {
  id: string;
  name: string;
  parent_folder_id?: string | null;
}

export interface GranolaApiNoteSummary {
  id: string;
  title: string | null;
  owner?: GranolaApiUser | null;
  created_at: string;
  updated_at: string;
}

export interface GranolaApiNote extends GranolaApiNoteSummary {
  web_url?: string | null;
  calendar_event?: {
    event_title?: string | null;
    scheduled_start_time?: string | null;
    scheduled_end_time?: string | null;
  } | null;
  attendees?: GranolaApiUser[] | null;
  folder_membership?: GranolaApiFolder[] | null;
  summary_text?: string | null;
  summary_markdown?: string | null;
  private_notes_text?: string | null;
  private_notes_markdown?: string | null;
}

export interface GranolaApiPage<T> {
  items: T[];
  hasMore: boolean;
  cursor: string | null;
}
