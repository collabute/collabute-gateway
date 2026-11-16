import { Body, Html, Text } from '@react-email/components';

export interface FounderNoteEmailProps {
  /** Paragraphs separated by a blank line; single newlines become line breaks. */
  body: string;
}

/**
 * A plain personal note with no branding, logo, or button, so it reads like
 * an email the founder typed by hand.
 */
export function FounderNoteEmail({ body }: FounderNoteEmailProps) {
  return (
    <Html>
      <Body
        style={{ fontFamily: 'Arial, Helvetica, sans-serif', fontSize: '14px', color: '#222222' }}
      >
        {body.split('\n\n').map((paragraph, index) => (
          <Text key={index} style={{ fontSize: '14px', lineHeight: '20px', margin: '0 0 14px' }}>
            {paragraph
              .split('\n')
              .flatMap((line, lineIndex) =>
                lineIndex === 0 ? [line] : [<br key={lineIndex} />, line],
              )}
          </Text>
        ))}
      </Body>
    </Html>
  );
}
