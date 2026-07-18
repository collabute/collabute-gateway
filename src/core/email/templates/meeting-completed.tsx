import { Button, Text } from '@react-email/components';
import { BaseLayout } from './base-layout';
import { BRAND } from './brand-tokens';

export interface MeetingCompletedEmailProps {
  meetingTitle: string;
  description?: string;
  actionUrl?: string;
  preferenceUrl?: string;
}

export function MeetingCompletedEmail({
  meetingTitle,
  description,
  actionUrl,
  preferenceUrl,
}: MeetingCompletedEmailProps) {
  return (
    <BaseLayout
      previewText={`${meetingTitle} has wrapped up`}
      heading={meetingTitle}
      preferenceUrl={preferenceUrl}
    >
      <Text style={{ color: BRAND.foreground }}>
        {description ?? 'Your meeting has wrapped up.'}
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
          View meeting
        </Button>
      ) : null}
    </BaseLayout>
  );
}
