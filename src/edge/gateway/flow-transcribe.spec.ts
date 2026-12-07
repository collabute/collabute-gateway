import { decodeFlowAudio } from './flow-transcribe';

describe('decodeFlowAudio', () => {
  it('accepts a short WAV and rejects anything else', () => {
    const wav = Buffer.alloc(44);
    wav.write('RIFF', 0);
    wav.write('WAVE', 8);
    expect(decodeFlowAudio(wav.toString('base64'))?.length).toBe(44);
    expect(decodeFlowAudio(Buffer.from('not audio').toString('base64'))).toBeNull();
    expect(decodeFlowAudio('')).toBeNull();
  });
});
