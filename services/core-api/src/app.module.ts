import { DynamicModule, Module } from '@nestjs/common';
import { APP_FILTER, APP_GUARD } from '@nestjs/core';
import type { Logger } from '@thyron/observability';
import type { Pool } from 'pg';
import { AuthGuard, TOKEN_VERIFIER } from './auth/auth.guard';
import { RolesGuard } from './auth/roles.guard';
import type { TokenVerifier } from './auth/token-verifier';
import { APP_CONFIG, type AppConfig } from './config/config';
import { DbService, PG_POOL } from './db/db.service';
import { HealthController } from './health/health.controller';
import { ProblemFilter } from './http/problem.filter';
import { IdentityController } from './identity/identity.controller';
import { LOGGER } from './logger.provider';

export interface AppDeps {
  config: AppConfig;
  logger: Logger;
  pool: Pool;
  verifier: TokenVerifier;
}

/**
 * The core API is a modular monolith (ADR-0024). M1 holds the identity
 * module; later milestones add one Nest module per bounded context, matching
 * the service boundaries in specification 05, so any of them can be split out.
 */
@Module({})
export class AppModule {
  static register(deps: AppDeps): DynamicModule {
    return {
      module: AppModule,
      controllers: [HealthController, IdentityController],
      providers: [
        { provide: APP_CONFIG, useValue: deps.config },
        { provide: LOGGER, useValue: deps.logger },
        { provide: PG_POOL, useValue: deps.pool },
        { provide: TOKEN_VERIFIER, useValue: deps.verifier },
        DbService,
        { provide: APP_GUARD, useClass: AuthGuard },
        { provide: APP_GUARD, useClass: RolesGuard },
        { provide: APP_FILTER, useClass: ProblemFilter },
      ],
    };
  }
}
