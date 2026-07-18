import { Injectable } from '@nestjs/common';
import { markdownToBlocks } from '@tryfabric/martian';

/**
 * Notion block <-> markdown conversion for AI agent consumption.
 *
 * Blocks -> markdown is hand-rolled: notion-to-md requires an
 * @notionhq/client instance and lags the 2025-09-03 API version, while the
 * subset of block types below covers what agents actually read.
 * Markdown -> blocks uses @tryfabric/martian (plain block objects, no client
 * dependency; block shapes are unchanged under 2025-09-03).
 */

interface RichTextItem {
  plain_text?: string;
  href?: string | null;
  annotations?: {
    bold?: boolean;
    italic?: boolean;
    strikethrough?: boolean;
    code?: boolean;
  };
}

export interface NotionBlock {
  id: string;
  type: string;
  has_children?: boolean;
  [key: string]: unknown;
}

/** Notion caps children per append request at 100 blocks. */
const MAX_BLOCKS_PER_APPEND = 100;

@Injectable()
export class NotionMarkdownService {
  /**
   * Converts markdown into Notion block chunks, each within the per-request
   * append limit. Callers issue one append request per chunk, in order.
   */
  markdownToBlockChunks(markdown: string): Record<string, unknown>[][] {
    const blocks = markdownToBlocks(markdown) as unknown as Record<string, unknown>[];
    const chunks: Record<string, unknown>[][] = [];
    for (let i = 0; i < blocks.length; i += MAX_BLOCKS_PER_APPEND) {
      chunks.push(blocks.slice(i, i + MAX_BLOCKS_PER_APPEND));
    }
    return chunks;
  }

  /**
   * Renders a flat list of blocks (with optional one-level `children` arrays
   * attached by the API service) as markdown.
   */
  blocksToMarkdown(blocks: Array<NotionBlock & { children?: NotionBlock[] }>): string {
    const lines: string[] = [];
    let numberedIndex = 0;

    for (const block of blocks) {
      if (block.type !== 'numbered_list_item') numberedIndex = 0;

      const rendered = this.renderBlock(block, numberedIndex);
      if (block.type === 'numbered_list_item') numberedIndex += 1;
      if (rendered === null) continue;

      lines.push(rendered);

      if (block.children?.length) {
        const childMarkdown = this.blocksToMarkdown(block.children);
        lines.push(
          childMarkdown
            .split('\n')
            .map((line) => (line ? `  ${line}` : line))
            .join('\n'),
        );
      }
    }

    return lines.join('\n\n');
  }

  private renderBlock(block: NotionBlock, numberedIndex: number): string | null {
    const data = block[block.type] as Record<string, unknown> | undefined;
    const text = this.richTextToMarkdown((data?.rich_text as RichTextItem[]) ?? []);

    switch (block.type) {
      case 'paragraph':
        return text || null;
      case 'heading_1':
        return `# ${text}`;
      case 'heading_2':
        return `## ${text}`;
      case 'heading_3':
        return `### ${text}`;
      case 'bulleted_list_item':
        return `- ${text}`;
      case 'numbered_list_item':
        return `${numberedIndex + 1}. ${text}`;
      case 'to_do': {
        const checked = (data as { checked?: boolean } | undefined)?.checked;
        return `- [${checked ? 'x' : ' '}] ${text}`;
      }
      case 'quote':
        return `> ${text}`;
      case 'code': {
        const language = (data as { language?: string } | undefined)?.language ?? '';
        return `\`\`\`${language}\n${this.richTextToPlain((data?.rich_text as RichTextItem[]) ?? [])}\n\`\`\``;
      }
      case 'divider':
        return '---';
      case 'callout':
        return `> ${text}`;
      case 'toggle':
        return text || null;
      case 'bookmark':
      case 'embed':
      case 'link_preview': {
        const url = (data as { url?: string } | undefined)?.url;
        return url ? `<${url}>` : null;
      }
      case 'image':
      case 'file':
      case 'video':
      case 'pdf': {
        const fileData = data as
          | { external?: { url?: string }; file?: { url?: string }; caption?: RichTextItem[] }
          | undefined;
        const url = fileData?.external?.url ?? fileData?.file?.url;
        const caption = this.richTextToPlain(fileData?.caption ?? []);
        if (!url) return null;
        return block.type === 'image' ? `![${caption}](${url})` : `[${caption || block.type}](${url})`;
      }
      case 'table':
        // Rows arrive as table_row children and are rendered by the caller.
        return null;
      case 'table_row': {
        const cells = ((data as { cells?: RichTextItem[][] } | undefined)?.cells ?? []).map(
          (cell) => this.richTextToMarkdown(cell),
        );
        return `| ${cells.join(' | ')} |`;
      }
      case 'child_page': {
        const title = (data as { title?: string } | undefined)?.title;
        return title ? `[Sub-page: ${title}] (id: ${block.id})` : null;
      }
      case 'child_database': {
        const title = (data as { title?: string } | undefined)?.title;
        return title ? `[Database: ${title}] (id: ${block.id})` : null;
      }
      default:
        return text || null;
    }
  }

  private richTextToMarkdown(richText: RichTextItem[]): string {
    return richText
      .map((item) => {
        let text = item.plain_text ?? '';
        if (!text) return '';
        const annotations = item.annotations ?? {};
        if (annotations.code) text = `\`${text}\``;
        if (annotations.bold) text = `**${text}**`;
        if (annotations.italic) text = `*${text}*`;
        if (annotations.strikethrough) text = `~~${text}~~`;
        if (item.href) text = `[${text}](${item.href})`;
        return text;
      })
      .join('');
  }

  private richTextToPlain(richText: RichTextItem[]): string {
    return richText.map((item) => item.plain_text ?? '').join('');
  }
}
