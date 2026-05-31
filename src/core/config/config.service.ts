import { Injectable } from '@nestjs/common';
import { loadEnv } from './env';
import { ConfigSchema, type Config } from './config.types';

@Injectable()
export class ConfigService {
  private readonly config: Config;

  constructor() {
    loadEnv();
    const result = ConfigSchema.safeParse(process.env);

    if (!result.success) {
      const errors = result.error.errors.map((err) => `${err.path.join('.')}: ${err.message}`);
      throw new Error(`Configuration validation failed:\n${errors.join('\n')}`);
    }

    this.config = result.data;
  }

  get<K extends keyof Config>(key: K): Config[K] {
    return this.config[key];
  }

  get isDevelopment(): boolean {
    return this.config.NODE_ENV === 'development';
  }

  get isProduction(): boolean {
    return this.config.NODE_ENV === 'production';
  }

  get isTest(): boolean {
    return this.config.NODE_ENV === 'test';
  }
}
