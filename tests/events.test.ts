import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { createEvent, inDays, makeApp, registerUser, resetDb } from './helpers.js';

const { app, db } = makeApp();
let token: string;
beforeEach(async () => {
  await resetDb(db);
  ({ token } = await registerUser(app));
});
afterAll(() => db.destroy());

const auth = (t: string) => ({ Authorization: `Bearer ${t}` });
const body = (overrides: Record<string, unknown> = {}) => ({
  title: 'Meetup',
  startsAt: inDays(7),
  endsAt: inDays(8),
  capacity: 5,
  ...overrides,
});

describe('POST /events and GET /events/:id', () => {
  it('creates an event and reads it back', async () => {
    const created = await request(app).post('/events').set(auth(token)).send(body());
    expect(created.status).toBe(201);
    expect(created.body).toMatchObject({ title: 'Meetup', capacity: 5, description: null });

    const got = await request(app).get(`/events/${created.body.id}`);
    expect(got.status).toBe(200);
    expect(got.body).toEqual({
      ...created.body,
      confirmedCount: 0,
      seatsLeft: 5,
      waitlistCount: 0,
    });
  });

  it('requires a token', async () => {
    const res = await request(app).post('/events').send(body());
    expect(res.status).toBe(401);
  });

  it('returns validation details for a bad body', async () => {
    const res = await request(app).post('/events').set(auth(token)).send({ capacity: 0 });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('VALIDATION_ERROR');
    const paths = res.body.error.details.map((d: { path: string }) => d.path);
    expect(paths).toEqual(expect.arrayContaining(['title', 'startsAt', 'endsAt', 'capacity']));
  });

  it('rejects a NUL character in text fields', async () => {
    const res = await request(app)
      .post('/events')
      .set(auth(token))
      .send(body({ title: 'a\u0000b', location: '\u0000' }));
    expect(res.status).toBe(400);
    const paths = res.body.error.details.map((d: { path: string }) => d.path).sort();
    expect(paths).toEqual(['location', 'title']);
  });

  it('rejects endsAt before startsAt', async () => {
    const res = await request(app)
      .post('/events')
      .set(auth(token))
      .send(body({ endsAt: inDays(6) }));
    expect(res.status).toBe(400);
    expect(res.body.error.details[0].path).toBe('endsAt');
  });

  it('rejects a startsAt in the past', async () => {
    const res = await request(app)
      .post('/events')
      .set(auth(token))
      .send(body({ startsAt: inDays(-1) }));
    expect(res.status).toBe(400);
    expect(res.body.error.details[0].path).toBe('startsAt');
  });

  it('returns 404 for an unknown id and 400 for a malformed one', async () => {
    const unknown = await request(app).get(`/events/${randomUUID()}`);
    expect(unknown.status).toBe(404);
    expect(unknown.body.error.code).toBe('EVENT_NOT_FOUND');
    const malformed = await request(app).get('/events/not-a-uuid');
    expect(malformed.status).toBe(400);
  });
});

describe('GET /events', () => {
  it('pages results and reports the total', async () => {
    for (const d of [1, 2, 3]) {
      await createEvent(app, token, { startsAt: inDays(d), endsAt: inDays(d + 0.1) });
    }
    const p1 = await request(app).get('/events?page=1&pageSize=2');
    const p2 = await request(app).get('/events?page=2&pageSize=2');
    expect(p1.body).toMatchObject({ page: 1, pageSize: 2, total: 3 });
    expect(p1.body.data).toHaveLength(2);
    expect(p2.body.data).toHaveLength(1);
    expect(p1.body.data[0].startsAt < p2.body.data[0].startsAt).toBe(true);
  });

  it('rejects pageSize above 100', async () => {
    expect((await request(app).get('/events?pageSize=101')).status).toBe(400);
  });

  it('filters by from and to', async () => {
    const ids: Record<number, string> = {};
    for (const d of [1, 5, 10]) {
      ids[d] = (await createEvent(app, token, { startsAt: inDays(d), endsAt: inDays(d + 0.1) })).id;
    }
    const res = await request(app)
      .get('/events')
      .query({ from: inDays(3), to: inDays(7) });
    expect(res.status).toBe(200);
    expect(res.body.total).toBe(1);
    expect(res.body.data[0].id).toBe(ids[5]);
  });

  it('rejects from after to', async () => {
    const res = await request(app)
      .get('/events')
      .query({ from: inDays(7), to: inDays(3) });
    expect(res.status).toBe(400);
  });
});

describe('PATCH /events/:id', () => {
  it('lets the organizer update fields', async () => {
    const event = await createEvent(app, token);
    const res = await request(app)
      .patch(`/events/${event.id}`)
      .set(auth(token))
      .send({ title: 'Renamed', location: 'Room 1' });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ title: 'Renamed', location: 'Room 1', capacity: 10 });
  });

  it('returns 403 for a non-organizer', async () => {
    const event = await createEvent(app, token);
    const other = await registerUser(app);
    const res = await request(app)
      .patch(`/events/${event.id}`)
      .set(auth(other.token))
      .send({ title: 'Hijack' });
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe('FORBIDDEN');
  });

  it('rejects an endsAt earlier than the stored startsAt', async () => {
    const event = await createEvent(app, token);
    const res = await request(app)
      .patch(`/events/${event.id}`)
      .set(auth(token))
      .send({ endsAt: inDays(1) });
    expect(res.status).toBe(400);
    expect(res.body.error.details[0].path).toBe('endsAt');
  });

  it('rejects an empty body', async () => {
    const event = await createEvent(app, token);
    const res = await request(app).patch(`/events/${event.id}`).set(auth(token)).send({});
    expect(res.status).toBe(400);
  });
});
