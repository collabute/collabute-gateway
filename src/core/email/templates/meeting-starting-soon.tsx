import { Text } from '@react-email/components';
import { BaseLayout } from './base-layout';
import { BRAND } from './brand-tokens';

export interface MeetingStartingSoonEmailProps {
  heading: string;
  description?: string;
  preferenceUrl?: string;
}

export function MeetingStartingSoonEmail({
  heading,
  description,
  preferenceUrl,
}: MeetingStartingSoonEmailProps) {
  return (
    <BaseLayout previewText={heading} heading={heading} preferenceUrl={preferenceUrl}>
      <Text style={{ color: BRAND.foreground }}>
        {description ?? 'Your meeting is starting soon.'}
      </Text>
    </BaseLayout>
  );
}
