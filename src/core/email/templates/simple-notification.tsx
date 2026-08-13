import { Button, Text } from '@react-email/components';
import { BaseLayout } from './base-layout';
import { BRAND } from './brand-tokens';

export interface SimpleNotificationEmailProps {
  heading: string;
  description?: string;
  actionUrl?: string;
  actionLabel?: string;
  preferenceUrl?: string;
}

/**
 * Generic heading + description (+ optional CTA button) email over
 * BaseLayout. Backs every notification/transactional email whose content is
 * fully data-driven: role changes, member removal, subscription/payment/
 * trial events, lifecycle nudges, task updates, and integration
 * connect/disconnect. See transactional-templates.registry.ts and
 * email-templates.registry.ts.
 */
export function SimpleNotificationEmail({
  heading,
  description,
  actionUrl,
  actionLabel,
  preferenceUrl,
}: SimpleNotificationEmailProps) {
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
          {actionLabel ?? 'View details'}
        </Button>
      ) : null}
    </BaseLayout>
  );
}
