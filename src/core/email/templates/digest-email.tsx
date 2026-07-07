import { Text } from '@react-email/components';
import { BaseLayout } from './base-layout';
import { BRAND } from './brand-tokens';

export interface DigestEmailItem {
  title: string;
  description?: string | null;
}

export interface DigestEmailProps {
  heading: string;
  items: DigestEmailItem[];
  preferenceUrl?: string;
}

export function DigestEmail({ heading, items, preferenceUrl }: DigestEmailProps) {
  return (
    <BaseLayout previewText={heading} heading={heading} preferenceUrl={preferenceUrl}>
      {items.map((item, index) => (
        <Text key={index} style={{ color: BRAND.foreground, margin: '8px 0' }}>
          <strong>{item.title}</strong>
          {item.description ? ` — ${item.description}` : ''}
        </Text>
      ))}
    </BaseLayout>
  );
}
