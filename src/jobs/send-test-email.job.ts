import 'reflect-metadata';
import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { loadEnv } from '@/core/config/env';
import { AppModule } from '@/app.module';
import { ConfigService } from '@/core/config/config.service';
import { formatEmailFromHeader } from '@/core/email/email-from';
import { MailerService } from '@/core/email/mailer.service';
import { SmokeTestEmail } from '@/core/email/templates/smoke-test';

loadEnv();

/**
 * Sends the smoke-test email through the normal SES path (configuration set,
 * analytics recording). Usage: node dist/jobs/send-test-email.job.js <address>
 */
async function main() {
  const logger = new Logger('SendTestEmail');
  const to = process.argv[2]?.trim();
  if (!to || !to.includes('@')) {
    throw new Error('Usage: send-test-email.job.js <address>');
  }

  const app = await NestFactory.createApplicationContext(AppModule, {
    logger: ['error', 'warn', 'log'],
  });
  try {
    const config = app.get(ConfigService);
    const mailer = app.get(MailerService);
    if (!mailer.isConfigured()) throw new Error('EMAIL_FROM_ADDRESS is not set');
    const sentAt = new Date().toISOString();
    const { messageId } = await mailer.send({
      from: formatEmailFromHeader(config.get('EMAIL_FROM_ADDRESS'), config.get('EMAIL_FROM_NAME')),
      to,
      subject: `Collabute email check ${sentAt}`,
      react: SmokeTestEmail({
        message: `This is a test email from Collabute (${config.get('NODE_ENV')}), sent at ${sentAt}.`,
      }),
      template: 'smoke-test',
    });
    logger.log(`Sent smoke-test email ${messageId}`);
  } finally {
    await app.close();
  }
}

main().catch((error) => {
  new Logger('SendTestEmail').error(error instanceof Error ? error.message : String(error));
  process.exit(1);
});
