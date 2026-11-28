import type { Express } from 'express';
import { sql, type Kysely } from 'kysely';
import request from 'supertest';
import { createApp } from '../src/app.js';
import { createDb } from '../src/db/index.js';
import type { Database } from '../src/db/types.js';
import { TEST_DATABASE_URL } from './globalSetup.js';

export const TEST_JWT_SECRET = 'test-only-secret-at-least-32-characters-long';

export function makeApp({ authRateLimit = false } = {}) {
  const db = createDb(TEST_DATABASE_URL);
  const app = createApp({ db, jwtSecret: TEST_JWT_SECRET, authRateLimit });
  return { app, db };
}

export async function resetDb(db: Kysely<Database>) {
  await sql`TRUNCATE email_outbox, rsvps, events, users CASCADE`.execute(db);
}

let counter = 0;
export const uniqueEmail = () => `user-${Date.now()}-${++counter}@example.com`;

export async function registerUser(app: Express, overrides: Record<string, unknown> = {}) {
  const res = await request(app)
    .post('/auth/register')
    .send({ email: uniqueEmail(), password: 'password123', name: 'Test User', ...overrides });
  if (res.status !== 201) throw new Error(`register failed: ${res.status} ${res.text}`);
  return res.body as { token: string; user: { id: string; email: string; name: string } };
}

export const inDays = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString();

export async function createEvent(
  app: Express,
  token: string,
  overrides: Record<string, unknown> = {},
) {
  const res = await request(app)
    .post('/events')
    .set('Authorization', `Bearer ${token}`)
    .send({
      title: 'Test event',
      startsAt: inDays(7),
      endsAt: new Date(Date.parse(inDays(7)) + 2 * 3_600_000).toISOString(),
      capacity: 10,
      ...overrides,
    });
  if (res.status !== 201) throw new Error(`createEvent failed: ${res.status} ${res.text}`);
  return res.body as { id: string; startsAt: string; capacity: number; organizerId: string };
}

export const rsvpTo = (app: Express, token: string, eventId: string) =>
  request(app).post(`/events/${eventId}/rsvps`).set('Authorization', `Bearer ${token}`);

export const cancelRsvp = (app: Express, token: string, eventId: string) =>
  request(app).delete(`/events/${eventId}/rsvps/me`).set('Authorization', `Bearer ${token}`);
