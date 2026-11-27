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
    expect(html).not.toContain('evil.example');
    expect(html).toMatch(/See (<!-- -->)?the doc or \[link removed\]/);
  });

  it('strips bare URLs from the body, title and sender name; the button is the only link', async () => {
    const html = await render(
      MeetingRecapEmail({
        meetingTitle: 'Sync https://evil.example/t',
        senderName: 'www.evil.example',
        message:
          '## See https://evil.example/a\n- www.evil.example/b, then\n> http://evil.example\nok',
        linkUrl: 'https://collabute.ai/share/tok_123',
      }),
    );
    expect(html).not.toContain('evil.example');
    expect(html).toContain('[link removed]');
    const hrefs = [...html.matchAll(/<a[^>]*href="([^"]+)"/g)].map((match) => match[1]);
    expect(hrefs.filter((href) => href.includes('/share/'))).toEqual([
      'https://collabute.ai/share/tok_123',
    ]);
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
  it('reads the draft the app writes', () => {
    const draft = [
      '## Weekly sync',
      '### Summary',
      'We agreed to *ship* on Friday.',
      '### Key Decisions',
      '- Use the `share` drawer',
      '### Action Items',
      '- [ ] Write the QA plan — @dana',
      '- [x] Book the room — @sam',
    ].join('\n');
    expect(parseRecapMessage(draft)).toEqual([
      { type: 'heading', level: 2, content: 'Weekly sync' },
      { type: 'heading', level: 3, content: 'Summary' },
      { type: 'paragraph', lines: ['We agreed to ship on Friday.'] },
      { type: 'heading', level: 3, content: 'Key Decisions' },
      { type: 'list-item', content: 'Use the share drawer' },
      { type: 'heading', level: 3, content: 'Action Items' },
      { type: 'list-item', content: 'Write the QA plan — @dana' },
      { type: 'list-item', content: 'Book the room — @sam' },
    ]);
  });

  it('removes task boxes from - and * items and drops empty ones', () => {
    expect(parseRecapMessage('- [ ] a\n- [x] b\n* [ ] c\n* [X] d\n- [ ]')).toEqual([
      { type: 'list-item', content: 'a' },
      { type: 'list-item', content: 'b' },
      { type: 'list-item', content: 'c' },
      { type: 'list-item', content: 'd' },
    ]);
  });

  it('keeps the number of numbered items as text', () => {
    expect(parseRecapMessage('1. First\n2) Second\n10. Tenth')).toEqual([
      { type: 'list-item', content: '1. First', ordered: true },
      { type: 'list-item', content: '2. Second', ordered: true },
      { type: 'list-item', content: '10. Tenth', ordered: true },
    ]);
  });

  it('makes #### to ###### level-3 headings', () => {
    expect(parseRecapMessage('#### Four\n##### Five\n###### Six\n####### Seven')).toEqual([
      { type: 'heading', level: 3, content: 'Four' },
      { type: 'heading', level: 3, content: 'Five' },
      { type: 'heading', level: 3, content: 'Six' },
      { type: 'paragraph', lines: ['####### Seven'] },
    ]);
  });

  it('drops italic and code markers but keeps bold and snake_case', () => {
    expect(
      parseRecapMessage(
        '*one* and _two_ and `three` and **four** and snake_case_name and 2 * 3 * 4',
      ),
    ).toEqual([
      {
        type: 'paragraph',
        lines: ['one and two and three and **four** and snake_case_name and 2 * 3 * 4'],
      },
    ]);
  });

  it('turns markdown links into their text', () => {
    expect(
      parseRecapMessage('See [the doc](https://x.example/a) and ![chart](https://x.example/c.png)'),
    ).toEqual([{ type: 'paragraph', lines: ['See the doc and chart'] }]);
  });

  it('replaces bare http(s) and www URLs, keeping trailing punctuation', () => {
    expect(
      parseRecapMessage('Go to https://a.example/x?y=1. Or www.b.example, or HTTP://c.example!'),
    ).toEqual([
      {
        type: 'paragraph',
        lines: ['Go to [link removed]. Or [link removed], or [link removed]!'],
      },
    ]);
    expect(parseRecapMessage('[https://a.example](https://a.example)')).toEqual([
      { type: 'paragraph', lines: ['[link removed]'] },
    ]);
  });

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
        'See the doc or [link removed]',
        '',
        'Open meeting notes: https://collabute.ai/share/tok_123',
        '',
        '--',
        'Collabute · https://collabute.ai',
      ].join('\n'),
    );
  });

  it('writes numbered items without a dash and strips bare URLs', () => {
    const text = meetingRecapPlainText({
      ...base,
      message: '1. Ship https://evil.example/x\n2. Test\n- Note www.evil.example',
    });
    expect(text).toContain('1. Ship [link removed]\n2. Test\n- Note [link removed]');
    expect(text).not.toContain('evil.example');
  });

  it('leaves the link line out without a link', () => {
    expect(meetingRecapPlainText(base)).not.toContain('Open meeting notes');
  });
});
