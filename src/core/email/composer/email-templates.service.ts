import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { desc, eq, isNull, and } from 'drizzle-orm';
import { DrizzleService } from '@/database/drizzle.service';
import { emailTemplates, type EmailContentFormat, type EmailTemplateRow } from '@/database/schema';
import { compileEmail } from './compile-email';
import { EMAIL_LIBRARY, type LibraryEntry } from './library/library.generated';

export const TEMPLATE_CATEGORIES = [
  'announcement',
  'product_update',
  'warning',
  'incident',
  'promotion',
  'newsletter',
  'welcome',
  'transactional',
  'lifecycle',
  'imported',
  'custom',
] as const;
export type TemplateCategory = (typeof TEMPLATE_CATEGORIES)[number];

export interface TemplateSummary {
  id: string;
  name: string;
  description: string | null;
  category: string;
  source: 'layout' | 'imported' | 'custom';
  format: EmailContentFormat;
  subject: string;
  preheader: string | null;
  editable: boolean;
  origin: string | null;
  updatedAt: string | null;
}

export interface TemplateDetail extends TemplateSummary {
  mjml: string | null;
  html: string;
  text: string;
}

export interface TemplateInput {
  name?: string;
  description?: string | null;
  category?: TemplateCategory;
  subject?: string;
  preheader?: string | null;
  format?: EmailContentFormat;
  mjml?: string | null;
  html?: string | null;
}

const LIBRARY_PREFIX = 'lib:';

function librarySummary(entry: LibraryEntry): TemplateSummary {
  return {
    id: `${LIBRARY_PREFIX}${entry.slug}`,
    name: entry.name,
    description: entry.description,
    category: entry.category,
    source: entry.source,
    format: entry.format,
    subject: entry.subject,
    preheader: entry.preheader,
    editable: false,
    origin: entry.origin,
    updatedAt: null,
  };
}

function rowSummary(row: EmailTemplateRow): TemplateSummary {
  return {
    id: row.id,
    name: row.name,
    description: row.description,
    category: row.category,
    source: 'custom',
    format: row.format,
    subject: row.subject,
    preheader: row.preheader,
    editable: true,
    origin: null,
    updatedAt: row.updatedAt.toISOString(),
  };
}

@Injectable()
export class EmailTemplatesService {
  private readonly compiled = new Map<string, { html: string; text: string }>();

  constructor(private readonly drizzle: DrizzleService) {}

  async list(): Promise<TemplateSummary[]> {
    const rows = await this.drizzle.db
      .select()
      .from(emailTemplates)
      .where(isNull(emailTemplates.archivedAt))
      .orderBy(desc(emailTemplates.updatedAt));
    return [...EMAIL_LIBRARY.map(librarySummary), ...rows.map(rowSummary)];
  }

  async get(id: string): Promise<TemplateDetail> {
    if (id.startsWith(LIBRARY_PREFIX)) {
      const entry = EMAIL_LIBRARY.find((item) => item.slug === id.slice(LIBRARY_PREFIX.length));
      if (!entry) throw new NotFoundException('Template not found.');
      return { ...librarySummary(entry), ...(await this.libraryContent(entry)) };
    }
    const row = await this.findRow(id);
    return { ...rowSummary(row), mjml: row.mjml, html: row.html, text: row.text };
  }

  async create(input: TemplateInput): Promise<TemplateDetail> {
    if (!input.name?.trim()) throw new BadRequestException('A template needs a name.');
    const format = input.format ?? 'mjml';
    const compiled = await compileEmail(format, input);
    const [row] = await this.drizzle.db
      .insert(emailTemplates)
      .values({
        name: input.name.trim(),
        description: input.description ?? null,
        category: input.category ?? 'custom',
        format,
        subject: input.subject ?? '',
        preheader: input.preheader ?? null,
        mjml: format === 'mjml' ? (input.mjml ?? '') : null,
        html: compiled.html,
        text: compiled.text,
      })
      .returning();
    return this.get(row.id);
  }

  async update(id: string, input: TemplateInput): Promise<TemplateDetail> {
    const row = await this.findRow(id);
    const format = input.format ?? row.format;
    const contentChanged =
      input.format !== undefined || input.mjml !== undefined || input.html !== undefined || input.preheader !== undefined;
    const source = {
      mjml: input.mjml !== undefined ? input.mjml : row.mjml,
      html: input.html !== undefined ? input.html : row.html,
      preheader: input.preheader !== undefined ? input.preheader : row.preheader,
    };
    const compiled = contentChanged ? await compileEmail(format, source) : null;
    await this.drizzle.db
      .update(emailTemplates)
      .set({
        ...(input.name !== undefined ? { name: input.name.trim() || row.name } : {}),
        ...(input.description !== undefined ? { description: input.description } : {}),
        ...(input.category !== undefined ? { category: input.category } : {}),
        ...(input.subject !== undefined ? { subject: input.subject } : {}),
        ...(input.preheader !== undefined ? { preheader: input.preheader } : {}),
        ...(compiled
          ? { format, mjml: format === 'mjml' ? source.mjml : null, html: compiled.html, text: compiled.text }
          : {}),
      })
      .where(eq(emailTemplates.id, row.id));
    return this.get(row.id);
  }

  async archive(id: string): Promise<void> {
    const row = await this.findRow(id);
    await this.drizzle.db
      .update(emailTemplates)
      .set({ archivedAt: new Date() })
      .where(eq(emailTemplates.id, row.id));
  }

  private async libraryContent(entry: LibraryEntry): Promise<{ mjml: string | null; html: string; text: string }> {
    if (entry.format === 'html') {
      return { mjml: null, html: entry.content, text: entry.text ?? (await compileEmail('html', { html: entry.content })).text };
    }
    let compiled = this.compiled.get(entry.slug);
    if (!compiled) {
      const result = await compileEmail('mjml', { mjml: entry.content, preheader: entry.preheader });
      compiled = { html: result.html, text: result.text };
      this.compiled.set(entry.slug, compiled);
    }
    return { mjml: entry.content, ...compiled };
  }

  private async findRow(id: string): Promise<EmailTemplateRow> {
    if (id.startsWith(LIBRARY_PREFIX)) {
      throw new BadRequestException('Built-in templates are read-only. Use one to start a draft.');
    }
    const [row] = await this.drizzle.db
      .select()
      .from(emailTemplates)
      .where(and(eq(emailTemplates.id, id), isNull(emailTemplates.archivedAt)))
      .limit(1);
    if (!row) throw new NotFoundException('Template not found.');
    return row;
  }
}
