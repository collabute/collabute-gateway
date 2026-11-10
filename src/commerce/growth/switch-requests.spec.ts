import { render } from '@react-email/render';
import { SwitchRequestEmail, switchRequestSubject } from '@/core/email/templates/switch-request';
import { SWITCH_RECEIPT_MAX_BYTES, checkReceipt, receiptKind } from './switch-requests';
import { SwitchRequestsService, switchFirstName } from './switch-requests.service';

const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0x10]);
const webp = Buffer.from('RIFF\u0000\u0000\u0000\u0000WEBPVP8 ', 'latin1');
const pdf = Buffer.from('%PDF-1.7\n', 'latin1');
const heic = Buffer.concat([Buffer.from([0, 0, 0, 0x18]), Buffer.from('ftypheic', 'latin1')]);

describe('switch receipts', () => {
  it('tells the file type from its first bytes', () => {
    expect(receiptKind(png)?.mimeType).toBe('image/png');
    expect(receiptKind(jpeg)?.mimeType).toBe('image/jpeg');
    expect(receiptKind(webp)?.mimeType).toBe('image/webp');
    expect(receiptKind(pdf)?.mimeType).toBe('application/pdf');
    expect(receiptKind(heic)?.mimeType).toBe('image/heic');
    expect(receiptKind(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>'))).toBeNull();
    expect(receiptKind(Buffer.from('MZ\u0090\u0000', 'latin1'))).toBeNull();
  });

  it('ignores the declared type and cleans the name', () => {
    const checked = checkReceipt({ buffer: pdf, originalname: 'Wispr <receipt>"; rm.pdf', mimetype: 'image/png' });
    expect(checked).toMatchObject({ mimetype: 'application/pdf', extension: 'pdf' });
    expect(checked?.originalname).toBe('Wispr _receipt___ rm.pdf');
    expect(checkReceipt({ buffer: Buffer.from('hello'), originalname: 'a.png', mimetype: 'image/png' })).toBeNull();
  });

  it('refuses empty and oversized files', () => {
    expect(checkReceipt({ buffer: Buffer.alloc(0), originalname: 'a.png', mimetype: 'image/png' })).toBeNull();
    const big = Buffer.concat([png, Buffer.alloc(SWITCH_RECEIPT_MAX_BYTES)]);
    expect(checkReceipt({ buffer: big, originalname: 'a.png', mimetype: 'image/png' })).toBeNull();
  });
});

describe('switch emails', () => {
  it('greets by a plain first name only', () => {
    expect(switchFirstName('Ada Lovelace')).toBe('Ada');
    expect(switchFirstName("  Zoë-Anne O'Neil")).toBe('Zoë-Anne');
    expect(switchFirstName('https://spam.example now')).toBeNull();
    expect(switchFirstName('Win$$$')).toBeNull();
  });

  it('confirms the request and says what happens next', async () => {
    const html = await render(
      SwitchRequestEmail({ kind: 'received', firstName: 'Ada', app: 'Wispr Flow', email: 'ada@example.com', days: 30 }),
    );
    expect(html).toContain('We have your request');
    expect(html).toContain('Hi Ada,');
    expect(html).toContain('Your Wispr Flow receipt came through');
    expect(html).toContain('ada@example.com');
    expect(html).toContain('https://collabute.ai/assets/switch-hero.jpg');
    expect(switchRequestSubject('received', 30)).toBe('We have your Collabute switch request');
  });

  it('asks for the receipt by reply when none was attached', async () => {
    const text = await render(
      SwitchRequestEmail({ kind: 'received', firstName: null, app: 'Granola', email: 'a@b.co', days: 30, hasReceipt: false }),
      { plainText: true },
    );
    expect(text).toContain('Reply to this email with a screenshot of your latest Granola receipt');
    expect(text).toContain('Hi,');
  });

  it('tells approved people their Pro is on', async () => {
    const text = await render(
      SwitchRequestEmail({ kind: 'approved', firstName: 'Ada', app: 'Otter.ai', email: 'ada@example.com', days: 30 }),
      { plainText: true },
    );
    expect(text).toContain('Collabute Pro is now on for 30 days');
    expect(switchRequestSubject('approved', 30)).toBe('Your 30 days of Collabute Pro are on');
  });
});

/** A Drizzle stand-in: each awaited query takes the next queued result; writes are recorded. */
function fakeDb(results: unknown[][]) {
  const writes: { kind: string; values?: unknown }[] = [];
  const query = (): unknown =>
    new Proxy(
      {},
      {
        get(_target, prop) {
          if (prop === 'then') {
            const next = results.shift() ?? [];
            return (resolve: (value: unknown) => void) => resolve(next);
          }
          return () => query();
        },
      },
    );
  const db = {
    select: () => query(),
    insert: () => ({
      values: (values: unknown) => {
        writes.push({ kind: 'insert', values });
        return { returning: () => Promise.resolve([{ id: 'sr_1' }]) };
      },
    }),
    update: () => ({
      set: (values: unknown) => {
        writes.push({ kind: 'update', values });
        return { where: () => Promise.resolve([]) };
      },
    }),
    delete: () => {
      writes.push({ kind: 'delete' });
      return { where: () => Promise.resolve([]) };
    },
  };
  return { db, writes };
}

function makeService(results: unknown[][], upload: jest.Mock) {
  const { db, writes } = fakeDb(results);
  const mailer = { isConfigured: () => true, send: jest.fn().mockResolvedValue({ messageId: 'm' }) };
  const storage = {
    isDocumentStorageEnabled: () => true,
    uploadSwitchReceipt: upload,
    getPresignedUrl: jest.fn().mockResolvedValue('https://signed.example/r'),
  };
  const config = { get: (key: string) => (key === 'EMAIL_FROM_ADDRESS' ? 'team@collabute.ai' : undefined) };
  const service = new SwitchRequestsService(
    { db } as never,
    mailer as never,
    config as never,
    {} as never,
    storage as never,
  );
  return { service, mailer, writes };
}

const input = { name: 'Ada Lovelace', email: 'Ada@Example.com', app: 'Wispr Flow' as const, plan: 'Pro monthly', website: '' };

describe('SwitchRequestsService.create', () => {
  it('stores the receipt, tells the team and confirms to the requester', async () => {
    const upload = jest.fn().mockResolvedValue({ storageUrl: 's3://docs/switch-receipts/sr_1/receipt.png' });
    const { service, mailer, writes } = makeService([[{ total: 0 }], []], upload);
    const receipt = checkReceipt({ buffer: png, originalname: 'receipt.png', mimetype: 'image/png' })!;

    await service.create(input, receipt);

    expect(upload).toHaveBeenCalledWith('sr_1', receipt);
    expect(writes).toContainEqual({
      kind: 'update',
      values: expect.objectContaining({ receiptStorageUrl: 's3://docs/switch-receipts/sr_1/receipt.png', receiptMimeType: 'image/png' }),
    });
    const sent = mailer.send.mock.calls.map(([message]) => message);
    expect(sent).toHaveLength(2);
    expect(sent[0]).toMatchObject({ to: 'team@collabute.com', replyTo: 'ada@example.com' });
    expect(sent[0].text).toContain('Receipt: receipt.png');
    expect(sent[1]).toMatchObject({ to: 'ada@example.com', replyTo: 'team@collabute.com', subject: 'We have your Collabute switch request' });
  });

  it('drops the request and sends nothing when the receipt cannot be saved', async () => {
    const upload = jest.fn().mockRejectedValue(new Error('S3 down'));
    const { service, mailer, writes } = makeService([[{ total: 0 }], []], upload);
    const receipt = checkReceipt({ buffer: png, originalname: 'r.png', mimetype: 'image/png' })!;

    await expect(service.create(input, receipt)).rejects.toThrow("couldn't save your receipt");
    expect(writes.some((write) => write.kind === 'delete')).toBe(true);
    expect(mailer.send).not.toHaveBeenCalled();
  });

  it('sends no second email for an email that already has a request', async () => {
    const upload = jest.fn();
    const { service, mailer } = makeService([[{ total: 0 }], [{ id: 'sr_old' }]], upload);

    await service.create(input, null);
    expect(upload).not.toHaveBeenCalled();
    expect(mailer.send).not.toHaveBeenCalled();
  });

  it('ignores bots that fill the honeypot', async () => {
    const { service, mailer } = makeService([], jest.fn());
    await service.create({ ...input, website: 'http://bot' }, null);
    expect(mailer.send).not.toHaveBeenCalled();
  });
});

describe('SwitchRequestsService.receiptUrl', () => {
  it('signs a five-minute link to the stored receipt', async () => {
    const { service } = makeService(
      [[{ storageUrl: 's3://docs/k', name: 'receipt.pdf', mimeType: 'application/pdf' }]],
      jest.fn(),
    );
    await expect(service.receiptUrl('sr_1')).resolves.toEqual({
      url: 'https://signed.example/r',
      name: 'receipt.pdf',
      mimeType: 'application/pdf',
    });
  });

  it('says so when there is no receipt file', async () => {
    const { service } = makeService([[{ storageUrl: null, name: null, mimeType: null }]], jest.fn());
    await expect(service.receiptUrl('sr_1')).rejects.toThrow('no receipt file');
  });
});
