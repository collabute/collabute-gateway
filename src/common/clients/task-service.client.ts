import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@/config/config.service';

@Injectable()
export class TaskServiceClient {
  private readonly logger = new Logger(TaskServiceClient.name);
  private readonly baseUrl: string;
  private readonly serviceKey: string | undefined;

  constructor(private readonly configService: ConfigService) {
    this.baseUrl = this.configService.get('TASK_SERVICE_URL') || 'http://localhost:3004';
    this.serviceKey = this.configService.get('INTERNAL_SERVICE_KEY');
  }

  async createTaskFromRecommendation(dto: {
    recommendationId: string;
    organizationId: string;
    userId: string;
  }): Promise<{ success: boolean; suggestionId: string }> {
    const url = `${this.baseUrl}/internal/recommendations/create-task`;

    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
    };

    if (this.serviceKey) {
      headers['x-internal-service-key'] = this.serviceKey;
    }

    try {
      const response = await fetch(url, {
        method: 'POST',
        headers,
        body: JSON.stringify(dto),
      });

      if (!response.ok) {
        const errorText = await response.text().catch(() => 'Unknown error');
        throw new Error(`Task service error: ${response.status} ${errorText}`);
      }

      return await response.json();
    } catch (error) {
      this.logger.error(`Failed to create task from recommendation: ${error}`);
      throw error;
    }
  }
}
