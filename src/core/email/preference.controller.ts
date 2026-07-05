import { Body, Controller, Get, Post, Query, Res } from '@nestjs/common';
import type { Response } from 'express';
import { Public } from '@/core/common/decorators/public.decorator';
import { ConfigService } from '@/core/config/config.service';
import {
  NotificationPreferencesService,
  type NotificationPreferencesResponse,
} from '@/product/inbox/notification-preferences.service';
import type { NotificationCategory, NotificationDeliveryMode } from '@/database/schema';
import { verifyPreferenceToken } from './preference-token';

interface UpdatePreferencesBody {
  token: string;
  updates: { category: NotificationCategory; deliveryMode: NotificationDeliveryMode }[];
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

  @Post()
  @Public()
  async updatePreferences(@Body() body: UpdatePreferencesBody, @Res() res: Response): Promise<void> {
    const userId = await this.resolveUserId(body.token, res);
    if (!userId) return;

    const updated = await this.preferences.update(userId, body.updates);
    res.type('html').send(renderPreferencesPage(body.token, updated, 'Saved.'));
  }

  private async resolveUserId(token: string, res: Response): Promise<string | null> {
    const secret = this.configService.get('EMAIL_PREFERENCE_TOKEN_SECRET');
    if (!secret) {
      res.status(500).type('html').send('<p>Preference center is not configured.</p>');
      return null;
    }

    try {
      const { userId } = await verifyPreferenceToken(token, secret);
      return userId;
    } catch {
      res.status(400).type('html').send('<p>This link is invalid or has expired.</p>');
      return null;
    }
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
        <form method="POST" action="/email-preferences" data-token="${token}">
          <table>${rows}</table>
        </form>
      </body>
    </html>
  `;
}
