import type { ErrorRequestHandler, RequestHandler, Response } from 'express';
import { ZodError } from 'zod';
import { AppError, unauthenticated, validationError, type ErrorDetail } from '../errors.js';

function send(res: Response, err: AppError) {
  res.status(err.status).json({
    error: { code: err.code, message: err.message, details: err.details },
  });
}

export const notFoundHandler: RequestHandler = (req, res) => {
  send(res, new AppError(404, 'ROUTE_NOT_FOUND', `No route for ${req.method} ${req.path}.`));
};

export const errorHandler: ErrorRequestHandler = (err, _req, res, next) => {
  if (res.headersSent) return next(err);

  if (err instanceof AppError) return send(res, err);

  if (err instanceof ZodError) {
    const details: ErrorDetail[] = err.issues.map((i) => ({
      path: i.path.map(String).join('.'),
      message: i.message,
    }));
    return send(res, validationError(details));
  }

  // body-parser and router errors (e.g. a bad %-encoding in the path) carry a 4xx `status`.
  const { type, status, code, constraint } = err as Record<string, unknown>;
  if (typeof status === 'number' && status >= 400 && status < 500) {
    if (type === 'entity.parse.failed')
      return send(res, new AppError(status, 'INVALID_JSON', 'Request body is not valid JSON.'));
    if (type === 'entity.too.large')
      return send(res, new AppError(status, 'PAYLOAD_TOO_LARGE', 'Request body is too large.'));
    return send(res, new AppError(status, 'BAD_REQUEST', 'Bad request.'));
  }

  // A valid token whose user no longer exists fails these foreign keys on insert.
  if (
    code === '23503' &&
    (constraint === 'events_organizer_id_fkey' || constraint === 'rsvps_user_id_fkey')
  ) {
    return send(res, unauthenticated());
  }

  console.error(err);
  send(res, new AppError(500, 'INTERNAL', 'Something went wrong.'));
};
