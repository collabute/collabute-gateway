import { Injectable, Logger, NotFoundException, ConflictException } from '@nestjs/common';
import { eq, and, sql, desc, inArray } from 'drizzle-orm';
import { DrizzleService } from '@/database/drizzle.service';
import {
  folders,
  folderMeetings,
  folderTasks,
  folderCalendarEvents,
  meetings,
  tasks,
  calendarEvents,
} from '@/database/schema';
import type {
  CreateFolderDto,
  UpdateFolderDto,
  ReorderFoldersDto,
  FolderItem,
  FolderResponse,
  FolderCounts,
  GetFolderItemsResponse,
  FolderMeetingContent,
  FolderTaskContent,
  FolderEventContent,
  FolderContentItem,
  FolderInstructions,
} from './folders.types';

@Injectable()
export class FoldersService {
  private readonly logger = new Logger(FoldersService.name);

  constructor(private readonly drizzle: DrizzleService) {}

  async createFolder(
    userId: string,
    organizationId: string,
    dto: CreateFolderDto,
  ): Promise<FolderResponse> {
    const db = this.drizzle.db;

    // Get max sort order for user
    const maxOrderResult = await db
      .select({ maxOrder: sql<number>`COALESCE(MAX(${folders.sortOrder}), -1)` })
      .from(folders)
      .where(eq(folders.userId, userId));

    const nextSortOrder = (maxOrderResult[0]?.maxOrder ?? -1) + 1;

    try {
      const [folder] = await db
        .insert(folders)
        .values({
          name: dto.name,
          color: dto.color,
          icon: dto.icon ?? null,
          instructions: dto.instructions?.trim() || null,
          sortOrder: nextSortOrder,
          userId,
          organizationId,
        })
        .returning();

      this.logger.log(`Created folder ${folder.id} for user ${userId}`);

      return this.formatFolderResponse(folder, { meetings: 0, tasks: 0, events: 0 });
    } catch (error) {
      // Check for unique constraint violation
      if (error instanceof Error && error.message.includes('folders_user_name_unique')) {
        throw new ConflictException(`Folder with name "${dto.name}" already exists`);
      }
      throw error;
    }
  }

  async listFolders(userId: string): Promise<FolderResponse[]> {
    const db = this.drizzle.db;

    // Single optimized query using LEFT JOINs with COUNT DISTINCT
    const foldersWithCounts = await db
      .select({
        id: folders.id,
        name: folders.name,
        color: folders.color,
        icon: folders.icon,
        sortOrder: folders.sortOrder,
        pinned: folders.pinned,
        instructions: folders.instructions,
        createdAt: folders.createdAt,
        updatedAt: folders.updatedAt,
        meetingCount: sql<number>`COUNT(DISTINCT ${folderMeetings.meetingId})`.mapWith(Number),
        taskCount: sql<number>`COUNT(DISTINCT ${folderTasks.taskId})`.mapWith(Number),
        eventCount: sql<number>`COUNT(DISTINCT ${folderCalendarEvents.calendarEventId})`.mapWith(
          Number,
        ),
      })
      .from(folders)
      .leftJoin(folderMeetings, eq(folderMeetings.folderId, folders.id))
      .leftJoin(folderTasks, eq(folderTasks.folderId, folders.id))
      .leftJoin(folderCalendarEvents, eq(folderCalendarEvents.folderId, folders.id))
      .where(eq(folders.userId, userId))
      .groupBy(folders.id)
      .orderBy(desc(folders.pinned), folders.sortOrder);

    return foldersWithCounts.map((f) =>
      this.formatFolderResponse(
        {
          id: f.id,
          name: f.name,
          color: f.color,
          icon: f.icon,
          sortOrder: f.sortOrder,
          pinned: f.pinned,
          instructions: f.instructions,
          createdAt: f.createdAt,
          updatedAt: f.updatedAt,
        },
        {
          meetings: f.meetingCount ?? 0,
          tasks: f.taskCount ?? 0,
          events: f.eventCount ?? 0,
        },
      ),
    );
  }

  async getFolder(folderId: string, userId: string): Promise<FolderResponse> {
    const db = this.drizzle.db;

    const [folder] = await db
      .select()
      .from(folders)
      .where(and(eq(folders.id, folderId), eq(folders.userId, userId)));

    if (!folder) {
      throw new NotFoundException('Folder not found');
    }

    const counts = await this.getFolderCounts(folderId);

    return this.formatFolderResponse(folder, counts);
  }

