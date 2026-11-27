import type { RequestHandler } from 'express';
import jwt from 'jsonwebtoken';
import { unauthenticated } from '../errors.js';

export function requireAuth(jwtSecret: string): RequestHandler {
  return (req, _res, next) => {
    const header = req.headers.authorization;
    const token = header?.startsWith('Bearer ') ? header.slice(7) : undefined;
    if (!token) return next(unauthenticated());
    try {
      const payload = jwt.verify(token, jwtSecret, { algorithms: ['HS256'] });
      if (typeof payload === 'string' || !payload.sub || typeof payload.email !== 'string') {
        return next(unauthenticated());
      }
      req.user = { id: payload.sub, email: payload.email };
      next();
    } catch {
      next(unauthenticated());
    }
  };
}
