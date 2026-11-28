import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { cancelRsvp, createEvent, makeApp, registerUser, resetDb, rsvpTo } from './helpers.js';

const { app, db } = makeApp();
let organizer: string;
const attendees: Awaited<ReturnType<typeof registerUser>>[] = [];

beforeAll(async () => {
  await resetDb(db);
  ({ token: organizer } = await registerUser(app));
  for (let i = 0; i < 20; i++) attendees.push(await registerUser(app));
});
afterAll(() => db.destroy());

const confirmedIds = async (eventId: string) =>
  (
    await db
      .selectFrom('rsvps')
      .select('user_id')
      .where('event_id', '=', eventId)
      .where('status', '=', 'confirmed')
      .execute()
  ).map((r) => r.user_id);

describe('concurrency', () => {
  it('G1: 20 RSVPs at once for 1 seat give 1 confirmed and 19 waitlisted (x5)', async () => {
    for (let round = 0; round < 5; round++) {
      const event = await createEvent(app, organizer, { capacity: 1 });
      const results = await Promise.all(attendees.map((u) => rsvpTo(app, u.token, event.id)));

      expect(results.every((r) => r.status === 201)).toBe(true);
      const statuses = results.map((r) => r.body.status);
      expect(statuses.filter((s) => s === 'confirmed')).toHaveLength(1);
      expect(statuses.filter((s) => s === 'waitlisted')).toHaveLength(19);
      // Positions are a gapless 1..19.
      const positions = results.map((r) => r.body.waitlistPosition).filter((p) => p !== null);
      expect(positions.sort((a, b) => a - b)).toEqual(Array.from({ length: 19 }, (_, i) => i + 1));
      expect(await confirmedIds(event.id)).toHaveLength(1);
    }
  });

  it('G2: two cancels racing 5 new RSVPs promote the two oldest waitlisted users (x5)', async () => {
    for (let round = 0; round < 5; round++) {
      const event = await createEvent(app, organizer, { capacity: 2 });
      const holders = attendees.slice(0, 2);
      const waiting = attendees.slice(2, 12);
      const late = attendees.slice(12, 17);
      for (const u of [...holders, ...waiting]) await rsvpTo(app, u.token, event.id);

      // Without the lock both cancels pick the same oldest row and one seat stays empty.
      await Promise.all([
        ...holders.map((u) => cancelRsvp(app, u.token, event.id)),
        ...late.map((u) => rsvpTo(app, u.token, event.id)),
      ]);

      expect((await confirmedIds(event.id)).sort()).toEqual(
        [waiting[0].user.id, waiting[1].user.id].sort(),
      );
      const { n } = await db
        .selectFrom('rsvps')
        .select(sql<number>`count(*)::int`.as('n'))
        .where('event_id', '=', event.id)
        .where('status', '=', 'waitlisted')
        .executeTakeFirstOrThrow();
      expect(n).toBe(13);
    }
  });
});