  async updateFolder(
    folderId: string,
    userId: string,
    dto: UpdateFolderDto,
  ): Promise<FolderResponse> {
    const db = this.drizzle.db;

    // Check folder exists and belongs to user
    const [existing] = await db
      .select()
      .from(folders)
      .where(and(eq(folders.id, folderId), eq(folders.userId, userId)));

    if (!existing) {
      throw new NotFoundException('Folder not found');
    }

    try {
      const [updated] = await db
        .update(folders)
        .set({
          ...(dto.name !== undefined && { name: dto.name }),
          ...(dto.color !== undefined && { color: dto.color }),
          ...(dto.icon !== undefined && { icon: dto.icon }),
          ...(dto.sortOrder !== undefined && { sortOrder: dto.sortOrder }),
          ...(dto.pinned !== undefined && { pinned: dto.pinned }),
          ...(dto.instructions !== undefined && {
            instructions: dto.instructions?.trim() || null,
          }),
        })
        .where(eq(folders.id, folderId))
        .returning();

      const counts = await this.getFolderCounts(folderId);

      this.logger.log(`Updated folder ${folderId}`);

      return this.formatFolderResponse(updated, counts);
    } catch (error) {
      if (error instanceof Error && error.message.includes('folders_user_name_unique')) {
        throw new ConflictException(`Folder with name "${dto.name}" already exists`);
      }
      throw error;
    }
  }

  /** Saves a new display order: each folder's sortOrder becomes its index in the list. */
  async reorderFolders(userId: string, dto: ReorderFoldersDto): Promise<FolderResponse[]> {
    const db = this.drizzle.db;
    const folderIds = [...new Set(dto.folderIds)];

    const owned = await db
      .select({ id: folders.id })
      .from(folders)
      .where(and(eq(folders.userId, userId), inArray(folders.id, folderIds)));

    if (owned.length !== folderIds.length) {
      throw new NotFoundException('Folder not found');
    }

    await db.transaction(async (tx) => {
      for (const [index, id] of folderIds.entries()) {
        await tx
          .update(folders)
          .set({ sortOrder: index })
          .where(and(eq(folders.id, id), eq(folders.userId, userId)));
      }
    });

    return this.listFolders(userId);
  }

  async deleteFolder(folderId: string, userId: string): Promise<void> {
    const db = this.drizzle.db;

    const result = await db
      .delete(folders)
      .where(and(eq(folders.id, folderId), eq(folders.userId, userId)))
      .returning({ id: folders.id });

    if (result.length === 0) {
      throw new NotFoundException('Folder not found');
    }

    this.logger.log(`Deleted folder ${folderId}`);
  }

  async addItemsToFolder(
    folderId: string,
    userId: string,
    items: FolderItem[],
  ): Promise<{ added: number }> {
    const db = this.drizzle.db;

    // Verify folder belongs to user
    const [folder] = await db
      .select({ id: folders.id })
      .from(folders)
      .where(and(eq(folders.id, folderId), eq(folders.userId, userId)));

    if (!folder) {
      throw new NotFoundException('Folder not found');
    }

    let addedCount = 0;

    // Group items by type for batch operations
    const meetings = items.filter((i) => i.type === 'meeting');
    const tasks = items.filter((i) => i.type === 'task');
    const events = items.filter((i) => i.type === 'event');

    // Insert meetings
    if (meetings.length > 0) {
      const result = await db
        .insert(folderMeetings)
        .values(meetings.map((m) => ({ folderId, meetingId: m.id })))
        .onConflictDoNothing()
        .returning({ id: folderMeetings.id });
      addedCount += result.length;
    }

    // Insert tasks
    if (tasks.length > 0) {
      const result = await db
        .insert(folderTasks)
        .values(tasks.map((t) => ({ folderId, taskId: t.id })))
        .onConflictDoNothing()
        .returning({ id: folderTasks.id });
      addedCount += result.length;
    }

    // Insert events
    if (events.length > 0) {
      const result = await db
        .insert(folderCalendarEvents)
        .values(events.map((e) => ({ folderId, calendarEventId: e.id })))
        .onConflictDoNothing()
        .returning({ id: folderCalendarEvents.id });
      addedCount += result.length;
    }

    this.logger.log(`Added ${addedCount} items to folder ${folderId}`);

    return { added: addedCount };
  }

  async removeItemFromFolder(
    folderId: string,
    userId: string,
    itemType: 'meeting' | 'task' | 'event',
    itemId: string,
  ): Promise<void> {
    const db = this.drizzle.db;

    // Verify folder belongs to user
    const [folder] = await db
      .select({ id: folders.id })
      .from(folders)
      .where(and(eq(folders.id, folderId), eq(folders.userId, userId)));

    if (!folder) {
      throw new NotFoundException('Folder not found');
    }

    let deleted = false;

    switch (itemType) {
      case 'meeting': {
        const result = await db
          .delete(folderMeetings)
          .where(and(eq(folderMeetings.folderId, folderId), eq(folderMeetings.meetingId, itemId)))
          .returning({ id: folderMeetings.id });
        deleted = result.length > 0;
        break;
      }
      case 'task': {
        const result = await db
          .delete(folderTasks)
          .where(and(eq(folderTasks.folderId, folderId), eq(folderTasks.taskId, itemId)))
          .returning({ id: folderTasks.id });
        deleted = result.length > 0;
        break;
      }
      case 'event': {
        const result = await db
          .delete(folderCalendarEvents)
          .where(
            and(
              eq(folderCalendarEvents.folderId, folderId),
              eq(folderCalendarEvents.calendarEventId, itemId),
            ),
          )
          .returning({ id: folderCalendarEvents.id });
        deleted = result.length > 0;
        break;
      }
    }

    if (!deleted) {
      throw new NotFoundException('Item not found in folder');
    }

    this.logger.log(`Removed ${itemType} ${itemId} from folder ${folderId}`);
  }

