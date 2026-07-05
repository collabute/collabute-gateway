import { NotionMarkdownService, type NotionBlock } from './notion-markdown.service';

describe('NotionMarkdownService', () => {
  let service: NotionMarkdownService;

  beforeEach(() => {
    service = new NotionMarkdownService();
  });

  function richText(text: string, annotations?: Record<string, boolean>, href?: string) {
    return [{ plain_text: text, annotations: annotations ?? {}, href: href ?? null }];
  }

  function block(type: string, data: Record<string, unknown>, extra?: Partial<NotionBlock>) {
    return { id: `block-${type}`, type, [type]: data, ...extra } as NotionBlock;
  }

  describe('blocksToMarkdown', () => {
    it('renders headings, paragraphs, and lists', () => {
      const markdown = service.blocksToMarkdown([
        block('heading_1', { rich_text: richText('Title') }),
        block('paragraph', { rich_text: richText('Some body text') }),
        block('bulleted_list_item', { rich_text: richText('First') }),
        block('numbered_list_item', { rich_text: richText('Step one') }),
        block('numbered_list_item', { rich_text: richText('Step two') }),
      ]);

      expect(markdown).toContain('# Title');
      expect(markdown).toContain('Some body text');
      expect(markdown).toContain('- First');
      expect(markdown).toContain('1. Step one');
      expect(markdown).toContain('2. Step two');
    });

    it('restarts numbered list numbering after a break', () => {
      const markdown = service.blocksToMarkdown([
        block('numbered_list_item', { rich_text: richText('One') }),
        block('paragraph', { rich_text: richText('Break') }),
        block('numbered_list_item', { rich_text: richText('New one') }),
      ]);

      expect(markdown).toContain('1. One');
      expect(markdown).toContain('1. New one');
      expect(markdown).not.toContain('2. New one');
    });

    it('applies rich text annotations and links', () => {
      const markdown = service.blocksToMarkdown([
        block('paragraph', {
          rich_text: [
            { plain_text: 'bold', annotations: { bold: true } },
            { plain_text: ' and ', annotations: {} },
            { plain_text: 'linked', annotations: {}, href: 'https://example.com' },
          ],
        }),
      ]);

      expect(markdown).toBe('**bold** and [linked](https://example.com)');
    });

    it('renders code blocks, quotes, to-dos, and dividers', () => {
      const markdown = service.blocksToMarkdown([
        block('code', { rich_text: richText('const x = 1;'), language: 'typescript' }),
        block('quote', { rich_text: richText('Wise words') }),
        block('to_do', { rich_text: richText('Done thing'), checked: true }),
        block('to_do', { rich_text: richText('Open thing'), checked: false }),
        block('divider', {}),
      ]);

      expect(markdown).toContain('```typescript\nconst x = 1;\n```');
      expect(markdown).toContain('> Wise words');
      expect(markdown).toContain('- [x] Done thing');
      expect(markdown).toContain('- [ ] Open thing');
      expect(markdown).toContain('---');
    });

    it('indents nested children under their parent', () => {
      const parent = block('bulleted_list_item', { rich_text: richText('Parent') }) as NotionBlock & {
        children?: NotionBlock[];
      };
      parent.children = [block('bulleted_list_item', { rich_text: richText('Child') })];

      const markdown = service.blocksToMarkdown([parent]);
      expect(markdown).toContain('- Parent');
      expect(markdown).toContain('  - Child');
    });

    it('renders table rows and child pages', () => {
      const markdown = service.blocksToMarkdown([
        block('table_row', { cells: [richText('A'), richText('B')] }),
        block('child_page', { title: 'Sub Doc' }),
      ]);

      expect(markdown).toContain('| A | B |');
      expect(markdown).toContain('[Sub-page: Sub Doc]');
    });
  });

  describe('markdownToBlockChunks', () => {
    it('converts markdown to Notion blocks', () => {
      const chunks = service.markdownToBlockChunks('# Heading\n\nParagraph text\n\n- item');
      expect(chunks).toHaveLength(1);
      const types = chunks[0].map((chunk) => (chunk as { type?: string }).type);
      expect(types).toContain('heading_1');
      expect(types).toContain('paragraph');
      expect(types).toContain('bulleted_list_item');
    });

    it('splits long content into chunks of at most 100 blocks', () => {
      const markdown = Array.from({ length: 250 }, (_, index) => `Paragraph ${index}`).join('\n\n');
      const chunks = service.markdownToBlockChunks(markdown);
      expect(chunks.length).toBeGreaterThan(1);
      for (const chunk of chunks) {
        expect(chunk.length).toBeLessThanOrEqual(100);
      }
      expect(chunks.flat()).toHaveLength(250);
    });

    it('returns no chunks for empty markdown', () => {
      expect(service.markdownToBlockChunks('')).toHaveLength(0);
    });
  });
});
