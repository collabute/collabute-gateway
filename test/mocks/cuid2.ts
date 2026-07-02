// Jest stand-in for @paralleldrive/cuid2, which ships ESM-only and cannot be
// parsed by the CJS ts-jest transform. Schema code only uses createId() as a
// column default generator; tests never rely on real cuid semantics.
import { randomBytes } from 'node:crypto';

export const createId = (): string => `test${randomBytes(12).toString('hex')}`;

export const init = (): (() => string) => createId;

export const isCuid = (value: string): boolean =>
  typeof value === 'string' && value.length > 0;
