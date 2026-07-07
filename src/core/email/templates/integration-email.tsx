import { Button, Text } from '@react-email/components';
import { BaseLayout } from './base-layout';
import { BRAND } from './brand-tokens';

export interface IntegrationEmailProps {
  heading: string;
  description?: string;
  actionUrl?: string;
  preferenceUrl?: string;
}

export function IntegrationEmail({
  heading,
  description,
  actionUrl,
  preferenceUrl,
}: IntegrationEmailProps) {
  return (
    <BaseLayout previewText={heading} heading={heading} preferenceUrl={preferenceUrl}>
      {description ? <Text style={{ color: BRAND.foreground }}>{description}</Text> : null}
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
          Manage integrations
        </Button>
      ) : null}
    </BaseLayout>
  );
}
