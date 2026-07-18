import { Button, Text } from '@react-email/components';
import { BaseLayout } from './base-layout';
import { BRAND } from './brand-tokens';

export interface ActionItemDetectedEmailItem {
  title: string;
  quote?: string;
}

export interface ActionItemDetectedEmailProps {
  heading: string;
  actions: ActionItemDetectedEmailItem[];
  actionUrl?: string;
  preferenceUrl?: string;
}

export function ActionItemDetectedEmail({
  heading,
  actions,
  actionUrl,
  preferenceUrl,
}: ActionItemDetectedEmailProps) {
  return (
    <BaseLayout previewText={heading} heading={heading} preferenceUrl={preferenceUrl}>
      {actions.map((action, index) => (
        <Text key={index} style={{ color: BRAND.foreground, margin: '8px 0' }}>
          <strong>{action.title}</strong>
          {action.quote ? ` — "${action.quote}"` : ''}
        </Text>
      ))}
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
          Review in Collabute
        </Button>
      ) : null}
    </BaseLayout>
  );
}
