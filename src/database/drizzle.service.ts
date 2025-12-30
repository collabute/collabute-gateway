import { Injectable, Logger, OnModuleInit, OnModuleDestroy } from '@nestjs/common';
import { ConfigService } from '@/config/config.service';
import { initializeDatabase, getDatabase, getPool, type Database } from './pool';

@Injectable()
export class DrizzleService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(DrizzleService.name);
  public db: Database;

  constructor(private readonly configService: ConfigService) {}

  onModuleInit() {
    const connectionString = this.configService.get('DATABASE_URL');
    const { db } = initializeDatabase(connectionString);
    this.db = db;
    this.logger.log('Database connection initialized');
  }

  async onModuleDestroy(): Promise<void> {
    this.logger.log('Closing database connection pool');
    const pool = getPool();
    await pool.end();
  }
}

export type { Database };
