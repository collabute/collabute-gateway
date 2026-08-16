import { Inngest } from 'inngest';

const isDev = process.env.INNGEST_DEV === '1';

export const inngest = new Inngest({
  id: 'collabute-gateway',
  name: 'Collabute Gateway',
  isDev,
  baseUrl: process.env.INNGEST_BASE_URL,
});
