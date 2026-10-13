import { Fragment } from 'react';
import {
  Body,
  Button,
  Container,
  Head,
  Heading,
  Html,
  Preview,
  Text,
} from '@react-email/components';
import {
  startupGrantDecisionMessage,
  type GrantDecision,
} from '@/product/startup-grants/startup-grant-decision';

const ink = '#efe8f2';
const muted = 'rgba(239, 232, 242, 0.72)';
const black = '#0d0d0d';

export function StartupGrantDecisionEmail({
  name,
  company,
  decision,
  promotionCode,
  claimUrl,
}: {
  name: string;
  company: string;
  decision: GrantDecision;
  promotionCode?: string;
  claimUrl?: string;
}) {
  const message = startupGrantDecisionMessage({
    name,
    company,
    decision,
    promotionCode,
    claimUrl,
  });
  const noteStyle = {
    color: muted,
    fontFamily: 'Helvetica, Arial, sans-serif',
    fontSize: '14px',
    lineHeight: '1.55',
    margin: '0 0 16px',
  };

  return (
    <Html>
      <Head />
      <Preview>{message.preview}</Preview>
      <Body
        style={{
          backgroundColor: black,
          margin: 0,
          padding: '48px 16px',
          fontFamily: 'Georgia, "Times New Roman", serif',
        }}
      >
        <Container style={{ margin: '0 auto', maxWidth: '520px' }}>
          <Text
            style={{
              color: ink,
              fontFamily: 'Helvetica, Arial, sans-serif',
              fontSize: '11px',
              letterSpacing: '0.18em',
              margin: '0 0 28px',
              textTransform: 'uppercase',
            }}
          >
            Collabute
          </Text>
          <Heading
            style={{
              color: ink,
              fontSize: '40px',
              fontWeight: 400,
              letterSpacing: '-0.04em',
              lineHeight: '1.05',
              margin: '0 0 28px',
            }}
          >
            {message.heading}
          </Heading>
          {message.paragraphs.map((paragraph, index) => (
            <Fragment key={index}>
              <Text
                style={{
                  color: index === 0 ? ink : muted,
                  fontFamily: 'Helvetica, Arial, sans-serif',
                  fontSize: '16px',
                  lineHeight: '1.55',
                  margin: index === message.paragraphs.length - 1 ? 0 : '0 0 16px',
                }}
              >
                {paragraph}
              </Text>
              {index === 0 && message.claim ? (
                <>
                  <Button
                    href={message.claim.url}
                    style={{
                      backgroundColor: ink,
                      borderRadius: '999px',
                      color: black,
                      display: 'inline-block',
                      fontFamily: 'Helvetica, Arial, sans-serif',
                      fontSize: '15px',
                      fontWeight: 600,
                      margin: '12px 0 16px',
                      padding: '14px 24px',
                      textDecoration: 'none',
                    }}
                  >
                    {message.claim.label}
                  </Button>
                  <Text style={noteStyle}>{message.claim.note}</Text>
                </>
              ) : null}
              {index === 0 && message.code ? (
                <>
                  {message.claim ? <Text style={noteStyle}>{message.code.note}</Text> : null}
                  <Text
                    style={{
                      border: '1px solid rgba(239, 232, 242, 0.24)',
                      borderRadius: '8px',
                      color: ink,
                      fontFamily: 'Menlo, Consolas, monospace',
                      fontSize: '22px',
                      letterSpacing: '0.12em',
                      margin: message.claim ? '0 0 24px' : '24px 0',
                      padding: '16px 20px',
                      textAlign: 'center',
                    }}
                  >
                    {message.code.value}
                  </Text>
                  {message.claim ? null : <Text style={noteStyle}>{message.code.note}</Text>}
                </>
              ) : null}
            </Fragment>
          ))}
          {message.signoff ? (
            <Text
              style={{
                color: ink,
                fontFamily: 'Helvetica, Arial, sans-serif',
                fontSize: '16px',
                lineHeight: '1.55',
                margin: '32px 0 0',
              }}
            >
              {message.signoff[0]}
              <br />
              {message.signoff[1]}
            </Text>
          ) : null}
        </Container>
      </Body>
    </Html>
  );
}
