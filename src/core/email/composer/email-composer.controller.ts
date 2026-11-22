import { BadRequestException, Body, Controller, Delete, Get, Param, Patch, Post, UseGuards } from '@nestjs/common';
import { z } from 'zod';
import { CurrentUser } from '@/core/common/decorators/current-user.decorator';
import type { RequestUser } from '@/identity/session/types';
import { PlatformAdminGuard } from '@/product/platform-admin/platform-admin.guard';
import { AUTOMATION_CONDITION_KEYS, AUTOMATION_EVENT_KEYS } from './automation-catalog';
import { compileEmail, GMAIL_CLIP_BYTES } from './compile-email';
import { EmailAssetsService } from './email-assets.service';
import { EmailAutomationsService } from './email-automations.service';
import { EmailCampaignsService } from './email-campaigns.service';
import { EmailTemplatesService, TEMPLATE_CATEGORIES } from './email-templates.service';
import { applyMergeTags, MERGE_TAGS, sampleMergeValues, unknownMergeTags } from './merge-tags';

const MAX_CONTENT = 1_500_000;
const format = z.enum(['mjml', 'html']);
const content = z.string().max(MAX_CONTENT).nullable();
const email = z.string().trim().toLowerCase().email().max(320);

const audience = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('all') }),
  z.object({ kind: z.literal('plan'), plans: z.array(z.enum(['free', 'lite', 'pro', 'ultra', 'team'])).min(1) }),
  z.object({ kind: z.literal('paying') }),
  z.object({ kind: z.literal('trial') }),
  z.object({ kind: z.literal('coupon') }),
  z.object({ kind: z.literal('list'), emails: z.array(z.string().max(100_000)).max(20_000) }),
]);

const templateInput = z.object({
  name: z.string().trim().min(1).max(200),
  description: z.string().max(1000).nullable().optional(),
  category: z.enum(TEMPLATE_CATEGORIES).optional(),
  subject: z.string().max(300).optional(),
  preheader: z.string().max(300).nullable().optional(),
  format: format.optional(),
  mjml: content.optional(),
  html: content.optional(),
});

const campaignPatch = z.object({
  name: z.string().trim().min(1).max(200).optional(),
  subject: z.string().max(300).optional(),
  preheader: z.string().max(300).nullable().optional(),
  format: format.optional(),
  mjml: content.optional(),
  html: content.optional(),
  fromName: z.string().trim().max(100).optional(),
  replyTo: email.optional(),
  audience: audience.optional(),
});

const condition = z.object({ key: z.enum(AUTOMATION_CONDITION_KEYS as [string, ...string[]]), negate: z.boolean() });

const automationPatch = z.object({
  name: z.string().trim().min(1).max(200).optional(),
  description: z.string().max(1000).nullable().optional(),
  triggerEvent: z.enum(AUTOMATION_EVENT_KEYS as [string, ...string[]]).optional(),
  delayMinutes: z.number().int().min(0).max(90 * 24 * 60).optional(),
  conditions: z.array(condition).max(10).optional(),
  exitConditions: z.array(condition).max(10).optional(),
  frequency: z.enum(['once', 'every_time']).optional(),
  kind: z.enum(['marketing', 'transactional']).optional(),
  subject: z.string().max(300).optional(),
  preheader: z.string().max(300).nullable().optional(),
  format: format.optional(),
  mjml: content.optional(),
  html: content.optional(),
  fromName: z.string().trim().max(100).optional(),
  replyTo: email.optional(),
});

function parse<T extends z.ZodTypeAny>(schema: T, body: unknown): z.infer<T> {
  const parsed = schema.safeParse(body ?? {});
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    throw new BadRequestException(issue ? `${issue.path.join('.') || 'body'}: ${issue.message}` : 'Invalid request.');
  }
  return parsed.data;
}

function admin(user: RequestUser) {
  return { id: user.id, email: user.email, name: user.name };
}

/** The admin email composer: templates, image uploads, campaigns and automations. */
@Controller('api/platform-admin/email-composer')
@UseGuards(PlatformAdminGuard)
export class EmailComposerController {
  constructor(
    private readonly templates: EmailTemplatesService,
    private readonly campaigns: EmailCampaignsService,
    private readonly automations: EmailAutomationsService,
    private readonly assets: EmailAssetsService,
  ) {}

  @Get('merge-tags')
  mergeTags() {
    return { items: MERGE_TAGS };
  }

  @Post('render')
  async render(@Body() body: unknown) {
    const input = parse(
      z.object({
        format,
        mjml: content.optional(),
        html: content.optional(),
        subject: z.string().max(300).optional(),
        preheader: z.string().max(300).nullable().optional(),
        sample: z.record(z.string(), z.string().max(2000)).optional(),
      }),
      body,
    );
    const compiled = await compileEmail(input.format, input);
    const values = { ...sampleMergeValues(), ...input.sample };
    const unknown = unknownMergeTags(input.subject, compiled.html);
    const html = applyMergeTags(compiled.html, values, 'html');
    const sizeBytes = Buffer.byteLength(compiled.html, 'utf8');
    return {
      html,
      text: applyMergeTags(compiled.text, values, 'text'),
      subject: applyMergeTags(input.subject ?? '', values, 'text'),
      errors: [
        ...compiled.errors,
        ...(unknown.length ? [`Unknown merge tags: ${unknown.map((tag) => `{{${tag}}}`).join(', ')}.`] : []),
        ...(sizeBytes > GMAIL_CLIP_BYTES ? ['The HTML is over 102 KB, so Gmail will clip it.'] : []),
      ],
      sizeBytes,
    };
  }