  async getItemFolderIds(
    userId: string,
    itemType: 'meeting' | 'task' | 'event',
    itemId: string,
  ): Promise<string[]> {
    const db = this.drizzle.db;

    let folderIds: string[] = [];

    switch (itemType) {
      case 'meeting': {
        const results = await db
          .select({ folderId: folderMeetings.folderId })
          .from(folderMeetings)
          .innerJoin(folders, eq(folders.id, folderMeetings.folderId))
          .where(and(eq(folderMeetings.meetingId, itemId), eq(folders.userId, userId)));
        folderIds = results.map((r) => r.folderId);
        break;
      }
      case 'task': {
        const results = await db
          .select({ folderId: folderTasks.folderId })
          .from(folderTasks)
          .innerJoin(folders, eq(folders.id, folderTasks.folderId))
          .where(and(eq(folderTasks.taskId, itemId), eq(folders.userId, userId)));
        folderIds = results.map((r) => r.folderId);
        break;
      }
      case 'event': {
        const results = await db
          .select({ folderId: folderCalendarEvents.folderId })
          .from(folderCalendarEvents)
          .innerJoin(folders, eq(folders.id, folderCalendarEvents.folderId))
          .where(and(eq(folderCalendarEvents.calendarEventId, itemId), eq(folders.userId, userId)));
        folderIds = results.map((r) => r.folderId);
        break;
      }
    }

    return folderIds;
  }

  /**
   * The user's folder instructions that apply to these items: one entry per
   * folder holding any of them, skipping folders without instructions.
   */
  async getInstructionsForItems(
    userId: string,
    items: { meetingIds?: string[]; taskIds?: string[]; eventIds?: string[] },
  ): Promise<FolderInstructions[]> {
    const db = this.drizzle.db;
    const meetingIds = [...new Set(items.meetingIds?.filter(Boolean) ?? [])];
    const taskIds = [...new Set(items.taskIds?.filter(Boolean) ?? [])];
    const eventIds = [...new Set(items.eventIds?.filter(Boolean) ?? [])];
    if (meetingIds.length + taskIds.length + eventIds.length === 0) return [];

    const folderIds = new Set<string>();
    const collect = (rows: { folderId: string }[]) =>
      rows.forEach((row) => folderIds.add(row.folderId));

    if (meetingIds.length > 0) {
      collect(
        await db
          .select({ folderId: folderMeetings.folderId })
          .from(folderMeetings)
          .where(inArray(folderMeetings.meetingId, meetingIds)),
      );
    }
    if (taskIds.length > 0) {
      collect(
        await db
          .select({ folderId: folderTasks.folderId })
          .from(folderTasks)
          .where(inArray(folderTasks.taskId, taskIds)),
      );
    }
    if (eventIds.length > 0) {
      collect(
        await db
          .select({ folderId: folderCalendarEvents.folderId })
          .from(folderCalendarEvents)
          .where(inArray(folderCalendarEvents.calendarEventId, eventIds)),
      );
    }
    if (folderIds.size === 0) return [];

    const rows = await db
      .select({ name: folders.name, instructions: folders.instructions })
      .from(folders)
      .where(and(eq(folders.userId, userId), inArray(folders.id, [...folderIds])))
      .orderBy(desc(folders.pinned), folders.sortOrder);

    return rows
      .filter((row): row is FolderInstructions => Boolean(row.instructions?.trim()))
      .map((row) => ({ name: row.name, instructions: row.instructions.trim() }));
  }

