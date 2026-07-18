import {
  Body,
  Container,
  Head,
  Heading,
  Hr,
  Html,
  Link,
  Preview,
  Section,
  Text,
} from '@react-email/components';
import type { ReactNode } from 'react';
import { BRAND } from './brand-tokens';

export interface BaseLayoutProps {
  previewText: string;
  heading: string;
  // Omitted when EMAIL_PREFERENCE_TOKEN_SECRET isn't configured -- the
  // footer link is dropped rather than rendering a broken/unsigned URL.
  preferenceUrl?: string;
  children: ReactNode;
}

export function BaseLayout({ previewText, heading, preferenceUrl, children }: BaseLayoutProps) {
  return (
    <Html>
      <Head />
      <Preview>{previewText}</Preview>
      <Body style={{ backgroundColor: '#f4f4f5', fontFamily: 'Helvetica, Arial, sans-serif' }}>
        <Container
          style={{
            backgroundColor: BRAND.background,
            margin: '0 auto',
            padding: '32px',
            maxWidth: '480px',
            borderRadius: '8px',
          }}
        >
          <Text style={{ fontSize: '14px', fontWeight: 700, color: BRAND.foreground }}>
            Collabute
          </Text>
          <Heading style={{ fontSize: '20px', color: BRAND.foreground }}>{heading}</Heading>
          <Section>{children}</Section>
          {preferenceUrl ? (
            <>
              <Hr style={{ borderColor: BRAND.border, margin: '24px 0' }} />
              <Text style={{ fontSize: '12px', color: BRAND.muted }}>
                Manage which emails you get from Collabute in your{' '}
                <Link
                  href={preferenceUrl}
                  style={{ color: BRAND.muted, textDecoration: 'underline' }}
                >
                  notification preferences
                </Link>
                .
              </Text>
            </>
          ) : null}
        </Container>
      </Body>
    </Html>
  );
}
