import { Button, Section, Text } from '@react-email/components';
import type { ReactNode } from 'react';
import { BaseLayout } from './base-layout';
import { BRAND, BRAND_NAME, BRAND_URL } from './brand-tokens';

export interface MeetingRecapEmailProps {
  meetingTitle: string;
  senderName: string;
  /** Light markdown the sender wrote. See parseRecapMessage for what it understands. */
  message: string;
  /** The meeting's share link. The button is left out without one. */
  linkUrl?: string;
}

export type RecapBlock =
  | { type: 'heading'; level: 1 | 2 | 3; content: string }
  | { type: 'paragraph'; lines: string[] }
  /** `ordered` items keep their number at the start of `content` ("1. Ship it"). */
  | { type: 'list-item'; content: string; ordered?: true }
  | { type: 'quote'; lines: string[] };

export const LINK_REMOVED = '[link removed]';

const MARKDOWN_LINK = /!?\[([^\]\n]*)\]\([^)\n]*\)/g;
const INLINE_CODE = /`([^`\n]+)`/g;
const STAR_ITALIC = /(?<!\*)\*(?![\s*])([^*\n]+?)(?<!\s)\*(?!\*)/g;
const UNDERSCORE_ITALIC = /(?<![\w_])_(?![\s_])([^_\n]+?)(?<!\s)_(?![\w_])/g;
// Trailing sentence punctuation stays outside the token.
const BARE_URL = /\b(?:https?:\/\/|www\.)[^\s<>"']*[^\s<>"'.,;:!?)\]]/gi;

/** Replaces http(s):// and www. tokens with "[link removed]". */
export function stripBareUrls(text: string): string {
  return text.replace(BARE_URL, LINK_REMOVED);
}

/** Inline rules, in this order: links, code, italics, then bare URLs. Bold stays marked. */
function cleanInline(content: string): string {
  return stripBareUrls(
    content
      .replace(MARKDOWN_LINK, '$1')
      .replace(INLINE_CODE, '$1')
      .replace(STAR_ITALIC, '$1')
      .replace(UNDERSCORE_ITALIC, '$1'),
  ).trim();
}

/**
 * Splits the sender's message into blocks. Everything stays plain text: there
 * is no HTML passthrough and no link syntax, so nothing a sender types turns
 * into markup or an anchor. The desktop preview mirrors these rules:
 *
 * Lines (trimmed; a blank line ends a paragraph or quote):
 * - `#`, `##`, `###` + space: heading levels 1-3; `####` to `######`: level 3.
 * - `- x` or `* x`: list item. A leading `[ ]`, `[x]` or `[X]` box is removed;
 *   an item that is only a box is dropped.
 * - `1. x` or `1) x` (up to 3 digits): list item whose content is "1. x".
 * - `> x`: quote line. Consecutive quote lines form one quote.
 * - Anything else: paragraph line. Consecutive lines form one paragraph.
 *
 * Inline, in this order:
 * - `[text](url)` and `![text](url)` become `text`.
 * - `` `code` `` becomes `code`.
 * - `*italic*` and `_italic_` become `italic` (not inside words like snake_case).
 * - Bare `http://`, `https://` and `www.` tokens become `[link removed]`.
 * - `**bold**` is kept: the HTML version renders it bold, plain text drops the stars.
 */
export function parseRecapMessage(markdown: string): RecapBlock[] {
  const blocks: RecapBlock[] = [];
  let paragraph: string[] = [];
  let quote: string[] = [];

  const flush = () => {
    if (paragraph.length > 0) blocks.push({ type: 'paragraph', lines: paragraph });
    if (quote.length > 0) blocks.push({ type: 'quote', lines: quote });
    paragraph = [];
    quote = [];
  };

  for (const sourceLine of markdown.replace(/\r\n?/g, '\n').split('\n')) {
    const line = sourceLine.trim();
    if (!line) {
      flush();
      continue;
    }

    const quoteLine = /^>\s?(.*)$/.exec(line);
    if (quoteLine) {
      if (paragraph.length > 0) flush();
      const content = cleanInline(quoteLine[1]);
      if (content) quote.push(content);
      continue;
    }
    if (quote.length > 0) flush();

    const heading = /^(#{1,6})\s+(.+)$/.exec(line);
    if (heading) {
      flush();
      const content = cleanInline(heading[2]);
      if (content) {
        blocks.push({
          type: 'heading',
          level: Math.min(heading[1].length, 3) as 1 | 2 | 3,
          content,
        });
      }
      continue;
    }

    const listItem = /^[-*]\s+(.+)$/.exec(line);
    if (listItem) {
      flush();
      const content = cleanInline(listItem[1].replace(/^\[[ xX]\](?:\s+|$)/, ''));
      if (content) blocks.push({ type: 'list-item', content });
      continue;
    }

    const numbered = /^(\d{1,3})[.)]\s+(.+)$/.exec(line);
    if (numbered) {
      flush();
      const content = cleanInline(numbered[2]);
      if (content)
        blocks.push({ type: 'list-item', content: `${numbered[1]}. ${content}`, ordered: true });
      continue;
    }

    const content = cleanInline(line);
    if (content) paragraph.push(content);
  }

  flush();
  return blocks;
}

const BOLD = /(\*\*[^*]+\*\*)/g;

