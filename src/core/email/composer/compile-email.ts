import mjml2html from 'mjml';
import { convert } from 'html-to-text';
import type { EmailContentFormat } from '@/database/schema';

export interface CompiledEmail {
  html: string;
  text: string;
  errors: string[];
}

/** Gmail clips messages over about 102 KB. */
export const GMAIL_CLIP_BYTES = 102 * 1024;

export function htmlToText(html: string): string {
  return convert(html, {
    wordwrap: 100,
    selectors: [
      { selector: 'img', format: 'skip' },
      { selector: 'a', options: { hideLinkHrefIfSameAsText: true } },
      { selector: 'h1', options: { uppercase: false } },
      { selector: 'h2', options: { uppercase: false } },
      { selector: 'h3', options: { uppercase: false } },
      { selector: 'table', format: 'dataTable', options: { uppercaseHeaderCells: false } },
    ],
    baseElements: { selectors: ['body'] },
  })
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/** Strips the hidden preheader span MJML emits so it does not lead the text part. */
function withoutPreview(html: string): string {
  return html.replace(/<div style="display:none;font-size:1px;[^"]*">[\s\S]*?<\/div>/, '');
}

function escapeXml(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

/** Makes the preheader field the MJML preview text: replaces <mj-preview> or adds one to <mj-head>. */
export function withPreheader(mjml: string, preheader: string | null | undefined): string {
  const text = preheader?.trim();
  if (!text) return mjml;
  const preview = `<mj-preview>${escapeXml(text)}</mj-preview>`;
  if (/<mj-preview>[\s\S]*?<\/mj-preview>/.test(mjml)) {
    return mjml.replace(/<mj-preview>[\s\S]*?<\/mj-preview>/, preview);
  }
  if (/<mj-head>/.test(mjml)) return mjml.replace(/<mj-head>/, `<mj-head>${preview}`);
  return mjml.replace(/<mjml([^>]*)>/, `<mjml$1><mj-head>${preview}</mj-head>`);
}

/** MJML is compiled here, never trusted from the browser; HTML content is used as written. */
export async function compileEmail(
  format: EmailContentFormat,
  source: { mjml?: string | null; html?: string | null; preheader?: string | null },
): Promise<CompiledEmail> {
  if (format === 'html') {
    const html = source.html ?? '';
    return { html, text: html ? htmlToText(html) : '', errors: [] };
  }

  const mjml = withPreheader(source.mjml ?? '', source.preheader);
  if (!mjml.trim()) return { html: '', text: '', errors: ['The email is empty.'] };
  try {
    const result = await mjml2html(mjml, { validationLevel: 'soft', keepComments: false });
    const errors = result.errors.map((error) => error.formattedMessage ?? error.message);
    return { html: result.html, text: htmlToText(withoutPreview(result.html)), errors };
  } catch (error) {
    return { html: '', text: '', errors: [error instanceof Error ? error.message : String(error)] };
  }
}
