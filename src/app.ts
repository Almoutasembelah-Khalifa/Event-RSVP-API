import express, { type Express } from 'express';
import { sql, type Kysely } from 'kysely';
import swaggerUi from 'swagger-ui-express';
import { createAuthRouter } from './auth/routes.js';
import type { Database } from './db/types.js';
import { createEventsRouter } from './events/routes.js';
import { requireAuth } from './middleware/auth.js';
import { buildOpenApiDocument } from './openapi.js';
import { errorHandler, notFoundHandler } from './middleware/errorHandler.js';
import { createRsvpsRouter } from './rsvps/routes.js';

export function createApp({
  db,
  jwtSecret,
  authRateLimit = true,
}: {
  db: Kysely<Database>;
  jwtSecret: string;
  authRateLimit?: boolean;
}): Express {
  const app = express();
  app.use(express.json({ limit: '100kb' }));

  // The one route outside the error format: its body is a health status.
  app.get('/health', async (_req, res) => {
    try {
      await sql`select 1`.execute(db);
      res.json({ db: 'ok' });
    } catch {
      res.status(503).json({ db: 'down' });
    }
  });

  const doc = buildOpenApiDocument();
  app.get('/openapi.json', (_req, res) => {
    res.json(doc);
  });
  app.use('/docs', swaggerUi.serve, swaggerUi.setup(doc));

  const auth = requireAuth(jwtSecret);
  app.use(createAuthRouter({ db, jwtSecret, authRateLimit }));
  app.use(createEventsRouter({ db, auth }));
  app.use(createRsvpsRouter({ db, auth }));

  app.use(notFoundHandler);
  app.use(errorHandler);
  return app;
}
