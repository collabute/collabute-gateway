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
import { BRAND, BRAND_NAME } from './brand-tokens';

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
      <Body
        style={{
          backgroundColor: '#f1f5f9',
          fontFamily: 'Helvetica, Arial, sans-serif',
          margin: 0,
          padding: '40px 12px',
        }}
      >
        <Container
          style={{
            backgroundColor: '#ffffff',
            border: `1px solid ${BRAND.border}`,
            borderRadius: '16px',
            boxShadow: '0 8px 30px rgba(15, 23, 42, 0.06)',
            margin: '0 auto',
            maxWidth: '560px',
            padding: '36px',
          }}
        >
          <Text
            style={{
              color: BRAND.foreground,
              fontSize: '15px',
              fontWeight: 700,
              letterSpacing: '-0.01em',
              margin: '0 0 28px',
            }}
          >
            <span style={{ color: BRAND.success, fontSize: '18px' }}>●</span> {BRAND_NAME}
          </Text>
          <Heading
            style={{
              color: BRAND.foreground,
              fontSize: '26px',
              letterSpacing: '-0.025em',
              lineHeight: '1.25',
              margin: '0 0 22px',
            }}
          >
            {heading}
          </Heading>
          <Section>{children}</Section>
          {preferenceUrl ? (
            <>
              <Hr style={{ borderColor: BRAND.border, margin: '32px 0 20px' }} />
              <Text style={{ color: BRAND.muted, fontSize: '12px', lineHeight: '1.6', margin: 0 }}>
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