  @Get('templates')
  async listTemplates() {
    return { items: await this.templates.list() };
  }

  @Get('templates/:id')
  getTemplate(@Param('id') id: string) {
    return this.templates.get(id);
  }

  @Post('templates')
  createTemplate(@Body() body: unknown) {
    return this.templates.create(parse(templateInput, body));
  }

  @Patch('templates/:id')
  updateTemplate(@Param('id') id: string, @Body() body: unknown) {
    return this.templates.update(id, parse(templateInput.partial(), body));
  }

  @Delete('templates/:id')
  async deleteTemplate(@Param('id') id: string) {
    await this.templates.archive(id);
    return { ok: true };
  }

  @Post('assets/uploads')
  createUpload(@Body() body: unknown) {
    return this.assets.createUpload(
      parse(
        z.object({
          folder: z.string().trim().min(1).max(80),
          filename: z.string().trim().min(1).max(200),
          contentType: z.string().trim().max(100),
          size: z.number().int().positive(),
        }),
        body,
      ),
    );
  }

  @Get('campaigns')
  listCampaigns() {
    return this.campaigns.list();
  }

  @Post('campaigns')
  createCampaign(@Body() body: unknown) {
    return this.campaigns.create(
      parse(z.object({ name: z.string().trim().min(1).max(200), templateId: z.string().max(200).nullable().optional() }), body),
    );
  }

  @Get('campaigns/:id')
  getCampaign(@Param('id') id: string) {
    return this.campaigns.get(id);
  }

  @Patch('campaigns/:id')
  updateCampaign(@Param('id') id: string, @Body() body: unknown) {
    return this.campaigns.update(id, parse(campaignPatch, body));
  }

  @Delete('campaigns/:id')
  deleteCampaign(@Param('id') id: string) {
    return this.campaigns.remove(id);
  }

  @Post('campaigns/:id/duplicate')
  duplicateCampaign(@Param('id') id: string) {
    return this.campaigns.duplicate(id);
  }

  @Post('campaigns/:id/audience-preview')
  audiencePreview(@Param('id') id: string) {
    return this.campaigns.audiencePreview(id);
  }

  @Post('campaigns/:id/test')
  testCampaign(@Param('id') id: string, @CurrentUser() user: RequestUser, @Body() body: unknown) {
    const { to } = parse(z.object({ to: email.optional() }), body);
    return this.campaigns.sendTest(id, admin(user), to);
  }

  @Post('campaigns/:id/send')
  sendCampaign(@Param('id') id: string, @Body() body: unknown) {
    return this.campaigns.send(
      id,
      parse(
        z.object({ contentHash: z.string().min(1).max(100), recipients: z.number().int().min(1), subject: z.string().max(300) }),
        body,
      ),
    );
  }

  @Post('campaigns/:id/pause')
  pauseCampaign(@Param('id') id: string) {
    return this.campaigns.setStatus(id, 'pause');
  }

  @Post('campaigns/:id/resume')
  resumeCampaign(@Param('id') id: string) {
    return this.campaigns.setStatus(id, 'resume');
  }

  @Post('campaigns/:id/cancel')
  cancelCampaign(@Param('id') id: string) {
    return this.campaigns.setStatus(id, 'cancel');
  }

  @Get('automations')
  listAutomations() {
    return this.automations.list();
  }

  @Post('automations')
  createAutomation(@Body() body: unknown) {
    return this.automations.create(parse(z.object({ name: z.string().trim().min(1).max(200) }), body));
  }

  @Get('automations/:id')
  getAutomation(@Param('id') id: string) {
    return this.automations.get(id);
  }

  @Patch('automations/:id')
  updateAutomation(@Param('id') id: string, @Body() body: unknown) {
    return this.automations.update(id, parse(automationPatch, body));
  }

  @Post('automations/:id/enable')
  enableAutomation(@Param('id') id: string, @Body() body: unknown) {
    const { confirm } = parse(z.object({ confirm: z.literal(true) }), body);
    return this.automations.setEnabled(id, true, confirm);
  }

  @Post('automations/:id/disable')
  disableAutomation(@Param('id') id: string) {
    return this.automations.setEnabled(id, false);
  }

  @Post('automations/:id/test')
  testAutomation(@Param('id') id: string, @CurrentUser() user: RequestUser, @Body() body: unknown) {
    const { to } = parse(z.object({ to: email.optional() }), body);
    return this.automations.sendTest(id, admin(user), to);
  }

  @Delete('automations/:id')
  deleteAutomation(@Param('id') id: string) {
    return this.automations.remove(id);
  }
}
