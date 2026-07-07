import { Text } from '@react-email/components';
import { BaseLayout } from './base-layout';
import { BRAND } from './brand-tokens';

export interface PaymentFailedEmailProps {
  heading: string;
  description?: string;
  preferenceUrl?: string;
}

export function PaymentFailedEmail({ heading, description, preferenceUrl }: PaymentFailedEmailProps) {
  return (
    <BaseLayout previewText={heading} heading={heading} preferenceUrl={preferenceUrl}>
      {description ? <Text style={{ color: BRAND.foreground }}>{description}</Text> : null}
    </BaseLayout>
  );
}
