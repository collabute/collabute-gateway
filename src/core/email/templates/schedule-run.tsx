import { Button, Link, Section, Text } from '@react-email/components';
import type { ReactNode } from 'react';
import { BaseLayout } from './base-layout';
import { BRAND, BRAND_ASSETS } from './brand-tokens';

type ScheduleResultBlock =
  | { type: 'heading'; content: string; level: number }
  | { type: 'paragraph'; content: string }
  | { type: 'list-item'; content: string };

export interface ScheduleRunEmailProps {
  // The agent's headline for this run, or a legacy "Schedule: <name>" title.
  heading: string;
  description?: string;
  actionUrl?: string;
  failed?: boolean;
  scheduleName?: string;
  timezone?: string;
  sentAt?: string;
  recurring?: boolean;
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

const INLINE_MARKDOWN = /(\*\*[^*]+\*\*|\[[^\]]+\]\(https?:\/\/[^\s)]+\))/g;

function renderInlineMarkdown(content: string): ReactNode {
  return content.split(INLINE_MARKDOWN).map((part, index) => {
    if (part.startsWith('**') && part.endsWith('**')) {
      return (
        <strong key={index} style={{ color: BRAND.foreground, fontWeight: 600 }}>
          {part.slice(2, -2)}
        </strong>
      );
    }
    const link = /^\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)$/.exec(part);
    if (link) {
      return (
        <Link key={index} href={link[2]} style={{ color: BRAND.foreground, textDecoration: 'underline' }}>
          {link[1]}
        </Link>
      );
    }
    return part;
  });
}

function stripInlineMarkdown(content: string): string {
  return content.replace(/\*\*([^*]+)\*\*/g, '$1').replace(/\[([^\]]+)\]\([^)]+\)/g, '$1');
}

function normalizeHeading(heading: string): string {
  return heading
    .replace(/^schedule(?: failed)?:\s*/i, '')
    .trim();
}

function formatRunDate(sentAt: string | undefined, timezone: string | undefined): string | null {
  const date = sentAt ? new Date(sentAt) : null;
  if (!date || Number.isNaN(date.getTime())) return null;
  const options: Intl.DateTimeFormatOptions = { weekday: 'long', month: 'long', day: 'numeric' };
  try {
    return new Intl.DateTimeFormat('en-US', { ...options, timeZone: timezone || 'UTC' }).format(date);
  } catch {
    return new Intl.DateTimeFormat('en-US', { ...options, timeZone: 'UTC' }).format(date);
  }
}

function quoted(name: string | undefined): string {
  return name ? `“${name}”` : 'Your scheduled run';
}

export function scheduleRunSubject({
  heading,
  failed = false,
  scheduleName,
}: Pick<ScheduleRunEmailProps, 'heading' | 'failed' | 'scheduleName'>): string {
  const name = scheduleName ?? (normalizeHeading(heading) || undefined);
  if (failed) return `${quoted(name)} didn’t come through this time`;
  return normalizeHeading(heading) || heading;
}

// Landing headlines set the turn of a phrase in italic on its own line
// ("Stay on / the same page"). Split agent headlines the same way.
function headlineLines(headline: string): [string, string?] {
  const dash = /^(.+?)\s+[—–]\s+(.+)$/.exec(headline);
  if (dash) return [dash[1], dash[2]];
  const sentence = /^(.+?[.!?])\s+(.+)$/.exec(headline);
  if (sentence) return [sentence[1], sentence[2]];
  return [headline];
}

function Headline({ text }: { text: string }) {
  const [lead, turn] = headlineLines(text);
  if (!turn) return <>{text}</>;
  return (
    <>
      {lead}
      <br />
      <em style={{ fontStyle: 'italic', fontWeight: 360 }}>{turn}</em>
    </>
  );
}

const BODY_TEXT = {
  color: BRAND.body,
  fontSize: '16px',
  lineHeight: '1.65',
} as const;

export function ScheduleRunEmail({
  heading,
  description,
  actionUrl,
  failed = false,
  scheduleName,
  timezone,
  sentAt,
  recurring = false,
  preferenceUrl,
}: ScheduleRunEmailProps) {
  const displayHeading = scheduleRunSubject({ heading, failed, scheduleName });
  const name = scheduleName ?? (normalizeHeading(heading) || undefined);
  const eyebrow = [name, formatRunDate(sentAt, timezone)].filter(Boolean).join(' · ');

  const blocks = failed
    ? parseScheduleResult(
        [
          description || 'This run didn’t finish.',
          recurring
            ? 'Nothing for you to do. I’ll try again at the next scheduled time.'
            : 'You can run it again from Collabute whenever you’re ready.',
        ].join('\n\n'),
      )
    : parseScheduleResult(description ?? '');
  // Agents sometimes repeat the headline as the first line of the body.
  const visibleBlocks =
    blocks[0]?.type === 'heading' &&
    normalizeHeading(blocks[0].content).toLowerCase() === displayHeading.toLowerCase()
      ? blocks.slice(1)
      : blocks;

  const firstText = visibleBlocks.find((block) => block.type !== 'heading');
  const previewText = firstText
    ? stripInlineMarkdown(firstText.content).slice(0, 140)
    : displayHeading;

  return (
    <BaseLayout
      previewText={previewText}
      heading={failed ? displayHeading : <Headline text={displayHeading} />}
      eyebrow={eyebrow || undefined}
      hero={failed ? undefined : { src: BRAND_ASSETS.calmHero, alt: '' }}
      preferenceUrl={preferenceUrl}
    >
      <Section>
        {visibleBlocks.length > 0 ? (
          visibleBlocks.map((block, index) => {
            if (block.type === 'heading') {
              return (
                <Text
                  key={index}
                  style={{
                    ...BODY_TEXT,
                    color: BRAND.foreground,
                    fontSize: '16px',
                    fontWeight: 600,
                    lineHeight: '1.4',
                    margin: index === 0 ? '4px 0 6px' : '26px 0 6px',
                  }}
                >
                  {renderInlineMarkdown(block.content)}
                </Text>
              );
            }

            if (block.type === 'list-item') {
              return (
                <Text key={index} style={{ ...BODY_TEXT, margin: '10px 0', paddingLeft: '20px' }}>
                  <span style={{ color: BRAND.accent, marginLeft: '-20px', paddingRight: '10px' }}>
                    ●
                  </span>
                  {renderInlineMarkdown(block.content)}
                </Text>
              );
            }

            return (
              <Text key={index} style={{ ...BODY_TEXT, margin: '0 0 16px' }}>
                {renderInlineMarkdown(block.content)}
              </Text>
            );
          })
        ) : (
          <Text style={{ ...BODY_TEXT, margin: '0 0 16px' }}>
            Nothing new needs you this time. Open Collabute any time for the details.
          </Text>
        )}
      </Section>

      {actionUrl ? (
        <Button
          href={actionUrl}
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
          Open in Collabute
        </Button>
      ) : null}

      <Text
        style={{
          borderTop: `1.5px dashed ${BRAND.border}`,
          color: BRAND.muted,
          fontSize: '13px',
          lineHeight: '1.6',
          margin: '32px 0 0',
          paddingTop: '18px',
        }}
      >
        You set up {name ? quoted(name) : 'this'} to arrive on a schedule.{' '}
        {actionUrl ? (
          <Link href={actionUrl} style={{ color: BRAND.muted, textDecoration: 'underline' }}>
            Change when it comes or pause it
          </Link>
        ) : (
          'You can change when it comes or pause it in Collabute'
        )}
        .
      </Text>
    </BaseLayout>
  );
}
