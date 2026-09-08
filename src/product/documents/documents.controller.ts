import {
  Controller,
  Get,
  Post,
  Patch,
  Delete,
  Body,
  Param,
  BadRequestException,
  HttpCode,
  Res,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import type { Response } from 'express';
import { CurrentUser } from '@/core/common/decorators/current-user.decorator';
import type { RequestUser } from '@/identity/session/types';
import { DocumentsService, type DocumentActor } from './documents.service';
import { DOCUMENT_CAPABILITIES } from './documents.parser';

@Controller('api/documents')
export class DocumentsController {
  constructor(private readonly documents: DocumentsService) {}
  private actor(user: RequestUser): DocumentActor {
    if (!user?.activeOrganizationId)
      throw new BadRequestException('Select a workspace to manage documents.');
    return {
      userId: user.id,
      organizationId: user.activeOrganizationId,
      name: user.name ?? undefined,
      role: user.membership?.role,
    };
  }
  @Get('capabilities') capabilities() {
    return this.documents.capabilities();
  }
  @Get() list(@CurrentUser() user: RequestUser) {
    return this.documents.list(this.actor(user));
  }
  @Get('context/:conversationId') context(
    @CurrentUser() user: RequestUser,
    @Param('conversationId') id: string,
  ) {
    return this.documents.getContext(this.actor(user), id);
  }
  @Post()
  @UseInterceptors(
    FileInterceptor('file', {
      limits: { fileSize: DOCUMENT_CAPABILITIES.maxBytes, files: 1, fields: 1 },
    }),
  )
  upload(
    @CurrentUser() user: RequestUser,
    @UploadedFile() file: { originalname: string; buffer: Buffer } | undefined,
    @Body('origin') origin: string,
  ) {
    if (!file) throw new BadRequestException('Choose a document to upload.');
    return this.documents.upload(this.actor(user), file.originalname, file.buffer, origin);
  }
  @Get(':id') get(@CurrentUser() user: RequestUser, @Param('id') id: string) {
    return this.documents.get(this.actor(user), id);
  }
  @Patch(':id') update(
    @CurrentUser() user: RequestUser,
    @Param('id') id: string,
    @Body() body: unknown,
  ) {
    return this.documents.update(this.actor(user), id, body);
  }
  @Post(':id/retry') retry(@CurrentUser() user: RequestUser, @Param('id') id: string) {
    return this.documents.retry(this.actor(user), id);
  }
  @Delete(':id')
  @HttpCode(204)
  async delete(@CurrentUser() user: RequestUser, @Param('id') id: string) {
    await this.documents.delete(this.actor(user), id);
  }
  @Get(':id/download')
  async download(
    @CurrentUser() user: RequestUser,
    @Param('id') id: string,
    @Res() response: Response,
  ) {
    const file = await this.documents.download(this.actor(user), id);
    response.setHeader('Content-Type', file.mediaType);
    response.setHeader(
      'Content-Disposition',
      `attachment; filename*=UTF-8''${encodeURIComponent(file.name)}`,
    );
    response.setHeader('Cache-Control', 'no-store');
    response.send(file.bytes);
  }
}
