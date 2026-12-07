import { z } from 'zod';

/** Recorded-audio model. Flow sends the finished take; this is not the live socket. */
export const FLOW_TRANSCRIPTION_MODEL = 'microsoft/mai-transcribe-2.5' as const;

/** 8 minutes of 16 kHz 16-bit mono, plus a WAV header, as base64. */
export const FLOW_AUDIO_MAX_CHARS = 22_000_000;
export const FLOW_AUDIO_MAX_BYTES = 16_000_000;

export const FlowTranscribeRequestSchema = z.object({
  audio: z.string().min(8).max(FLOW_AUDIO_MAX_CHARS),
  language: z
    .string()
    .trim()
    .min(1)
    .max(35)
    .regex(/^[\p{L}][\p{L} _-]*$/u)
    .optional(),
});

export type FlowTranscribeRequest = z.infer<typeof FlowTranscribeRequestSchema>;

/** WAV bytes from the request, or null when the payload isn't a short recording. */
export function decodeFlowAudio(audio: string): Buffer | null {
  const bytes = Buffer.from(audio, 'base64');
  if (bytes.length < 44 || bytes.length > FLOW_AUDIO_MAX_BYTES) return null;
  if (bytes.subarray(0, 4).toString('ascii') !== 'RIFF') return null;
  if (bytes.subarray(8, 12).toString('ascii') !== 'WAVE') return null;
  return bytes;
}
