import request from 'supertest';
import { afterAll, expect, it } from 'vitest';
import { makeApp } from './helpers.js';

const { app, db } = makeApp();
afterAll(() => db.destroy());

it('G5: /openapi.json documents every endpoint', async () => {
  const res = await request(app).get('/openapi.json');
  expect(res.status).toBe(200);
  expect(res.body.openapi).toBe('3.1.0');
  const routes = Object.entries(res.body.paths as Record<string, object>).flatMap(([path, ops]) =>
    Object.keys(ops).map((method) => `${method.toUpperCase()} ${path}`),
  );
  expect(routes.sort()).toEqual(
    [
      'POST /auth/register',
      'POST /auth/login',
      'GET /me',
      'GET /me/rsvps',
      'POST /events',
      'GET /events',
      'GET /events/{id}',
      'PATCH /events/{id}',
      'POST /events/{id}/rsvps',
      'DELETE /events/{id}/rsvps/me',
      'GET /events/{id}/rsvps',
      'GET /health',
    ].sort(),
  );
  expect(res.body.components.schemas.ErrorResponse).toBeDefined();
});

it('/docs serves Swagger UI', async () => {
  const res = await request(app).get('/docs/');
  expect(res.status).toBe(200);
  expect(res.text).toContain('swagger-ui');
});
