import { randomUUID } from 'node:crypto';
import { sql } from 'kysely';
import request from 'supertest';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { cancelRsvp, createEvent, makeApp, registerUser, resetDb, rsvpTo } from './helpers.js';

const { app, db } = makeApp();
let organizer: string;
beforeEach(async () => {
  await resetDb(db);
  ({ token: organizer } = await registerUser(app));
});
afterAll(() => db.destroy());

const auth = (t: string) => ({ Authorization: `Bearer ${t}` });
const users = (n: number) => Promise.all(Array.from({ length: n }, () => registerUser(app)));
const statusOf = async (eventId: string, userId: string) =>
  (
    await db
      .selectFrom('rsvps')
      .select('status')
      .where('event_id', '=', eventId)
      .where('user_id', '=', userId)
      .executeTakeFirstOrThrow()
  ).status;
const getEvent = async (id: string) => (await request(app).get(`/events/${id}`)).body;

describe('POST /events/:id/rsvps', () => {
  it('CUJ 1: confirms while seats are left', async () => {
    const event = await createEvent(app, organizer, { capacity: 10 });
    const [a, b, c, d] = await users(4);
    for (const u of [a, b, c]) await rsvpTo(app, u.token, event.id);

    const res = await rsvpTo(app, d.token, event.id);
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ status: 'confirmed', waitlistPosition: null });
    expect(res.body.confirmedAt).toEqual(expect.any(String));
    expect(await getEvent(event.id)).toMatchObject({ confirmedCount: 4, seatsLeft: 6 });
  });

  it('CUJ 2: waitlists when the event is full', async () => {
    const event = await createEvent(app, organizer, { capacity: 2 });
    const [a, b, c] = await users(3);
    await rsvpTo(app, a.token, event.id);
    await rsvpTo(app, b.token, event.id);

    const res = await rsvpTo(app, c.token, event.id);
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ status: 'waitlisted', waitlistPosition: 1 });
    expect(await getEvent(event.id)).toMatchObject({ seatsLeft: 0, waitlistCount: 1 });
  });

  it('G7: a repeat RSVP returns 200 with the same RSVP', async () => {
    const event = await createEvent(app, organizer);
    const [a] = await users(1);
    const first = await rsvpTo(app, a.token, event.id);
    const again = await rsvpTo(app, a.token, event.id);
    expect(again.status).toBe(200);
    expect(again.body.id).toBe(first.body.id);
    expect(await getEvent(event.id)).toMatchObject({ confirmedCount: 1 });
  });

  it('G2: re-RSVPing after a cancel goes to the back of the line', async () => {
    const event = await createEvent(app, organizer, { capacity: 1 });
    const [a, b, c, d] = await users(4);
    for (const u of [a, b, c]) await rsvpTo(app, u.token, event.id); // a confirmed; b, c waiting
    await cancelRsvp(app, b.token, event.id);
    await rsvpTo(app, d.token, event.id);

    const back = await rsvpTo(app, b.token, event.id);
    expect(back.status).toBe(201);
    expect(back.body).toMatchObject({ status: 'waitlisted', waitlistPosition: 3 });
    expect(back.body.cancelledAt).toBeNull();
  });

  it('returns 404 for an unknown event and 400 for a malformed id', async () => {
    const [a] = await users(1);
    expect((await rsvpTo(app, a.token, randomUUID())).status).toBe(404);
    expect((await rsvpTo(app, a.token, 'nope')).status).toBe(400);
  });

  it('requires a token', async () => {
    const event = await createEvent(app, organizer);
    expect((await request(app).post(`/events/${event.id}/rsvps`)).status).toBe(401);
  });
});

describe('DELETE /events/:id/rsvps/me', () => {
  it('CUJ 3: cancelling a confirmed RSVP promotes the oldest waitlisted one', async () => {
    const event = await createEvent(app, organizer, { capacity: 1 });
    const [a, b, c] = await users(3);
    for (const u of [a, b, c]) await rsvpTo(app, u.token, event.id);

    const res = await cancelRsvp(app, a.token, event.id);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ status: 'cancelled', waitlistPosition: null });
    expect(await statusOf(event.id, b.user.id)).toBe('confirmed');
    expect(await statusOf(event.id, c.user.id)).toBe('waitlisted');

    const mine = await request(app).get('/me/rsvps').set(auth(c.token));
    expect(mine.body.data[0].waitlistPosition).toBe(1);
  });

  it('G2: promotes oldest first across three waitlisted users', async () => {
    const event = await createEvent(app, organizer, { capacity: 1 });
    const [a, b, c, d] = await users(4);
    for (const u of [a, b, c, d]) await rsvpTo(app, u.token, event.id);

    await cancelRsvp(app, a.token, event.id);
    expect(await statusOf(event.id, b.user.id)).toBe('confirmed');
    await cancelRsvp(app, b.token, event.id);
    expect(await statusOf(event.id, c.user.id)).toBe('confirmed');
    expect(await statusOf(event.id, d.user.id)).toBe('waitlisted');
  });

  it('cancelling a waitlisted RSVP promotes nobody', async () => {
    const event = await createEvent(app, organizer, { capacity: 1 });
    const [a, b, c] = await users(3);
    for (const u of [a, b, c]) await rsvpTo(app, u.token, event.id);
    await cancelRsvp(app, b.token, event.id);
    expect(await getEvent(event.id)).toMatchObject({ confirmedCount: 1, waitlistCount: 1 });
  });

  it('returns 404 RSVP_NOT_FOUND with no active RSVP', async () => {
    const event = await createEvent(app, organizer);
    const [a] = await users(1);
    const res = await cancelRsvp(app, a.token, event.id);
    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe('RSVP_NOT_FOUND');
  });
});

