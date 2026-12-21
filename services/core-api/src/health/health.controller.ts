import { Controller, Get, HttpCode, Res } from '@nestjs/common';
import type { Response } from 'express';
import { Public } from '../auth/decorators';
import { DbService } from '../db/db.service';

/** Probes for the orchestrator. Outside /api/v1, unauthenticated, no tenant data. */
@Public()
@Controller('health')
export class HealthController {
  constructor(private readonly db: DbService) {}

  @Get('live')
  @HttpCode(200)
  live() {
    return { status: 'ok' };
  }

  @Get('ready')
  async ready(@Res({ passthrough: true }) res: Response) {
    const database = await this.db.ping();
    res.status(database ? 200 : 503);
    return { status: database ? 'ok' : 'unavailable', checks: { database: database ? 'ok' : 'failed' } };
  }
}
