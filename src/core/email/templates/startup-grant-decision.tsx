import { Body, Container, Head, Heading, Html, Preview, Text } from '@react-email/components';
import {
  startupGrantDecisionMessage,
  type GrantDecision,
} from '@/product/startup-grants/startup-grant-decision';

const ink = '#efe8f2';
const black = '#0d0d0d';

export function StartupGrantDecisionEmail({
  name,
  company,
  decision,
}: {
  name: string;
  company: string;
  decision: GrantDecision;
}) {
  const message = startupGrantDecisionMessage({ name, company, decision });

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
          <Text
            style={{
              color: ink,
              fontFamily: 'Helvetica, Arial, sans-serif',
              fontSize: '16px',
              lineHeight: '1.55',
              margin: '0 0 16px',
            }}
          >
            {message.paragraphs[0]}
          </Text>
          <Text
            style={{
              color: 'rgba(239, 232, 242, 0.72)',
              fontFamily: 'Helvetica, Arial, sans-serif',
              fontSize: '16px',
              lineHeight: '1.55',
              margin: 0,
            }}
          >
            {message.paragraphs[1]}
          </Text>
        </Container>
      </Body>
    </Html>
  );
}
