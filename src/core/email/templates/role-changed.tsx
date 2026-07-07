import { Text } from '@react-email/components';
import { BaseLayout } from './base-layout';
import { BRAND } from './brand-tokens';

export interface RoleChangedEmailProps {
  heading: string;
  description?: string;
  preferenceUrl?: string;
}

export function RoleChangedEmail({ heading, description, preferenceUrl }: RoleChangedEmailProps) {
  return (
    <BaseLayout previewText={heading} heading={heading} preferenceUrl={preferenceUrl}>
      {description ? <Text style={{ color: BRAND.foreground }}>{description}</Text> : null}
    </BaseLayout>
  );
}
