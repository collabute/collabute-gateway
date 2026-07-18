import { Html, Body, Text } from '@react-email/components';

export function SmokeTestEmail({ message }: { message: string }) {
  return (
    <Html>
      <Body>
        <Text>{message}</Text>
      </Body>
    </Html>
  );
}