  async getFolderItems(folderId: string, userId: string): Promise<GetFolderItemsResponse> {
    const db = this.drizzle.db;

    // First verify folder belongs to user and get folder details
    const [folder] = await db
      .select()
      .from(folders)
      .where(and(eq(folders.id, folderId), eq(folders.userId, userId)));

    if (!folder) {
      throw new NotFoundException('Folder not found');
    }

    const counts = await this.getFolderCounts(folderId);

    // Fetch meetings
    const meetingsResult = await db
      .select({
        id: meetings.id,
        title: meetings.title,
        source: meetings.source,
        status: meetings.status,
        scheduledStart: meetings.scheduledStart,
        actualStart: meetings.actualStart,
        actualEnd: meetings.actualEnd,
        createdAt: meetings.createdAt,
        addedAt: folderMeetings.addedAt,
      })
      .from(folderMeetings)
      .innerJoin(meetings, eq(meetings.id, folderMeetings.meetingId))
      .where(eq(folderMeetings.folderId, folderId));

    const meetingItems: FolderMeetingContent[] = meetingsResult.map((m) => ({
      type: 'meeting' as const,
      id: m.id,
      title: m.title,
      source: m.source,
      status: m.status,
      scheduledStart: m.scheduledStart?.toISOString() ?? null,
      actualStart: m.actualStart?.toISOString() ?? null,
      actualEnd: m.actualEnd?.toISOString() ?? null,
      createdAt: m.createdAt.toISOString(),
      participantCount: 0, // Would need join to get this
      taskCount: 0,
      hasTranscription: false,
    }));

    // Fetch tasks
    const tasksResult = await db
      .select({
        id: tasks.id,
        title: tasks.title,
        status: tasks.status,
        priority: tasks.priority,
        createdAt: tasks.createdAt,
        meetingId: tasks.meetingId,
        addedAt: folderTasks.addedAt,
      })
      .from(folderTasks)
      .innerJoin(tasks, eq(tasks.id, folderTasks.taskId))
      .where(eq(folderTasks.folderId, folderId));

    const taskItems: FolderTaskContent[] = tasksResult.map((t) => ({
      type: 'task' as const,
      id: t.id,
      title: t.title,
      status: t.status,
      priority: t.priority,
      createdAt: t.createdAt.toISOString(),
      meetingId: t.meetingId,
    }));

    // Fetch calendar events
    const eventsResult = await db
      .select({
        id: calendarEvents.id,
        title: calendarEvents.title,
        startTime: calendarEvents.startTime,
        endTime: calendarEvents.endTime,
        meetingUrl: calendarEvents.meetingUrl,
        attendees: calendarEvents.attendees,
        addedAt: folderCalendarEvents.addedAt,
      })
      .from(folderCalendarEvents)
      .innerJoin(calendarEvents, eq(calendarEvents.id, folderCalendarEvents.calendarEventId))
      .where(eq(folderCalendarEvents.folderId, folderId));

    const eventItems: FolderEventContent[] = eventsResult.map((e) => ({
      type: 'event' as const,
      id: e.id,
      title: e.title,
      startTime: e.startTime.toISOString(),
      endTime: e.endTime.toISOString(),
      meetingUrl: e.meetingUrl,
      attendees: e.attendees ?? [],
    }));

    // Combine and sort by addedAt descending
    const allItems: FolderContentItem[] = [...meetingItems, ...taskItems, ...eventItems].sort(
      (a, b) => {
        const aDate =
          'addedAt' in a && a.addedAt ? new Date(a.addedAt as string | Date).getTime() : 0;
        const bDate =
          'addedAt' in b && b.addedAt ? new Date(b.addedAt as string | Date).getTime() : 0;
        return bDate - aDate;
      },
    );

    return {
      items: allItems,
      total: allItems.length,
      folder: this.formatFolderResponse(folder, counts),
    };
  }

  private async getFolderCounts(folderId: string): Promise<FolderCounts> {
    const db = this.drizzle.db;

    const [meetingCount] = await db
      .select({ count: sql<number>`COUNT(*)` })
      .from(folderMeetings)
      .where(eq(folderMeetings.folderId, folderId));

    const [taskCount] = await db
      .select({ count: sql<number>`COUNT(*)` })
      .from(folderTasks)
      .where(eq(folderTasks.folderId, folderId));

    const [eventCount] = await db
      .select({ count: sql<number>`COUNT(*)` })
      .from(folderCalendarEvents)
      .where(eq(folderCalendarEvents.folderId, folderId));

    return {
      meetings: Number(meetingCount?.count ?? 0),
      tasks: Number(taskCount?.count ?? 0),
      events: Number(eventCount?.count ?? 0),
    };
  }

  private formatFolderResponse(
    folder: {
      id: string;
      name: string;
      color: string;
      icon: string | null;
      sortOrder: number;
      pinned: boolean;
      instructions: string | null;
      createdAt: Date;
      updatedAt: Date;
    },
    counts: FolderCounts,
  ): FolderResponse {
    return {
      id: folder.id,
      name: folder.name,
      color: folder.color,
      icon: folder.icon,
      sortOrder: folder.sortOrder,
      pinned: folder.pinned,
      instructions: folder.instructions,
      counts,
      createdAt: folder.createdAt.toISOString(),
      updatedAt: folder.updatedAt.toISOString(),
    };
  }
}
