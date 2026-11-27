import { Router } from 'express';
import { rateLimit } from 'express-rate-limit';
import type { Kysely } from 'kysely';
import type { Database } from '../db/types.js';
import { AppError } from '../errors.js';
import { requireAuth } from '../middleware/auth.js';
import { LoginBody, RegisterBody, toUserResponse } from './schemas.js';
import { getUser, login, register, signToken } from './service.js';

export function createAuthRouter(deps: {
  db: Kysely<Database>;
  jwtSecret: string;
  authRateLimit: boolean;
}) {
  const { db, jwtSecret } = deps;
  const router = Router();

  if (deps.authRateLimit) {
    router.use(
      '/auth',
      rateLimit({
        windowMs: 15 * 60_000,
        limit: 20,
        standardHeaders: 'draft-7',
        legacyHeaders: false,
        handler: (_req, _res, next) =>
          next(new AppError(429, 'RATE_LIMITED', 'Too many requests. Try again later.')),
      }),
    );
  }

  router.post('/auth/register', async (req, res) => {
    const user = await register(db, RegisterBody.parse(req.body));
    res.status(201).json({ user: toUserResponse(user), token: signToken(user, jwtSecret) });
  });

  router.post('/auth/login', async (req, res) => {
    const user = await login(db, LoginBody.parse(req.body));
    res.json({ token: signToken(user, jwtSecret) });
  });

  router.get('/me', requireAuth(jwtSecret), async (req, res) => {
    res.json(toUserResponse(await getUser(db, req.user!.id)));
  });

  return router;
}
