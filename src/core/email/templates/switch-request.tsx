import { Button, Section, Text } from '@react-email/components';
import { BaseLayout } from './base-layout';
import { BRAND, BRAND_ASSETS, BRAND_FONTS, BRAND_URL } from './brand-tokens';

export type SwitchEmailKind = 'received' | 'approved';

export interface SwitchRequestEmailProps {
  kind: SwitchEmailKind;
  /** Already cleaned to a plain first name, or null. */
  firstName: string | null;
  app: string;
  email: string;
  days: number;
  /** Received only: false when the request came in without a receipt file. */
  hasReceipt?: boolean;
}

const body = { color: BRAND.body, fontSize: '16px', lineHeight: '1.6', margin: '0 0 16px' } as const;

function Steps({ steps }: { steps: string[] }) {
  return (
    <Section
      style={{
        backgroundColor: BRAND.background,
        border: `1px solid ${BRAND.border}`,
        borderRadius: '14px',
        margin: '8px 0 24px',
        padding: '18px 20px 4px',
      }}
    >
      <Text
        style={{
          color: BRAND.muted,
          fontSize: '11px',
          fontWeight: 600,
          letterSpacing: '0.14em',
          margin: '0 0 10px',
          textTransform: 'uppercase',
        }}
      >
        What happens next
      </Text>
      {steps.map((step, index) => (
        <Text key={step} style={{ color: BRAND.foreground, fontSize: '15px', lineHeight: '1.55', margin: '0 0 14px' }}>
          <span style={{ color: BRAND.muted, fontFamily: BRAND_FONTS.display, marginRight: '8px' }}>{index + 1}.</span>
          {step}
        </Text>
      ))}
    </Section>
  );
}

export function switchRequestSubject(kind: SwitchEmailKind, days: number): string {
  return kind === 'received' ? 'We have your Collabute switch request' : `Your ${days} days of Collabute Pro are on`;
}

/** Sent to the person on collabute.ai/switch: once when they ask, once when we approve. */
export function SwitchRequestEmail({ kind, firstName, app, email, days, hasReceipt = true }: SwitchRequestEmailProps) {
  const hi = firstName ? `Hi ${firstName},` : 'Hi,';
  const received = kind === 'received';
  const heading = received ? 'We have your request' : `Your ${days} days of Pro are on`;
  const preview = received
    ? `Thanks for asking. We check your ${app} receipt by hand within a working day.`
    : `Collabute Pro is on for ${days} days on ${email}.`;

  return (
    <BaseLayout
      previewText={preview}
      eyebrow="Switching to Collabute"
      heading={heading}
      hero={{ src: BRAND_ASSETS.switchHero, alt: 'Stepping stones across a still lake to an island with one tree' }}
    >
      <Text style={body}>{hi}</Text>
      {received ? (
        <>
          <Text style={body}>
            Thanks for asking for {days} days of Collabute Pro.{' '}
            {hasReceipt
              ? `Your ${app} receipt came through, and we check every one by hand within a working day.`
              : `Reply to this email with a screenshot of your latest ${app} receipt, and we'll check it by hand within a working day.`}
          </Text>
          <Steps
            steps={[
              hasReceipt ? `We look at your ${app} receipt.` : `You reply with your ${app} receipt, and we look at it.`,
              `We email you when your ${days} days of Pro start on the Collabute account that uses ${email}.`,
              `After ${days} days you go back to Free, which keeps unlimited Flow dictation. No card, nothing charged.`,
            ]}
          />
          <Text style={body}>
            Download Collabute and sign up with this email in the meantime. Flow dictation is free from the first minute.
          </Text>
        </>
      ) : (
        <>
          <Text style={body}>
            We checked your {app} receipt, and Collabute Pro is now on for {days} days on the account that uses {email}:
            unlimited meetings transcribed with no bot, 100 minutes of Obvee and unlimited Flow.
          </Text>
          <Text style={body}>
            Restart the Collabute app if it was open. After {days} days your account goes back to Free, with unlimited Flow
            dictation. Nothing is charged.
          </Text>
        </>
      )}
      <Button
        href={`${BRAND_URL}/#download`}
        style={{
          backgroundColor: BRAND.primary,
          borderRadius: '999px',
          color: '#ffffff',
          display: 'inline-block',
          fontSize: '15px',
          fontWeight: 600,
          margin: '4px 0 24px',
          padding: '13px 22px',
          textDecoration: 'none',
        }}
      >
        {received ? 'Download Collabute for Mac' : 'Open Collabute'}
      </Button>
      <Text style={{ ...body, margin: '0 0 4px' }}>Behrooz</Text>
      <Text style={{ ...body, color: BRAND.muted, margin: '0 0 20px' }}>Founder, Collabute</Text>
      <Text style={{ color: BRAND.muted, fontSize: '13px', lineHeight: '1.55', margin: 0 }}>
        {received
          ? "Questions? Just reply. Didn't ask for this? You can ignore this email."
          : 'Questions? Just reply to this email.'}
      </Text>
    </BaseLayout>
  );
}
