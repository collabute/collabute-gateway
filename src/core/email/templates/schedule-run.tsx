import { Button, Section, Text } from '@react-email/components';
import type { ReactNode } from 'react';
import { BaseLayout } from './base-layout';
import { BRAND } from './brand-tokens';

type ScheduleResultBlock =
  | { type: 'heading'; content: string; level: number }
  | { type: 'paragraph'; content: string }
  | { type: 'list-item'; content: string };

export interface ScheduleRunEmailProps {
  heading: string;
  description?: string;
  actionUrl?: string;
  failed?: boolean;
  preferenceUrl?: string;
}

function parseScheduleResult(markdown: string): ScheduleResultBlock[] {
  const blocks: ScheduleResultBlock[] = [];
  let paragraph: string[] = [];

  const flushParagraph = () => {
    if (paragraph.length === 0) return;
    blocks.push({ type: 'paragraph', content: paragraph.join(' ') });
    paragraph = [];
  };

  for (const sourceLine of markdown.replace(/\r\n/g, '\n').split('\n')) {
    const line = sourceLine.trim();
    if (!line) {
      flushParagraph();
      continue;
    }

    const heading = /^(#{1,3})\s+(.+)$/.exec(line);
    if (heading) {
      flushParagraph();
      blocks.push({
        type: 'heading',
        level: heading[1].length,
        content: heading[2].trim(),
      });
      continue;
    }

    const listItem = /^(?:[-*•]|\d+\.)\s+(.+)$/.exec(line);
    if (listItem) {
      flushParagraph();
      blocks.push({ type: 'list-item', content: listItem[1].trim() });
      continue;
    }

    paragraph.push(line);
  }

  flushParagraph();
  return blocks;
}

function renderInlineMarkdown(content: string): ReactNode {
  return content.split(/(\*\*[^*]+\*\*)/g).map((part, index) =>
    part.startsWith('**') && part.endsWith('**') ? (
      <strong key={index}>{part.slice(2, -2)}</strong>
    ) : (
      part
    ),
  );
}

function normalizeHeading(heading: string): string {
  return heading
    .replace(/^schedule(?: failed)?:\s*/i, '')
    .trim();
}

export function ScheduleRunEmail({
  heading,
  description,
  actionUrl,
  failed = false,
  preferenceUrl,
}: ScheduleRunEmailProps) {
  const displayHeading = normalizeHeading(heading) || heading;
  const blocks = parseScheduleResult(description ?? '');
  const visibleBlocks =
    blocks[0]?.type === 'heading' &&
    normalizeHeading(blocks[0].content).toLowerCase() === displayHeading.toLowerCase()
      ? blocks.slice(1)
      : blocks;

  return (
    <BaseLayout
      previewText={
        failed ? `${displayHeading} could not be completed` : `${displayHeading} is ready`
      }
      heading={displayHeading}
      preferenceUrl={preferenceUrl}
    >
      <Text
        style={{
          backgroundColor: failed ? '#fef2f2' : '#ecfdf5',
          borderRadius: '999px',
          color: failed ? '#b91c1c' : '#047857',
          display: 'inline-block',
          fontSize: '12px',
          fontWeight: 700,
          letterSpacing: '0.04em',
          margin: '0 0 20px',
          padding: '6px 10px',
          textTransform: 'uppercase',
        }}
      >
        {failed ? 'Run failed' : 'Brief ready'}
      </Text>

      <Section
        style={{
          backgroundColor: '#f8fafc',
          border: `1px solid ${BRAND.border}`,
          borderRadius: '12px',
          padding: '8px 22px 12px',
        }}
      >
        {visibleBlocks.length > 0 ? (
          visibleBlocks.map((block, index) => {
            if (block.type === 'heading') {
              return (
                <Text
                  key={index}
                  style={{
                    color: BRAND.foreground,
                    fontSize: block.level === 1 ? '18px' : '15px',
                    fontWeight: 700,
                    lineHeight: '1.4',
                    margin: index === 0 ? '16px 0 8px' : '24px 0 8px',
                  }}
                >
                  {renderInlineMarkdown(block.content)}
                </Text>
              );
            }

            if (block.type === 'list-item') {
              return (
                <Text
                  key={index}
                  style={{
                    color: BRAND.foreground,
                    fontSize: '15px',
                    lineHeight: '1.65',
                    margin: '8px 0',
                    paddingLeft: '18px',
                  }}
                >
                  <span style={{ color: BRAND.primary, marginLeft: '-18px' }}>•</span>{' '}
                  {renderInlineMarkdown(block.content)}
                </Text>
              );
            }

            return (
              <Text
                key={index}
                style={{
                  color: BRAND.foreground,
                  fontSize: '15px',
                  lineHeight: '1.65',
                  margin: '12px 0',
                }}
              >
                {renderInlineMarkdown(block.content)}
              </Text>
            );
          })
        ) : (
          <Text
            style={{
              color: BRAND.muted,
              fontSize: '15px',
              lineHeight: '1.65',
              margin: '16px 0',
            }}
          >
            {failed
              ? 'This scheduled run did not complete. Open Collabute to review the details.'
              : 'This scheduled run completed without a written summary.'}
          </Text>
        )}
      </Section>

      {actionUrl ? (
        <Button
          href={actionUrl}
          style={{
            backgroundColor: BRAND.primary,
            borderRadius: '8px',
            color: '#ffffff',
            display: 'block',
            fontSize: '14px',
            fontWeight: 700,
            marginTop: '24px',
            padding: '14px 20px',
            textAlign: 'center',
          }}
        >
          View in Collabute
        </Button>
      ) : null}
    </BaseLayout>
  );
}
