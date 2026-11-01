import {
  Controller,
  Get,
  Post,
  Patch,
  Put,
  Delete,
  Body,
  Param,
  Query,
  HttpCode,
  HttpStatus,
  BadRequestException,
} from '@nestjs/common';
import { CurrentUser } from '@/core/common/decorators/current-user.decorator';
import type { RequestUser } from '@/identity/session/types';
import { FoldersService } from './folders.service';
import {
  createFolderSchema,
  updateFolderSchema,
  addItemsToFolderSchema,
  reorderFoldersSchema,
  type CreateFolderDto,
  type UpdateFolderDto,
  type ReorderFoldersDto,
  type AddItemsToFolderDto,
} from './folders.types';

@Controller('api/folders')
export class FoldersController {
  constructor(private readonly foldersService: FoldersService) {}

  @Post()
  async createFolder(@CurrentUser() user: RequestUser, @Body() body: CreateFolderDto) {
    const parsed = createFolderSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException(parsed.error.issues);
    }

    const organizationId = user.activeOrganizationId;
    if (!organizationId) {
      throw new BadRequestException('Organization required to create folders');
    }

    return this.foldersService.createFolder(user.id, organizationId, parsed.data);
  }

  @Get()
  async listFolders(@CurrentUser() user: RequestUser) {
    const folders = await this.foldersService.listFolders(user.id);
    return { folders };
  }

  @Put('order')
  async reorderFolders(@CurrentUser() user: RequestUser, @Body() body: ReorderFoldersDto) {
    const parsed = reorderFoldersSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException(parsed.error.issues);
    }

    const folders = await this.foldersService.reorderFolders(user.id, parsed.data);
    return { folders };
  }

  @Get(':id')
  async getFolder(@CurrentUser() user: RequestUser, @Param('id') folderId: string) {
    return this.foldersService.getFolder(folderId, user.id);
  }

  @Get(':id/items')
  async getFolderItems(@CurrentUser() user: RequestUser, @Param('id') folderId: string) {
    return this.foldersService.getFolderItems(folderId, user.id);
  }

  @Patch(':id')
  async updateFolder(
    @CurrentUser() user: RequestUser,
    @Param('id') folderId: string,
    @Body() body: UpdateFolderDto,
  ) {
    const parsed = updateFolderSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException(parsed.error.issues);
    }

    return this.foldersService.updateFolder(folderId, user.id, parsed.data);
  }

  @Delete(':id')
  @HttpCode(HttpStatus.NO_CONTENT)
  async deleteFolder(@CurrentUser() user: RequestUser, @Param('id') folderId: string) {
    await this.foldersService.deleteFolder(folderId, user.id);
  }

  @Post(':id/items')
  async addItemsToFolder(
    @CurrentUser() user: RequestUser,
    @Param('id') folderId: string,
    @Body() body: AddItemsToFolderDto,
  ) {
    const parsed = addItemsToFolderSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException(parsed.error.issues);
    }

    return this.foldersService.addItemsToFolder(folderId, user.id, parsed.data.items);
  }

  @Get('items/:itemType/:itemId')
  async getItemFolderIds(
    @CurrentUser() user: RequestUser,
    @Param('itemType') itemType: 'meeting' | 'task' | 'event',
    @Param('itemId') itemId: string,
  ) {
    if (!['meeting', 'task', 'event'].includes(itemType)) {
      throw new BadRequestException('Invalid item type. Must be meeting, task, or event.');
    }

    const folderIds = await this.foldersService.getItemFolderIds(user.id, itemType, itemId);
    return { folderIds };
  }

  @Delete(':id/items/:itemId')
  @HttpCode(HttpStatus.NO_CONTENT)
  async removeItemFromFolder(
    @CurrentUser() user: RequestUser,
    @Param('id') folderId: string,
    @Param('itemId') itemId: string,
    @Query('type') itemType: 'meeting' | 'task' | 'event',
  ) {
    if (!['meeting', 'task', 'event'].includes(itemType)) {
      throw new BadRequestException('Invalid item type. Must be meeting, task, or event.');
    }

    await this.foldersService.removeItemFromFolder(folderId, user.id, itemType, itemId);
  }
}
