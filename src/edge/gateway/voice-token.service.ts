import { Injectable } from '@nestjs/common';

export const VOICE_TRANSCRIPTION_MODEL = 'microsoft/mai-transcribe-2-streaming' as const;

@Injectable()
export class VoiceTokenService {
  async mint() {
    const apiKey = process.env.AI_GATEWAY_API_KEY;
    if (!apiKey) throw new Error('AI Gateway is not configured');

    const response = await fetch('https://ai-gateway.vercel.sh/v1/realtime/client-secrets', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
        'ai-gateway-protocol-version': '0.0.1',
        'ai-gateway-auth-method': 'api-key',
      },
      body: JSON.stringify({
        model: VOICE_TRANSCRIPTION_MODEL,
        routeKind: 'transcription',
        expiresIn: 300,
      }),
    });

    if (!response.ok) throw new Error(`AI Gateway token request failed with ${response.status}`);
    const value = (await response.json()) as { token?: unknown; expiresAt?: unknown };
    if (typeof value.token !== 'string' || !value.token.startsWith('vcst_')) {
      throw new Error('AI Gateway returned an invalid token');
    }

    const url = new URL('wss://ai-gateway.vercel.sh/v4/ai/transcription-model');
    url.searchParams.set('ai-model-id', VOICE_TRANSCRIPTION_MODEL);

    return {
      token: value.token,
      url: url.toString(),
      ...(typeof value.expiresAt === 'number' ? { expiresAt: value.expiresAt } : {}),
      model: VOICE_TRANSCRIPTION_MODEL,
    };
  }
}
