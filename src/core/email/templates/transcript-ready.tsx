import { Button, Text } from '@react-email/components';
import { BaseLayout } from './base-layout';
import { BRAND } from './brand-tokens';

export interface TranscriptReadyEmailProps {
  meetingTitle: string;
  description?: string;
  actionUrl?: string;
  preferenceUrl?: string;
}

export function TranscriptReadyEmail({
  meetingTitle,
  description,
  actionUrl,
  preferenceUrl,
}: TranscriptReadyEmailProps) {
  return (
    <BaseLayout
      previewText={`Your transcript for ${meetingTitle} is ready`}
      heading={meetingTitle}
      preferenceUrl={preferenceUrl}
    >
      <Text style={{ color: BRAND.foreground }}>
        {description ?? 'Your meeting transcript is ready to review.'}
      </Text>
      {actionUrl ? (
        <Button
          href={actionUrl}
          style={{
            backgroundColor: BRAND.primary,
            color: '#ffffff',
            padding: '12px 20px',
            borderRadius: '6px',
            fontSize: '14px',
          }}
        >
          View transcript
        </Button>
      ) : null}
    </BaseLayout>
  );
}
