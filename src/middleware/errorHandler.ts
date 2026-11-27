import type { ErrorRequestHandler, RequestHandler, Response } from 'express';
import { ZodError } from 'zod';
import { AppError, validationError, type ErrorDetail } from '../errors.js';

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

  // body-parser errors carry a `type` and a 4xx `status`.
  const { type, status } = err as { type?: unknown; status?: unknown };
  if (typeof type === 'string' && typeof status === 'number' && status >= 400 && status < 500) {
    if (type === 'entity.parse.failed')
      return send(res, new AppError(status, 'INVALID_JSON', 'Request body is not valid JSON.'));
    if (type === 'entity.too.large')
      return send(res, new AppError(status, 'PAYLOAD_TOO_LARGE', 'Request body is too large.'));
    return send(res, new AppError(status, 'BAD_REQUEST', 'Bad request.'));
  }

  console.error(err);
  send(res, new AppError(500, 'INTERNAL', 'Something went wrong.'));
};
