import { render } from '@react-email/render';
import { MeetingRecapEmail, meetingRecapPlainText, parseRecapMessage } from './meeting-recap';

const message = [
  '## Decisions',
  '- Ship the **share drawer** on Friday',
  '* Dana owns QA',
  '',
  '> We should not block on the Teams work.',
  '',
  'Thanks all.',
  '<script>alert(1)</script> and <b>bold</b>',
  'See [the doc](https://evil.example/phish) or https://evil.example/raw',
].join('\n');

const base = {
  meetingTitle: 'Weekly product sync',
  senderName: 'Dana Reyes',
  message,
};

describe('MeetingRecapEmail', () => {
  it('renders the eyebrow, title, sender line and formatted message', async () => {
    const html = await render(MeetingRecapEmail(base));
    expect(html).toContain('Meeting recap');
    expect(html).toContain('Weekly product sync');
    expect(html).toMatch(/Shared by (<!-- -->)?Dana Reyes(<!-- -->)? via (<!-- -->)?Collabute/);
    expect(html).toContain('Decisions');
    expect(html).toMatch(/<strong[^>]*>share drawer<\/strong>/);
    expect(html).toContain('Dana owns QA');
    expect(html).toContain('We should not block on the Teams work.');
    expect(html).not.toContain('## Decisions');
    expect(html).not.toContain('**');
  });

  it('escapes HTML and never turns message text into links', async () => {
    const html = await render(MeetingRecapEmail(base));
    expect(html).not.toContain('<script>');
    expect(html).not.toContain('<b>bold</b>');
    expect(html).toContain('&lt;script&gt;');
    expect(html).not.toContain('href="https://evil.example');
    expect(html).toContain('[the doc](https://evil.example/phish)');
  });

  it('shows the button only when a link is given, without a preferences link', async () => {
    const without = await render(MeetingRecapEmail(base));
    expect(without).not.toContain('Open meeting notes');
    expect(without).not.toContain('Notification preferences');

    const withLink = await render(
      MeetingRecapEmail({ ...base, linkUrl: 'https://collabute.ai/share/tok_123' }),
    );
    expect(withLink).toContain('Open meeting notes');
    expect(withLink).toContain('href="https://collabute.ai/share/tok_123"');
  });
});

describe('parseRecapMessage', () => {
  it('splits headings, bullets, quotes and paragraphs', () => {
    expect(parseRecapMessage('# One\nline a\nline b\n\n- x\n> q1\n> q2\nafter')).toEqual([
      { type: 'heading', level: 1, content: 'One' },
      { type: 'paragraph', lines: ['line a', 'line b'] },
      { type: 'list-item', content: 'x' },
      { type: 'quote', lines: ['q1', 'q2'] },
      { type: 'paragraph', lines: ['after'] },
    ]);
  });
});

describe('meetingRecapPlainText', () => {
  it('reads well as plain text', () => {
    const text = meetingRecapPlainText({ ...base, linkUrl: 'https://collabute.ai/share/tok_123' });
    expect(text).toBe(
      [
        'MEETING RECAP',
        'Weekly product sync',
        'Shared by Dana Reyes via Collabute',
        '',
        'Decisions',
        '',
        '- Ship the share drawer on Friday',
        '- Dana owns QA',
        '',
        '> We should not block on the Teams work.',
        '',
        'Thanks all.',
        '<script>alert(1)</script> and <b>bold</b>',
        'See [the doc](https://evil.example/phish) or https://evil.example/raw',
        '',
        'Open meeting notes: https://collabute.ai/share/tok_123',
        '',
        '--',
        'Collabute · https://collabute.ai',
      ].join('\n'),
    );
  });

  it('leaves the link line out without a link', () => {
    expect(meetingRecapPlainText(base)).not.toContain('Open meeting notes');
  });
});
