import {
  clipQuote,
  decisionFromRecord,
  readNumber,
  readString,
  recipientLabel,
  slackMessageUrl,
} from './meeting-trail.sources';

describe('meeting trail sources', () => {
  it('builds a Slack message link from channel and ts', () => {
    expect(slackMessageUrl('C123', '1696512345.123456')).toBe(
      'https://slack.com/archives/C123/p1696512345123456',
    );
    expect(slackMessageUrl('C123', 'not-a-ts')).toBeNull();
    expect(slackMessageUrl(null, '1696512345.123456')).toBeNull();
  });

  it('labels channels with a hash and people by name', () => {
    expect(recipientLabel('launch', 'channel')).toBe('#launch');
    expect(recipientLabel('#launch', 'channel')).toBe('#launch');
    expect(recipientLabel('Maya Ross', 'user')).toBe('Maya Ross');
  });

  it('clips long quotes at a word boundary', () => {
    expect(clipQuote('  short   quote ')).toBe('short quote');
    expect(clipQuote('')).toBeNull();
    const clipped = clipQuote('word '.repeat(80), 40);
    expect(clipped?.endsWith('…')).toBe(true);
    expect(clipped!.length).toBeLessThanOrEqual(40);
  });

  it('reads trimmed strings from loose JSON', () => {
    expect(readString({ originChannelId: ' C1 ' }, 'originChannelId')).toBe('C1');
    expect(readString({ originChannelId: 4 }, 'originChannelId')).toBeNull();
    expect(readString(null, 'x')).toBeNull();
  });

  it('reads graph numbers whether plain or driver integers', () => {
    expect(readNumber(17.5)).toBe(17.5);
    expect(readNumber({ toNumber: () => 42 })).toBe(42);
    expect(readNumber('42')).toBeNull();
    expect(readNumber(Number.NaN)).toBeNull();
  });

  it('maps a decision node and skips ones without a title', () => {
    expect(
      decisionFromRecord({
        id: 'dec_1',
        title: 'Ship Thursday',
        sourceQuote: '  We ship   Thursday. ',
        sourceSegmentId: 'seg_4',
        sourceStartTime: { toNumber: () => 151 },
      }),
    ).toEqual({
      id: 'dec_1',
      title: 'Ship Thursday',
      quote: 'We ship Thursday.',
      segmentId: 'seg_4',
      startTime: 151,
    });
    expect(decisionFromRecord({ id: 'dec_2', title: '  ' })).toBeNull();
  });
});
