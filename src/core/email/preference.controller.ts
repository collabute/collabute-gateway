import { Body, Controller, Get, Post, Query, Res } from '@nestjs/common';
import type { Response } from 'express';
import { Public } from '@/core/common/decorators/public.decorator';
import { ConfigService } from '@/core/config/config.service';
import {
  NotificationPreferencesService,
  type NotificationPreferencesResponse,
  type UpdateNotificationPreferenceInput,
} from '@/product/inbox/notification-preferences.service';
import { NOTIFICATION_CATEGORIES } from '@/database/schema';
import { verifyPreferenceToken } from './preference-token';

const DELIVERY_MODE_FIELD_PREFIX = 'deliveryMode_';
const ONE_CLICK_FIELD = 'List-Unsubscribe';
const ONE_CLICK_VALUE = 'One-Click';

/**
 * Shape actually delivered by a native HTML form submit
 * (Content-Type: application/x-www-form-urlencoded), matching the
 * `deliveryMode_<CATEGORY>` radio group names rendered in renderPreferencesPage().
 * This is a flat object of strings, not the old { token, updates: [...] } JSON shape.
 */
interface UpdatePreferencesFormBody {
  token: string;
  [key: string]: string | undefined;
}

/**
 * Reconstructs the `updates` array NotificationPreferencesService.update() expects
 * from the flat form-urlencoded body. Unexpected/garbage keys or values are skipped
 * here defensively (not validated) -- the service itself still validates and throws
 * BadRequestException on any invalid category/deliveryMode that does make it through.
 */
function parseUpdatesFromFormBody(
  body: Record<string, unknown>,
): UpdateNotificationPreferenceInput[] {
  const updates: UpdateNotificationPreferenceInput[] = [];

  for (const [key, value] of Object.entries(body)) {
    if (!key.startsWith(DELIVERY_MODE_FIELD_PREFIX) || typeof value !== 'string') continue;

    const category = key.slice(DELIVERY_MODE_FIELD_PREFIX.length);
    if (!(NOTIFICATION_CATEGORIES as readonly string[]).includes(category)) continue;

    updates.push({
      category: category as UpdateNotificationPreferenceInput['category'],
      deliveryMode: value as UpdateNotificationPreferenceInput['deliveryMode'],
    });
  }

  return updates;
}

@Controller('email-preferences')
export class PreferenceController {
  constructor(
    private readonly preferences: NotificationPreferencesService,
    private readonly configService: ConfigService,
  ) {}

  @Get()
  @Public()
  async getPreferences(@Query('token') token: string, @Res() res: Response): Promise<void> {
    const userId = await this.resolveUserId(token, res);
    if (!userId) return;

    const current = await this.preferences.list(userId);
    res.type('html').send(renderPreferencesPage(token, current));
  }

  /**
   * The preferences form posts here. So does a mail client's one-click
   * unsubscribe (RFC 8058): it POSTs `List-Unsubscribe=One-Click` to the
   * List-Unsubscribe URL, so the token comes from the query string, and it
   * turns product emails off.
   */
  @Post()
  @Public()
  async updatePreferences(
    @Body() body: UpdatePreferencesFormBody,
    @Res() res: Response,
    @Query('token') queryToken?: string,
  ): Promise<void> {
    const token = body?.token ?? queryToken ?? '';
    const userId = await this.resolveUserId(token, res);
    if (!userId) return;

    if (body?.[ONE_CLICK_FIELD] === ONE_CLICK_VALUE) {
      await this.preferences.update(userId, [{ category: 'PRODUCT_TIPS', deliveryMode: 'OFF' }]);
      res.type('text').send('Unsubscribed.');
      return;
    }

    const updates = parseUpdatesFromFormBody(body);
    const updated = await this.preferences.update(userId, updates);
    res.type('html').send(renderPreferencesPage(token, updated, 'Saved.'));
  }

  private async resolveUserId(token: string, res: Response): Promise<string | null> {
    const secret = this.configService.get('EMAIL_PREFERENCE_TOKEN_SECRET');
    if (!secret) {
      res.status(500).type('html').send('<p>Preference center is not configured.</p>');
      return null;
    }

    let tokenUserId: string;
    try {
      ({ userId: tokenUserId } = await verifyPreferenceToken(token, secret));
    } catch {
      res.status(400).type('html').send('<p>This link is invalid or has expired.</p>');
      return null;
    }

    const userId = await this.preferences.resolveLinkUserId(tokenUserId);
    if (!userId) {
      res.status(400).type('html').send('<p>This link is invalid or has expired.</p>');
    }
    return userId;
  }
}

function renderPreferencesPage(
  token: string,
  data: NotificationPreferencesResponse,
  message?: string,
): string {
  const rows = data.preferences
    .map(
      (pref) => `
        <tr>
          <td>${pref.category}</td>
          <td>
            ${(['IMMEDIATE', 'BATCHED', 'OFF'] as const)
              .map(
                (mode) => `
                  <label>
                    <input type="radio" name="deliveryMode_${pref.category}" value="${mode}" ${
                      pref.deliveryMode === mode ? 'checked' : ''
                    } />
                    ${mode}
                  </label>
                `,
              )
              .join('')}
          </td>
        </tr>`,
    )
    .join('');

  return `
    <html>
      <body>
        <h1>Email preferences</h1>
        ${message ? `<p>${message}</p>` : ''}
        <form method="POST" action="/email-preferences">
          <input type="hidden" name="token" value="${token}" />
          <table>${rows}</table>
          <button type="submit">Save</button>
        </form>
      </body>
    </html>
  `;
}
