import {
  Body,
  Container,
  Head,
  Heading,
  Img,
  Html,
  Link,
  Preview,
  Section,
  Text,
} from '@react-email/components';
import type { ReactNode } from 'react';
import { BRAND, BRAND_ASSETS, BRAND_FONTS, BRAND_NAME, BRAND_URL } from './brand-tokens';

export interface BaseLayoutProps {
  previewText: string;
  heading: ReactNode;
  // Small kicker above the heading, e.g. what the email is and when.
  eyebrow?: string;
  // Full-bleed image across the top of the card.
  hero?: { src: string; alt: string };
  // Omitted when EMAIL_PREFERENCE_TOKEN_SECRET isn't configured -- the
  // footer link is dropped rather than rendering a broken/unsigned URL.
  preferenceUrl?: string;
  children: ReactNode;
}

export function BaseLayout({
  previewText,
  heading,
  eyebrow,
  hero,
  preferenceUrl,
  children,
}: BaseLayoutProps) {
  return (
    <Html>
      <Head>
        <link href={BRAND_FONTS.href} rel="stylesheet" />
      </Head>
      <Preview>{previewText}</Preview>
      <Body
        style={{
          backgroundColor: BRAND.background,
          fontFamily: BRAND_FONTS.sans,
          margin: 0,
          padding: '32px 12px 40px',
        }}
      >
        <Container style={{ margin: '0 auto', maxWidth: '560px' }}>
          <Text
            style={{
              color: BRAND.foreground,
              fontSize: '16px',
              fontWeight: 500,
              letterSpacing: '-0.01em',
              lineHeight: '24px',
              margin: '0 0 18px 4px',
            }}
          >
            <Img
              src={BRAND_ASSETS.logo}
              alt=""
              width="24"
              height="24"
              style={{ display: 'inline-block', marginRight: '9px', verticalAlign: 'middle' }}
            />
            <span style={{ verticalAlign: 'middle' }}>{BRAND_NAME}</span>
          </Text>

          <Section
            style={{
              backgroundColor: BRAND.surface,
              border: `1px solid ${BRAND.border}`,
              borderRadius: '20px',
              overflow: 'hidden',
            }}
          >
            {hero ? (
              <Img
                src={hero.src}
                alt={hero.alt}
                width="560"
                style={{ display: 'block', height: 'auto', width: '100%' }}
              />
            ) : null}
            <Section style={{ padding: hero ? '28px 32px 36px' : '36px 32px' }}>
              {eyebrow ? (
                <Text
                  style={{
                    color: BRAND.muted,
                    fontSize: '11px',
                    fontWeight: 600,
                    letterSpacing: '0.14em',
                    lineHeight: '16px',
                    margin: '0 0 12px',
                    textTransform: 'uppercase',
                  }}
                >
                  {eyebrow}
                </Text>
              ) : null}
              <Heading
                style={{
                  color: BRAND.foreground,
                  fontFamily: BRAND_FONTS.display,
                  fontSize: '32px',
                  fontWeight: 400,
                  letterSpacing: '-0.028em',
                  lineHeight: '1.1',
                  margin: '0 0 22px',
                }}
              >
                {heading}
              </Heading>
              {children}
            </Section>
          </Section>

          <Text
            style={{
              color: BRAND.muted,
              fontSize: '12px',
              lineHeight: '1.6',
              margin: '22px 0 0',
              textAlign: 'center',
            }}
          >
            {preferenceUrl ? (
              <>
                <Link href={preferenceUrl} style={{ color: BRAND.muted, textDecoration: 'underline' }}>
                  Notification preferences
                </Link>
                {' · '}
              </>
            ) : null}
            <Link href={BRAND_URL} style={{ color: BRAND.muted, textDecoration: 'none' }}>
              collabute.ai
            </Link>
          </Text>
        </Container>
      </Body>
    </Html>
  );
}