function renderInline(content: string): ReactNode {
  return content.split(BOLD).map((part, index) =>
    part.length > 4 && part.startsWith('**') && part.endsWith('**') ? (
      <strong key={index} style={{ color: BRAND.foreground, fontWeight: 600 }}>
        {part.slice(2, -2)}
      </strong>
    ) : (
      part
    ),
  );
}

function renderLines(lines: string[]): ReactNode {
  return lines.map((line, index) => (
    <span key={index}>
      {index > 0 ? <br /> : null}
      {renderInline(line)}
    </span>
  ));
}

function stripInline(content: string): string {
  return content.replace(/\*\*([^*]+)\*\*/g, '$1');
}

const BODY_TEXT = {
  color: BRAND.body,
  fontSize: '16px',
  lineHeight: '1.65',
} as const;

const HEADING_SIZE: Record<1 | 2 | 3, string> = { 1: '20px', 2: '18px', 3: '16px' };

function RecapBlockView({ block, first }: { block: RecapBlock; first: boolean }) {
  switch (block.type) {
    case 'heading':
      return (
        <Text
          style={{
            ...BODY_TEXT,
            color: BRAND.foreground,
            fontSize: HEADING_SIZE[block.level],
            fontWeight: 600,
            lineHeight: '1.4',
            margin: first ? '4px 0 6px' : '26px 0 6px',
          }}
        >
          {renderInline(block.content)}
        </Text>
      );
    case 'list-item':
      return (
        <Text style={{ ...BODY_TEXT, margin: '8px 0', paddingLeft: '20px' }}>
          {block.ordered ? null : (
            <span style={{ color: BRAND.accent, marginLeft: '-20px', paddingRight: '10px' }}>
              ●
            </span>
          )}
          {renderInline(block.content)}
        </Text>
      );
    case 'quote':
      return (
        <Text
          style={{
            ...BODY_TEXT,
            borderLeft: `3px solid ${BRAND.border}`,
            color: BRAND.muted,
            margin: '0 0 16px',
            paddingLeft: '14px',
          }}
        >
          {renderLines(block.lines)}
        </Text>
      );
    case 'paragraph':
      return <Text style={{ ...BODY_TEXT, margin: '0 0 16px' }}>{renderLines(block.lines)}</Text>;
  }
}

/** A meeting recap a Collabute user sent to people of their choosing. */
export function MeetingRecapEmail(props: MeetingRecapEmailProps) {
  const { message, linkUrl } = props;
  const meetingTitle = stripBareUrls(props.meetingTitle);
  const senderName = stripBareUrls(props.senderName);
  const blocks = parseRecapMessage(message);
  const firstText = blocks.find((block) => block.type !== 'heading');
  const previewSource =
    firstText?.type === 'list-item'
      ? firstText.content
      : firstText && 'lines' in firstText
        ? firstText.lines.join(' ')
        : `${senderName} shared a recap of ${meetingTitle}`;

  return (
    <BaseLayout
      previewText={stripInline(previewSource).slice(0, 140)}
      heading={meetingTitle}
      eyebrow="Meeting recap"
    >
      <Text
        style={{ color: BRAND.muted, fontSize: '14px', lineHeight: '1.5', margin: '-10px 0 24px' }}
      >
        Shared by {senderName} via {BRAND_NAME}
      </Text>

      <Section>
        {blocks.map((block, index) => (
          <RecapBlockView key={index} block={block} first={index === 0} />
        ))}
      </Section>

      {linkUrl ? (
        <Button
          href={linkUrl}
          style={{
            backgroundColor: BRAND.primary,
            borderRadius: '999px',
            color: BRAND.background,
            display: 'inline-block',
            fontSize: '14px',
            fontWeight: 600,
            marginTop: '12px',
            padding: '12px 22px',
          }}
        >
          Open meeting notes
        </Button>
      ) : null}
    </BaseLayout>
  );
}

/** The plain-text alternative, written out rather than scraped from the HTML. */
export function meetingRecapPlainText(props: MeetingRecapEmailProps): string {
  const { message, linkUrl } = props;
  const meetingTitle = stripBareUrls(props.meetingTitle);
  const senderName = stripBareUrls(props.senderName);
  const blocks = parseRecapMessage(message);
  const plain = (block: RecapBlock): string => {
    switch (block.type) {
      case 'heading':
        return stripInline(block.content);
      case 'list-item':
        return block.ordered ? stripInline(block.content) : `- ${stripInline(block.content)}`;
      case 'quote':
        return block.lines.map((line) => `> ${stripInline(line)}`).join('\n');
      case 'paragraph':
        return block.lines.map(stripInline).join('\n');
    }
  };

  // Consecutive bullets read as one list; every other block gets a blank line.
  const text = blocks
    .map((block, index) => {
      if (index === 0) return plain(block);
      const sameList = block.type === 'list-item' && blocks[index - 1].type === 'list-item';
      return `${sameList ? '\n' : '\n\n'}${plain(block)}`;
    })
    .join('');

  return [
    'MEETING RECAP',
    meetingTitle,
    `Shared by ${senderName} via ${BRAND_NAME}`,
    '',
    text,
    ...(linkUrl ? ['', `Open meeting notes: ${linkUrl}`] : []),
    '',
    '--',
    `${BRAND_NAME} · ${BRAND_URL}`,
  ].join('\n');
}
