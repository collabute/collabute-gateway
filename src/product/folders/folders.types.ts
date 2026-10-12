import { z } from 'zod';

// Create folder request
export const createFolderSchema = z.object({
  name: z.string().min(1).max(100),
  color: z
    .string()
    .regex(/^#[0-9A-Fa-f]{6}$/)
    .default('#3B82F6'),
  icon: z.string().max(50).optional(),
  instructions: z.string().max(4000).optional(),
});

export type CreateFolderDto = z.infer<typeof createFolderSchema>;

// Update folder request
export const updateFolderSchema = z.object({
  name: z.string().min(1).max(100).optional(),
  color: z
    .string()
    .regex(/^#[0-9A-Fa-f]{6}$/)
    .optional(),
  icon: z.string().max(50).nullable().optional(),
  sortOrder: z.number().int().min(0).optional(),
  pinned: z.boolean().optional(),
  instructions: z.string().max(4000).nullable().optional(),
});

export type UpdateFolderDto = z.infer<typeof updateFolderSchema>;

// Reorder folders request: every id in display order
export const reorderFoldersSchema = z.object({
  folderIds: z.array(z.string().min(1)).min(1).max(500),
});

export type ReorderFoldersDto = z.infer<typeof reorderFoldersSchema>;

// Add items to folder request
export const folderItemSchema = z.object({
  type: z.enum(['meeting', 'task', 'event']),
  id: z.string().min(1),
});

export const addItemsToFolderSchema = z.object({
  items: z.array(folderItemSchema).min(1).max(50),
});

export type FolderItem = z.infer<typeof folderItemSchema>;
export type AddItemsToFolderDto = z.infer<typeof addItemsToFolderSchema>;

// Folder counts response
export interface FolderCounts {
  meetings: number;
  tasks: number;
  events: number;
}

// Folder response
export interface FolderResponse {
  id: string;
  name: string;
  color: string;
  icon: string | null;
  sortOrder: number;
  pinned: boolean;
  instructions: string | null;
  counts: FolderCounts;
  createdAt: string;
  updatedAt: string;
}

// A folder's guidance for the chat agent
export interface FolderInstructions {
  name: string;
  instructions: string;
}

// List folders response
export interface ListFoldersResponse {
  folders: FolderResponse[];
}

// Folder content item types (what's inside a folder)
export interface FolderMeetingContent {
  type: 'meeting';
  id: string;
  title: string | null;
  source: string;
  status: string;
  scheduledStart: string | null;
  actualStart: string | null;
  actualEnd: string | null;
  createdAt: string;
  participantCount: number;
  taskCount: number;
  hasTranscription: boolean;
}

export interface FolderTaskContent {
  type: 'task';
  id: string;
  title: string;
  status: string;
  priority: string;
  createdAt: string;
  meetingId: string | null;
}

export interface FolderEventContent {
  type: 'event';
  id: string;
  title: string;
  startTime: string;
  endTime: string;
  meetingUrl: string | null;
  attendees: string[];
}

export type FolderContentItem = FolderMeetingContent | FolderTaskContent | FolderEventContent;

export interface GetFolderItemsResponse {
  items: FolderContentItem[];
  total: number;
  folder: FolderResponse;
}