describe('after the event starts', () => {
  it('RSVP, cancel and PATCH return 409 EVENT_STARTED', async () => {
    const event = await createEvent(app, organizer);
    const [a, b] = await users(2);
    await rsvpTo(app, a.token, event.id);
    // The API rejects past dates, so move the start directly.
    await db
      .updateTable('events')
      .set({ starts_at: sql`now() - interval '1 hour'` })
      .where('id', '=', event.id)
      .execute();

    for (const res of [
      await rsvpTo(app, b.token, event.id),
      await cancelRsvp(app, a.token, event.id),
      await request(app).patch(`/events/${event.id}`).set(auth(organizer)).send({ title: 'x' }),
    ]) {
      expect(res.status).toBe(409);
      expect(res.body.error.code).toBe('EVENT_STARTED');
    }
  });
});

describe('PATCH /events/:id capacity', () => {
  it('raising capacity by 2 promotes exactly 2, oldest first', async () => {
    const event = await createEvent(app, organizer, { capacity: 1 });
    const [a, b, c, d] = await users(4);
    for (const u of [a, b, c, d]) await rsvpTo(app, u.token, event.id);

    const res = await request(app)
      .patch(`/events/${event.id}`)
      .set(auth(organizer))
      .send({ capacity: 3 });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      capacity: 3,
      confirmedCount: 3,
      seatsLeft: 0,
      waitlistCount: 1,
    });
    expect(await statusOf(event.id, d.user.id)).toBe('waitlisted');
  });

  it('a PATCH that changes only the title promotes nobody', async () => {
    const event = await createEvent(app, organizer, { capacity: 1 });
    const [a, b] = await users(2);
    for (const u of [a, b]) await rsvpTo(app, u.token, event.id);
    const res = await request(app)
      .patch(`/events/${event.id}`)
      .set(auth(organizer))
      .send({ title: 'Renamed' });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ title: 'Renamed', confirmedCount: 1, waitlistCount: 1 });
  });

  it('lowering capacity below confirmed returns 409 and changes nothing', async () => {
    const event = await createEvent(app, organizer, { capacity: 3 });
    const [a, b] = await users(2);
    for (const u of [a, b]) await rsvpTo(app, u.token, event.id);
    const res = await request(app)
      .patch(`/events/${event.id}`)
      .set(auth(organizer))
      .send({ capacity: 1 });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('CAPACITY_BELOW_CONFIRMED');
    expect((await getEvent(event.id)).capacity).toBe(3);
  });
});

describe('RSVP lists', () => {
  it('GET /me/rsvps shows active RSVPs with event and waitlistPosition', async () => {
    const event = await createEvent(app, organizer, { capacity: 1, title: 'Talk' });
    const [a, b, c] = await users(3);
    for (const u of [a, b, c]) await rsvpTo(app, u.token, event.id);

    const res = await request(app).get('/me/rsvps').set(auth(c.token));
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ page: 1, pageSize: 20, total: 1 });
    expect(res.body.data[0]).toMatchObject({
      status: 'waitlisted',
      waitlistPosition: 2,
      event: { id: event.id, title: 'Talk' },
    });

    await cancelRsvp(app, c.token, event.id);
    expect((await request(app).get('/me/rsvps').set(auth(c.token))).body.total).toBe(0);
  });

  it('GET /events/:id/rsvps is organizer-only and filters by status', async () => {
    const event = await createEvent(app, organizer, { capacity: 1 });
    const [a, b] = await users(2);
    for (const u of [a, b]) await rsvpTo(app, u.token, event.id);

    const all = await request(app).get(`/events/${event.id}/rsvps`).set(auth(organizer));
    expect(all.status).toBe(200);
    expect(all.body.total).toBe(2);
    expect(all.body.data[0].user).toEqual({ id: a.user.id, name: a.user.name });

    const waiting = await request(app)
      .get(`/events/${event.id}/rsvps?status=waitlisted`)
      .set(auth(organizer));
    expect(waiting.body.data.map((r: { status: string }) => r.status)).toEqual(['waitlisted']);

    const denied = await request(app).get(`/events/${event.id}/rsvps`).set(auth(a.token));
    expect(denied.status).toBe(403);
  });
});
