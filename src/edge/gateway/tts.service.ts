import { Injectable } from '@nestjs/common';

/** Sarah: the voice chosen for Collabute's spoken replies (2026-10-22). */
export const DEFAULT_TTS_VOICE_ID = 'EXAVITQu4vr4xnSDxMaL';
export const DEFAULT_TTS_MODEL = 'eleven_v4_turbo';
/** Raw 16-bit little-endian mono PCM, so the desktop can play chunks as they arrive. */
export const TTS_OUTPUT_FORMAT = 'pcm_24000';
export const TTS_SAMPLE_RATE = 24_000;
export const TTS_MAX_CHARS = 600;

export class TtsUnavailableError extends Error {}

/**
 * Text-to-speech through ElevenLabs' HTTP streaming endpoint. The API key
 * stays on the server; the desktop only ever receives audio.
 */
@Injectable()
export class TtsService {
  async stream(text: string, signal?: AbortSignal): Promise<ReadableStream<Uint8Array>> {
    const apiKey = process.env.ELEVENLABS_API_KEY;
    if (!apiKey) throw new TtsUnavailableError('ElevenLabs is not configured');

    const voiceId = process.env.ELEVENLABS_VOICE_ID?.trim() || DEFAULT_TTS_VOICE_ID;
    const modelId = process.env.ELEVENLABS_TTS_MODEL?.trim() || DEFAULT_TTS_MODEL;
    const url = new URL(
      `https://api.elevenlabs.io/v1/text-to-speech/${encodeURIComponent(voiceId)}/stream`,
    );
    url.searchParams.set('output_format', TTS_OUTPUT_FORMAT);

    const response = await fetch(url, {
      method: 'POST',
      headers: { 'xi-api-key': apiKey, 'Content-Type': 'application/json' },
      body: JSON.stringify({ text, model_id: modelId }),
      signal,
    });
    if (!response.ok || !response.body) {
      throw new TtsUnavailableError(`ElevenLabs returned ${response.status}`);
    }
    return response.body;
  }
}
