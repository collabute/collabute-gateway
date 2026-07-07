import { Text } from '@react-email/components';
import { BaseLayout } from './base-layout';
import { BRAND } from './brand-tokens';

export interface TrialEndingEmailProps {
  heading: string;
  description?: string;
  preferenceUrl?: string;
}

export function TrialEndingEmail({ heading, description, preferenceUrl }: TrialEndingEmailProps) {
  return (
    <BaseLayout previewText={heading} heading={heading} preferenceUrl={preferenceUrl}>
      {description ? <Text style={{ color: BRAND.foreground }}>{description}</Text> : null}
    </BaseLayout>
  );
}
