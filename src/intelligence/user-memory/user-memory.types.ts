import type { UserMemoryType } from '@/database/schema';

export interface UserMemoryIndexEntry {
  name: string;
  description: string;
  type: string;
}

/**
 * The user's memories as one line each, small enough to put in a prompt every
 * turn (about 200 entries / 25 KB). `text` is the ready-to-use list; `total`
 * counts every active memory, so `truncated` says some were left out.
 */
export interface UserMemoryIndex {
  entries: UserMemoryIndexEntry[];
  text: string;
  total: number;
  truncated: boolean;
}

/** One memory as agents read and write it through the MCP memory tools. */
export interface UserMemoryEntry {
  name: string;
  title: string;
  description: string;
  type: string;
  body: string;
  source: string;
  confidence: number;
  createdAt: string;
  updatedAt: string;
  lastReferencedAt: string;
  expiresAt: string | null;
}

export interface UserMemoryWriteInput {
  name?: string;
  title: string;
  description: string;
  type: UserMemoryType;
  body: string;
}

/**
 * Why memories are being read. `interactive` (the default) is a person
 * talking to Flow, so the memories returned count as used; `background`
 * (briefings, prep facts) reads without marking them used, so background jobs
 * don't keep stale memories from being evicted.
 */
export const MEMORY_READ_PURPOSES = ['interactive', 'background'] as const;
export type MemoryReadPurpose = (typeof MEMORY_READ_PURPOSES)[number];
